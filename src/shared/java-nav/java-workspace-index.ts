import {
  parseJavaFile,
  type JavaFileSymbols,
  type JavaSymbol,
  type JavaTypeDeclaration
} from './java-declaration-parser'

export type JavaTypeRef = {
  filePath: string
  file: JavaFileSymbols
  decl: JavaTypeDeclaration
  chain: JavaTypeDeclaration[]
}

export type JavaMemberRef = { symbol: JavaSymbol; owner: JavaTypeRef }

export type JavaSymbolLookup = {
  typesBySimpleName(name: string): JavaTypeRef[]
  typesByQualifiedName(qualifiedName: string): JavaTypeRef[]
  typesInPackage(packageName: string, simpleName: string): JavaTypeRef[]
  membersByName(name: string): JavaMemberRef[]
  directSubtypes(superSimpleName: string): JavaTypeRef[]
}

// key -> file -> values, so replacing a file never scans other files' entries.
class FileKeyedMultiMap<T> {
  private byKey = new Map<string, Map<string, T[]>>()
  private keysByFile = new Map<string, Set<string>>()

  add(key: string, filePath: string, value: T): void {
    let files = this.byKey.get(key)
    if (!files) {
      files = new Map()
      this.byKey.set(key, files)
    }
    const list = files.get(filePath)
    if (list) {
      list.push(value)
    } else {
      files.set(filePath, [value])
    }
    let keys = this.keysByFile.get(filePath)
    if (!keys) {
      keys = new Set()
      this.keysByFile.set(filePath, keys)
    }
    keys.add(key)
  }

  removeFile(filePath: string): void {
    for (const key of this.keysByFile.get(filePath) ?? []) {
      const files = this.byKey.get(key)
      files?.delete(filePath)
      if (files?.size === 0) {
        this.byKey.delete(key)
      }
    }
    this.keysByFile.delete(filePath)
  }

  get(key: string): T[] {
    const files = this.byKey.get(key)
    if (!files) {
      return []
    }
    if (files.size === 1) {
      return files.values().next().value as T[]
    }
    return [...files.values()].flat()
  }
}

class SymbolTables implements JavaSymbolLookup {
  private files = new Map<string, JavaFileSymbols>()
  private simple = new FileKeyedMultiMap<JavaTypeRef>()
  private qualified = new FileKeyedMultiMap<JavaTypeRef>()
  private byPackage = new FileKeyedMultiMap<JavaTypeRef>()
  private members = new FileKeyedMultiMap<JavaMemberRef>()
  private subtypes = new FileKeyedMultiMap<JavaTypeRef>()

  setFile(filePath: string, file: JavaFileSymbols): void {
    this.removeFile(filePath)
    this.files.set(filePath, file)
    const visit = (decl: JavaTypeDeclaration, parents: JavaTypeDeclaration[]): void => {
      const ref: JavaTypeRef = { filePath, file, decl, chain: [...parents, decl] }
      this.simple.add(decl.name, filePath, ref)
      this.qualified.add(decl.qualifiedName, filePath, ref)
      if (parents.length === 0) {
        this.byPackage.add(`${file.packageName}\u0000${decl.name}`, filePath, ref)
      }
      for (const superName of new Set(decl.superTypes)) {
        this.subtypes.add(superName, filePath, ref)
      }
      for (const symbol of decl.members) {
        this.members.add(symbol.name, filePath, { symbol, owner: ref })
      }
      for (const nested of decl.nestedTypes) {
        visit(nested, ref.chain)
      }
    }
    for (const decl of file.types) {
      visit(decl, [])
    }
  }

  removeFile(filePath: string): void {
    if (!this.files.delete(filePath)) {
      return
    }
    this.simple.removeFile(filePath)
    this.qualified.removeFile(filePath)
    this.byPackage.removeFile(filePath)
    this.members.removeFile(filePath)
    this.subtypes.removeFile(filePath)
  }

