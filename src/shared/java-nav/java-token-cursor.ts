import { skipTypeArguments } from './java-type-arguments'
import type { JavaToken } from './java-tokenizer'

const MODIFIERS = new Set([
  'public',
  'private',
  'protected',
  'static',
  'final',
  'abstract',
  'native',
  'synchronized',
  'transient',
  'volatile',
  'strictfp',
  'default',
  'sealed'
])

export class TokenCursor {
  protected readonly t: JavaToken[]
  protected readonly n: number

  constructor(tokens: JavaToken[]) {
    this.t = tokens
    this.n = tokens.length
  }

  protected text(i: number): string {
    return i >= 0 && i < this.n ? this.t[i].text : ''
  }

  protected isId(i: number): boolean {
    return i >= 0 && i < this.n && this.t[i].kind === 'id'
  }

  protected isOpener(i: number): boolean {
    const x = this.text(i)
    return this.t[i]?.kind === 'punct' && (x === '(' || x === '[' || x === '{')
  }

  protected readDotted(i: number): { parts: string[]; wildcard: boolean; end: number } {
    const parts: string[] = []
    let wildcard = false
    let expectName = true
    for (; i < this.n; i++) {
      if (expectName) {
        if (this.isId(i)) {
          parts.push(this.text(i))
        } else if (this.text(i) === '*') {
          wildcard = true
        } else {
          break
        }
        expectName = false
      } else if (this.text(i) === '.') {
        expectName = true
      } else {
        break
      }
    }
    return { parts, wildcard, end: this.text(i) === ';' ? i + 1 : i }
  }

  protected skipBalanced(i: number): number {
    const open = this.text(i)
    const close = open === '{' ? '}' : open === '(' ? ')' : ']'
    let depth = 0
    for (; i < this.n; i++) {
      const x = this.t[i]
      if (x.kind !== 'punct') {
        continue
      }
      if (x.text === open) {
        depth++
      } else if (x.text === close && --depth === 0) {
        return i + 1
      }
    }
    return this.n
  }

  protected skipTypeArgs(i: number): number {
    return skipTypeArguments(this.t, i).end
  }

  protected skipAnnotation(i: number): number {
    i++
    if (this.isId(i)) {
      i++
    }
    while (this.text(i) === '.' && this.isId(i + 1)) {
      i += 2
    }
    return this.text(i) === '(' ? this.skipBalanced(i) : i
  }

  protected parseModifiers(i: number): { i: number; isStatic: boolean } {
    let isStatic = false
    for (;;) {
      const x = this.text(i)
      if (x === '@' && this.text(i + 1) !== 'interface') {
        i = this.skipAnnotation(i)
      } else if (x === 'non' && this.text(i + 1) === '-' && this.text(i + 2) === 'sealed') {
        i += 3
      } else if (this.isId(i) && MODIFIERS.has(x)) {
        if (
          (x === 'sealed' || x === 'default') &&
          !this.isId(i + 1) &&
          this.text(i + 1) !== '@' &&
          this.text(i + 1) !== '<'
        ) {
          break
        }
        isStatic ||= x === 'static'
        i++
      } else {
        break
      }
    }
    return { i, isStatic }
  }

  protected isTypeKeyword(i: number): boolean {
    const x = this.text(i)
    if (x === '@') {
      return this.text(i + 1) === 'interface' && this.isId(i + 2)
    }
    if (!this.isId(i)) {
      return false
    }
    if (x === 'class' || x === 'interface' || x === 'enum') {
      return this.isId(i + 1)
    }
    return (
      x === 'record' && this.isId(i + 1) && (this.text(i + 2) === '(' || this.text(i + 2) === '<')
    )
  }

  protected readType(i: number): { end: number; name: string; qualified: string } | null {
    if (!this.isId(i)) {
      return null
    }
    let name = this.text(i)
    let qualified = name
    i++
    for (;;) {
      if (this.text(i) === '<') {
        i = this.skipTypeArgs(i)
      }
      if (this.text(i) === '.' && this.isId(i + 1)) {
        name = this.text(i + 1)
        qualified += `.${name}`
        i += 2
      } else {
        break
      }
    }
    while (this.text(i) === '[' && this.text(i + 1) === ']') {
      i += 2
    }
    return { end: i, name, qualified }
  }

  protected readTypeList(i: number, into: string[] | null): number {
    while (this.isId(i)) {
      const ty = this.readType(i)
      if (!ty) {
        break
      }
      into?.push(ty.name)
      i = ty.end
      if (this.text(i) !== ',') {
        break
      }
      i++
    }
    return i
  }

  protected countParams(open: number): { count: number; varArgs: boolean; end: number } {
    let depth = 0
    let angle = 0
    let commas = 0
    let any = false
    let varArgs = false
    let i = open
    for (; i < this.n; i++) {
      const x = this.text(i)
      if (x === '(') {
        depth++
      } else if (x === ')') {
        if (--depth === 0) {
          break
        }
      } else if ((x === '{' || x === ';') && depth === 1) {
        return { count: any ? commas + 1 : 0, varArgs, end: i }
      } else if (depth === 1) {
        if (x === '<') {
          angle++
        } else if (x === '>') {
          angle = Math.max(0, angle - 1)
        } else if (x === ',' && angle === 0) {
          commas++
        } else if (x === '...') {
          varArgs = true
        }
      }
      if (depth >= 1 && i > open && x !== ',') {
        any = true
      }
    }
    return { count: any ? commas + 1 : 0, varArgs, end: Math.min(i + 1, this.n) }
  }
}
