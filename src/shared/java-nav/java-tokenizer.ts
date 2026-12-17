export type JavaToken = {
  kind: 'id' | 'punct' | 'lit'
  text: string
  start: number
  end: number
  line: number
  col: number
}

function isIdentifierStart(c: number): boolean {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 65 && c <= 90) ||
    c === 95 ||
    c === 36 ||
    (c > 127 && /\p{L}/u.test(String.fromCharCode(c)))
  )
}

function isIdentifierPart(c: number): boolean {
  return (
    isIdentifierStart(c) ||
    (c >= 48 && c <= 57) ||
    (c > 127 && /\p{N}/u.test(String.fromCharCode(c)))
  )
}

// Never throws and never re-scans: comments, strings, chars and text blocks become one lit token or nothing.
export function tokenizeJava(text: string): JavaToken[] {
  const tokens: JavaToken[] = []
  const n = text.length
  let i = 0
  let line = 1
  let lineStart = 0

  const countLines = (from: number, to: number): void => {
    for (let k = text.indexOf('\n', from); k !== -1 && k < to; k = text.indexOf('\n', k + 1)) {
      line++
      lineStart = k + 1
    }
  }
  const push = (kind: JavaToken['kind'], start: number, end: number, value: string): void => {
    tokens.push({ kind, text: value, start, end, line, col: start - lineStart + 1 })
  }

  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === 10) {
      line++
      lineStart = i + 1
      i++
      continue
    }
    if (c <= 32 || c === 0xfeff) {
      i++
      continue
    }
    if (c === 47) {
      const d = text.charCodeAt(i + 1)
      if (d === 47) {
        while (i < n && text.charCodeAt(i) !== 10) {
          i++
        }
        continue
      }
      if (d === 42) {
        const close = text.indexOf('*/', i + 2)
        const end = close === -1 ? n : close + 2
        countLines(i, end)
        i = end
        continue
      }
    }
    if (c === 34 || c === 39) {
      let j = i + 1
      if (c === 34 && text.startsWith('"""', i)) {
        j = i + 3
        while (j < n && !text.startsWith('"""', j)) {
          j += text.charCodeAt(j) === 92 ? 2 : 1
        }
        j = Math.min(j + 3, n)
      } else {
        while (j < n) {
          const ch = text.charCodeAt(j)
          if (ch === 10) {
            break
          }
          j += ch === 92 && text.charCodeAt(j + 1) !== 10 ? 2 : 1
          if (ch === c) {
            break
          }
        }
        j = Math.min(j, n)
      }
      push('lit', i, j, text[i])
      countLines(i, j)
      i = j
      continue
    }
    if (isIdentifierStart(c)) {
      let j = i + 1
      while (j < n && isIdentifierPart(text.charCodeAt(j))) {
        j++
      }
      push('id', i, j, text.slice(i, j))
      i = j
      continue
    }
    if (c >= 48 && c <= 57) {
      let j = i + 1
      for (;;) {
        const ch = text.charCodeAt(j)
        if (
          isIdentifierPart(ch) ||
          (ch === 46 && text.charCodeAt(j + 1) >= 48 && text.charCodeAt(j + 1) <= 57)
        ) {
          j++
        } else {
          break
        }
      }
      push('lit', i, j, text.slice(i, j))
      i = j
      continue
    }
    const two = text.substr(i, 2)
    const len = two === '::' || two === '->' ? 2 : text.startsWith('...', i) ? 3 : 1
    push('punct', i, i + len, text.substr(i, len))
    i += len
  }
  return tokens
}
