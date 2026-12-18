import type { DiffComment } from './diff-comment-types'

function isMarkdownComment(comment: Pick<DiffComment, 'source'>): boolean {
  return comment.source === 'markdown'
}

// Keep the pasted review-note contract deterministic and quote-safe across clients/agents.
export function formatDiffComment(c: DiffComment): string {
  const escaped = c.body
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
  const locationLabel =
    c.lineNumber === 0
      ? 'Scope: file'
      : c.startLine !== undefined && c.startLine !== c.lineNumber
        ? `Lines: ${c.startLine}-${c.lineNumber}`
        : `Line: ${c.lineNumber}`
  if (!isMarkdownComment(c)) {
    // The agent's checkout may be another branch of the stack: name the PR the line belongs to.
    const stackedPr = c.stackedPr
      ? [
          c.stackedPr.number === null
            ? `Stacked branch (not pushed yet): ${c.stackedPr.headRef} (diff against ${c.stackedPr.baseRef})`
            : `Stacked PR: #${c.stackedPr.number} (branch ${c.stackedPr.headRef}, diff against ${c.stackedPr.baseRef}) ${c.stackedPr.url}`
        ]
      : []
    return [...stackedPr, `File: ${c.filePath}`, locationLabel, `User comment: "${escaped}"`].join(
      '\n'
    )
  }
  // Line numbers go stale once the file is edited; the text the note was left on still locates it.
  const excerpt = c.selectedText?.trim()
  return [
    `File: ${c.filePath}`,
    'Source: markdown',
    locationLabel,
    ...(excerpt ? [`Excerpt:\n${quoteMarkdownNoteExcerpt(excerpt)}`] : []),
    `User comment: "${escaped}"`
  ].join('\n')
}

export function quoteMarkdownNoteExcerpt(text: string): string {
  return `> ${text.replace(/\r\n|\r|\n/g, '\n> ')}`
}

export function formatDiffComments(comments: readonly DiffComment[]): string {
  return comments.map(formatDiffComment).join('\n\n')
}
