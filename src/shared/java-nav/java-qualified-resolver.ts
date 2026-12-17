import type { JavaCursorContext } from './java-cursor-context'
import type { JavaSymbol, JavaTypeDeclaration } from './java-declaration-parser'
import {
  constructorLocations,
  memberLocations,
  typeLocations,
  type JavaLocation
} from './java-definition-targets'
import { exprTypes } from './java-expression-types'
import { globalMembers, globalTypes } from './java-name-fallbacks'
import {
  chainStartOf,
  chainText,
  findLocal,
  unqualifiedMembers,
  type ResolveContext
} from './java-resolve-context'
import {
  dropOverridden,
  findMembers,
  isTypeSymbol,
  nestedRef,
  rankByArity
} from './java-type-lookup'
import type { JavaMemberRef, JavaTypeRef } from './java-workspace-index'

const PRIMITIVES = new Set(['int', 'long', 'short', 'byte', 'char', 'boolean', 'float', 'double'])

export const isMethod = (s: JavaSymbol): boolean => s.kind === 'method'
export const isValueOrType = (s: JavaSymbol): boolean =>
  s.kind !== 'method' && s.kind !== 'constructor'

export function finish(
  c: ResolveContext,
  hits: JavaMemberRef[],
  arity: number,
  collapse = true
): JavaLocation[] {
  return memberLocations(rankByArity(collapse ? dropOverridden(c.view, hits) : hits, arity))
}

function wantedKind(ctx: JavaCursorContext): (s: JavaSymbol) => boolean {
  if (ctx.isCtorCall) {
    return isTypeSymbol
  }
  return ctx.isCall || ctx.viaColons ? isMethod : isValueOrType
}

// Lombok-style `getX()`/`isX()`/`setX()` and record accessors point at the backing field.
function backingFields(c: ResolveContext, owners: JavaTypeRef[], name: string): JavaMemberRef[] {
  const accessor = /^(?:get|is|set)([A-Z].*)$/.exec(name)
  const lombok = accessor ? accessor[1][0].toLowerCase() + accessor[1].slice(1) : ''
  return owners.flatMap((o) =>
    [o.decl.kind === 'record' ? name : '', lombok]
      .filter(Boolean)
      .flatMap((field) => findMembers(c.view, o, field))
      .filter((m) => m.symbol.kind === 'field')
  )
}

function isPrimitiveOrLiteralReceiver(
  c: ResolveContext,
  j: number,
  ctx: JavaCursorContext
): boolean {
  const tok = c.tokens[j]
  if (!tok) {
    return false
  }
  if (tok.kind === 'lit' || (ctx.name === 'length' && !ctx.isCall)) {
    return true
  }
  if (tok.kind !== 'id' || c.tokens[j - 1]?.text === '.') {
    return false
  }
  const local = findLocal(c, tok.text)
  const declared = local ?? unqualifiedMembers(c, tok.text, (s) => s.kind === 'field')[0]?.symbol
  return !!declared?.typeName && PRIMITIVES.has(declared.typeName)
}

function knownOwnerMembers(
  c: ResolveContext,
  ctx: JavaCursorContext,
  owners: JavaTypeRef[]
): JavaLocation[] {
  const hits = owners
    .flatMap((o) => findMembers(c.view, o, ctx.name))
    .filter((m) => wantedKind(ctx)(m.symbol))
  if (hits.length === 0) {
    return ctx.isCall && !ctx.isCtorCall ? memberLocations(backingFields(c, owners, ctx.name)) : []
  }
  if (ctx.isCtorCall) {
    const types = hits.map((m) => nestedRef(m.owner, m.symbol as JavaTypeDeclaration))
    return constructorLocations(types, ctx.arity)
  }
  return finish(c, hits, ctx.arity)
}

// A receiver resolved to a project type never falls back to same-named members elsewhere.
export function resolveQualified(c: ResolveContext, ctx: JavaCursorContext): JavaLocation[] {
  const i = ctx.tokenIndex
  if (ctx.viaDot && (!ctx.isCall || ctx.isCtorCall)) {
    const start = chainStartOf(c.tokens, i)
    const exact = start >= 0 ? c.view.typesByQualifiedName(chainText(c.tokens, start, i)) : []
    if (exact.length > 0) {
      return ctx.isCtorCall ? constructorLocations(exact, ctx.arity) : typeLocations(exact)
    }
  }
  const owners = exprTypes(c, i - 2)
  if (ctx.name === 'new' && ctx.viaColons) {
    return constructorLocations(owners ?? [], -1)
  }
  if (owners && owners.length > 0) {
    return knownOwnerMembers(c, ctx, owners)
  }
  if (isPrimitiveOrLiteralReceiver(c, i - 2, ctx)) {
    return []
  }
  if (ctx.isCtorCall) {
    return constructorLocations(globalTypes(c, ctx.name), ctx.arity)
  }
  const fallback = globalMembers(c, ctx.name, wantedKind(ctx))
  if (fallback.length > 0) {
    return finish(c, fallback, ctx.arity, false)
  }
  return ctx.isCall ? [] : typeLocations(globalTypes(c, ctx.name))
}
