import type * as Monaco from 'monaco-editor'
import type {
  JavaNavLocation,
  JavaNavReference,
  JavaNavResult
} from '../../../../../shared/java-nav/java-nav-ipc-types'
import { ensureJavaNavDestinationModel } from './java-nav-destination-models'
import { queryJavaNav } from './java-nav-ipc-client'
import type { JavaNavTarget } from './java-nav-source'

type MonacoModule = Pick<typeof Monaco, 'languages' | 'editor' | 'Uri'>

type Hit = {
  self: boolean
  relativePath: string
  filePath: string
  line: number
  column: number
  endColumn: number
  external?: boolean
}

/** Where each model last asked for a definition: Cmd+Click doesn't move the cursor there. */
const definitionOrigins = new WeakMap<Monaco.editor.ITextModel, Monaco.IPosition>()

export function lastDefinitionOrigin(
  model: Monaco.editor.ITextModel
): Monaco.IPosition | undefined {
  return definitionOrigins.get(model)
}

function toLocations(
  monaco: MonacoModule,
  model: Monaco.editor.ITextModel,
  target: JavaNavTarget,
  result: JavaNavResult<Hit>
): Monaco.languages.Location[] {
  return result.locations.map((hit) => ({
    // The source model's own URI makes Monaco reveal inside the same editor or diff.
    uri: hit.self
      ? model.uri
      : ensureJavaNavDestinationModel(
          monaco,
          target,
          hit.relativePath,
          result.texts[hit.filePath],
          hit.external
        ),
    range: {
      startLineNumber: hit.line,
      startColumn: hit.column,
      endLineNumber: hit.line,
      endColumn: hit.endColumn
    }
  }))
}

export function registerJavaLocationProviders(monaco: MonacoModule): void {
  monaco.languages.registerDefinitionProvider('java', {
    provideDefinition: async (model, position, token) => {
      definitionOrigins.set(model, position)
      const answer = await queryJavaNav<JavaNavLocation>('definition', model, position, token)
      return answer ? toLocations(monaco, model, answer.target, answer.result) : []
    }
  })
  monaco.languages.registerReferenceProvider('java', {
    provideReferences: async (model, position, _context, token) => {
      const answer = await queryJavaNav<JavaNavReference>('references', model, position, token)
      return answer ? toLocations(monaco, model, answer.target, answer.result) : []
    }
  })
}
