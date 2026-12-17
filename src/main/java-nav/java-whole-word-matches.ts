export type WholeWordMatch = { line: number; column: number; endColumn: number }

function isIdentifierPart(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_$]/u.test(char)
}

/** Case-sensitive whole-identifier occurrences of `name` in `text`, 1-based. */
export function findWholeWordMatches(text: string, name: string, limit: number): WholeWordMatch[] {
  const matches: WholeWordMatch[] = []
  const lines = text.split(/\r\n|\r|\n/)
  for (let i = 0; i < lines.length && matches.length < limit; i++) {
    const content = lines[i]
    let from = content.indexOf(name)
    while (from !== -1 && matches.length < limit) {
      const end = from + name.length
      if (!isIdentifierPart(content[from - 1]) && !isIdentifierPart(content[end])) {
        matches.push({ line: i + 1, column: from + 1, endColumn: end + 1 })
      }
      from = content.indexOf(name, from + 1)
    }
  }
  return matches
}
