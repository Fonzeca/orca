import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { javaNavLog } from './java-nav-log'
import { javaNavSettings, type JdtlsInstall } from './jdtls-install'

const BAZEL_WORKSPACE_FILES = ['MODULE.bazel', 'WORKSPACE', 'WORKSPACE.bazel', 'REPO.bazel']

const PROJECT_VIEW = join('.eclipse', '.bazelproject')

/** The main checkout of a linked worktree, whose `.git` file points into the main `.git`; else null. */
export function mainCheckoutOf(root: string): string | null {
  try {
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(root, '.git'), 'utf8'))?.[1]?.trim()
    if (!gitdir) {
      return null
    }
    const linked = resolve(root, gitdir)
    const common = resolve(linked, readFileSync(join(linked, 'commondir'), 'utf8').trim())
    return basename(common) === '.git' ? dirname(common) : null
  } catch {
    // A main checkout (.git is a folder), or not git at all.
    return null
  }
}

/**
 * A project view for a worktree without one: a copy of the main checkout's (`.eclipse` is usually
 * gitignored, so new worktrees lack it), else Settings → Java's default. Copied once, not kept in sync.
 */
export function provideBazelProject(root: string): boolean {
  const main = mainCheckoutOf(root)
  const source = main && existsSync(join(main, PROJECT_VIEW)) ? join(main, PROJECT_VIEW) : null
  const text = javaNavSettings().defaultBazelProject
  if (!source && !text?.trim()) {
    return false
  }
  try {
    mkdirSync(join(root, '.eclipse'), { recursive: true })
    // Exclusive: never overwrite one the user wrote meanwhile.
    if (source) {
      copyFileSync(source, join(root, PROJECT_VIEW), constants.COPYFILE_EXCL)
      javaNavLog('info', `copied .eclipse/.bazelproject from the main checkout ${main}`, root)
    } else {
      writeFileSync(join(root, PROJECT_VIEW), `${text?.trimEnd()}\n`, { flag: 'wx' })
      javaNavLog('info', 'wrote the default .eclipse/.bazelproject from Settings → Java', root)
    }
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
