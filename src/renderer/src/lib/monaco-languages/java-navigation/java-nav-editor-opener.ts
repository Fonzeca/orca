import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  buildEditorOriginLocation,
  recordNavigationHistoryJump
} from '@/lib/editor/navigation/monaco-navigation-history-controller'
import { findJavaNavDestination } from './java-nav-destination-models'
import { lastDefinitionOrigin } from './java-nav-location-providers'

type MonacoModule = Pick<typeof Monaco, 'editor'>

function startOf(where: Monaco.IRange | Monaco.IPosition | undefined): [number, number] {
  if (!where) {
    return [1, 1]
  }
  return 'startLineNumber' in where
    ? [where.startLineNumber, where.startColumn]
    : [where.lineNumber, where.column]
}

/** Monaco standalone only navigates inside the current model; other files open as workspace tabs. */
export function registerJavaNavEditorOpener(monaco: MonacoModule): void {
  monaco.editor.registerEditorOpener({
    openCodeEditor: (source, resource, selectionOrPosition) => {
      const destination = findJavaNavDestination(resource)
      const sourceModel = source.getModel()
      if (destination?.external && sourceModel) {
        // A JDK/library class has no tab to open: show it in a peek at the clicked symbol instead.
        const origin = lastDefinitionOrigin(sourceModel)
        if (origin) {
          source.setPosition(origin)
        }
        source.trigger('java-nav', 'editor.action.peekDefinition', null)
        return true
      }
      const sourceUri = sourceModel?.uri
      if (!destination && sourceUri?.toString() !== resource.toString()) {
        return false
      }
      if (!destination) {
        // Same file: Orca's own opener reveals it and records the jump in its history.
        return false
      }
      const [line, column] = startOf(selectionOrPosition)
      // Orca's Go Back/Forward (Alt+Left/Right, Ctrl+- on macOS) walk this history.
      recordNavigationHistoryJump(buildEditorOriginLocation(source), {
        worktreeId: destination.worktreeId,
        filePath: destination.filePath,
        relativePath: destination.relativePath,
        runtimeEnvironmentId: null,
        line,
        column,
        mode: 'edit'
      })
      const fileId = useAppStore.getState().openFile(
        {
          filePath: destination.filePath,
          relativePath: destination.relativePath,
          worktreeId: destination.worktreeId,
          runtimeEnvironmentId: null,
          language: detectLanguage(destination.relativePath),
          mode: 'edit'
        },
        { suppressActiveRuntimeFallback: true }
      )
      const reveal = (id: string | undefined): void => {
        if (id) {
          scheduleEditorLineReveal(useAppStore.getState, destination.filePath, line, column, id)
        }
      }
      if (typeof fileId === 'string') {
        reveal(fileId)
      } else {
        void fileId.then(reveal)
      }
      return true
    }
  })
}
