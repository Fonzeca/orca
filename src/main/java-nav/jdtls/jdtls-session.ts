import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mergeSettings, parseJavaNavSettingsJson } from '../../../shared/java-nav/java-nav-settings'
import { javaNavSettings, type JdtlsInstall } from './jdtls-install'
import { LspConnection } from './lsp-connection'

export type LspRange = {
  start: { line: number; character: number }
  end: { line: number; character: number }
}
export type LspLocation = { uri: string; range: LspRange }
type LspLocationLink = { targetUri: string; targetSelectionRange: LspRange }
export type WatchedFileChange = { path: string; kind: 'created' | 'changed' | 'deleted' }

const QUERY_TIMEOUT_MS = 10_000
const SHUTDOWN_GRACE_MS = 2000

const DEFAULT_SETTINGS = {
  java: {
    import: {
      maven: { enabled: true },
      gradle: { enabled: true },
      exclusions: [
        '**/node_modules/**',
        '**/.metadata/**',
        '**/archetype-resources/**',
        '**/META-INF/maven/**',
        // Editor tooling and Bazel's output symlinks are not the user's projects.
        '**/.vscode/**',
        '**/bazel-*/**'
      ],
      // Eclipse's .project/.classpath/.settings go to jdtls' own data folder, not the user's repo.
      generatesMetadataFilesAtProjectRoot: false
    },
    configuration: { updateBuildConfiguration: 'automatic' },
    maven: { downloadSources: true },
    // Navigation needs the Java model, not class files: no build output written into the project.
    autobuild: { enabled: false },
    references: { includeDecompiledSources: true }
  }
}

/** The defaults under Settings → Java's server settings JSON. */
function serverSettings(): Record<string, unknown> {
  const parsed = parseJavaNavSettingsJson(javaNavSettings().settingsJson)
  if ('error' in parsed) {
    console.warn(`[java-nav] ignoring the Java server settings JSON: ${parsed.error}`)
    return DEFAULT_SETTINGS
  }
  return mergeSettings(DEFAULT_SETTINGS, parsed.value)
}

const hashOf = (text: string): string =>
  createHash('sha256').update(text).digest('hex').slice(0, 16)

function normalizeLocations(result: unknown): LspLocation[] {
  const list = Array.isArray(result) ? result : result ? [result] : []
  return list.flatMap((item: LspLocation | LspLocationLink) =>
    'targetUri' in item
      ? [{ uri: item.targetUri, range: item.targetSelectionRange }]
      : 'uri' in item
        ? [item]
        : []
  )
}

/** One Eclipse JDT Language Server for one workspace root. */
export class JdtlsSession {
  state: 'starting' | 'ready' | 'failed' | 'stopped' = 'starting'
  private readonly child: ChildProcessWithoutNullStreams
  private readonly conn: LspConnection
  private readonly opened = new Map<string, { version: number; text: string }>()
  private readonly startedAt = Date.now()
  private readonly settings = serverSettings()
  /** jdtls' last words, for the log when it stops. */
  private stderrTail = ''

