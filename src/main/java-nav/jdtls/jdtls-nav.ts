import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JavaNavReference, JavaNavResult } from '../../../shared/java-nav/java-nav-ipc-types'
import type { JavaNavSessionStatus } from '../../../shared/java-nav/java-nav-status'
import type { FileStamp } from '../java-root-index'
import { readDestinationTexts } from '../java-nav-destination-texts'
import { canonicalJavaPath, javaPathKey, relativeUnderRoot } from '../java-nav-path-identity'
import { javaNavLog } from './java-nav-log'
import { missingBazelProjectView, provideBazelProject } from './jdtls-bazel-project-view'
import { findJdtlsInstall, javaNavSettings, type JdtlsInstall } from './jdtls-install'
import { withOsgiEventApi } from './jdtls-osgi-event'
import { hashOf, JdtlsSession, type LspLocation } from './jdtls-session'

// Each session is a JVM of a few hundred MB: keep only the most recently used roots alive.
const MAX_SESSIONS = 3
const RETRY_AFTER_FAILURE_MS = 60_000
const MAX_HITS = 200
const MAX_EXTERNAL_TEXTS = 5

const sessions = new Map<string, JdtlsSession>()
const failedAt = new Map<string, number>()
/** The last status of roots whose server failed, shown until it starts again. */
const failed = new Map<string, JavaNavSessionStatus>()
/** Roots that will not start until the user acts (no Bazel project view). */
const notices = new Map<string, { root: string; message: string }>()

let statusListener: () => void = () => undefined
/** Called on every state, progress or notice change (the IPC layer coalesces and pushes them). */
export function onJdtlsStatusChange(listener: () => void): void {
  statusListener = listener
}
const changed = (): void => statusListener()

function startSession(
  key: string,
  root: string,
  install: JdtlsInstall,
  dataDir: string
): JdtlsSession {
  const session: JdtlsSession = new JdtlsSession(
    root,
    install,
    dataDir,
    () => {
      failedAt.set(key, Date.now())
      failed.set(key, session.status())
      if (sessions.get(key) === session) {
        sessions.delete(key)
      }
      changed()
    },
    changed
  )
  failed.delete(key)
  notices.delete(key)
  return session
}

/**
 * The root's ready language server, or null while it starts/imports, when it failed recently, or when
 * no jdtls + Java 21 is installed. The first call for a root starts it in the background.
 */
export async function readyJdtlsSession(
  root: string,
  dataDir: string
): Promise<JdtlsSession | null> {
  // Opt-out, and UNC roots (WSL, network shares) that a Windows JVM cannot import reliably.
  if (
    javaNavSettings().languageServer === false ||
    process.env.ORCA_JAVANAV_JDTLS === '0' ||
    root.startsWith('\\\\')
  ) {
    return null
  }
  const key = javaPathKey(root)
  let session = sessions.get(key)
  if (!session) {
    if (Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER_FAILURE_MS) {
      return null
    }
    const found = await findJdtlsInstall()
    if (!found) {
      return null
    }
    if (missingBazelProjectView(root, found) && !provideBazelProject(root)) {
      if (!notices.has(key)) {
        const message =
          'Bazel workspace without .eclipse/.bazelproject, here or in the main checkout: create it listing the directories to import, or set a default in Settings → Java'
        notices.set(key, { root, message })
        javaNavLog('warn', `${message}; using the built-in index`, root)
        changed()
      }
      return null
    }
    const install = await withOsgiEventApi(found, dataDir)
    // Another query may have started it while the install was being located.
    session = sessions.get(key) ?? startSession(key, root, install, dataDir)
    changed()
  }
  // Re-insert: Map order is the LRU order.
  sessions.delete(key)
  sessions.set(key, session)
  for (const [oldKey, old] of sessions) {
    if (sessions.size <= MAX_SESSIONS) {
      break
    }
    sessions.delete(oldKey)
    old.dispose()
  }
  return session.usable ? session : null
}

/** The running session of a root, if any, without starting one. */
export function peekJdtlsSession(root: string): JdtlsSession | undefined {
  return sessions.get(javaPathKey(root))
}

export function disposeJdtlsSessions(): void {
  for (const session of sessions.values()) {
    session.dispose()
  }
  sessions.clear()
  // A restart (new settings, or asked for) should not wait out a past failure.
  failedAt.clear()
  failed.clear()
  notices.clear()
  changed()
}

/** Stops every server and starts the same roots again right away, with the current settings. */
export function restartJdtlsSessions(dataDir: string): void {
  const roots = [...sessions.values(), ...failed.values()].map((s) => s.root)
  disposeJdtlsSessions()
  for (const root of roots) {
    void readyJdtlsSession(root, dataDir)
  }
}

