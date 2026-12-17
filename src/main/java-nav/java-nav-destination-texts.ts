import { readFile } from 'node:fs/promises'
import type { FileStamp } from './java-root-index'

const MAX_FILE_BYTES = 1_500_000
const MAX_TOTAL_BYTES = 6_000_000
const MAX_CACHED_FILES = 40
const MAX_CACHED_CHARS = 24_000_000

type CachedText = { stamp: FileStamp; text: string }

// Insertion order doubles as recency; entries are valid only while the index stamp is unchanged.
const cache = new Map<string, CachedText>()
let cachedChars = 0

function remember(path: string, entry: CachedText): void {
  cachedChars -= cache.get(path)?.text.length ?? 0
  cache.delete(path)
  cache.set(path, entry)
  cachedChars += entry.text.length
  for (const [oldest, old] of cache) {
    if (cache.size <= MAX_CACHED_FILES && cachedChars <= MAX_CACHED_CHARS) {
      return
    }
    cachedChars -= old.text.length
    cache.delete(oldest)
  }
}

async function textOf(
  path: string,
  toFsPath: (path: string) => string,
  stampOf: (path: string) => FileStamp | undefined
): Promise<string | null> {
  const stamp = stampOf(path)
  const cached = cache.get(path)
  if (stamp && cached?.stamp.mtimeMs === stamp.mtimeMs && cached.stamp.size === stamp.size) {
    remember(path, cached)
    return cached.text
  }
  try {
    const text = await readFile(toFsPath(path), 'utf8')
    if (stamp) {
      remember(path, { stamp, text })
    }
    return text
  } catch {
    return null
  }
}

/** Disk text of the first `maxFiles` distinct files; files over a limit are omitted so callers drop their hits. */
export async function readDestinationTexts(
  paths: string[],
  maxFiles: number,
  toFsPath: (path: string) => string,
  stampOf: (path: string) => FileStamp | undefined
): Promise<Record<string, string>> {
  const texts: Record<string, string> = {}
  let total = 0
  const unique = [...new Set(paths)].slice(0, maxFiles)
  const loaded = await Promise.all(
    unique.map(async (path) => [path, await textOf(path, toFsPath, stampOf)] as const)
  )
  for (const [path, text] of loaded) {
    if (text === null || text.length > MAX_FILE_BYTES || total + text.length > MAX_TOTAL_BYTES) {
      continue
    }
    total += text.length
    texts[path] = text
  }
  return texts
}
