import { app, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type {
  JavaNavQuery,
  JavaNavReference,
  JavaNavResult,
  JavaNavStatus
} from '../../shared/java-nav/java-nav-ipc-types'
import { resolveDesktopAuthorizedPath } from './filesystem/access/local-file-access-resolution'
import { listQuickOpenFiles } from './filesystem/search/filesystem-list-files'
import { createSenderScopedRequestCancellations } from './renderer-requests/sender-scoped-request-cancellation'
import { getLocalGitOptionsForRegisteredWorktree } from './worktrees/local-worktree-runtime-options'
import { listRegisteredWorktreeRoots } from './worktrees/removal/registered-worktree-roots-cache'
import { resolveBundledRipgrepWslRouting } from '../ripgrep/bundled-ripgrep-wsl-routing'
import { runBundledRipgrepTextSearch } from '../ripgrep/bundled-ripgrep-text-search'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { JavaRootIndex, getJavaRootIndex } from '../java-nav/java-root-index'
import { queryJavaDefinition } from '../java-nav/java-definition-query'
import { queryJavaReferences, type JavaTextSearch } from '../java-nav/java-references-query'
import { findJdtlsInstall, setJavaNavSettings } from '../java-nav/jdtls/jdtls-install'
import {
  answerWithJdtls,
  disposeJdtlsSessions,
  jdtlsSessionStates,
  reimportJdtlsSessions,
  jdtlsDataDir,
  peekJdtlsSession,
  readyJdtlsSession
} from '../java-nav/jdtls/jdtls-nav'
import {
  absoluteUnderRoot,
  javaPathKey,
  nestedRootsUnder,
  relativeUnderRoot
} from '../java-nav/java-nav-path-identity'

const MAX_FILES_PER_ROOT = 30_000
// Destination texts shipped per answer: definitions back hover previews, so they stay small.
const MAX_DEFINITION_FILES = 5
const MAX_REFERENCE_FILES = 20
const MAX_TEXT_LENGTH = 2_000_000
const EMPTY = { locations: [], texts: {} }

function isValidQuery(query: JavaNavQuery): boolean {
  return (
    typeof query?.rootPath === 'string' &&
    typeof query.filePath === 'string' &&
    typeof query.text === 'string' &&
    query.text.length <= MAX_TEXT_LENGTH &&
    Number.isInteger(query.line) &&
    Number.isInteger(query.column)
  )
}

type QueryContext = {
  root: string
  selfPath: string
  selfRelativePath: string
  rootIndex: JavaRootIndex
  signal: AbortSignal | undefined
}

/** The language server's answer when it is ready and finds something; null falls back to the index. */
async function viaJdtls(
  kind: 'definition' | 'references',
  query: JavaNavQuery,
  ctx: QueryContext
): Promise<JavaNavResult<JavaNavReference> | null> {
  ctx.rootIndex.onChange = (changes) => peekJdtlsSession(ctx.root)?.filesChanged(changes)
  const session = await readyJdtlsSession(ctx.root, jdtlsDataDir(app.getPath('userData')))
  if (!session) {
    return null
  }
  const answer = await answerWithJdtls(session, kind, {
    root: ctx.root,
    selfPath: ctx.selfPath,
    text: query.text,
    line: query.line,
    column: query.column,
    maxDestinationFiles: kind === 'definition' ? MAX_DEFINITION_FILES : MAX_REFERENCE_FILES,
    signal: ctx.signal,
    toFsPath: windowsFsPath,
    stampOf: (path) => ctx.rootIndex.stampOf(path)
  })
  return answer && answer.locations.length > 0 ? answer : null
}

export function registerJavaNavHandlers(store: Store): void {
  const requests = createSenderScopedRequestCancellations()
  app.once('will-quit', disposeJdtlsSessions)

  const run = async <T>(
    event: IpcMainInvokeEvent,
    query: JavaNavQuery,
    answer: (ctx: QueryContext) => Promise<JavaNavResult<T>>
  ): Promise<JavaNavResult<T>> => {
    const controller = requests.begin(event, query?.requestToken)
    try {
      if (!isValidQuery(query)) {
        return EMPTY
      }
      const root = await resolveDesktopAuthorizedPath(query.rootPath, store)
      const rel = relativeUnderRoot(query.rootPath, query.filePath)
      if (rel === null) {
        return EMPTY
      }
      const rootIndex = getJavaRootIndex(
        javaPathKey(root),
        () =>
          new JavaRootIndex(
            root,
            () =>
              listQuickOpenFiles(
                query.rootPath,
                store,
                nestedRootsUnder(root, listRegisteredWorktreeRoots()),
                undefined,
                MAX_FILES_PER_ROOT,
                undefined,
                ['.java']
              ).then((paths) => paths.filter((path) => path.endsWith('.java'))),
            windowsFsPath
          )
      )
      await rootIndex.ensureFresh()
      if (controller?.signal.aborted) {
        return EMPTY
      }
      return await answer({
        root,
        selfPath: absoluteUnderRoot(root, rel),
        selfRelativePath: rel.replaceAll('\\', '/'),
        rootIndex,
        signal: controller?.signal
      })
    } catch {
      return EMPTY
    } finally {
      requests.finish(event, query?.requestToken, controller)
    }
  }

  // Settings → Java: a change restarts the servers, which pick it up on their next query.
  setJavaNavSettings(store.getSettings().javaNav)
  store.onSettingsChanged?.((updates, settings) => {
    if ('javaNav' in updates) {
      setJavaNavSettings(settings.javaNav)
      disposeJdtlsSessions()
    }
  })
  ipcMain.handle('javaNav:status', async (): Promise<JavaNavStatus> => ({
    install: await findJdtlsInstall(),
    sessions: jdtlsSessionStates()
  }))
  ipcMain.handle('javaNav:restart', () => {
    // Looks for the install again too (e.g. jdtls was just installed).
    setJavaNavSettings(store.getSettings().javaNav)
    disposeJdtlsSessions()
  })
  ipcMain.handle('javaNav:reimport', () => reimportJdtlsSessions())

  ipcMain.handle('javaNav:cancel', (event, requestToken: string) => {
    if (typeof requestToken === 'string') {
      requests.cancel(event, requestToken)
    }
  })

  ipcMain.handle('javaNav:definition', (event, query: JavaNavQuery) =>
    run(
      event,
      query,
      async (ctx) =>
        (await viaJdtls('definition', query, ctx)) ??
        queryJavaDefinition({
          rootIndex: ctx.rootIndex,
          root: ctx.root,
          selfPath: ctx.selfPath,
          text: query.text,
          line: query.line,
          column: query.column,
          toFsPath: windowsFsPath
        })
    )
  )

  ipcMain.handle('javaNav:references', (event, query: JavaNavQuery) =>
    run(event, query, async (ctx) => {
      const semantic = await viaJdtls('references', query, ctx)
      if (semantic) {
        return semantic
      }
      const { root, selfPath, selfRelativePath, rootIndex, signal } = ctx
      const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
        root,
        getLocalGitOptionsForRegisteredWorktree(store, query.rootPath, root).wslDistro
      )
      const search: JavaTextSearch = (options) =>
        runBundledRipgrepTextSearch({
          options,
          rootPath: root,
          resultRootPath: root,
          wslDistro,
          wslDistroForOutput,
          signal,
          onSpawn: () => () => undefined
        })
      return queryJavaReferences({
        search,
        root,
        selfPath,
        selfRelativePath,
        text: query.text,
        line: query.line,
        column: query.column,
        toFsPath: windowsFsPath,
        stampOf: (path) => rootIndex.stampOf(path)
      })
    })
  )
}
