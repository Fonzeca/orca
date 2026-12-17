import type * as Monaco from 'monaco-editor'
import { setJavaNavSource } from './java-nav-source'

/** Hosted review dialogs have no workspace, so they get no navigation. */
type MaybeWorkspaceFile = { worktreeId?: string; relativePath: string }

/** Tags the editor's model with its workspace file, so Java navigation knows where it is querying from. */
export function attachJavaNavigation(
  editor: Monaco.editor.IStandaloneCodeEditor,
  file: MaybeWorkspaceFile
): void {
  const { worktreeId, relativePath } = file
  if (!worktreeId) {
    return
  }
  const sync = (): void => {
    const model = editor.getModel()
    if (model) {
      setJavaNavSource(model, { worktreeId, relativePath })
    }
  }
  sync()
  editor.onDidChangeModel(sync)
}

export function attachJavaNavigationToDiff(
  diffEditor: Monaco.editor.IStandaloneDiffEditor,
  file: MaybeWorkspaceFile
): void {
  attachJavaNavigation(diffEditor.getOriginalEditor(), file)
  attachJavaNavigation(diffEditor.getModifiedEditor(), file)
}
