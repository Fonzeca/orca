import type { JavaLocation } from './java-definition-targets'
import type { JavaNavLogLine, JavaNavStatus } from './java-nav-status'

export type JavaNavQuery = {
  rootPath: string
  /** Absolute, or relative to rootPath. */
  filePath: string
  /** Current buffer text, overlaid on the indexed copy of the file. */
  text: string
  line: number
  column: number
  requestToken?: string
}

export type JavaNavReference = {
  /** Absolute path; for an external hit, an opaque id that keys `texts`. */
  filePath: string
  /** Posix-separated path under rootPath; for an external hit, a display path. */
  relativePath: string
  /** The file of the query itself: the renderer answers with the source model's own URI. */
  self: boolean
  line: number
  column: number
  endColumn: number
  /** Outside the workspace (JDK or library class): shown read-only, never opened as a tab. */
  external?: boolean
}

export type JavaNavLocation = JavaNavReference & Partial<Omit<JavaLocation, keyof JavaNavReference>>

export type JavaNavResult<T> = {
  locations: T[]
  /** Disk text of every non-self destination file, keyed by JavaNavLocation.filePath. */
  texts: Record<string, string>
  truncated?: boolean
}

export type JavaNavApi = {
  definition: (query: JavaNavQuery) => Promise<JavaNavResult<JavaNavLocation>>
  references: (query: JavaNavQuery) => Promise<JavaNavResult<JavaNavReference>>
  cancel: (requestToken: string) => Promise<void>
  status: () => Promise<JavaNavStatus>
  /** Stops the servers; each starts again, with the current settings, on its next query. */
  restart: () => Promise<void>
  /** Re-reads the build of the running servers (a Bazel sync after editing .bazelproject). */
  reimport: () => Promise<void>
  /** Starts the server for a worktree now instead of on its first query. */
  start: (rootPath: string) => Promise<void>
  /** Orca's [java-nav] lines and the tail of jdtls' log for a worktree, oldest first. */
  logs: (rootPath: string) => Promise<JavaNavLogLine[]>
  /** Opens jdtls' log folder (.metadata) of a worktree. */
  openLogs: (rootPath: string) => Promise<void>
  /** Pushed on every server state change and settings change. */
  onStatus: (listener: (status: JavaNavStatus) => void) => () => void
}
