import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import {
  buildWorkspaceFileContext,
  canClientOsOpenWorkspaceFile
} from '@/runtime/files/workspace-file-host-routing'
import { joinPath } from '@/lib/path'

/** Which workspace file a Monaco model shows; diff models carry no path in their URI. */
export type JavaNavSource = { worktreeId: string; relativePath: string }

export type JavaNavTarget = JavaNavSource & { rootPath: string; filePath: string }

const sourcesByModel = new WeakMap<editor.ITextModel, JavaNavSource>()

export function setJavaNavSource(model: editor.ITextModel, source: JavaNavSource): void {
  sourcesByModel.set(model, source)
}

export function getJavaNavSource(model: editor.ITextModel): JavaNavSource | undefined {
  return sourcesByModel.get(model)
}

export function resolveJavaNavTarget(source: JavaNavSource): JavaNavTarget | null {
  const rootPath = resolveWorkspaceDirectory(useAppStore.getState(), source.worktreeId)
  if (!rootPath || !source.relativePath) {
    return null
  }
  try {
    // ponytail: solo workspaces locales; remoto requiere método runtime-RPC
    if (!canClientOsOpenWorkspaceFile(buildWorkspaceFileContext(source.worktreeId, rootPath))) {
      return null
    }
  } catch {
    return null
  }
  return { ...source, rootPath, filePath: joinPath(rootPath, source.relativePath) }
}