/** Starts a root's server now instead of on its first query, even right after a failure. */
export function startJdtlsSession(root: string, dataDir: string): Promise<unknown> {
  const key = javaPathKey(root)
  failedAt.delete(key)
  notices.delete(key)
  return readyJdtlsSession(root, dataDir)
}

/** Running and recently failed servers, and roots waiting on the user. */
export function jdtlsStatuses(): {
  sessions: JavaNavSessionStatus[]
  notices: { root: string; message: string }[]
} {
  return {
    sessions: [
      ...[...sessions.values()].map((session) => session.status()),
      ...[...failed.entries()].filter(([key]) => !sessions.has(key)).map(([, status]) => status)
    ],
    notices: [...notices.values()]
  }
}

export function reimportJdtlsSessions(): void {
  for (const session of sessions.values()) {
    session.reimport()
  }
}

export function jdtlsDataDir(userDataDir: string): string {
  return join(userDataDir, 'java-nav-jdtls')
}

/** jdtls' own log folder of a root (its .log, with the Bazel importer's messages). */
export function jdtlsLogsDir(root: string, dataDir: string): string {
  return join(dataDir, 'workspaces', hashOf(root), '.metadata')
}

/** `jdt://contents/<jar>/<package>/<Class>.class?...` as `<jar>/<package path>/<Class>.java`. */
function displayPathOfClassUri(uri: string): string {
  const [jar = 'library', pkg = '', cls = 'Unknown.class'] = (
    /^jdt:\/\/contents\/([^?]+)/.exec(uri)?.[1] ?? ''
  )
    .split('/')
    .map((part) => decodeURIComponent(part))
  return `${jar}/${pkg.replaceAll('.', '/')}/${cls.replace(/\.class$/, '.java')}`
}

/**
 * jdtls' answer in the IPC shape, with the destination texts the renderer needs for its models.
 * Null when the server failed to answer; an empty answer is returned as is.
 */
export async function answerWithJdtls(
  session: JdtlsSession,
  kind: 'definition' | 'references',
  args: {
    root: string
    selfPath: string
    text: string
    line: number
    column: number
    maxDestinationFiles: number
    signal: AbortSignal | undefined
    toFsPath: (path: string) => string
    stampOf: (path: string) => FileStamp | undefined
  }
): Promise<JavaNavResult<JavaNavReference> | null> {
  const { root, selfPath, text, line, column, signal } = args
  let found: LspLocation[]
  try {
    found = await session[kind](selfPath, text, line, column, signal)
  } catch {
    return null
  }
  const selfKey = javaPathKey(selfPath)
  const locations: JavaNavReference[] = []
  const workspaceFiles: string[] = []
  const externalIds: string[] = []
  for (const hit of found.slice(0, MAX_HITS)) {
    const { start, end } = hit.range
    const position = {
      line: start.line + 1,
      column: start.character + 1,
      endColumn: end.line === start.line ? end.character + 1 : start.character + 2
    }
    if (hit.uri.startsWith('file:')) {
      const filePath = canonicalJavaPath(fileURLToPath(hit.uri))
      const rel = relativeUnderRoot(root, filePath)
      const self = javaPathKey(filePath) === selfKey
      if (rel !== null) {
        locations.push({ filePath, relativePath: rel.replaceAll('\\', '/'), self, ...position })
        if (!self) {
          workspaceFiles.push(filePath)
        }
        continue
      }
      // A source file outside the root (another module, an attached source folder).
      locations.push({ filePath, relativePath: filePath, self: false, external: true, ...position })
      externalIds.push(filePath)
    } else if (hit.uri.startsWith('jdt:')) {
      locations.push({
        filePath: hit.uri,
        relativePath: displayPathOfClassUri(hit.uri),
        self: false,
        external: true,
        ...position
      })
      externalIds.push(hit.uri)
    }
  }
  const texts = await readDestinationTexts(
    workspaceFiles,
    args.maxDestinationFiles,
    args.toFsPath,
    args.stampOf
  )
  for (const id of [...new Set(externalIds)].slice(0, MAX_EXTERNAL_TEXTS)) {
    const external = id.startsWith('jdt:')
      ? await session.classFileContents(id).catch(() => null)
      : await readFile(id, 'utf8').catch(() => null)
    if (external !== null) {
      texts[id] = external
    }
  }
  // Monaco needs a model for every location; ones without text cannot be shown.
  return { locations: locations.filter((l) => l.self || l.filePath in texts), texts }
}
