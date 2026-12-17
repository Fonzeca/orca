import { readFile, stat } from 'node:fs/promises'
import { JavaWorkspaceIndex } from '../../shared/java-nav/java-nav-api'
import { absoluteUnderRoot } from './java-nav-path-identity'

export type FileStamp = { mtimeMs: number; size: number }

const MAX_FILE_BYTES = 2 * 1024 * 1024
const BATCH_SIZE = 32
// Additions and removals are only noticed by a full relist + stat sweep, at most this often.
const SWEEP_INTERVAL_MS = 30_000
// A huge or slow first build answers from the partial index and finishes in the background.
const DEFAULT_BUILD_DEADLINE_MS = 4000

type LoadedFile =
  | { kind: 'same' }
  | { kind: 'drop'; path: string }
  | { kind: 'set'; path: string; text: string; stamp: FileStamp }

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** Symbols of every .java file under one workspace root, built lazily and kept fresh per file. */
export class JavaRootIndex {
  readonly index = new JavaWorkspaceIndex()
  private stamps = new Map<string, FileStamp>()
  private building: Promise<void> | null = null
  private sweeping: Promise<void> | null = null
  private built = false
  private lastSweepAt = 0

  constructor(
    private readonly root: string,
    /** Relative paths of the root's .java files. */
    private readonly listFiles: () => Promise<string[]>,
    private readonly toFsPath: (path: string) => string = (path) => path,
    private readonly buildDeadlineMs = DEFAULT_BUILD_DEADLINE_MS
  ) {}

  get isComplete(): boolean {
    return this.built
  }

  stampOf(path: string): FileStamp | undefined {
    return this.stamps.get(path)
  }

  /** Waits for the first build up to the deadline; afterwards only schedules a background sweep. */
  async ensureFresh(): Promise<void> {
    if (!this.built) {
      this.building ??= this.sweep().then(
        () => {
          this.built = true
        },
        (error: unknown) => {
          this.building = null
          throw error
        }
      )
      // A build that fails after the deadline already answered must not surface as unhandled.
      this.building.catch(() => undefined)
      await Promise.race([
        this.building,
        new Promise<void>((resolve) => setTimeout(resolve, this.buildDeadlineMs))
      ])
      return
    }
    if (!this.sweeping && Date.now() - this.lastSweepAt > SWEEP_INTERVAL_MS) {
      this.sweeping = this.sweep()
        .catch(() => undefined)
        .finally(() => {
          this.sweeping = null
        })
    }
  }

  /** Cheap per-file revalidation (one stat each); true when any file's symbols were replaced or removed. */
  async refreshFiles(paths: string[]): Promise<boolean> {
    return this.refreshBatch([...new Set(paths)])
  }

  private async sweep(): Promise<void> {
    this.lastSweepAt = Date.now()
    // Sorted and applied in order, so the index (and the order of ambiguous answers) is stable.
    const paths = (await this.listFiles()).map((rel) => absoluteUnderRoot(this.root, rel)).sort()
    const live = new Set(paths)
    for (const known of this.stamps.keys()) {
      if (!live.has(known)) {
        this.drop(known)
      }
    }
    for (let i = 0; i < paths.length; i += BATCH_SIZE) {
      await this.refreshBatch(paths.slice(i, i + BATCH_SIZE))
      await yieldToEventLoop()
    }
    this.lastSweepAt = Date.now()
  }

  private drop(path: string): boolean {
    const existed = this.stamps.delete(path)
    this.index.removeFile(path)
    return existed
  }

  /** Reads concurrently but applies in the given order. */
  private async refreshBatch(paths: string[]): Promise<boolean> {
    const loaded = await Promise.all(paths.map((path) => this.load(path)))
    let changed = false
    for (const file of loaded) {
      if (file.kind === 'drop') {
        changed = this.drop(file.path) || changed
      } else if (file.kind === 'set') {
        this.index.setFile(file.path, file.text)
        this.stamps.set(file.path, file.stamp)
        changed = true
      }
    }
    return changed
  }

  private async load(path: string): Promise<LoadedFile> {
    try {
      const fsPath = this.toFsPath(path)
      const info = await stat(fsPath)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        return { kind: 'drop', path }
      }
      const known = this.stamps.get(path)
      if (known && known.mtimeMs === info.mtimeMs && known.size === info.size) {
        return { kind: 'same' }
      }
      const stamp = { mtimeMs: info.mtimeMs, size: info.size }
      return { kind: 'set', path, text: await readFile(fsPath, 'utf8'), stamp }
    } catch {
      return { kind: 'drop', path }
    }
  }
}

const MAX_ROOTS = 6
const roots = new Map<string, JavaRootIndex>()

/** Small LRU of per-root indexes; `key` must already be a comparison key. */
export function getJavaRootIndex(key: string, create: () => JavaRootIndex): JavaRootIndex {
  let entry = roots.get(key)
  if (entry) {
    roots.delete(key)
  } else {
    entry = create()
    if (roots.size >= MAX_ROOTS) {
      roots.delete(roots.keys().next().value as string)
    }
  }
  roots.set(key, entry)
  return entry
}
