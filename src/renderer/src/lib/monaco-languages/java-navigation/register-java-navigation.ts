import type * as Monaco from 'monaco-editor'
import { registerJavaDocumentSymbolProvider } from './java-nav-document-symbols'
import { registerJavaNavEditorOpener } from './java-nav-editor-opener'
import { registerJavaNavReadOnlyEditors } from './java-nav-readonly-editors'
import { registerJavaLocationProviders } from './java-nav-location-providers'

export function registerJavaNavigation(
  monaco: Pick<typeof Monaco, 'languages' | 'editor' | 'Uri'>
): void {
  registerJavaLocationProviders(monaco)
  registerJavaDocumentSymbolProvider(monaco)
  registerJavaNavEditorOpener(monaco)
  registerJavaNavReadOnlyEditors(monaco)
}
