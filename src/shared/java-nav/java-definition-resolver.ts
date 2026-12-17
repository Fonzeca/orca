import { describeCursor, tokenIndexAtPosition, type JavaCursorContext } from './java-cursor-context'
import { enclosingScope, findDeclaration } from './java-cursor-scope'
import {
  parseJavaFile,
  parseJavaTokens,
  type JavaSymbol,
  type JavaTypeDeclaration
} from './java-declaration-parser'
import {
  constructorLocations,
  declarationTargets,
  memberLocations,
  toLocation,
  typeLocations,
  type JavaLocation
} from './java-definition-targets'
import {
  globalMembers,
  resolveFromWord,
  resolveImport,
  staticImportMembers
} from './java-name-fallbacks'
import { finish, isMethod, isValueOrType, resolveQualified } from './java-qualified-resolver'
import {
  enclosingRefs,
  findLocal,
  resolveTypeChain,
  typesOfName,
  unqualifiedMembers,
  type ResolveContext
} from './java-resolve-context'
import { findMembers, relativeName, supertypesOf } from './java-type-lookup'
import { tokenizeJava } from './java-tokenizer'
import type { JavaWorkspaceIndex } from './java-workspace-index'

export type { JavaLocation } from './java-definition-targets'

const MAX_RESULTS = 50

const isValue = (s: JavaSymbol): boolean => s.kind === 'field' || s.kind === 'enum-constant'

export function listJavaDocumentSymbols(text: string): JavaTypeDeclaration[] {
  return parseJavaFile(text).types
}

// Reads only `index`; the request text is parsed into a private overlay so concurrent calls never share state.
export function resolveJavaDefinition(
  index: JavaWorkspaceIndex,
  request: { filePath: string; text: string; line: number; column: number }
): JavaLocation[] {
  try {
    const seen = new Set<string>()
    return resolve(index, request)
      .filter((l) => {
        const key = `${l.filePath}:${l.line}:${l.column}:${l.kind}`
        return seen.has(key) ? false : (seen.add(key), true)
      })
      .slice(0, MAX_RESULTS)
  } catch {
    return []
  }
}

function resolve(
  index: JavaWorkspaceIndex,
  request: { filePath: string; text: string; line: number; column: number }
): JavaLocation[] {
  const { filePath, text, line, column } = request
  const tokens = tokenizeJava(text)
  const file = parseJavaTokens(tokens)
  const view = index.withOverlay(filePath, file)
  const cursor = tokenIndexAtPosition(tokens, line, column)
  const at = cursor >= 0 ? tokens[cursor] : { line, col: column }
  const { chain, method } = enclosingScope(file, at.line, at.col)
  const scanOwner = method ?? chain.at(-1)
  const c: ResolveContext = {
    view,
    filePath,
    file,
    tokens,
    chain,
    cursor,
    scanFrom: scanOwner
      ? Math.max(tokenIndexAtPosition(tokens, scanOwner.line, scanOwner.column), 0)
      : 0,
    scanIgnoreTopLevel: !method
  }
  if (cursor < 0) {
    return resolveFromWord(c, text, line, column)
  }
  const tok = tokens[cursor]
  const declared = findDeclaration(filePath, file, tok)
  if (declared) {
    return declarationTargets(view, declared.symbol, declared.owner)
  }
  const ctx = describeCursor(tokens, cursor)
  if (ctx.importInfo) {
    return resolveImport(c, ctx.importInfo)
  }
  if (ctx.annotationElementOf && !ctx.viaDot) {
    const { start, end } = ctx.annotationElementOf
    const elements = resolveTypeChain(c, start, end).flatMap((t) => findMembers(view, t, ctx.name))
    return finish(
      c,
      elements.filter((m) => isMethod(m.symbol)),
      -1
    )
  }
  return ctx.viaDot || ctx.viaColons ? resolveQualified(c, ctx) : resolveUnqualified(c, ctx, method)
}

function resolveUnqualified(
  c: ResolveContext,
  ctx: JavaCursorContext,
  method?: JavaSymbol
): JavaLocation[] {
  const { name } = ctx
  const refs = enclosingRefs(c)
  if (name === 'this' || name === 'super') {
    const targets =
      name === 'this' ? refs.slice(0, 1) : refs.slice(0, 1).flatMap((r) => supertypesOf(c.view, r))
    return ctx.isCall ? constructorLocations(targets, ctx.arity) : typeLocations(targets)
  }
  if (ctx.isAnnotation) {
    return typeLocations(typesOfName(c, name))
  }
  if (ctx.isCtorCall) {
    return constructorLocations(typesOfName(c, name), ctx.arity)
  }
  if (ctx.isCall) {
    const hits = unqualifiedMembers(c, name, isMethod)
    const found = hits.length > 0 ? hits : staticImportMembers(c, name, isMethod)
    return found.length > 0
      ? finish(c, found, ctx.arity)
      : finish(c, globalMembers(c, name, isMethod), ctx.arity, false)
  }
  const local = findLocal(c, name)
  if (local) {
    const tok = c.tokens[local.tokenIndex]
    const owner = c.chain.at(-1)
    const container = [owner ? `${relativeName(owner)}` : '', method?.name ?? '']
      .filter(Boolean)
      .join('.')
    return [
      toLocation(c.filePath, {
        name,
        kind: 'field',
        line: tok.line,
        column: tok.col,
        endColumn: tok.col + name.length,
        endLine: tok.line,
        containerName: container
      })
    ]
  }
  const values = unqualifiedMembers(c, name, isValue)
  if (values.length > 0) {
    return memberLocations(values)
  }
  const imported = staticImportMembers(c, name, isValueOrType)
  if (imported.length > 0) {
    return memberLocations(imported)
  }
  const types = typesOfName(c, name)
  if (types.length > 0) {
    return typeLocations(types)
  }
  const nested = unqualifiedMembers(c, name, isValueOrType)
  return memberLocations(nested.length > 0 ? nested : globalMembers(c, name, isValueOrType))
}
