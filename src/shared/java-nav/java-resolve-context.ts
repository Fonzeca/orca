import type { JavaFileSymbols, JavaSymbol, JavaTypeDeclaration } from './java-declaration-parser'
import { findVisibleLocals, type JavaLocalVariable } from './java-local-variables'
import type { JavaToken } from './java-tokenizer'
import {
  findMembers,
  isTypeSymbol,
  nestedRef,
  resolveDeclaredType,
  resolveTypeName,
  type TypeScopeContext
} from './java-type-lookup'
import type { JavaMemberRef, JavaSymbolLookup, JavaTypeRef } from './java-workspace-index'

export type ResolveContext = {
  view: JavaSymbolLookup
  filePath: string
  file: JavaFileSymbols
  tokens: JavaToken[]
  chain: JavaTypeDeclaration[]
  cursor: number
  scanFrom: number
  scanIgnoreTopLevel: boolean
  locals?: JavaLocalVariable[]
}

const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

export function scopeOf(c: ResolveContext): TypeScopeContext {
  return { filePath: c.filePath, file: c.file, chain: c.chain }
}

export function enclosingRefs(c: ResolveContext): JavaTypeRef[] {
  const refs: JavaTypeRef[] = []
  for (let k = c.chain.length; k > 0; k--) {
    refs.push({
      filePath: c.filePath,
      file: c.file,
      decl: c.chain[k - 1],
      chain: c.chain.slice(0, k)
    })
  }
  return refs
}

export function findLocal(c: ResolveContext, name: string): JavaLocalVariable | undefined {
  if (c.cursor < 0) {
    return undefined
  }
  c.locals ??= findVisibleLocals(c.tokens, c.scanFrom, c.cursor, {
    ignoreTopLevel: c.scanIgnoreTopLevel
  })
  for (let k = c.locals.length - 1; k >= 0; k--) {
    if (c.locals[k].name === name) {
      return c.locals[k]
    }
  }
  return undefined
}

// Members visible by simple name from the cursor: innermost type first, each level including inherited ones.
export function unqualifiedMembers(
  c: ResolveContext,
  name: string,
  accept: (symbol: JavaSymbol) => boolean
): JavaMemberRef[] {
  for (const ref of enclosingRefs(c)) {
    const hits = findMembers(c.view, ref, name).filter((m) => accept(m.symbol))
    if (hits.length > 0) {
      return hits
    }
  }
  return []
}

export function matchBack(tokens: JavaToken[], close: number): number {
  const open = CLOSERS[tokens[close].text]
  let depth = 0
  for (let k = close; k >= 0; k--) {
    const x = tokens[k]
    if (x.kind !== 'punct') {
      continue
    }
    if (x.text === tokens[close].text) {
      depth++
    } else if (x.text === open && --depth === 0) {
      return k
    }
  }
  return -1
}

export function chainStartOf(tokens: JavaToken[], j: number): number {
  let start = j
  while (tokens[start - 1]?.text === '.' && tokens[start - 2]?.kind === 'id') {
    start -= 2
  }
  return tokens[start - 1]?.text === '.' ? -1 : start
}

export function chainText(tokens: JavaToken[], start: number, end: number): string {
  const parts: string[] = []
  for (let k = start; k <= end; k += 2) {
    parts.push(tokens[k].text)
  }
  return parts.join('.')
}

export function typesOfName(c: ResolveContext, name: string): JavaTypeRef[] {
  return resolveTypeName(c.view, name, scopeOf(c))
}

export function resolveTypeChain(c: ResolveContext, start: number, end: number): JavaTypeRef[] {
  return resolveTypeNames(c, chainText(c.tokens, start, end).split('.'))
}

export function resolveTypeNames(c: ResolveContext, names: string[]): JavaTypeRef[] {
  if (names.length > 1) {
    const exact = c.view.typesByQualifiedName(names.join('.'))
    if (exact.length > 0) {
      return exact
    }
  }
  let types = typesOfName(c, names[0])
  for (const name of names.slice(1)) {
    types = memberValueTypes(c, types, name) ?? []
  }
  return types.length > 0 ? types : typesOfName(c, names.at(-1)!)
}

export function memberValueTypes(
  c: ResolveContext,
  owners: JavaTypeRef[],
  name: string
): JavaTypeRef[] | null {
  const out: JavaTypeRef[] = []
  for (const owner of owners) {
    for (const m of findMembers(c.view, owner, name)) {
      if (isTypeSymbol(m.symbol)) {
        out.push(nestedRef(m.owner, m.symbol as JavaTypeDeclaration))
      } else if (
        (m.symbol.kind === 'field' || m.symbol.kind === 'enum-constant') &&
        m.symbol.typeName
      ) {
        out.push(...resolveDeclaredType(c.view, m.symbol, m.owner))
      }
    }
  }
  return out.length > 0 ? [...new Set(out)] : null
}
