import type { JavaToken } from './java-tokenizer'

const MAX_TYPE_ARGUMENT_TOKENS = 64
const NOT_IN_TYPE_ARGUMENTS = new Set([
  ';',
  '{',
  '}',
  '(',
  ')',
  '=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '!',
  '~',
  '|',
  '^',
  ':'
])

// Bounded so `a<b&&a<b&&...` cannot make every `<` rescan the rest of the file.
export function skipTypeArguments(
  tokens: JavaToken[],
  start: number
): { end: number; closed: boolean } {
  let depth = 0
  const limit = Math.min(tokens.length, start + MAX_TYPE_ARGUMENT_TOKENS)
  for (let i = start; i < limit; i++) {
    const tok = tokens[i]
    if (tok.kind === 'lit' || (tok.kind === 'punct' && NOT_IN_TYPE_ARGUMENTS.has(tok.text))) {
      return { end: i, closed: false }
    }
    if (tok.text === '<') {
      depth++
    } else if (tok.text === '>' && --depth === 0) {
      return { end: i + 1, closed: true }
    }
  }
  return { end: limit, closed: false }
}
