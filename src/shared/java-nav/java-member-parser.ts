import { makeSymbol, type JavaTypeDeclaration } from './java-declaration-types'
import { TokenCursor } from './java-token-cursor'
import type { JavaToken } from './java-tokenizer'

export type DeclaredType = { name: string; qualified: string }

export function typeFields(type: DeclaredType | undefined): {
  typeName?: string
  qualifiedTypeName?: string
} {
  return {
    typeName: type?.name,
    qualifiedTypeName: type && type.qualified !== type.name ? type.qualified : undefined
  }
}

export class MemberParser extends TokenCursor {
  protected parseCallable(
    nameIdx: number,
    decl: JavaTypeDeclaration,
    rel: string,
    kind: 'method' | 'constructor',
    type: DeclaredType | undefined,
    isStatic: boolean
  ): number {
    const params = this.countParams(nameIdx + 1)
    let i = params.end
    while (this.text(i) === '[' && this.text(i + 1) === ']') {
      i += 2
    }
    if (this.text(i) === 'throws' || this.text(i) === 'default') {
      while (i < this.n && this.text(i) !== '{' && this.text(i) !== ';' && this.text(i) !== '}') {
        i = this.text(i) === '(' || this.text(i) === '[' ? this.skipBalanced(i) : i + 1
      }
    }
    let endTok = this.t[Math.max(i - 1, 0)]
    if (this.text(i) === '{') {
      i = this.skipBalanced(i)
      endTok = this.t[i - 1]
    } else if (this.text(i) === ';') {
      endTok = this.t[i]
      i++
    }
    decl.members.push(
      makeSymbol(this.t[nameIdx], kind, rel, endTok, {
        ...typeFields(type),
        paramCount: params.count,
        isStatic,
        isVarArgs: params.varArgs
      })
    )
    return Math.max(i, nameIdx + 1)
  }

  protected parseFields(
    nameIdx: number,
    type: DeclaredType,
    decl: JavaTypeDeclaration,
    rel: string,
    isStatic: boolean
  ): number {
    const pending: JavaToken[] = []
    let i = nameIdx
    while (this.isId(i)) {
      pending.push(this.t[i])
      i++
      while (this.text(i) === '[' && this.text(i + 1) === ']') {
        i += 2
      }
      if (this.text(i) === '=') {
        i = this.skipInitializer(i + 1)
      }
      if (this.text(i) !== ',') {
        break
      }
      i++
    }
    const endTok = this.text(i) === ';' ? this.t[i] : this.t[Math.max(i - 1, 0)]
    for (const tok of pending) {
      decl.members.push(makeSymbol(tok, 'field', rel, endTok, { ...typeFields(type), isStatic }))
    }
    return this.text(i) === ';' ? i + 1 : Math.max(i, nameIdx + 1)
  }

  private skipInitializer(i: number): number {
    while (i < this.n) {
      const x = this.text(i)
      if (this.isOpener(i)) {
        i = this.skipBalanced(i)
        continue
      }
      if (x === ';' || x === '}') {
        return i
      }
      if (x === ',' && this.looksLikeDeclarator(i + 1)) {
        return i
      }
      i++
    }
    return i
  }

  private looksLikeDeclarator(i: number): boolean {
    if (!this.isId(i)) {
      return false
    }
    i++
    while (this.text(i) === '[' && this.text(i + 1) === ']') {
      i += 2
    }
    const x = this.text(i)
    return x === '=' || x === ',' || x === ';'
  }
}
