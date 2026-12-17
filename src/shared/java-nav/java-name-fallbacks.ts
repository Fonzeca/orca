import { javaIdentifierAt, type JavaImportCursor } from './java-cursor-context'
import type { JavaSymbol } from './java-declaration-parser'
import { memberLocations, typeLocations, type JavaLocation } from './java-definition-targets'
import {
  resolveTypeNames,
  typesOfName,
  unqualifiedMembers,
  type ResolveContext
} from './java-resolve-context'
import { dropOverridden, findMembers } from './java-type-lookup'
import type { JavaMemberRef, JavaTypeRef } from './java-workspace-index'

export function nearFirst<T extends { filePath: string }>(
  c: ResolveContext,
  items: T[],
  pkg: (item: T) => string
): T[] {
  const rank = (item: T): number =>
    item.filePath === c.filePath ? 0 : pkg(item) === c.file.packageName ? 1 : 2
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.i - b.i)
    .map((x) => x.item)
}

export function globalMembers(
  c: ResolveContext,
  name: string,
  accept: (s: JavaSymbol) => boolean
): JavaMemberRef[] {
  const hits = c.view.membersByName(name).filter((m) => accept(m.symbol))
  return nearFirst(
    c,
    hits.map((m) => ({ ...m, filePath: m.owner.filePath })),
    (m) => m.owner.file.packageName
  )
}

export function globalTypes(c: ResolveContext, name: string): JavaTypeRef[] {
  return nearFirst(c, c.view.typesBySimpleName(name), (r) => r.file.packageName)
}

export function staticImportMembers(
  c: ResolveContext,
  name: string,
  accept: (s: JavaSymbol) => boolean
): JavaMemberRef[] {
  const out: JavaMemberRef[] = []
  for (const imp of c.file.imports) {
    if (!imp.isStatic || (!imp.isWildcard && !imp.name.endsWith(`.${name}`))) {
      continue
    }
    const owner = imp.isWildcard ? imp.name : imp.name.slice(0, imp.name.lastIndexOf('.'))
    for (const type of c.view.typesByQualifiedName(owner)) {
      out.push(...findMembers(c.view, type, name).filter((m) => accept(m.symbol)))
    }
  }
  return out
}

export function resolveImport(c: ResolveContext, info: JavaImportCursor): JavaLocation[] {
  const name = info.segments[info.index]
  const isLast = info.index === info.segments.length - 1
  const prefix = info.segments.slice(0, info.index + 1).join('.')
  if (!info.isStatic || !isLast) {
    const exact = c.view.typesByQualifiedName(prefix)
    if (exact.length > 0) {
      return typeLocations(exact)
    }
  }
  if (info.isStatic && isLast) {
    const owners = c.view.typesByQualifiedName(info.segments.slice(0, -1).join('.'))
    const hits = owners.flatMap((o) => findMembers(c.view, o, name))
    if (hits.length > 0) {
      return memberLocations(hits)
    }
  }
  return isLast ? typeLocations(globalTypes(c, name)) : []
}

// Comments/strings only resolve type names and `Type#member`; bare words must not jump to unrelated fields or methods.
export function resolveFromWord(
  c: ResolveContext,
  text: string,
  line: number,
  column: number
): JavaLocation[] {
  const word = javaIdentifierAt(text, line, column)
  if (!word) {
    return []
  }
  const lineText = text.split('\n', line)[line - 1] ?? ''
  const before = lineText.slice(0, word.startColumn - 1)
  const receiver = /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*[#.]$/.exec(before)
  if (receiver) {
    const owners = resolveTypeNames(c, receiver[1].split('.'))
    const hits = owners.flatMap((o) => findMembers(c.view, o, word.name))
    return memberLocations(dropOverridden(c.view, hits))
  }
  if (before.trimEnd().endsWith('#')) {
    return memberLocations(
      dropOverridden(
        c.view,
        unqualifiedMembers(c, word.name, () => true)
      )
    )
  }
  return typeLocations(typesOfName(c, word.name))
}
