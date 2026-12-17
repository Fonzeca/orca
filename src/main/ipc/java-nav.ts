import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { JavaNavQuery, JavaNavResult } from '../../shared/java-nav/java-nav-ipc-types'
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
import {
  absoluteUnderRoot,
  javaPathKey,
  nestedRootsUnder,
  relativeUnderRoot
} from '../java-nav/java-nav-path-identity'

const MAX_FILES_PER_ROOT = 30_000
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

export function registerJavaNavHandlers(store: Store): void {
  const requests = createSenderScopedRequestCancellations()

  const run = async <T>(
    event: IpcMainInvokeEvent,
    query: JavaNavQuery,
    answer: (ctx: {
      root: string
      selfPath: string
      selfRelativePath: string
      rootIndex: JavaRootIndex
      signal: AbortSignal | undefined
    }) => Promise<JavaNavResult<T>>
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

  ipcMain.handle('javaNav:cancel', (event, requestToken: string) => {
    if (typeof requestToken === 'string') {
      requests.cancel(event, requestToken)
    }
  })

  ipcMain.handle('javaNav:definition', (event, query: JavaNavQuery) =>
    run(event, query, ({ root, selfPath, rootIndex }) =>
      queryJavaDefinition({
        rootIndex,
        root,
        selfPath,
        text: query.text,
        line: query.line,
        column: query.column,
        toFsPath: windowsFsPath
      })
    )
  )

  ipcMain.handle('javaNav:references', (event, query: JavaNavQuery) =>
    run(event, query, ({ root, selfPath, selfRelativePath, rootIndex, signal }) => {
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