  hasFile(filePath: string): boolean {
    return this.files.has(filePath)
  }

  filePaths(): string[] {
    return [...this.files.keys()]
  }

  typesBySimpleName(name: string): JavaTypeRef[] {
    return this.simple.get(name)
  }

  typesByQualifiedName(qualifiedName: string): JavaTypeRef[] {
    return this.qualified.get(qualifiedName)
  }

  typesInPackage(packageName: string, simpleName: string): JavaTypeRef[] {
    return this.byPackage.get(`${packageName}\u0000${simpleName}`)
  }

  membersByName(name: string): JavaMemberRef[] {
    return this.members.get(name)
  }

  directSubtypes(superSimpleName: string): JavaTypeRef[] {
    return this.subtypes.get(superSimpleName)
  }
}

// The cursor buffer may differ from what is indexed (unsaved edits, one side of a diff).
class OverlayLookup implements JavaSymbolLookup {
  private readonly base: JavaSymbolLookup
  private readonly overlay: SymbolTables
  private readonly filePath: string

  constructor(base: JavaSymbolLookup, overlay: SymbolTables, filePath: string) {
    this.base = base
    this.overlay = overlay
    this.filePath = filePath
  }

  private merge<T extends { filePath: string }>(own: T[], inherited: T[]): T[] {
    return [...own, ...inherited.filter((r) => r.filePath !== this.filePath)]
  }

  typesBySimpleName(name: string): JavaTypeRef[] {
    return this.merge(this.overlay.typesBySimpleName(name), this.base.typesBySimpleName(name))
  }

  typesByQualifiedName(qualifiedName: string): JavaTypeRef[] {
    return this.merge(
      this.overlay.typesByQualifiedName(qualifiedName),
      this.base.typesByQualifiedName(qualifiedName)
    )
  }

  typesInPackage(packageName: string, simpleName: string): JavaTypeRef[] {
    return this.merge(
      this.overlay.typesInPackage(packageName, simpleName),
      this.base.typesInPackage(packageName, simpleName)
    )
  }

  membersByName(name: string): JavaMemberRef[] {
    const inherited = this.base
      .membersByName(name)
      .filter((m) => m.owner.filePath !== this.filePath)
    return [...this.overlay.membersByName(name), ...inherited]
  }

  directSubtypes(superSimpleName: string): JavaTypeRef[] {
    return this.merge(
      this.overlay.directSubtypes(superSimpleName),
      this.base.directSubtypes(superSimpleName)
    )
  }
}

export class JavaWorkspaceIndex implements JavaSymbolLookup {
  private tables = new SymbolTables()

  setFile(filePath: string, text: string): void {
    this.tables.setFile(filePath, parseJavaFile(text))
  }

  removeFile(filePath: string): void {
    this.tables.removeFile(filePath)
  }

  hasFile(filePath: string): boolean {
    return this.tables.hasFile(filePath)
  }

  filePaths(): string[] {
    return this.tables.filePaths()
  }

  typesBySimpleName(name: string): JavaTypeRef[] {
    return this.tables.typesBySimpleName(name)
  }

  typesByQualifiedName(qualifiedName: string): JavaTypeRef[] {
    return this.tables.typesByQualifiedName(qualifiedName)
  }

  typesInPackage(packageName: string, simpleName: string): JavaTypeRef[] {
    return this.tables.typesInPackage(packageName, simpleName)
  }

  membersByName(name: string): JavaMemberRef[] {
    return this.tables.membersByName(name)
  }

  directSubtypes(superSimpleName: string): JavaTypeRef[] {
    return this.tables.directSubtypes(superSimpleName)
  }

  withOverlay(filePath: string, file: JavaFileSymbols): JavaSymbolLookup {
    const overlay = new SymbolTables()
    overlay.setFile(filePath, file)
    return new OverlayLookup(this, overlay, filePath)
  }
}
