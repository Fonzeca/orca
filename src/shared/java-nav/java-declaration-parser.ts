import {
  makeSymbol,
  type JavaFileSymbols,
  type JavaSymbolKind,
  type JavaTypeDeclaration
} from './java-declaration-types'
import { MemberParser, typeFields } from './java-member-parser'
import { tokenizeJava, type JavaToken } from './java-tokenizer'

export type {
  JavaSymbolKind,
  JavaSymbol,
  JavaTypeDeclaration,
  JavaFileSymbols
} from './java-declaration-types'

const TYPE_KINDS: Record<string, JavaSymbolKind> = {
  class: 'class',
  interface: 'interface',
  enum: 'enum',
  record: 'record'
}
const MAX_NESTING = 48

class DeclarationParser extends MemberParser {
  private packageName = ''

  parseFile(): JavaFileSymbols {
    const out: JavaFileSymbols = { packageName: '', imports: [], types: [] }
    let i = 0
    while (i < this.n) {
      const x = this.text(i)
      if (x === 'package' && this.isId(i)) {
        const dotted = this.readDotted(i + 1)
        this.packageName = out.packageName = dotted.parts.join('.')
        i = dotted.end
      } else if (x === 'import' && this.isId(i)) {
        i++
        const isStatic = this.text(i) === 'static'
        if (isStatic) {
          i++
        }
        const dotted = this.readDotted(i)
        if (dotted.parts.length > 0) {
          out.imports.push({ name: dotted.parts.join('.'), isStatic, isWildcard: dotted.wildcard })
        }
        i = dotted.end
      } else if (x === ';') {
        i++
      } else {
        const mods = this.parseModifiers(i)
        if (this.isTypeKeyword(mods.i)) {
          const res = this.parseType(mods.i, mods.isStatic, '', 0)
          if (res.decl) {
            out.types.push(res.decl)
          }
          i = res.next
        } else {
          i = mods.i > i ? mods.i : i + 1
        }
      }
    }
    return out
  }

  private parseType(
    i: number,
    isStatic: boolean,
    container: string,
    depth: number
  ): { decl?: JavaTypeDeclaration; next: number } {
    let kind: JavaSymbolKind
    if (this.text(i) === '@') {
      kind = 'annotation'
      i += 2
    } else {
      kind = TYPE_KINDS[this.text(i)]
      i++
    }
    if (!this.isId(i)) {
      return { next: i }
    }
    const nameTok = this.t[i]
    const rel = container ? `${container}.${nameTok.text}` : nameTok.text
    const decl: JavaTypeDeclaration = {
      ...makeSymbol(nameTok, kind, container, nameTok, { isStatic }),
      qualifiedName: this.packageName ? `${this.packageName}.${rel}` : rel,
      superTypes: [],
      members: [],
      nestedTypes: []
    }
    i++
    if (this.text(i) === '<') {
      i = this.skipTypeArgs(i)
    }
    if (kind === 'record' && this.text(i) === '(') {
      i = this.parseRecordComponents(i, decl, rel)
    }
    while (i < this.n && this.text(i) !== '{') {
      const x = this.text(i)
      if (x === 'extends' || x === 'implements' || x === 'permits') {
        i = this.readTypeList(i + 1, x === 'permits' ? null : decl.superTypes)
      } else if (x === ';' || x === '}') {
        break
      } else {
        i++
      }
    }
    if (this.text(i) !== '{') {
      decl.endLine = this.t[Math.min(i, this.n - 1)].line
      return { decl, next: this.text(i) === ';' ? i + 1 : i }
    }
    if (depth >= MAX_NESTING) {
      return { decl, next: this.skipBalanced(i) }
    }
    return { decl, next: this.parseBody(i + 1, decl, rel, depth) }
  }

  private parseRecordComponents(open: number, decl: JavaTypeDeclaration, rel: string): number {
    let i = open + 1
    while (i < this.n && this.text(i) !== ')') {
      const start = i
      const mods = this.parseModifiers(i)
      const ty = this.readType(mods.i)
      let k = ty ? ty.end : mods.i
      const varArgs = this.text(k) === '...'
      if (varArgs) {
        k++
      }
      if (ty && this.isId(k)) {
        const tok = this.t[k]
        decl.members.push(
          makeSymbol(tok, 'field', rel, tok, { ...typeFields(ty), isVarArgs: varArgs })
        )
      }
      while (k < this.n && this.text(k) !== ',' && this.text(k) !== ')') {
        k = this.isOpener(k) ? this.skipBalanced(k) : k + 1
      }
      i = this.text(k) === ',' ? k + 1 : k
      if (i <= start) {
        i = start + 1
      }
    }
    return this.text(i) === ')' ? i + 1 : i
  }

