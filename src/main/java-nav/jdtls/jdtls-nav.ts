import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { JavaNavReference, JavaNavResult } from '../../../shared/java-nav/java-nav-ipc-types'
import type { FileStamp } from '../java-root-index'
import { readDestinationTexts } from '../java-nav-destination-texts'
import { canonicalJavaPath, javaPathKey, relativeUnderRoot } from '../java-nav-path-identity'
import { findJdtlsInstall, javaNavSettings, type JdtlsInstall } from './jdtls-install'
import { withOsgiEventApi } from './jdtls-osgi-event'
import { JdtlsSession, type LspLocation } from './jdtls-session'

// Each session is a JVM of a few hundred MB: keep only the most recently used roots alive.
const MAX_SESSIONS = 3
const RETRY_AFTER_FAILURE_MS = 60_000
const MAX_HITS = 200
const MAX_EXTERNAL_TEXTS = 5

const sessions = new Map<string, JdtlsSession>()
const failedAt = new Map<string, number>()
const warnedNoProjectView = new Set<string>()

/** Settings → Java's default project view, so each new worktree gets one without copying it by hand. */
function writeDefaultBazelProject(root: string): boolean {
  const text = javaNavSettings().defaultBazelProject
  if (!text?.trim()) {
    return false
  }
  try {
    mkdirSync(join(root, '.eclipse'), { recursive: true })
    // wx: never overwrite one the user wrote meanwhile.
    writeFileSync(join(root, '.eclipse', '.bazelproject'), `${text.trimEnd()}\n`, { flag: 'wx' })
    console.log(
      `[java-nav] wrote the default .eclipse/.bazelproject from Settings → Java into ${root}`
    )
    return true
  } catch (error) {
    console.warn(`[java-nav] could not write ${root}/.eclipse/.bazelproject: ${String(error)}`)
    return false
  }
}

const BAZEL_WORKSPACE_FILES = ['MODULE.bazel', 'WORKSPACE', 'WORKSPACE.bazel', 'REPO.bazel']

/**
 * Without .eclipse/.bazelproject the Bazel plugin writes one that imports the whole repository,
 * which in a large monorepo takes hours: wait for the user's project view instead.
 */
function missingBazelProjectView(root: string, install: JdtlsInstall): boolean {
  return (
    install.bundles.some((jar) => /bazel/i.test(basename(jar))) &&
    BAZEL_WORKSPACE_FILES.some((name) => existsSync(join(root, name))) &&
    !existsSync(join(root, '.eclipse', '.bazelproject'))
  )
}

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
    if (missingBazelProjectView(root, found) && !writeDefaultBazelProject(root)) {
      if (!warnedNoProjectView.has(key)) {
        warnedNoProjectView.add(key)
        console.warn(
          `[java-nav] ${root} is a Bazel workspace without .eclipse/.bazelproject: create it listing the directories to import, or set a default in Settings → Java; using the built-in index`
        )
      }
      return null
    }
    const install = await withOsgiEventApi(found, dataDir)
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
  // A restart (new settings, or asked for) should not wait out a past failure.
  failedAt.clear()
  warnedNoProjectView.clear()
}

/** Settings → Java's view of the running servers. */
export function jdtlsSessionStates(): { root: string; state: JdtlsSession['state'] }[] {
  return [...sessions.values()].map((session) => ({ root: session.root, state: session.state }))
}

export function reimportJdtlsSessions(): void {
  for (const session of sessions.values()) {
    session.reimport()
  }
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