  constructor(
    readonly root: string,
    private readonly install: JdtlsInstall,
    /** Writable folder for jdtls' OSGi configuration and per-root workspace data. */
    dataDir: string,
    private readonly onExit: () => void
  ) {
    // jdtls writes into its configuration area, which may live in a read-only install.
    const config = join(dataDir, `config-${hashOf(install.configDir)}`)
    if (!existsSync(config)) {
      mkdirSync(dataDir, { recursive: true })
      cpSync(install.configDir, config, { recursive: true })
    }
    const workspace = join(dataDir, 'workspaces', hashOf(root))
    mkdirSync(workspace, { recursive: true })
    const args = [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dosgi.checkConfiguration=true',
      // Read at startup (the setting alone is not enough): keeps .project/.classpath/.settings out of the repo.
      '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
      `-Xmx${install.maxMemory}`,
      '-XX:+UseParallelGC',
      '--add-modules=ALL-SYSTEM',
      '--add-opens',
      'java.base/java.util=ALL-UNNAMED',
      '--add-opens',
      'java.base/java.lang=ALL-UNNAMED',
      ...(install.lombokJar ? [`-javaagent:${install.lombokJar}`] : []),
      '-jar',
      install.launcherJar,
      '-configuration',
      config,
      '-data',
      workspace
    ]
    this.child = spawn(install.java, args, { cwd: root, windowsHide: true })
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000)
    })
    // jdtls' own log, with Maven import errors: <workspace>/.metadata/.log
    console.log(`[java-nav] starting jdtls for ${root} (data ${workspace})`)
    this.conn = new LspConnection(this.child.stdout, this.child.stdin)
    this.conn.onRequest = (method, params) => this.answerServer(method, params)
    this.conn.onNotification = (method, params) => {
      const type = (params as { type?: string } | null)?.type
      if (method === 'language/status' && (type === 'ServiceReady' || type === 'Started')) {
        if (this.state === 'starting') {
          this.state = 'ready'
          const seconds = Math.round((Date.now() - this.startedAt) / 1000)
          console.log(`[java-nav] jdtls ready for ${root} after ${seconds} s`)
        }
      } else if (method === 'language/status' && type === 'Error') {
        this.fail(`error status: ${(params as { message?: string }).message ?? ''}`)
      }
    }
    this.child.on('exit', (code) => this.fail(`exited with code ${code}`))
    this.child.on('error', (error) => this.fail(error.message))
    this.child.stdin.on('error', (error) => this.fail(error.message))
    void this.initialize().catch((error: unknown) => this.fail(`initialize: ${String(error)}`))
  }

  private async initialize(): Promise<void> {
    const rootUri = pathToFileURL(this.root).href
    await this.conn.request('initialize', {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: 'root' }],
      capabilities: {
        workspace: {
          configuration: true,
          workspaceFolders: true,
          didChangeWatchedFiles: { dynamicRegistration: true }
        },
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: false },
          definition: { linkSupport: false },
          references: {}
        }
      },
      initializationOptions: {
        bundles: this.install.bundles,
        workspaceFolders: [rootUri],
        settings: this.settings,
        extendedClientCapabilities: { classFileContentsSupport: true }
      }
    })
    this.conn.notify('initialized', {})
    this.conn.notify('workspace/didChangeConfiguration', { settings: this.settings })
  }

  private answerServer(method: string, params: unknown): unknown {
    if (method === 'workspace/configuration') {
      const items = (params as { items?: { section?: string }[] } | null)?.items ?? []
      return items.map((item) =>
        item.section
          ? (item.section
              .split('.')
              .reduce<unknown>(
                (node, key) => (node as Record<string, unknown> | undefined)?.[key],
                this.settings
              ) ?? null)
          : this.settings
      )
    }
    if (method === 'workspace/applyEdit') {
      return { applied: false }
    }
    return null
  }

  private fail(reason: string): void {
    if (this.state === 'failed' || this.state === 'stopped') {
      return
    }
    console.warn(
      `[java-nav] jdtls stopped for ${this.root} (${reason}); using the built-in index, retrying in a minute${this.stderrTail ? `\n${this.stderrTail}` : ''}`
    )
    this.state = 'failed'
    this.conn.close(new Error('jdtls exited'))
    this.child.kill()
    this.onExit()
  }

  /** Makes jdtls see the editor buffer, which may be unsaved. */
  private sync(filePath: string, text: string): string {
    const uri = pathToFileURL(filePath).href
    const known = this.opened.get(uri)
    if (!known) {
      this.opened.set(uri, { version: 1, text })
      this.conn.notify('textDocument/didOpen', {
        textDocument: { uri, languageId: 'java', version: 1, text }
      })
    } else if (known.text !== text) {
      const version = known.version + 1
      this.opened.set(uri, { version, text })
      this.conn.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ text }]
      })
    }
    return uri
  }

  private async query(
    method: string,
    filePath: string,
    text: string,
    line: number,
    column: number,
    extra: object,
    signal?: AbortSignal
  ): Promise<LspLocation[]> {
    const uri = this.sync(filePath, text)
    const timeout = AbortSignal.timeout(QUERY_TIMEOUT_MS)
    const result = await this.conn.request(
      method,
      { textDocument: { uri }, position: { line: line - 1, character: column - 1 }, ...extra },
      signal ? AbortSignal.any([signal, timeout]) : timeout
    )
    return normalizeLocations(result)
  }

  /** `line`/`column` are 1-based, as in Monaco. */
  definition(filePath: string, text: string, line: number, column: number, signal?: AbortSignal) {
    return this.query('textDocument/definition', filePath, text, line, column, {}, signal)
  }

  references(filePath: string, text: string, line: number, column: number, signal?: AbortSignal) {
    return this.query(
      'textDocument/references',
      filePath,
      text,
      line,
      column,
      { context: { includeDeclaration: true } },
      signal
    )
  }

  /** Source (attached or decompiled) of a library class behind a jdt:// location. */
  async classFileContents(uri: string): Promise<string | null> {
    const text = await this.conn.request<string | null>(
      'java/classFileContents',
      { uri },
      AbortSignal.timeout(QUERY_TIMEOUT_MS)
    )
    return typeof text === 'string' ? text : null
  }

  /** Disk changes jdtls would otherwise miss (git checkout, other editors, generators). */
  filesChanged(changes: WatchedFileChange[]): void {
    if (this.state !== 'ready' || changes.length === 0) {
      return
    }
    const type = { created: 1, changed: 2, deleted: 3 } as const
    const events = changes.map((change) => {
      const uri = pathToFileURL(change.path).href
      // An open buffer would keep shadowing the new disk content.
      if (this.opened.delete(uri)) {
        this.conn.notify('textDocument/didClose', { textDocument: { uri } })
      }
      return { uri, type: type[change.kind] }
    })
    this.conn.notify('workspace/didChangeWatchedFiles', { changes: events })
  }

  /**
   * Re-reads the build: a Bazel sync when a Bazel plugin is loaded (after editing .bazelproject),
   * otherwise a re-import of the Maven/Gradle projects.
   */
  reimport(): void {
    if (this.state !== 'ready') {
      return
    }
    const bazel = this.install.bundles.some((jar) => /bazel/i.test(jar))
    const command = bazel ? 'java.bazel.syncProjects' : 'java.project.import'
    console.log(`[java-nav] ${command} for ${this.root}`)
    void this.conn
      .request('workspace/executeCommand', { command, arguments: [] })
      .then(() => console.log(`[java-nav] ${command} finished for ${this.root}`))
      .catch((error: unknown) => console.warn(`[java-nav] ${command} failed: ${String(error)}`))
  }

  dispose(): void {
    if (this.state === 'stopped') {
      return
    }
    const wasRunning = this.state !== 'failed'
    this.state = 'stopped'
    setTimeout(() => this.child.kill(), SHUTDOWN_GRACE_MS).unref()
    if (!wasRunning) {
      this.child.kill()
      return
    }
    void this.conn
      .request('shutdown', null, AbortSignal.timeout(SHUTDOWN_GRACE_MS))
      .then(() => this.conn.notify('exit', null))
      .catch(() => undefined)
      .finally(() => this.conn.close(new Error('jdtls stopped')))
  }
}