  private parseEnumConstants(i: number, decl: JavaTypeDeclaration, rel: string): number {
    while (i < this.n) {
      while (this.text(i) === '@') {
        i = this.skipAnnotation(i)
      }
      if (!this.isId(i)) {
        if (this.text(i) === ';') {
          i++
        }
        break
      }
      const tok = this.t[i]
      i++
      if (this.text(i) === '(') {
        i = this.skipBalanced(i)
      }
      if (this.text(i) === '{') {
        i = this.skipBalanced(i)
      }
      decl.members.push(
        makeSymbol(tok, 'enum-constant', rel, this.t[i - 1], {
          typeName: decl.name,
          isStatic: true
        })
      )
      if (this.text(i) === ',') {
        i++
      } else {
        if (this.text(i) === ';') {
          i++
        }
        break
      }
    }
    return i
  }

  private parseBody(i: number, decl: JavaTypeDeclaration, rel: string, depth: number): number {
    if (decl.kind === 'enum') {
      i = this.parseEnumConstants(i, decl, rel)
    }
    const inInterface = decl.kind === 'interface' || decl.kind === 'annotation'
    while (i < this.n) {
      const x = this.text(i)
      if (x === '}') {
        decl.endLine = this.t[i].line
        return i + 1
      }
      if (x === ';') {
        i++
      } else if (x === '{') {
        i = this.skipBalanced(i)
      } else {
        const mods = this.parseModifiers(i)
        i = mods.i
        if (this.text(i) === '{') {
          i = this.skipBalanced(i)
        } else if (this.isTypeKeyword(i)) {
          const nestedStatic = mods.isStatic || inInterface || decl.kind !== 'class'
          const res = this.parseType(i, nestedStatic, rel, depth + 1)
          if (res.decl) {
            decl.nestedTypes.push(res.decl)
          }
          i = res.next
        } else {
          if (this.text(i) === '<') {
            i = this.skipTypeArgs(i)
          }
          i = this.parseMember(i, decl, rel, mods.isStatic, inInterface)
        }
      }
    }
    decl.endLine = this.t[this.n - 1]?.line ?? decl.line
    return this.n
  }

  private parseMember(
    i: number,
    decl: JavaTypeDeclaration,
    rel: string,
    isStatic: boolean,
    inInterface: boolean
  ): number {
    if (!this.isId(i)) {
      return this.isOpener(i) ? this.skipBalanced(i) : i + 1
    }
    if (this.text(i) === decl.name) {
      if (this.text(i + 1) === '(') {
        return this.parseCallable(i, decl, rel, 'constructor', undefined, isStatic)
      }
      if (decl.kind === 'record' && this.text(i + 1) === '{') {
        const params = decl.members.filter((m) => m.kind === 'field' && !m.isStatic).length
        const bodyEnd = this.skipBalanced(i + 1)
        decl.members.push(
          makeSymbol(this.t[i], 'constructor', rel, this.t[bodyEnd - 1], { paramCount: params })
        )
        return bodyEnd
      }
    }
    const ty = this.readType(i)
    if (ty && this.isId(ty.end) && this.text(ty.end + 1) === '(') {
      return this.parseCallable(ty.end, decl, rel, 'method', ty, isStatic)
    }
    if (ty && this.isId(ty.end)) {
      return this.parseFields(ty.end, ty, decl, rel, isStatic || inInterface)
    }
    if (this.text(i + 1) === '(') {
      return this.parseCallable(i, decl, rel, 'method', undefined, isStatic)
    }
    return i + 1
  }
}

const EMPTY_FILE = (): JavaFileSymbols => ({ packageName: '', imports: [], types: [] })

export function parseJavaTokens(tokens: JavaToken[]): JavaFileSymbols {
  try {
    return new DeclarationParser(tokens).parseFile()
  } catch {
    return EMPTY_FILE()
  }
}

export function parseJavaFile(text: string): JavaFileSymbols {
  try {
    return parseJavaTokens(tokenizeJava(text))
  } catch {
    return EMPTY_FILE()
  }
}
