import type * as Monaco from 'monaco-editor'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import { translate } from '@/i18n/i18n'
import { goBackInJavaNav } from './java-nav-back-stack'
import { setJavaNavSource } from './java-nav-source'

type MonacoKeys = Pick<typeof Monaco, 'KeyMod' | 'KeyCode' | 'editor'>

/** Hosted review dialogs have no workspace, so they get no navigation. */
type MaybeWorkspaceFile = { worktreeId?: string; relativePath: string }

/** Tags the editor's model with its workspace file and offers "go back" while it shows Java (Ctrl+- on macOS, where Option+Left is word-left). */
export function attachJavaNavigation(
  monaco: MonacoKeys,
  editor: Monaco.editor.IStandaloneCodeEditor,
  file: MaybeWorkspaceFile
): void {
  const { worktreeId, relativePath } = file
  if (!worktreeId) {
    return
  }
  let backAction: Monaco.IDisposable | null = null
  const sync = (): void => {
    const model = editor.getModel()
    if (model) {
      setJavaNavSource(model, { worktreeId, relativePath })
    }
    const isJava = model?.getLanguageId() === 'java'
    if (isJava && !backAction) {
      const { KeyMod, KeyCode } = monaco
      backAction = editor.addAction({
        id: 'orca.javaNav.goBack',
        label: translate('auto.lib.monacoLanguages.javaNavigation.goBack', 'Go Back'),
        keybindings: [
          isMacUserAgent() ? KeyMod.WinCtrl | KeyCode.Minus : KeyMod.Alt | KeyCode.LeftArrow
        ],
        precondition: "editorLangId == 'java'",
        run: (focused) => goBackInJavaNav(focused, monaco)
      })
    } else if (!isJava && backAction) {
      backAction.dispose()
      backAction = null
    }
  }
  sync()
  editor.onDidChangeModel(sync)
  editor.onDidChangeModelLanguage(sync)
  editor.onDidDispose(() => {
    backAction?.dispose()
    backAction = null
  })
}

export function attachJavaNavigationToDiff(
  monaco: MonacoKeys,
  diffEditor: Monaco.editor.IStandaloneDiffEditor,
  file: MaybeWorkspaceFile
): void {
  attachJavaNavigation(monaco, diffEditor.getOriginalEditor(), file)
  attachJavaNavigation(monaco, diffEditor.getModifiedEditor(), file)
}
