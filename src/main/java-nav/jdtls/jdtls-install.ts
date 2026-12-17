import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

export type JdtlsInstall = {
  /** Java 21+ executable that runs the server (the projects themselves may target any JDK). */
  java: string
  /** Folder holding plugins/ and the config_* folders. */
  serverDir: string
  launcherJar: string
  configDir: string
  lombokJar: string | null
}

/** jdtls itself needs Java 21+, whatever JDK the project compiles with. */
const MIN_JAVA = 21
const exe = process.platform === 'win32' ? 'java.exe' : 'java'

const ls = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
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

/** VS Code-family installs of Red Hat's Java extension, which ship jdtls, a JRE and Lombok. */
function editorExtensionDirs(): string[] {
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.windsurf', '.kiro', '.vscodium'].map(
    (dir) => join(homedir(), dir, 'extensions')
  )
  return roots.flatMap((root) =>
    newestFirst(ls(root).filter((name) => name.startsWith('redhat.java-'))).map((name) =>
      join(root, name)
    )
  )
}

function serverDirCandidates(): { serverDir: string; java?: string; lombok?: string }[] {
  const out: { serverDir: string; java?: string; lombok?: string }[] = []
  if (process.env.JDTLS_HOME) {
    out.push({ serverDir: process.env.JDTLS_HOME })
  }
  // Homebrew: `brew install jdtls` (also installs a current OpenJDK, keg-only).
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    out.push({ serverDir: join(prefix, 'opt', 'jdtls', 'libexec') })
  }
  for (const ext of editorExtensionDirs()) {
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

async function findJava(preferred: string | undefined): Promise<string | null> {
  const homes = [
    process.env.JDTLS_JAVA_HOME,
    '/opt/homebrew/opt/openjdk',
    '/usr/local/opt/openjdk',
    await macJavaHome(),
    process.env.JAVA_HOME
  ]
  const candidates = [
    preferred,
    ...homes.filter((home): home is string => Boolean(home)).map((home) => join(home, 'bin', exe)),
    // Last resort: whatever `java` is on PATH (GUI apps on macOS get a minimal PATH).
    'java'
  ]
  for (const java of candidates) {
    if (java && (java === 'java' || existsSync(java)) && (await javaMajor(java)) >= MIN_JAVA) {
      return java
    }
  }
  return null
}

/** Lombok as a javaagent makes jdtls see generated getters, builders, etc. */
function findLombok(preferred: string | undefined): string | null {
  if (process.env.JDTLS_LOMBOK && existsSync(process.env.JDTLS_LOMBOK)) {
    return process.env.JDTLS_LOMBOK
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

let cached: Promise<JdtlsInstall | null> | null = null

/** Looks once per app run; null when no jdtls or no Java 21+ is installed. */
export function findJdtlsInstall(): Promise<JdtlsInstall | null> {
  cached ??= (async () => {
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
        console.warn(
          `[java-nav] jdtls found in ${candidate.serverDir}, but no Java 21+ to run it (set JDTLS_JAVA_HOME); using the built-in index`
        )
        return null
      }
      const install = {
        java,
        serverDir: candidate.serverDir,
        launcherJar: join(plugins, launcher),
        configDir,
        lombokJar: findLombok(candidate.lombok)
      }
      console.log(
        `[java-nav] jdtls ${install.serverDir} on ${java}${install.lombokJar ? `, Lombok ${install.lombokJar}` : ', no Lombok'}`
      )
      return install
    }
    console.warn(
      '[java-nav] jdtls not found (brew install jdtls, or set JDTLS_HOME); using the built-in index'
    )
    return null
  })()
  return cached
}
