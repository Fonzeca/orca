import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JavaNavReference, JavaNavResult } from '../../../shared/java-nav/java-nav-ipc-types'
import type { FileStamp } from '../java-root-index'
import { readDestinationTexts } from '../java-nav-destination-texts'
import { canonicalJavaPath, javaPathKey, relativeUnderRoot } from '../java-nav-path-identity'
import { findJdtlsInstall, type JdtlsInstall } from './jdtls-install'
import { JdtlsSession, type LspLocation } from './jdtls-session'

// Each session is a JVM of a few hundred MB: keep only the most recently used roots alive.
const MAX_SESSIONS = 3
const RETRY_AFTER_FAILURE_MS = 60_000
const MAX_HITS = 200
const MAX_EXTERNAL_TEXTS = 5

const sessions = new Map<string, JdtlsSession>()
const failedAt = new Map<string, number>()

function startSession(
  key: string,
  root: string,
  install: JdtlsInstall,
  dataDir: string
): JdtlsSession {
  const session: JdtlsSession = new JdtlsSession(root, install, dataDir, () => {
    failedAt.set(key, Date.now())
    if (sessions.get(key) === session) {
      sessions.delete(key)
    }
  })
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
  if (process.env.ORCA_JAVANAV_JDTLS === '0' || root.startsWith('\\\\')) {
    return null
  }
  const key = javaPathKey(root)
  let session = sessions.get(key)
  if (!session) {
    if (Date.now() - (failedAt.get(key) ?? 0) < RETRY_AFTER_FAILURE_MS) {
      return null
    }
    const install = await findJdtlsInstall()
    if (!install) {
      return null
    }
    // Another query may have started it while the install was being located.
    session = sessions.get(key) ?? startSession(key, root, install, dataDir)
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
  return session.state === 'ready' ? session : null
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
}

export function jdtlsDataDir(userDataDir: string): string {
  return join(userDataDir, 'java-nav-jdtls')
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
