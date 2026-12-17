import type * as Monaco from 'monaco-editor'
import {
  listJavaDocumentSymbols,
  type JavaSymbol,
  type JavaSymbolKind,
  type JavaTypeDeclaration
} from '../../../../../shared/java-nav/java-nav-api'

type MonacoModule = Pick<typeof Monaco, 'languages'>

const MAX_OUTLINE_CHARS = 1_000_000

function symbolKind(monaco: MonacoModule, kind: JavaSymbolKind): Monaco.languages.SymbolKind {
  const { SymbolKind } = monaco.languages
  const kinds: Record<JavaSymbolKind, Monaco.languages.SymbolKind> = {
    class: SymbolKind.Class,
    interface: SymbolKind.Interface,
    enum: SymbolKind.Enum,
    record: SymbolKind.Struct,
    annotation: SymbolKind.Interface,
    method: SymbolKind.Method,
    constructor: SymbolKind.Constructor,
    field: SymbolKind.Field,
    'enum-constant': SymbolKind.EnumMember
  }
  return kinds[kind]
}

function toDocumentSymbol(
  monaco: MonacoModule,
  symbol: JavaSymbol,
  children: Monaco.languages.DocumentSymbol[]
): Monaco.languages.DocumentSymbol {
  const endLine = Math.max(symbol.endLine, symbol.line)
  return {
    name: symbol.name,
    detail: '',
    kind: symbolKind(monaco, symbol.kind),
    tags: [],
    range: {
      startLineNumber: symbol.line,
      startColumn: symbol.column,
      endLineNumber: endLine,
      endColumn:
        endLine === symbol.line ? Math.max(symbol.endColumn, symbol.column) : symbol.endColumn
    },
    selectionRange: {
      startLineNumber: symbol.line,
      startColumn: symbol.column,
      endLineNumber: symbol.line,
      endColumn: symbol.endColumn
    },
    children
  }
}

function toTypeSymbol(
  monaco: MonacoModule,
  type: JavaTypeDeclaration
): Monaco.languages.DocumentSymbol {
  const members = type.members.map((member) => toDocumentSymbol(monaco, member, []))
  const nested = type.nestedTypes.map((inner) => toTypeSymbol(monaco, inner))
  const children = [...members, ...nested].sort(
    (a, b) => a.range.startLineNumber - b.range.startLineNumber
  )
  return toDocumentSymbol(monaco, type, children)
}

export function registerJavaDocumentSymbolProvider(monaco: MonacoModule): void {
  monaco.languages.registerDocumentSymbolProvider('java', {
    // Also feeds sticky scroll and parses on the UI thread: skip huge files.
    provideDocumentSymbols: (model) =>
      model.getValueLength() > MAX_OUTLINE_CHARS
        ? []
        : listJavaDocumentSymbols(model.getValue()).map((type) => toTypeSymbol(monaco, type))
  })
}
