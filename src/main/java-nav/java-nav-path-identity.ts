import { isAbsolute, join, normalize, relative, sep } from 'node:path'

/** One spelling per file: normalized separators and an upper-case drive letter on Windows. */
export function canonicalJavaPath(path: string): string {
  const normalized = normalize(path)
  return /^[a-z]:/.test(normalized) ? normalized[0].toUpperCase() + normalized.slice(1) : normalized
}

/** Comparison key; Windows paths are case-insensitive. */
export function javaPathKey(path: string): string {
  return process.platform === 'win32'
    ? canonicalJavaPath(path).toLowerCase()
    : canonicalJavaPath(path)
}

export function toPosixRelative(root: string, absolutePath: string): string {
  return relative(root, absolutePath).replaceAll('\\', '/')
}

/** The query's file as a path under `requestRoot`, or null when it escapes the root. */
export function relativeUnderRoot(requestRoot: string, filePath: string): string | null {
  const rel = isAbsolute(filePath) ? relative(requestRoot, filePath) : normalize(filePath)
  return rel === '' || rel.split(/[\\/]/)[0] === '..' || isAbsolute(rel) ? null : rel
}

/** Roots of other worktrees nested inside `root`, which a listing of `root` must skip. */
export function nestedRootsUnder(root: string, otherRoots: string[]): string[] {
  const prefix = javaPathKey(root).replace(/[\\/]+$/, '') + sep
  return otherRoots.filter((other) => javaPathKey(other).startsWith(prefix))
}

export function absoluteUnderRoot(root: string, relativePath: string): string {
  return canonicalJavaPath(join(root, relativePath))
}
