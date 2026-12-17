import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { pushJavaNavBackEntry } from './java-nav-back-stack'
import { findJavaNavDestination } from './java-nav-destination-models'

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
      const sourceUri = source.getModel()?.uri
      if (!destination && sourceUri?.toString() !== resource.toString()) {
        return false
      }
      pushJavaNavBackEntry(source)
      if (!destination) {
        // Same file: the default opener reveals it within the editor or diff.
        return false
      }
      const [line, column] = startOf(selectionOrPosition)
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
