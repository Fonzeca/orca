import {
  LogRing,
  type JavaNavLogLevel,
  type JavaNavLogLine
} from '../../../shared/java-nav/java-nav-status'
import { javaPathKey } from '../java-nav-path-identity'

const LINES_PER_ROOT = 2000
/** Lines that belong to no root: install lookup, settings. */
const GLOBAL = ''
const rings = new Map<string, LogRing>()

function ringFor(key: string): LogRing {
  let ring = rings.get(key)
  if (!ring) {
    ring = new LogRing(LINES_PER_ROOT)
    rings.set(key, ring)
  }
  return ring
}

/** Orca's [java-nav] lines: to the console as before, and kept for the status bar's log viewer. */
export function javaNavLog(level: JavaNavLogLevel, text: string, root?: string): void {
  const write = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
  write(`[java-nav] ${text}`)
  ringFor(root ? javaPathKey(root) : GLOBAL).push({ time: Date.now(), level, source: 'orca', text })
}

/** jdtls' own .metadata/.log entries of a root. */
export function jdtlsLog(root: string, level: JavaNavLogLevel, text: string): void {
  ringFor(javaPathKey(root)).push({ time: Date.now(), level, source: 'jdtls', text })
}

/** A root's lines and the global ones, oldest first. */
export function javaNavLogLines(root: string): JavaNavLogLine[] {
  const own = rings.get(javaPathKey(root))?.toArray() ?? []
  const global = rings.get(GLOBAL)?.toArray() ?? []
  return [...global, ...own].sort((a, b) => a.time - b.time)
}
