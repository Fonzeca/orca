import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { javaNavLog } from './java-nav-log'
import { javaNavSettings, type JdtlsInstall } from './jdtls-install'

const BAZEL_WORKSPACE_FILES = ['MODULE.bazel', 'WORKSPACE', 'WORKSPACE.bazel', 'REPO.bazel']

/** Settings → Java's default project view, so each new worktree gets one without copying it by hand. */
export function writeDefaultBazelProject(root: string): boolean {
  const text = javaNavSettings().defaultBazelProject
  if (!text?.trim()) {
    return false
  }
  try {
    mkdirSync(join(root, '.eclipse'), { recursive: true })
    // wx: never overwrite one the user wrote meanwhile.
    writeFileSync(join(root, '.eclipse', '.bazelproject'), `${text.trimEnd()}\n`, { flag: 'wx' })
    javaNavLog('info', 'wrote the default .eclipse/.bazelproject from Settings → Java', root)
    return true
  } catch (error) {
    javaNavLog('warn', `could not write .eclipse/.bazelproject: ${String(error)}`, root)
    return false
  }
}

/**
 * Without .eclipse/.bazelproject the Bazel plugin writes one that imports the whole repository,
 * which in a large monorepo takes hours: wait for the user's project view instead.
 */
export function missingBazelProjectView(root: string, install: JdtlsInstall): boolean {
  return (
    install.bundles.some((jar) => /bazel/i.test(basename(jar))) &&
    BAZEL_WORKSPACE_FILES.some((name) => existsSync(join(root, name))) &&
    !existsSync(join(root, '.eclipse', '.bazelproject'))
  )
}
