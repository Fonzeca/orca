import type { JavaFileSymbols, JavaSymbol, JavaTypeDeclaration } from './java-declaration-parser'
import type { JavaMemberRef, JavaSymbolLookup, JavaTypeRef } from './java-workspace-index'

export type TypeScopeContext = {
  filePath: string
  file: JavaFileSymbols
  chain: JavaTypeDeclaration[]
}

const MAX_SUPERTYPES_PER_NAME = 6

export function relativeName(decl: JavaTypeDeclaration): string {
  return decl.containerName ? `${decl.containerName}.${decl.name}` : decl.name
}

export function nestedRef(owner: JavaTypeRef, nested: JavaTypeDeclaration): JavaTypeRef {
  return {
    filePath: owner.filePath,
    file: owner.file,
    decl: nested,
    chain: [...owner.chain, nested]
  }
}

function typesInFile(ctx: TypeScopeContext, name: string): JavaTypeRef[] {
  const found: JavaTypeRef[] = []
  const visit = (decl: JavaTypeDeclaration, parents: JavaTypeDeclaration[]): void => {
    const chain = [...parents, decl]
    if (decl.name === name) {
      found.push({ filePath: ctx.filePath, file: ctx.file, decl, chain })
    }
    for (const nested of decl.nestedTypes) {
      visit(nested, chain)
    }
  }
  for (const decl of ctx.file.types) {
    visit(decl, [])
  }
  const sharedDepth = (ref: JavaTypeRef): number => {
    let depth = 0
    while (depth < ref.chain.length - 1 && ctx.chain[depth] === ref.chain[depth]) {
      depth++
    }
    return depth
  }
  return found.sort((a, b) => sharedDepth(b) - sharedDepth(a))
}

function typeKey(ref: JavaTypeRef): string {
  return `${ref.filePath}#${ref.decl.qualifiedName}`
}

// Resolves a simple type name as the compiler would from `ctx`, falling back to any type with that name.
export function resolveTypeName(
  view: JavaSymbolLookup,
  name: string,
  ctx: TypeScopeContext,
  options: { deep?: boolean; exclude?: JavaTypeDeclaration } = {}
): JavaTypeRef[] {
  const keep = (refs: JavaTypeRef[]): JavaTypeRef[] =>
    refs.filter((r) => r.decl !== options.exclude)
  const explicit = (): JavaTypeRef[] =>
    ctx.file.imports
      .filter((imp) => !imp.isWildcard && !imp.isStatic && imp.name.endsWith(`.${name}`))
      .flatMap((imp) => view.typesByQualifiedName(imp.name))
  const samePackage = (): JavaTypeRef[] => view.typesInPackage(ctx.file.packageName, name)
  const wildcard = (): JavaTypeRef[] =>
    ctx.file.imports
      .filter((imp) => imp.isWildcard)
      .flatMap((imp) => view.typesByQualifiedName(`${imp.name}.${name}`))
  const inherited = (): JavaTypeRef[] => {
    if (options.deep === false) {
      return []
    }
    for (let depth = ctx.chain.length; depth > 0; depth--) {
      const owner: JavaTypeRef = {
        filePath: ctx.filePath,
        file: ctx.file,
        decl: ctx.chain[depth - 1],
        chain: ctx.chain.slice(0, depth)
      }
      for (const sup of supertypesOf(view, owner)) {
        const hit = findMembers(view, sup, name).filter((m) => isTypeSymbol(m.symbol))
        if (hit.length > 0) {
          return hit.map((m) => nestedRef(m.owner, m.symbol as JavaTypeDeclaration))
        }
      }
    }
    return []
  }
  const stages = [
    () => typesInFile(ctx, name),
    explicit,
    samePackage,
    wildcard,
    inherited,
    () => view.typesBySimpleName(name)
  ]
  for (const stage of stages) {
    const hit = keep(stage())
    if (hit.length > 0) {
      return hit
    }
  }
  return []
}

export function isTypeSymbol(symbol: JavaSymbol): boolean {
  return (
    symbol.kind === 'class' ||
    symbol.kind === 'interface' ||
    symbol.kind === 'enum' ||
    symbol.kind === 'record' ||
    symbol.kind === 'annotation'
  )
}

export function supertypesOf(view: JavaSymbolLookup, ref: JavaTypeRef): JavaTypeRef[] {
  const out: JavaTypeRef[] = []
  for (const name of ref.decl.superTypes) {
    out.push(
      ...resolveTypeName(view, name, ref, { deep: false, exclude: ref.decl }).slice(
        0,
        MAX_SUPERTYPES_PER_NAME
      )
    )
  }
  return out
}

