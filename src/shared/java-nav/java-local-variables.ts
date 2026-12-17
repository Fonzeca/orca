import { skipTypeArguments } from './java-type-arguments'
import type { JavaToken } from './java-tokenizer'

export type JavaLocalVariable = {
  name: string
  tokenIndex: number
  typeName?: string
  qualifiedTypeName?: string
  // Last token index where the name is still in scope (loop headers, resources, lambdas).
  endIndex?: number
  // Token index right after `=` when declared with `var`, so the type can be inferred from it.
  varInitIndex?: number
}

const NOT_A_TYPE = new Set([
  'return',
  'new',
  'throw',
  'else',
  'case',
  'assert',
  'yield',
  'import',
  'package',
  'extends',
  'implements',
  'instanceof',
  'goto',
  'do',
  'break',
  'continue',
  'this',
  'super',
  'true',
  'false',
  'null',
  'if',
  'while',
  'for',
  'switch',
  'try',
  'catch',
  'finally',
  'synchronized',
  'class',
  'interface',
  'enum',
  'static',
  'public',
  'private',
  'protected',
  'throws',
  'default',
  'abstract',
  'native',
  'transient',
  'volatile',
  'strictfp',
  'void'
])

function isName(tokens: JavaToken[], i: number): boolean {
  return tokens[i]?.kind === 'id' && !NOT_A_TYPE.has(tokens[i].text)
}

function text(tokens: JavaToken[], i: number): string {
  return tokens[i]?.text ?? ''
}

const OPENERS = new Set(['(', '[', '{'])
const CLOSERS = new Set([')', ']', '}'])
const DECLARATOR_END = new Set(['=', ';', ',', ':', ')', '[', '&', '|', '?', '->', 'when'])
const SCOPED_HEADERS = new Set(['for', 'try', 'catch'])

function matchForward(tokens: JavaToken[], open: number): number {
  let depth = 0
  for (let k = open; k < tokens.length; k++) {
    const tok = tokens[k]
    if (tok.kind !== 'punct') {
      continue
    }
    if (OPENERS.has(tok.text)) {
      depth++
    } else if (CLOSERS.has(tok.text) && --depth === 0) {
      return k
    }
  }
  return tokens.length
}

// End of the statement or expression that starts at `k`; stops at an unmatched closer or `;`/`,`.
function scopeEnd(tokens: JavaToken[], k: number, stopAtComma: boolean): number {
  if (text(tokens, k) === '{') {
    return matchForward(tokens, k)
  }
  let depth = 0
  for (; k < tokens.length; k++) {
    const x = tokens[k].text
    if (tokens[k].kind !== 'punct') {
      continue
    }
    if (OPENERS.has(x)) {
      depth++
    } else if (CLOSERS.has(x)) {
      if (depth === 0) {
        return k
      }
      depth--
    } else if (depth === 0 && (x === ';' || (stopAtComma && x === ','))) {
      return k
    }
  }
  return tokens.length
}

type Declared = { nameIndex: number; typeName: string; qualified: string }

// Recognises `Type name` followed by a declarator terminator; false positives only cost an extra candidate.
function declarationAt(tokens: JavaToken[], i: number): Declared | null {
  if (!isName(tokens, i) || text(tokens, i - 1) === '.') {
    return null
  }
  let typeName = tokens[i].text
  let qualified = typeName
  let j = i + 1
  const dotted = (): void => {
    while (text(tokens, j) === '.' && isName(tokens, j + 1)) {
      typeName = tokens[j + 1].text
      qualified += `.${typeName}`
      j += 2
    }
  }
  dotted()
  if (text(tokens, j) === '<') {
    const args = skipTypeArguments(tokens, j)
    if (!args.closed) {
      return null
    }
    j = args.end
    dotted()
  }
  while (text(tokens, j) === '[' && text(tokens, j + 1) === ']') {
    j += 2
  }
  if (text(tokens, j) === '...') {
    j++
  }
  if (!isName(tokens, j) || !DECLARATOR_END.has(text(tokens, j + 1))) {
    return null
  }
  return { nameIndex: j, typeName, qualified }
}

