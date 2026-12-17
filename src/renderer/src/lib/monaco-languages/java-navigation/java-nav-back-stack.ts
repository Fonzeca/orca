import type * as Monaco from 'monaco-editor'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { JAVA_NAV_SCHEME } from './java-nav-destination-models'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { getJavaNavSource, resolveJavaNavTarget, type JavaNavSource } from './java-nav-source'

type BackEntry = {
  source: JavaNavSource
  /** URI string of the origin model: both sides of a diff share file and tab, so identity is the model. */
  modelUri: string
  /** The tab on screen when the jump started (an editor or a diff). */
  fileId: string | null
  line: number
  column: number
}

const MAX_ENTRIES = 100
const entries: BackEntry[] = []

/** Remembers where a jump started; Monaco standalone has no position history. */
export function pushJavaNavBackEntry(source: editor.ICodeEditor): void {
  const model = source.getModel()
  const position = source.getPosition()
  const origin = model ? getJavaNavSource(model) : undefined
  // Peek previews (shadow models) and non-Java editors are not jump origins.
  const isJava = model?.getLanguageId() === 'java' && model.uri.scheme !== JAVA_NAV_SCHEME
  if (!isJava || !origin || !position) {
    return
  }
  entries.push({
    source: origin,
    modelUri: model.uri.toString(),
    fileId: useAppStore.getState().activeFileId,
    line: position.lineNumber,
    column: position.column
  })
  if (entries.length > MAX_ENTRIES) {
    entries.shift()
  }
}

/** Returns to the last jump origin, in the editor that shows its model, else by re-activating its tab. */
export function goBackInJavaNav(
  current: editor.ICodeEditor,
  monaco: Pick<typeof Monaco, 'editor'>
): void {
  const entry = entries.pop()
  if (!entry) {
    return
  }
  const state = useAppStore.getState()
  const tab = entry.fileId ? state.openFiles.find((file) => file.id === entry.fileId) : undefined
  if (tab && state.activeFileId !== tab.id) {
    state.setActiveFile(tab.id, tab.worktreeId)
  }
  const holdsOrigin = (candidate: editor.ICodeEditor): boolean =>
    candidate.getModel()?.uri.toString() === entry.modelUri
  const holder = holdsOrigin(current)
    ? current
    : monaco.editor.getEditors().find((candidate) => holdsOrigin(candidate))
  if (holder) {
    const position = { lineNumber: entry.line, column: entry.column }
    holder.setPosition(position)
    holder.revealPositionInCenterIfOutsideViewport(position)
    holder.focus()
    return
  }
  if (tab && tab.mode !== 'edit') {
    // Only plain editors can reveal a line; a diff tab just comes back to the front.
    return
  }
  const target = resolveJavaNavTarget(entry.source)
  if (!target) {
    return
  }
  const fileId = tab
    ? tab.id
    : state.openFile(
        {
          filePath: target.filePath,
          relativePath: target.relativePath,
          worktreeId: target.worktreeId,
          runtimeEnvironmentId: null,
          language: detectLanguage(target.relativePath),
          mode: 'edit'
        },
        { suppressActiveRuntimeFallback: true }
      )
  const reveal = (id: string | undefined): void => {
    if (id) {
      scheduleEditorLineReveal(useAppStore.getState, target.filePath, entry.line, entry.column, id)
    }
  }
  if (typeof fileId === 'string') {
    reveal(fileId)
  } else {
    void fileId.then(reveal)
  }
}
