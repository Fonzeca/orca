import type { JavaFileSymbols, JavaSymbol, JavaTypeDeclaration } from './java-declaration-parser'
import type { JavaToken } from './java-tokenizer'
import type { JavaTypeRef } from './java-workspace-index'

const startsBefore = (s: JavaSymbol, line: number, column: number): boolean =>
  s.line < line || (s.line === line && s.column <= column)

// Picks by position, not just line, so two members on one line are told apart.
export function enclosingScope(
  file: JavaFileSymbols,
  line: number,
  column: number
): { chain: JavaTypeDeclaration[]; method?: JavaSymbol } {
  const chain: JavaTypeDeclaration[] = []
  let list = file.types
  for (;;) {
    const next = list.findLast((t) => startsBefore(t, line, column) && line <= t.endLine)
    if (!next) {
      break
    }
    chain.push(next)
    list = next.nestedTypes
  }
  const method = chain
    .at(-1)
    ?.members.findLast(
      (m) =>
        (m.kind === 'method' || m.kind === 'constructor') &&
        startsBefore(m, line, column) &&
        line <= m.endLine
    )
  return { chain, method }
}

export function findDeclaration(
  filePath: string,
  file: JavaFileSymbols,
  tok: JavaToken
): { symbol: JavaSymbol; owner: JavaTypeRef } | null {
  const visit = (
    decl: JavaTypeDeclaration,
    parents: JavaTypeDeclaration[]
  ): ReturnType<typeof findDeclaration> => {
    const owner: JavaTypeRef = { filePath, file, decl, chain: [...parents, decl] }
    if (decl.line === tok.line && decl.column === tok.col) {
      return { symbol: decl, owner }
    }
    const member = decl.members.find((m) => m.line === tok.line && m.column === tok.col)
    if (member) {
      return { symbol: member, owner }
    }
    for (const nested of decl.nestedTypes) {
      const hit = visit(nested, owner.chain)
      if (hit) {
        return hit
      }
    }
    return null
  }
  for (const decl of file.types) {
    const hit = visit(decl, [])
    if (hit) {
      return hit
    }
  }
  return null
}
