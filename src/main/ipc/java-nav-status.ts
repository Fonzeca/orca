import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import type { Store } from '../persistence/loading-store/store'
import type { JavaNavLogLine, JavaNavStatus } from '../../shared/java-nav/java-nav-status'
import { resolveDesktopAuthorizedPath } from './filesystem/access/local-file-access-resolution'
import { javaNavLogLines } from '../java-nav/jdtls/java-nav-log'
import {
  findJdtlsInstall,
  jdtlsInstallProblem,
  setJavaNavSettings
} from '../java-nav/jdtls/jdtls-install'
import {
  jdtlsDataDir,
  jdtlsLogsDir,
  jdtlsStatuses,
  onJdtlsStatusChange,
  reimportJdtlsSessions,
  restartJdtlsSessions,
  startJdtlsSession
} from '../java-nav/jdtls/jdtls-nav'

export const JAVA_NAV_STATUS_CHANNEL = 'javaNav:statusChanged'
// Progress can arrive many times a second; the status bar needs a few updates a second at most.
const PUSH_DELAY_MS = 250

async function javaNavStatus(store: Store): Promise<JavaNavStatus> {
  const install = await findJdtlsInstall()
  return {
    enabled: store.getSettings().javaNav?.languageServer !== false,
    install: install && {
      serverDir: install.serverDir,
      java: install.java,
      lombokJar: install.lombokJar,
      bundles: install.bundles,
      maxMemory: install.maxMemory
    },
    problem: jdtlsInstallProblem(),
    ...jdtlsStatuses()
  }
}

/** Settings → Java and the status bar: live state, logs, and start/restart/resync. */
export function registerJavaNavStatusHandlers(store: Store): void {
  const dataDir = (): string => jdtlsDataDir(app.getPath('userData'))

  let pushTimer: ReturnType<typeof setTimeout> | null = null
  const push = (): void => {
    pushTimer ??= setTimeout(() => {
      pushTimer = null
      void javaNavStatus(store).then((status) => {
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) {
            window.webContents.send(JAVA_NAV_STATUS_CHANNEL, status)
          }
        }
      })
    }, PUSH_DELAY_MS)
  }
  onJdtlsStatusChange(push)

  // A settings change restarts the running servers with it right away.
  setJavaNavSettings(store.getSettings().javaNav)
  store.onSettingsChanged?.((updates, settings) => {
    if ('javaNav' in updates) {
      setJavaNavSettings(settings.javaNav)
      restartJdtlsSessions(dataDir())
      push()
    }
  })

  ipcMain.handle('javaNav:status', () => javaNavStatus(store))
  ipcMain.handle('javaNav:restart', () => {
    // Looks for the install again too (e.g. jdtls was just installed).
    setJavaNavSettings(store.getSettings().javaNav)
    restartJdtlsSessions(dataDir())
    push()
  })
  ipcMain.handle('javaNav:reimport', () => reimportJdtlsSessions())
  ipcMain.handle('javaNav:start', async (_event, rootPath: unknown) => {
    if (typeof rootPath === 'string') {
      await startJdtlsSession(await resolveDesktopAuthorizedPath(rootPath, store), dataDir())
      push()
    }
  })
  ipcMain.handle('javaNav:logs', async (_event, rootPath: unknown): Promise<JavaNavLogLine[]> =>
    typeof rootPath === 'string'
      ? javaNavLogLines(await resolveDesktopAuthorizedPath(rootPath, store))
      : []
  )
  ipcMain.handle('javaNav:openLogs', async (_event, rootPath: unknown) => {
    if (typeof rootPath !== 'string') {
      return
    }
    // Computed here, never taken from the renderer: only jdtls' own folder opens.
    const dir = jdtlsLogsDir(await resolveDesktopAuthorizedPath(rootPath, store), dataDir())
    mkdirSync(dir, { recursive: true })
    await shell.openPath(dir)
  })
}
