import type { JavaSymbol, JavaSymbolKind } from './java-declaration-parser'
import { allSubtypes, directSubtypesOf, isTypeSymbol, rankByArity } from './java-type-lookup'
import type { JavaMemberRef, JavaSymbolLookup, JavaTypeRef } from './java-workspace-index'

export type JavaLocation = {
  filePath: string
  line: number
  column: number
  endColumn: number
  name: string
  kind: JavaSymbolKind
  containerName: string
}

export function toLocation(filePath: string, symbol: JavaSymbol): JavaLocation {
  return {
    filePath,
    line: symbol.line,
    column: symbol.column,
    endColumn: symbol.endColumn,
    name: symbol.name,
    kind: symbol.kind,
    containerName: symbol.containerName
  }
}

export function memberLocations(refs: JavaMemberRef[]): JavaLocation[] {
  return refs.map((m) => toLocation(m.owner.filePath, m.symbol))
}

export function typeLocations(refs: JavaTypeRef[]): JavaLocation[] {
  return refs.map((r) => toLocation(r.filePath, r.decl))
}

export function constructorLocations(types: JavaTypeRef[], arity: number): JavaLocation[] {
  return types.flatMap((ref) => {
    const ctors = ref.decl.members
      .filter((m) => m.kind === 'constructor')
      .map((symbol): JavaMemberRef => ({ symbol, owner: ref }))
    return ctors.length > 0 ? memberLocations(rankByArity(ctors, arity)) : typeLocations([ref])
  })
}

// "Go to implementation": overrides in subtypes, or subtypes of a type; the declaration itself when there are none.
export function declarationTargets(
  view: JavaSymbolLookup,
  symbol: JavaSymbol,
  owner: JavaTypeRef
): JavaLocation[] {
  const own = [toLocation(owner.filePath, symbol)]
  if (isTypeSymbol(symbol)) {
    const subs = directSubtypesOf(view, owner)
    return subs.length > 0 ? typeLocations(subs) : own
  }
  if (symbol.kind !== 'method' || symbol.isStatic) {
    return own
  }
  const overrides: JavaMemberRef[] = []
  for (const sub of allSubtypes(view, owner)) {
    for (const m of sub.decl.members) {
      if (m.kind === 'method' && m.name === symbol.name && m.paramCount === symbol.paramCount) {
        overrides.push({ symbol: m, owner: sub })
      }
    }
  }
  return overrides.length > 0 ? memberLocations(overrides) : own
}
