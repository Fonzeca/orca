import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import {
  DEFAULT_JAVA_NAV_MAX_MEMORY,
  isValidJavaNavMemory,
  type JavaNavSettings
} from '../../../shared/java-nav/java-nav-settings'

import { javaNavLog } from './java-nav-log'
const run = promisify(execFile)

export type JdtlsInstall = {
  /** Java 21+ executable that runs the server (the projects themselves may target any JDK). */
  java: string
  /** Folder holding plugins/ and the config_* folders. */
  serverDir: string
  launcherJar: string
  configDir: string
  lombokJar: string | null
  /** jdtls plugins to load, e.g. Bazel support from a VS Code extension. */
  bundles: string[]
  maxMemory: string
}

/** jdtls needs Java 21+ (recent builds 25), whatever JDK the project compiles with: the newest found wins. */
const MIN_JAVA = 21
const exe = process.platform === 'win32' ? 'java.exe' : 'java'

let settings: JavaNavSettings = {}
let cached: Promise<JdtlsInstall | null> | null = null
/** Why the last lookup found no usable server, for the status bar. */
let problem: string | null = null
export const jdtlsInstallProblem = (): string | null => problem

/** Settings → Java; a change makes the next lookup start over. */
export function setJavaNavSettings(next: JavaNavSettings | undefined): void {
  // Paths as typed in Settings: trimmed, ~ is the home folder.
  const path = (p: string | undefined): string | undefined =>
    p?.trim() ? p.trim().replace(/^~(?=$|[\\/])/, homedir()) : undefined
  settings = {
    ...next,
    jdtlsHome: path(next?.jdtlsHome),
    javaHome: path(next?.javaHome),
    lombokJar: path(next?.lombokJar),
    extensionPaths: next?.extensionPaths?.map(path).filter((p): p is string => Boolean(p))
  }
  cached = null
}

export const javaNavSettings = (): JavaNavSettings => settings

export const ls = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** Newest first, comparing numeric parts so 1.10 > 1.9. */
const newestFirst = (names: string[]): string[] =>
  [...names].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))

function configFolderName(): string {
  const arm = process.arch === 'arm64' ? '_arm' : ''
  if (process.platform === 'win32') {
    return 'config_win'
  }
  return process.platform === 'darwin' ? `config_mac${arm}` : `config_linux${arm}`
}

/** Where VS Code and its forks install extensions. */
const editorExtensionRoots = (): string[] =>
  ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.kiro', '.vscodium'].map((dir) =>
    join(homedir(), dir, 'extensions')
  )

/** Installed extensions, newest version of each (folders are named publisher.name-version). */
function installedEditorExtensions(): string[] {
  return editorExtensionRoots().flatMap((root) => {
    const newest = new Map<string, string>()
    for (const name of newestFirst(ls(root))) {
      const id = name.replace(/-\d[\w.+-]*$/, '').toLowerCase()
      if (!newest.has(id)) {
        newest.set(id, join(root, name))
      }
    }
    return [...newest.values()]
  })
}

function serverDirCandidates(): { serverDir: string; java?: string; lombok?: string }[] {
  const out: { serverDir: string; java?: string; lombok?: string }[] = []
  for (const dir of [settings.jdtlsHome, process.env.JDTLS_HOME]) {
    if (dir?.trim()) {
      out.push({ serverDir: dir.trim() })
    }
  }
  // Homebrew: `brew install jdtls` (also installs a current OpenJDK, keg-only).
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    out.push({ serverDir: join(prefix, 'opt', 'jdtls', 'libexec') })
  }
  // Red Hat's Java extension ships jdtls, a JRE and Lombok.
  for (const ext of installedEditorExtensions().filter((dir) =>
    basename(dir).toLowerCase().startsWith('redhat.java-')
  )) {
    const jre = newestFirst(ls(join(ext, 'jre')))[0]
    const lombok = newestFirst(ls(join(ext, 'lombok')).filter((n) => n.endsWith('.jar')))[0]
    out.push({
      serverDir: join(ext, 'server'),
      java: jre ? join(ext, 'jre', jre, 'bin', exe) : undefined,
      lombok: lombok ? join(ext, 'lombok', lombok) : undefined
    })
  }
  return out
}

async function javaMajor(java: string): Promise<number> {
  try {
    const { stdout, stderr } = await run(java, ['-version'], { timeout: 10_000 })
    const match = /version "(\d+)(?:\.(\d+))?/.exec(`${stderr}${stdout}`)
    if (!match) {
      return 0
    }
    // Java 8 and older report "1.8".
    return match[1] === '1' ? Number(match[2]) : Number(match[1])
  } catch {
    return 0
  }
}