function extraDeclarators(tokens: JavaToken[], from: number): number[] {
  const found: number[] = []
  let depth = 0
  for (let k = from; k < tokens.length; k++) {
    const x = tokens[k].text
    if (x === '(' || x === '{' || x === '[') {
      depth++
    } else if (x === ')' || x === '}' || x === ']') {
      if (--depth < 0) {
        break
      }
    } else if (x === ';' && depth === 0) {
      break
    } else if (
      x === ',' &&
      depth === 0 &&
      isName(tokens, k + 1) &&
      ['=', ',', ';', ':'].includes(text(tokens, k + 2))
    ) {
      found.push(k + 1)
    }
  }
  return found
}

// Declarations from `from` up to `cursor` whose enclosing block and own scope are still open at the cursor.
export function findVisibleLocals(
  tokens: JavaToken[],
  from: number,
  cursor: number,
  options: { ignoreTopLevel?: boolean } = {}
): JavaLocalVariable[] {
  const stack = [0]
  let nextBlock = 1
  let header: { close: number; end: number } | null = null
  const all: (JavaLocalVariable & { block: number })[] = []
  const add = (
    nameIndex: number,
    typeName: string | undefined,
    qualified?: string,
    endIndex?: number
  ): void => {
    const local: JavaLocalVariable & { block: number } = {
      name: tokens[nameIndex].text,
      tokenIndex: nameIndex,
      typeName,
      block: stack.at(-1)!
    }
    if (qualified && qualified !== typeName) {
      local.qualifiedTypeName = qualified
    }
    if (typeName === 'var' && text(tokens, nameIndex + 1) === '=') {
      local.varInitIndex = nameIndex + 2
    }
    local.endIndex = endIndex ?? (header && nameIndex < header.close ? header.end : undefined)
    all.push(local)
  }
  const last = Math.min(cursor, tokens.length - 1)
  for (let i = Math.max(from, 0); i <= last; i++) {
    const tok = tokens[i]
    if (tok.kind === 'punct') {
      if (tok.text === '{') {
        stack.push(nextBlock++)
      } else if (tok.text === '}' && stack.length > 1) {
        stack.pop()
      } else if (tok.text === '->') {
        const end = scopeEnd(tokens, i + 1, true)
        for (const k of lambdaParameterIndexes(tokens, i)) {
          add(k, undefined, undefined, end)
        }
      }
      continue
    }
    if (SCOPED_HEADERS.has(tok.text) && text(tokens, i + 1) === '(') {
      const close = matchForward(tokens, i + 1)
      header = { close, end: scopeEnd(tokens, close + 1, false) }
    }
    const decl = declarationAt(tokens, i)
    if (decl && decl.nameIndex <= last) {
      add(decl.nameIndex, decl.typeName, decl.qualified)
      const after = text(tokens, decl.nameIndex + 1)
      if (after === '=' || after === ',' || after === ';') {
        for (const k of extraDeclarators(tokens, decl.nameIndex + 1)) {
          if (k <= last) {
            add(k, decl.typeName, decl.qualified)
          }
        }
      }
      i = decl.nameIndex
    }
  }
  const open = new Set(stack)
  return all.filter(
    (l) =>
      open.has(l.block) &&
      (l.endIndex === undefined || cursor <= l.endIndex) &&
      !(options.ignoreTopLevel && l.block === 0)
  )
}

function lambdaParameterIndexes(tokens: JavaToken[], arrow: number): number[] {
  if (isName(tokens, arrow - 1)) {
    const before = tokens[arrow - 2]
    if (
      (before?.kind === 'id' && isName(tokens, arrow - 2)) ||
      before?.text === '>' ||
      before?.text === ']'
    ) {
      return []
    }
    let first = arrow - 1
    while (text(tokens, first - 1) === ',' && isName(tokens, first - 2)) {
      first -= 2
    }
    return text(tokens, first - 1) === 'case' || text(tokens, arrow - 2) === '.' ? [] : [arrow - 1]
  }
  if (text(tokens, arrow - 1) !== ')') {
    return []
  }
  const names: number[] = []
  for (let k = arrow - 2; k >= 0; k--) {
    if (tokens[k].text === '(') {
      return names
    }
    if (
      isName(tokens, k) &&
      (text(tokens, k - 1) === '(' || text(tokens, k - 1) === ',') &&
      [',', ')'].includes(text(tokens, k + 1))
    ) {
      names.push(k)
    } else if (tokens[k].kind === 'id' && !isName(tokens, k)) {
      return []
    }
  }
  return []
}
