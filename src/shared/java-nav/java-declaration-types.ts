import type { JavaToken } from './java-tokenizer'

export type JavaSymbolKind =
  | 'class'
  | 'interface'
  | 'enum'
  | 'record'
  | 'annotation'
  | 'method'
  | 'constructor'
  | 'field'
  | 'enum-constant'

export type JavaSymbol = {
  name: string
  kind: JavaSymbolKind
  line: number
  column: number
  endColumn: number
  endLine: number
  containerName: string
  typeName?: string
  qualifiedTypeName?: string
  paramCount?: number
  isStatic?: boolean
  isVarArgs?: boolean
}

export type JavaTypeDeclaration = JavaSymbol & {
  qualifiedName: string
  superTypes: string[]
  members: JavaSymbol[]
  nestedTypes: JavaTypeDeclaration[]
}

export type JavaFileSymbols = {
  packageName: string
  imports: { name: string; isStatic: boolean; isWildcard: boolean }[]
  types: JavaTypeDeclaration[]
}

export function makeSymbol(
  tok: JavaToken,
  kind: JavaSymbolKind,
  containerName: string,
  endTok: JavaToken,
  extra: Partial<JavaSymbol> = {}
): JavaSymbol {
  const sym: JavaSymbol = {
    name: tok.text,
    kind,
    line: tok.line,
    column: tok.col,
    endColumn: tok.col + tok.text.length,
    endLine: endTok.line,
    containerName
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== false) {
      ;(sym as Record<string, unknown>)[key] = value
    }
  }
  return sym
}