// Own members first, then inherited ones; `visited` guards against cyclic hierarchies.
export function findMembers(
  view: JavaSymbolLookup,
  ref: JavaTypeRef,
  name: string,
  visited = new Set<string>()
): JavaMemberRef[] {
  const key = typeKey(ref)
  if (visited.has(key)) {
    return []
  }
  visited.add(key)
  const out: JavaMemberRef[] = []
  for (const symbol of ref.decl.members) {
    if (symbol.name === name) {
      out.push({ symbol, owner: ref })
    }
  }
  for (const nested of ref.decl.nestedTypes) {
    if (nested.name === name) {
      out.push({ symbol: nested, owner: ref })
    }
  }
  for (const sup of supertypesOf(view, ref)) {
    out.push(...findMembers(view, sup, name, visited))
  }
  return out
}

export function allSubtypes(view: JavaSymbolLookup, ref: JavaTypeRef, limit = 200): JavaTypeRef[] {
  const seen = new Set<string>([typeKey(ref)])
  const out: JavaTypeRef[] = []
  const queue = [ref]
  while (queue.length > 0 && out.length < limit) {
    const current = queue.shift()!
    for (const sub of directSubtypesOf(view, current)) {
      const key = typeKey(sub)
      if (!seen.has(key)) {
        seen.add(key)
        out.push(sub)
        queue.push(sub)
      }
    }
  }
  return out
}

export function directSubtypesOf(view: JavaSymbolLookup, ref: JavaTypeRef): JavaTypeRef[] {
  return view
    .directSubtypes(ref.decl.name)
    .filter(
      (sub) => sub.decl !== ref.decl && supertypesOf(view, sub).some((sup) => sup.decl === ref.decl)
    )
}

// Calls with a matching argument count first; mismatches stay as lower-ranked candidates.
export function rankByArity(candidates: JavaMemberRef[], arity: number): JavaMemberRef[] {
  if (arity < 0) {
    return candidates
  }
  const fits = (s: JavaSymbol): boolean =>
    s.paramCount === undefined ||
    s.paramCount === arity ||
    (!!s.isVarArgs && arity >= s.paramCount - 1)
  return [...candidates.filter((m) => fits(m.symbol)), ...candidates.filter((m) => !fits(m.symbol))]
}

// Overrides hide same-arity methods of their supertypes; unrelated types keep every candidate.
export function dropOverridden(view: JavaSymbolLookup, hits: JavaMemberRef[]): JavaMemberRef[] {
  const kept: JavaMemberRef[] = []
  for (const m of hits) {
    const hidden =
      m.symbol.kind === 'method' &&
      kept.some(
        (k) =>
          k.symbol.kind === 'method' &&
          k.symbol.name === m.symbol.name &&
          k.symbol.paramCount === m.symbol.paramCount &&
          k.owner.decl !== m.owner.decl &&
          isSubtypeOf(view, k.owner, m.owner)
      )
    if (!hidden) {
      kept.push(m)
    }
  }
  return kept
}

export function isSubtypeOf(view: JavaSymbolLookup, sub: JavaTypeRef, sup: JavaTypeRef): boolean {
  const seen = new Set<string>()
  const queue = [sub]
  while (queue.length > 0 && seen.size < 200) {
    const current = queue.pop()!
    if (current.decl === sup.decl) {
      return true
    }
    if (!seen.has(typeKey(current))) {
      seen.add(typeKey(current))
      queue.push(...supertypesOf(view, current))
    }
  }
  return false
}

// Honors a qualified declaration (`b.Foo x`) so same-named types in other packages are not confused.
export function resolveDeclaredType(
  view: JavaSymbolLookup,
  type: { typeName?: string; qualifiedTypeName?: string },
  scope: TypeScopeContext
): JavaTypeRef[] {
  if (!type.typeName) {
    return []
  }
  const qualified = type.qualifiedTypeName
  if (!qualified) {
    return resolveTypeName(view, type.typeName, scope)
  }
  const exact = view.typesByQualifiedName(qualified)
  if (exact.length > 0) {
    return exact
  }
  const [first, ...rest] = qualified.split('.')
  let types = resolveTypeName(view, first, scope)
  for (const name of rest) {
    types = types.flatMap((t) =>
      findMembers(view, t, name)
        .filter((m) => isTypeSymbol(m.symbol))
        .map((m) => nestedRef(m.owner, m.symbol as JavaTypeDeclaration))
    )
  }
  return types.length > 0 ? types : resolveTypeName(view, type.typeName, scope)
}
