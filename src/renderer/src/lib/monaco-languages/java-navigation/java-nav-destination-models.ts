import type * as Monaco from 'monaco-editor'
import { joinPath } from '@/lib/path'
import { setJavaNavSource, type JavaNavTarget } from './java-nav-source'

type MonacoModule = Pick<typeof Monaco, 'editor' | 'Uri'>

export const JAVA_NAV_SCHEME = 'orca-java-nav'
const MAX_DESTINATION_MODELS = 100
// Models handed to Monaco moments ago may still be about to open or peek.
const RECENT_MODEL_MS = 10_000

export type JavaNavDestination = {
  worktreeId: string
  relativePath: string
  filePath: string
  usedAt: number
  /** JDK or library source: no workspace file to open. */
  external: boolean
}

const destinationsByUri = new Map<string, JavaNavDestination>()

export function findJavaNavDestination(uri: Monaco.Uri): JavaNavDestination | undefined {
  return uri.scheme === JAVA_NAV_SCHEME ? destinationsByUri.get(uri.toString()) : undefined
}

function trimDestinationModels(monaco: MonacoModule): void {
  // Map iteration order is recency order: entries are re-inserted on every use.
  for (const key of destinationsByUri.keys()) {
    if (destinationsByUri.size <= MAX_DESTINATION_MODELS) {
      return
    }
    const model = monaco.editor.getModel(monaco.Uri.parse(key))
    const recent = Date.now() - (destinationsByUri.get(key)?.usedAt ?? 0) < RECENT_MODEL_MS
    if (recent || model?.isAttachedToEditor()) {
      continue
    }
    model?.dispose()
    destinationsByUri.delete(key)
  }
}

/** Read-only stand-in for another workspace file: Monaco needs a model for every URI a provider returns. */
export function ensureJavaNavDestinationModel(
  monaco: MonacoModule,
  origin: JavaNavTarget,
  relativePath: string,
  text: string,
  external = false
): Monaco.Uri {
  // External hits carry a display path (jar/package/Class.java), not a workspace path.
  const filePath = external ? relativePath : joinPath(origin.rootPath, relativePath)
  const uri = monaco.Uri.from({
    scheme: JAVA_NAV_SCHEME,
    authority: external ? 'external' : '',
    path: `/${filePath.replaceAll('\\', '/').replace(/^\/+/, '')}`
  })
  const key = uri.toString()
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(text, 'java', uri)
  if (model.getValue() !== text) {
    model.setValue(text)
  }
  const destination = {
    worktreeId: origin.worktreeId,
    relativePath,
    filePath,
    usedAt: Date.now(),
    external
  }
  setJavaNavSource(model, { worktreeId: origin.worktreeId, relativePath })
  destinationsByUri.delete(key)
  destinationsByUri.set(key, destination)
  trimDestinationModels(monaco)
  return uri
}