async function macJavaHome(): Promise<string | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  try {
    const { stdout } = await run('/usr/libexec/java_home', ['-v', `${MIN_JAVA}+`], {
      timeout: 10_000
    })
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** A JDK home or the java executable itself. */
const javaIn = (home: string): string => (isDir(home) ? join(home, 'bin', exe) : home)

async function findJava(preferred: string | undefined): Promise<string | null> {
  const homes = [
    settings.javaHome?.trim(),
    process.env.JDTLS_JAVA_HOME,
    '/opt/homebrew/opt/openjdk',
    '/usr/local/opt/openjdk',
    await macJavaHome(),
    process.env.JAVA_HOME
  ]
  const chosen = settings.javaHome?.trim() ? javaIn(settings.javaHome.trim()) : null
  if (chosen && existsSync(chosen) && (await javaMajor(chosen)) >= MIN_JAVA) {
    return chosen
  }
  const candidates = new Set([
    preferred,
    ...homes.filter((home): home is string => Boolean(home)).map(javaIn),
    // Also whatever `java` is on PATH (GUI apps on macOS get a minimal PATH).
    'java'
  ])
  let best: { java: string; major: number } | null = null
  for (const java of candidates) {
    if (java && (java === 'java' || existsSync(java))) {
      const major = await javaMajor(java)
      if (major >= MIN_JAVA && major > (best?.major ?? 0)) {
        best = { java, major }
      }
    }
  }
  return best?.java ?? null
}

/** Lombok as a javaagent makes jdtls see generated getters, builders, etc. */
function findLombok(preferred: string | undefined): string | null {
  for (const jar of [settings.lombokJar?.trim(), process.env.JDTLS_LOMBOK]) {
    if (jar && existsSync(jar)) {
      return jar
    }
  }
  if (preferred) {
    return preferred
  }
  const repo = join(homedir(), '.m2', 'repository', 'org', 'projectlombok', 'lombok')
  for (const version of newestFirst(ls(repo))) {
    const jar = join(repo, version, `lombok-${version}.jar`)
    if (existsSync(jar)) {
      return jar
    }
  }
  return null
}

/** The jdtls plugins a VS Code extension declares, as VS Code's Java support loads them. */
function javaExtensionsOf(extensionDir: string): string[] {
  try {
    const manifest = JSON.parse(readFileSync(join(extensionDir, 'package.json'), 'utf8')) as {
      contributes?: { javaExtensions?: unknown }
    }
    const declared = manifest.contributes?.javaExtensions
    return Array.isArray(declared)
      ? declared
          .filter((path): path is string => typeof path === 'string')
          .map((path) => resolve(extensionDir, path))
          .filter((path) => existsSync(path))
      : []
  } catch {
    return []
  }
}

/** A configured path: a jar, a VS Code extension folder, or a folder of jars. */
function bundlesAt(path: string): string[] {
  if (!isDir(path)) {
    return existsSync(path) ? [path] : []
  }
  if (existsSync(join(path, 'package.json'))) {
    return javaExtensionsOf(path)
  }
  return ls(path)
    .filter((name) => name.endsWith('.jar'))
    .map((name) => join(path, name))
}

function findBundles(): string[] {
  const configured = (settings.extensionPaths ?? []).map((p) => p.trim()).filter(Boolean)
  for (const path of configured.filter((p) => !existsSync(p))) {
    javaNavLog('warn', `Java extension path not found: ${path}`)
  }
  const fromEditors =
    settings.vscodeExtensions === false ? [] : installedEditorExtensions().flatMap(javaExtensionsOf)
  // The same plugin from two places would load twice; the configured one wins.
  const byName = new Map<string, string>()
  for (const jar of [...configured.flatMap(bundlesAt), ...fromEditors]) {
    if (!byName.has(basename(jar))) {
      byName.set(basename(jar), jar)
    }
  }
  return [...byName.values()]
}

function maxMemory(): string {
  const value = settings.maxMemory?.trim()
  if (value && !isValidJavaNavMemory(value)) {
    javaNavLog('warn', `ignoring Java memory "${value}" (use e.g. 2G or 4096M)`)
  }
  return value && isValidJavaNavMemory(value) ? value : DEFAULT_JAVA_NAV_MAX_MEMORY
}

/** Looks once per settings change; null when no jdtls or no Java 21+ is installed. */
export function findJdtlsInstall(): Promise<JdtlsInstall | null> {
  cached ??= (async () => {
    problem = null
    if (settings.jdtlsHome?.trim() && !isDir(settings.jdtlsHome.trim())) {
      javaNavLog('warn', `jdtls folder from Settings not found: ${settings.jdtlsHome}`)
    }
    for (const candidate of serverDirCandidates()) {
      const plugins = join(candidate.serverDir, 'plugins')
      const launcher = ls(plugins).find(
        (name) => name.startsWith('org.eclipse.equinox.launcher_') && name.endsWith('.jar')
      )
      const configDir = join(candidate.serverDir, configFolderName())
      if (!launcher || !existsSync(configDir)) {
        continue
      }
      const java = await findJava(candidate.java)
      if (!java) {
        problem = `jdtls found in ${candidate.serverDir}, but no Java ${MIN_JAVA}+ to run it (set Java home in Settings → Java)`
        javaNavLog('error', `${problem}; using the built-in index`)
        return null
      }
      const install = {
        java,
        serverDir: candidate.serverDir,
        launcherJar: join(plugins, launcher),
        configDir,
        lombokJar: findLombok(candidate.lombok),
        bundles: findBundles(),
        maxMemory: maxMemory()
      }
      javaNavLog(
        'info',
        `jdtls ${install.serverDir} on ${java}${install.lombokJar ? `, Lombok ${install.lombokJar}` : ', no Lombok'}, ${install.maxMemory} heap, ${install.bundles.length} plugins${install.bundles.length ? `: ${install.bundles.map((b) => basename(b)).join(', ')}` : ''}`
      )
      return install
    }
    problem = 'jdtls not found (brew install jdtls, or set its folder in Settings → Java)'
    javaNavLog('error', `${problem}; using the built-in index`)
    return null
  })()
  return cached
}
