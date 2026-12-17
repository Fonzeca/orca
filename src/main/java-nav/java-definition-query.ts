import { resolveJavaDefinition, type JavaLocation } from '../../shared/java-nav/java-nav-api'
import type { JavaNavLocation, JavaNavResult } from '../../shared/java-nav/java-nav-ipc-types'
import type { JavaRootIndex } from './java-root-index'
import { readDestinationTexts } from './java-nav-destination-texts'
import { javaPathKey, toPosixRelative } from './java-nav-path-identity'

const MAX_LOCATIONS = 50
// Hover answers stay small; further destinations are dropped rather than shipped.
const MAX_DESTINATION_FILES = 5

export async function queryJavaDefinition(args: {
  rootIndex: JavaRootIndex
  root: string
  selfPath: string
  text: string
  line: number
  column: number
  toFsPath: (path: string) => string
}): Promise<JavaNavResult<JavaNavLocation>> {
  const { rootIndex, root, selfPath, text, line, column, toFsPath } = args
  const resolve = (): JavaLocation[] =>
    resolveJavaDefinition(rootIndex.index, { filePath: selfPath, text, line, column })
  await rootIndex.refreshFiles([selfPath])
  let hits = resolve()
  // Only the files an answer points into are re-checked; a changed one may move its targets.
  if (hits.length > 0 && (await rootIndex.refreshFiles(hits.map((hit) => hit.filePath)))) {
    hits = resolve()
  }
  const selfKey = javaPathKey(selfPath)
  const seen = new Set<string>()
  const locations: JavaNavLocation[] = []
  for (const hit of hits) {
    const id = `${javaPathKey(hit.filePath)}:${hit.line}:${hit.column}`
    if (seen.has(id) || locations.length >= MAX_LOCATIONS) {
      continue
    }
    seen.add(id)
    locations.push({
      ...hit,
      relativePath: toPosixRelative(root, hit.filePath),
      self: javaPathKey(hit.filePath) === selfKey
    })
  }
  const texts = await readDestinationTexts(
    locations.filter((l) => !l.self).map((l) => l.filePath),
    MAX_DESTINATION_FILES,
    toFsPath,
    (path) => rootIndex.stampOf(path)
  )
  return { locations: locations.filter((l) => l.self || l.filePath in texts), texts }
}
