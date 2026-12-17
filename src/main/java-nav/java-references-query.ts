import type { SearchOptions } from '../../shared/file-search/code-search-types'
import { javaIdentifierAt } from '../../shared/java-nav/java-nav-api'
import type { JavaNavReference, JavaNavResult } from '../../shared/java-nav/java-nav-ipc-types'
import { readDestinationTexts } from './java-nav-destination-texts'
import { absoluteUnderRoot, javaPathKey } from './java-nav-path-identity'
import { findWholeWordMatches } from './java-whole-word-matches'
import type { FileStamp } from './java-root-index'

const MAX_REFERENCES = 200
const MAX_DESTINATION_FILES = 20

export type JavaTextSearch = (options: SearchOptions) => Promise<{
  files: {
    relativePath: string
    matches: { line: number; column: number; matchLength: number }[]
  }[]
  truncated: boolean
}>

/** Whole-word, case-sensitive text matches of the identifier under the cursor. */
export async function queryJavaReferences(args: {
  search: JavaTextSearch
  root: string
  selfPath: string
  selfRelativePath: string
  text: string
  line: number
  column: number
  toFsPath: (path: string) => string
  stampOf: (path: string) => FileStamp | undefined
}): Promise<JavaNavResult<JavaNavReference>> {
  const { search, root, selfPath, selfRelativePath, text, line, column, toFsPath, stampOf } = args
  const name = javaIdentifierAt(text, line, column)?.name
  if (!name) {
    return { locations: [], texts: {} }
  }
  const found = await search({
    query: name,
    rootPath: root,
    caseSensitive: true,
    wholeWord: true,
    includePattern: '*.java',
    maxResults: MAX_REFERENCES
  })
  const selfKey = javaPathKey(selfPath)
  // The buffer is the truth for the open file: ripgrep only sees what is saved on disk.
  const references: JavaNavReference[] = findWholeWordMatches(text, name, MAX_REFERENCES).map(
    (m) => ({ filePath: selfPath, relativePath: selfRelativePath, self: true, ...m })
  )
  for (const file of found.files) {
    const filePath = absoluteUnderRoot(root, file.relativePath)
    if (javaPathKey(filePath) === selfKey) {
      continue
    }
    for (const m of file.matches) {
      references.push({
        filePath,
        relativePath: file.relativePath,
        self: false,
        line: m.line,
        column: m.column,
        endColumn: m.column + m.matchLength
      })
    }
  }
  const texts = await readDestinationTexts(
    references.filter((r) => !r.self).map((r) => r.filePath),
    MAX_DESTINATION_FILES,
    toFsPath,
    stampOf
  )
  const kept = references.filter((r) => r.self || r.filePath in texts)
  return {
    locations: kept.slice(0, MAX_REFERENCES),
    texts,
    truncated: found.truncated || kept.length < references.length
  }
}
