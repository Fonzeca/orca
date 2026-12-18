import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { mainCheckoutOf, provideBazelProject } from './jdtls-bazel-project-view'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bazel-view-')))
const main = join(dir, 'main')
const linked = join(dir, 'linked')
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd })

mkdirSync(main)
git(main, 'init', '-q')
git(main, 'commit', '-q', '--allow-empty', '-m', 'init')
git(main, 'worktree', 'add', '-q', linked)
mkdirSync(join(main, '.eclipse'))
writeFileSync(join(main, '.eclipse', '.bazelproject'), 'directories:\n  app\n')

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('a linked worktree without a project view', () => {
  it('finds its main checkout, and none for the main checkout itself', () => {
    expect(mainCheckoutOf(linked)).toBe(main)
    expect(mainCheckoutOf(main)).toBeNull()
  })

  it("gets a copy of the main checkout's, and keeps its own once written", () => {
    expect(provideBazelProject(linked)).toBe(true)
    const copied = join(linked, '.eclipse', '.bazelproject')
    expect(readFileSync(copied, 'utf8')).toBe('directories:\n  app\n')
    writeFileSync(copied, 'directories:\n  mine\n')
    expect(provideBazelProject(linked)).toBe(false)
    expect(readFileSync(copied, 'utf8')).toBe('directories:\n  mine\n')
  })
})
