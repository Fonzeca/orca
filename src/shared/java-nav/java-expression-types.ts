import type { JavaSymbol } from './java-declaration-parser'
import { countCallArguments } from './java-cursor-context'
import type { JavaLocalVariable } from './java-local-variables'
import {
  chainStartOf,
  chainText,
  enclosingRefs,
  findLocal,
  matchBack,
  memberValueTypes,
  resolveTypeChain,
  scopeOf,
  typesOfName,
  unqualifiedMembers,
  type ResolveContext
} from './java-resolve-context'
import type { JavaToken } from './java-tokenizer'
import { findMembers, rankByArity, resolveDeclaredType, supertypesOf } from './java-type-lookup'
import type { JavaMemberRef, JavaTypeRef } from './java-workspace-index'

const MAX_DEPTH = 8
const NOT_A_CALLEE = new Set([
  'if',
  'while',
  'for',
  'switch',
  'catch',
  'synchronized',
  'try',
  'return',
  'throw'
])
function returnTypes(c: ResolveContext, candidates: JavaMemberRef[]): JavaTypeRef[] | null {
  for (const m of candidates.slice(0, 4)) {
    const found = resolveDeclaredType(c.view, m.symbol, m.owner)
    if (found.length > 0) {
      return found
    }
  }
  return null
}

function localTypes(
  c: ResolveContext,
  local: JavaLocalVariable,
  depth: number
): JavaTypeRef[] | null {
  if (local.typeName && local.typeName !== 'var') {
    const found = resolveDeclaredType(c.view, local, scopeOf(c))
    return found.length > 0 ? found : null
  }
  if (local.varInitIndex === undefined) {
    return null
  }
  let end = local.varInitIndex
  let nesting = 0
  for (; end < c.tokens.length && end - local.varInitIndex < 400; end++) {
    const x = c.tokens[end].text
    if (c.tokens[end].kind === 'punct') {
      if (x === '(' || x === '[' || x === '{') {
        nesting++
      } else if (x === ')' || x === ']' || x === '}') {
        nesting--
      } else if ((x === ';' || x === ',') && nesting === 0) {
        break
      }
    }
    if (nesting < 0) {
      break
    }
  }
  return end - 1 > local.varInitIndex - 1 ? exprTypes(c, end - 1, depth + 1) : null
}

// Types an expression ending at token `j` evaluates to; null when unknown (JDK, libraries, lambdas).
export function exprTypes(c: ResolveContext, j: number, depth = 0): JavaTypeRef[] | null {
  const tok = c.tokens[j]
  if (!tok || depth > MAX_DEPTH || tok.kind === 'lit') {
    return null
  }
  if (tok.text === ')') {
    return callOrParenTypes(c, j, depth)
  }
  if (tok.text === ']') {
    const open = matchBack(c.tokens, j)
    return open > 0 ? exprTypes(c, open - 1, depth + 1) : null
  }
  if (tok.kind !== 'id') {
    return null
  }
  if (c.tokens[j - 1]?.text === '.') {
    const start = chainStartOf(c.tokens, j)
    if (start >= 0) {
      const exact = c.view.typesByQualifiedName(chainText(c.tokens, start, j))
      if (exact.length > 0) {
        return exact
      }
    }
    const owners = exprTypes(c, j - 2, depth + 1)
    return owners ? memberValueTypes(c, owners, tok.text) : null
  }
  const refs = enclosingRefs(c)
  if (tok.text === 'this') {
    return refs.length > 0 ? [refs[0]] : null
  }
  if (tok.text === 'super') {
    const sups = refs.length > 0 ? supertypesOf(c.view, refs[0]) : []
    return sups.length > 0 ? sups : null
  }
  const local = findLocal(c, tok.text)
  if (local) {
    return localTypes(c, local, depth)
  }
  for (const ref of refs) {
    const found = memberValueTypes(c, [ref], tok.text)
    if (found) {
      return found
    }
  }
  const types = typesOfName(c, tok.text)
  return types.length > 0 ? types : null
}

function callOrParenTypes(c: ResolveContext, close: number, depth: number): JavaTypeRef[] | null {
  const tokens = c.tokens
  const open = matchBack(tokens, close)
  if (open < 0) {
    return null
  }
  let nameIdx = open - 1
  if (tokens[nameIdx]?.text === '>') {
    let nesting = 0
    for (; nameIdx >= 0 && open - nameIdx < 60; nameIdx--) {
      const x = tokens[nameIdx].text
      if (x === '>') {
        nesting++
      } else if (x === '<' && --nesting === 0) {
        break
      } else if (x === ';' || x === '(' || x === ')' || x === '{' || x === '}') {
        return null
      }
    }
    nameIdx--
  }
  const nameTok = tokens[nameIdx]
  if (nameTok?.kind === 'id' && !NOT_A_CALLEE.has(nameTok.text)) {
    let start = nameIdx
    while (tokens[start - 1]?.text === '.' && tokens[start - 2]?.kind === 'id') {
      start -= 2
    }
    if (tokens[start - 1]?.text === 'new') {
      const types = resolveTypeChain(c, start, nameIdx)
      return types.length > 0 ? types : null
    }
    if (nameIdx !== open - 1) {
      return null
    }
    const arity = countCallArguments(tokens, open)
    const accept = (s: JavaSymbol): boolean => s.kind === 'method'
    let candidates: JavaMemberRef[]
    if (tokens[nameIdx - 1]?.text === '.') {
      const owners = exprTypes(c, nameIdx - 2, depth + 1)
      if (!owners) {
        return null
      }
      candidates = owners
        .flatMap((o) => findMembers(c.view, o, nameTok.text))
        .filter((m) => accept(m.symbol))
    } else {
      candidates = unqualifiedMembers(c, nameTok.text, accept)
    }
    return returnTypes(c, rankByArity(candidates, arity))
  }
  const castEnd = tokens[open + 1]?.text === '(' ? matchForward(tokens, open + 1) : -1
  if (
    castEnd > open + 2 &&
    castEnd < close &&
    tokens[open + 2].kind === 'id' &&
    /^[A-Z]/.test(tokens[open + 2].text)
  ) {
    const types = resolveTypeChain(
      c,
      open + 2,
      castEnd - 1 - lastSegmentOffset(tokens, open + 2, castEnd - 1)
    )
    if (types.length > 0) {
      return types
    }
  }
  return close - 1 > open ? exprTypes(c, close - 1, depth + 1) : null
}

function matchForward(tokens: JavaToken[], open: number): number {
  let depth = 0
  for (let k = open; k < tokens.length; k++) {
    if (tokens[k].text === '(') {
      depth++
    } else if (tokens[k].text === ')' && --depth === 0) {
      return k
    }
  }
  return -1
}

// Cast contents like `Map.Entry<K, V>`: returns how many trailing tokens (generics) follow the dotted name.
function lastSegmentOffset(tokens: JavaToken[], start: number, end: number): number {
  let k = start
  while (k + 2 <= end && tokens[k + 1].text === '.' && tokens[k + 2].kind === 'id') {
    k += 2
  }
  return end - k
}
