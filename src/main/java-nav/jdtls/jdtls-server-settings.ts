import { mergeSettings, parseJavaNavSettingsJson } from '../../../shared/java-nav/java-nav-settings'
import { javaNavLog } from './java-nav-log'
import { javaNavSettings } from './jdtls-install'

const DEFAULT_SETTINGS = {
  java: {
    import: {
      maven: { enabled: true },
      gradle: { enabled: true },
      exclusions: [
        '**/node_modules/**',
        '**/.metadata/**',
        '**/archetype-resources/**',
        '**/META-INF/maven/**',
        // Editor tooling and Bazel's output symlinks are not the user's projects.
        '**/.vscode/**',
        '**/bazel-*/**'
      ],
      // Eclipse's .project/.classpath/.settings go to jdtls' own data folder, not the user's repo.
      generatesMetadataFilesAtProjectRoot: false
    },
    configuration: { updateBuildConfiguration: 'automatic' },
    maven: { downloadSources: true },
    // Navigation needs the Java model, not class files: no build output written into the project.
    autobuild: { enabled: false },
    references: { includeDecompiledSources: true }
  }
}

/** The defaults under Settings → Java's server settings JSON. */
export function serverSettings(): Record<string, unknown> {
  const parsed = parseJavaNavSettingsJson(javaNavSettings().settingsJson)
  if ('error' in parsed) {
    javaNavLog('warn', `ignoring the Java server settings JSON: ${parsed.error}`)
    return DEFAULT_SETTINGS
  }
  return mergeSettings(DEFAULT_SETTINGS, parsed.value)
}
