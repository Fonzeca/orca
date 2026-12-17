/** Live state of the Java language servers, pushed from main to the status bar and Settings → Java. */

export type JavaNavSessionState = 'starting' | 'syncing' | 'ready' | 'failed' | 'stopped'

export type JavaNavSessionStatus = {
  root: string
  state: JavaNavSessionState
  startedAt: number
  readyAt?: number
  /** Latest progress jdtls reported (language/status, $/progress, the Bazel importer). */
  progress?: string
  percentage?: number
  /** Projects the Bazel importer reported so far ("Progressive import: reporting N new project(s)"). */
  projects?: number
  /** Why it failed, or the last sync error while it keeps running. */
  error?: string
}

export type JavaNavStatus = {
  enabled: boolean
  install: {
    serverDir: string
    java: string
    lombokJar: string | null
    bundles: string[]
    maxMemory: string
  } | null
  /** Why no server can start at all: jdtls not found, no suitable Java. */
  problem: string | null
  sessions: JavaNavSessionStatus[]
  /** Roots that will not start until the user acts, e.g. a Bazel workspace without a project view. */
  notices: { root: string; message: string }[]
}

export type JavaNavSessionEvent =
  | { type: 'import-started' }
  | { type: 'ready' }
  | { type: 'resync-started' }
  | { type: 'resync-finished' }
  | { type: 'failed' }
  | { type: 'stopped' }

/** Transitions of one server; failed and stopped are final (a restart makes a new session). */
export function nextSessionState(
  state: JavaNavSessionState,
  event: JavaNavSessionEvent
): JavaNavSessionState {
  if (state === 'failed' || state === 'stopped') {
    return state
  }
  switch (event.type) {
    case 'failed':
      return 'failed'
    case 'stopped':
      return 'stopped'
    case 'import-started':
      return state === 'starting' ? 'syncing' : state
    case 'ready':
      return 'ready'
    case 'resync-started':
      return state === 'ready' ? 'syncing' : state
    case 'resync-finished':
      return state === 'syncing' ? 'ready' : state
  }
}

export type JavaNavLogLevel = 'info' | 'warn' | 'error'

export type JavaNavLogLine = {
  time: number
  level: JavaNavLogLevel
  /** orca: Orca's [java-nav] lines; jdtls: jdtls' .metadata/.log. */
  source: 'orca' | 'jdtls'
  text: string
}

/** Keeps the last `capacity` lines. */
export class LogRing {
  private readonly lines: JavaNavLogLine[] = []
  private start = 0

  constructor(private readonly capacity: number) {}

  push(line: JavaNavLogLine): void {
    if (this.lines.length < this.capacity) {
      this.lines.push(line)
    } else {
      this.lines[this.start] = line
      this.start = (this.start + 1) % this.capacity
    }
  }

  toArray(): JavaNavLogLine[] {
    return [...this.lines.slice(this.start), ...this.lines.slice(0, this.start)]
  }
}

/** Entries of an Eclipse .log chunk: `!ENTRY <plugin> <severity> ...` then `!MESSAGE <text>`. */
export function parseEclipseLog(chunk: string): { level: JavaNavLogLevel; text: string }[] {
  const out: { level: JavaNavLogLevel; text: string }[] = []
  let level: JavaNavLogLevel = 'info'
  for (const line of chunk.split(/\r?\n/)) {
    const entry = /^!ENTRY \S+ (\d+)/.exec(line)
    if (entry) {
      // IStatus: 1 info, 2 warning, 4 error.
      level = entry[1] === '4' ? 'error' : entry[1] === '2' ? 'warn' : 'info'
    } else if (line.startsWith('!MESSAGE ')) {
      out.push({ level, text: line.slice('!MESSAGE '.length) })
    }
  }
  return out
}

/** The same folder written two ways (separators, trailing slash, Windows case). */
export function sameJavaRoot(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const s = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return /^[a-z]:\//i.test(s) ? s.toLowerCase() : s
  }
  return norm(a) === norm(b)
}
