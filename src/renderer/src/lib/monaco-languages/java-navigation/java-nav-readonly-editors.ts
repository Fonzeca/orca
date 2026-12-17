import type * as Monaco from 'monaco-editor'
import { JAVA_NAV_SCHEME } from './java-nav-destination-models'

/** Peek previews of destination files are shadow models: edits there would silently vanish. */
export function registerJavaNavReadOnlyEditors(monaco: Pick<typeof Monaco, 'editor'>): void {
  monaco.editor.onDidCreateEditor((editor) => {
    let forced = false
    const sync = (): void => {
      const isShadow = editor.getModel()?.uri.scheme === JAVA_NAV_SCHEME
      if (isShadow !== forced) {
        forced = isShadow
        editor.updateOptions({ readOnly: isShadow })
      }
    }
    sync()
    editor.onDidChangeModel(sync)
  })
}
