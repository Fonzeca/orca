import type { JavaToken } from './java-tokenizer'

export type JavaImportCursor = { segments: string[]; index: number; isStatic: boolean }

export type JavaCursorContext = {
  tokenIndex: number
  name: string
  viaDot: boolean
  viaColons: boolean
  isCall: boolean
  arity: number
  isCtorCall: boolean
  isAnnotation: boolean
  importInfo?: JavaImportCursor
  // Annotation whose element list contains this identifier (`@Column(name = ...)`).
  annotationElementOf?: { start: number; end: number }
}

const IDENTIFIER_CHAR = /[\p{L}\p{N}_$]/u

export function javaIdentifierAt(
  text: string,
  line: number,
  column: number
): { name: string; startColumn: number; endColumn: number } | null {
  let start = 0
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf('\n', start)
    if (nl === -1) {
      return null
    }
    start = nl + 1
  }
  const nl = text.indexOf('\n', start)
  const lineText = text.slice(start, nl === -1 ? text.length : nl)
  const at = (k: number): boolean =>
    k >= 0 && k < lineText.length && IDENTIFIER_CHAR.test(lineText[k])
  let i = column - 1
  if (i < 0 || i > lineText.length) {
    return null
  }
  if (!at(i)) {
    if (!at(i - 1)) {
      return null
    }
    i--
  }
  let s = i
  while (at(s - 1)) {
    s--
  }
  let e = i + 1
  while (at(e)) {
    e++
  }
  const name = lineText.slice(s, e)
  return /^\d/.test(name) ? null : { name, startColumn: s + 1, endColumn: e + 1 }
}

function before(a: JavaToken, line: number, column: number): boolean {
  return a.line < line || (a.line === line && a.col <= column)
}

// Identifier token under (or immediately left of) the cursor; -1 inside comments/strings.
export function tokenIndexAtPosition(tokens: JavaToken[], line: number, column: number): number {
  let lo = 0
  let hi = tokens.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (before(tokens[mid], line, column)) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  for (const k of [found, found - 1]) {
    const tok = tokens[k]
    if (tok && tok.kind === 'id' && tok.line === line && column <= tok.col + tok.text.length) {
      return k
    }
  }
  return -1
}

export function countCallArguments(tokens: JavaToken[], open: number): number {
  let depth = 0
  let commas = 0
  let any = false
  for (let i = open; i < tokens.length; i++) {
    const tok = tokens[i]
    const x = tok.text
    if (tok.kind === 'punct') {
      if (x === '(' || x === '[' || x === '{') {
        depth++
      } else if (x === ')' || x === ']' || x === '}') {
        if (--depth <= 0) {
          return depth < 0 ? -1 : any ? commas + 1 : 0
        }
      } else if (x === ',' && depth === 1) {
        commas++
        continue
      }
    } else if (x === 'new' && tok.kind === 'id') {
      i = skipConstructedType(tokens, i + 1) - 1
    }
    if (i > open) {
      any = true
    }
  }
  return -1
}

function skipConstructedType(tokens: JavaToken[], i: number): number {
  while (tokens[i]?.kind === 'id' || tokens[i]?.text === '.') {
    i++
  }
  if (tokens[i]?.text !== '<') {
    return i
  }
  let depth = 0
  for (; i < tokens.length; i++) {
    const x = tokens[i].text
    if (x === '<') {
      depth++
    } else if (x === '>' && --depth === 0) {
      return i + 1
    } else if (x === ';' || x === '(' || x === '{') {
      break
    }
  }
  return i
}

function importAround(tokens: JavaToken[], index: number): JavaImportCursor | undefined {
  let start = index
  while (
    start > 0 &&
    index - start < 40 &&
    !['import', ';', '{', '}'].includes(tokens[start - 1].text)
  ) {
    start--
  }
  if (tokens[start - 1]?.text !== 'import') {
    return undefined
  }
  let i = start
  const isStatic = tokens[i]?.text === 'static'
  if (isStatic) {
    i++
  }
  const segments: string[] = []
  let at = -1
  for (; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.kind === 'id') {
      segments.push(tok.text)
      if (i === index) {
        at = segments.length - 1
      }
    } else if (tok.text !== '.') {
      break
    }
  }
  return at < 0 ? undefined : { segments, index: at, isStatic }
}

function annotationOwner(
  tokens: JavaToken[],
  index: number
): { start: number; end: number } | undefined {
  if (tokens[index - 1]?.text !== '(' && tokens[index - 1]?.text !== ',') {
    return undefined
  }
  let depth = 0
  for (let k = index - 1; k >= 0 && index - k < 120; k--) {
    const x = tokens[k].text
    if (x === ')') {
      depth++
    } else if (x === '(' && depth-- === 0) {
      let start = k - 1
      while (tokens[start - 1]?.text === '.' && tokens[start - 2]?.kind === 'id') {
        start -= 2
      }
      return tokens[k - 1]?.kind === 'id' && tokens[start - 1]?.text === '@'
        ? { start, end: k - 1 }
        : undefined
    } else if (x === ';' || x === '}') {
      return undefined
    }
  }
  return undefined
}

export function describeCursor(tokens: JavaToken[], index: number): JavaCursorContext {
  const tok = tokens[index]
  const prev = tokens[index - 1]?.text ?? ''
  const next = tokens[index + 1]?.text ?? ''
  let chainStart = index
  while (tokens[chainStart - 1]?.text === '.' && tokens[chainStart - 2]?.kind === 'id') {
    chainStart -= 2
  }
  const afterNew = tokens[chainStart - 1]?.text === 'new' && tokens[chainStart - 1].kind === 'id'
  const isCall = next === '('
  return {
    tokenIndex: index,
    name: tok.text,
    viaDot: prev === '.',
    viaColons: prev === '::',
    isCall,
    arity: isCall ? countCallArguments(tokens, index + 1) : -1,
    isCtorCall: afterNew && (next === '(' || next === '<'),
    isAnnotation: prev === '@',
    importInfo: importAround(tokens, index),
    annotationElementOf: next === '=' ? annotationOwner(tokens, index) : undefined
  }
}
