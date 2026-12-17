import type { CancellationToken, editor, Position } from 'monaco-editor'
import type { JavaNavResult } from '../../../../../shared/java-nav/java-nav-ipc-types'
import { getJavaNavSource, resolveJavaNavTarget, type JavaNavTarget } from './java-nav-source'

type Kind = 'definition' | 'references'
type Answer = { target: JavaNavTarget; result: JavaNavResult<unknown> }
type Shared = {
  key: string
  requestToken: string
  promise: Promise<Answer | null>
  waiters: number
  settledAt: number
}

// Ctrl+hover re-asks for the same word repeatedly; one entry per kind is enough.
const SHARED_TTL_MS = 3000
const latest: Partial<Record<Kind, Shared>> = {}
let nextRequest = 0

function wordKey(model: editor.ITextModel, position: Position): string {
  const word = model.getWordAtPosition(position)
  const where = word
    ? `${position.lineNumber}:${word.startColumn}-${word.endColumn}`
    : `${position.lineNumber}:${position.column}`
  return `${model.uri.toString()}@${model.getVersionId()}@${where}`
}

/** One main-process query for the cursor; null when unsupported (remote, no context), failed or cancelled. */
export async function queryJavaNav<T>(
  kind: Kind,
  model: editor.ITextModel,
  position: Position,
  token: CancellationToken
): Promise<{ target: JavaNavTarget; result: JavaNavResult<T> } | null> {
  const api = window.api.javaNav
  const source = getJavaNavSource(model)
  const target = source ? resolveJavaNavTarget(source) : null
  if (!api || !target || token.isCancellationRequested) {
    return null
  }
  const key = `${kind}|${wordKey(model, position)}`
  let entry = latest[kind]
  if (
    !entry ||
    entry.key !== key ||
    (entry.settledAt && Date.now() - entry.settledAt > SHARED_TTL_MS)
  ) {
    const requestToken = `java-nav:${++nextRequest}`
    const created: Shared = {
      key,
      requestToken,
      waiters: 0,
      settledAt: 0,
      promise: Promise.resolve()
        .then(() =>
          api[kind]({
            rootPath: target.rootPath,
            filePath: target.relativePath,
            text: model.getValue(),
            line: position.lineNumber,
            column: position.column,
            requestToken
          })
        )
        .then((result): Answer | null => {
          created.settledAt = Date.now()
          // Empty answers may come from a partial index or a cancelled request: never reuse them.
          if (result.locations.length === 0 && latest[kind] === created) {
            latest[kind] = undefined
          }
          return { target, result }
        })
        .catch(() => {
          if (latest[kind] === created) {
            latest[kind] = undefined
          }
          return null
        })
    }
    latest[kind] = created
    entry = created
  }
  const shared = entry
  shared.waiters++
  const cancellation = token.onCancellationRequested(() => {
    if (--shared.waiters === 0 && !shared.settledAt) {
      if (latest[kind] === shared) {
        latest[kind] = undefined
      }
      api.cancel(shared.requestToken).catch(() => undefined)
    }
  })
  try {
    const answer = await shared.promise
    return token.isCancellationRequested || !answer
      ? null
      : { target: answer.target, result: answer.result as JavaNavResult<T> }
  } finally {
    cancellation.dispose()
  }
}
