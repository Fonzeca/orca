/** Settings → Java: where the Java language server and its plugins live, as VS Code's Java setup has them. */
export type JavaNavSettings = {
  /** Resolve with the Eclipse JDT Language Server when it is installed (default on); off = built-in index only. */
  languageServer?: boolean
  /** jdtls folder (holds plugins/ and config_*). Empty: Homebrew's, then a VS Code Java extension's. */
  jdtlsHome?: string
  /** JDK 21+ that runs jdtls (the projects may build with any JDK). Empty: found on the machine. */
  javaHome?: string
  /** lombok.jar, loaded as an agent so generated getters/builders resolve. Empty: newest in ~/.m2. */
  lombokJar?: string
  /** Load the jdtls plugins (contributes.javaExtensions) of installed VS Code extensions (default on). */
  vscodeExtensions?: boolean
  /** More jdtls plugins: .jar files, folders of jars, or VS Code extension folders. One per line in the UI. */
  extensionPaths?: string[]
  /** Maximum heap of the server JVM, e.g. 2G or 6G. */
  maxMemory?: string
  /** Extra server settings as in VS Code's settings.json, e.g. {"java.import.exclusions": [...]}. */
  settingsJson?: string
  /** Written as .eclipse/.bazelproject into a Bazel worktree that has none (the file is usually gitignored). */
  defaultBazelProject?: string
}

/** Settings → Java, composed into GlobalSettings. */
export type JavaNavGlobalSettings = { javaNav?: JavaNavSettings }

export const DEFAULT_JAVA_NAV_MAX_MEMORY = '2G'

export const isValidJavaNavMemory = (value: string): boolean => /^\d+[mMgG]$/.test(value)

type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** {"java.import.exclusions": x} → {java: {import: {exclusions: x}}}; nested objects pass as they are. */
export function expandDottedKeys(flat: Json): Json {
  const out: Json = {}
  for (const [key, value] of Object.entries(flat)) {
    const parts = key.split('.')
    let node = out
    for (const part of parts.slice(0, -1)) {
      node[part] = isObject(node[part]) ? node[part] : {}
      node = node[part] as Json
    }
    const last = parts.at(-1)!
    node[last] = isObject(value)
      ? mergeSettings(isObject(node[last]) ? node[last] : {}, expandDottedKeys(value))
      : value
  }
  return out
}

/** Deep merge; arrays and scalars of `over` replace those of `base`. */
export function mergeSettings(base: Json, over: Json): Json {
  const out: Json = { ...base }
  for (const [key, value] of Object.entries(over)) {
    out[key] = isObject(value) && isObject(out[key]) ? mergeSettings(out[key], value) : value
  }
  return out
}

/** The settings JSON a user typed, or an error to show next to the field. */
export function parseJavaNavSettingsJson(
  text: string | undefined
): { value: Json } | { error: string } {
  if (!text?.trim()) {
    return { value: {} }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return isObject(parsed)
      ? { value: expandDottedKeys(parsed) }
      : { error: 'Expected a JSON object' }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
