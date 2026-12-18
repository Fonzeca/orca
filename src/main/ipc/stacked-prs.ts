import { ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { GitCommitCompareResult } from '../../shared/git/diff/git-diff-compare-types'
import {
  openStackPrNumbers,
  stackForBranch,
  type GhStackView,
  type StackedPr,
  type StackedPrsListResult
} from '../../shared/stacked-prs/stacked-prs'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../git/command-runner/git-runtime-options'
import { loadCommitChanges } from '../git/source-control/comparisons/branch-change-entries'
import { resolveMergeBase, resolveRefOid } from '../git/source-control/comparisons/compare-ref-oids'
import { resolveRegisteredWorktreePath } from './worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from './worktrees/local-worktree-runtime-options'

const PR_FIELDS = 'number,title,url,isDraft,reviewDecision,headRefName,baseRefName'

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

// ponytail: PR branches are read from the `origin` remote; same-repo stacks only, as GitHub's own.
const originRef = (branch: string): string => `refs/remotes/origin/${branch}`

/**
 * The stack around `branch`: gh-stack's own record when it tracks one (one `gh pr view` per PR),
 * else the chain of the user's open PRs. Only the user's: big repos have far more than a page.
 */
async function listStack(cwd: string, wslDistro: string | undefined, branch: string) {
  const gh = (args: string[]) => ghExecFileAsync(args, { cwd, wslDistro })
  try {
    const numbers = openStackPrNumbers(
      JSON.parse((await gh(['stack', 'view', '--json'])).stdout) as GhStackView
    )
    if (numbers.length > 0) {
      return await Promise.all(
        numbers.map(
          async (number) =>
            JSON.parse(
              (await gh(['pr', 'view', String(number), '--json', PR_FIELDS])).stdout
            ) as StackedPr
        )
      )
    }
  } catch {
    // No gh-stack extension, or the branch is in none of its stacks.
  }
  const { stdout } = await gh([
    'pr',
    'list',
    '--state',
    'open',
    '--author',
    '@me',
    '--limit',
    '200',
    '--json',
    PR_FIELDS
  ])
  return stackForBranch(JSON.parse(stdout) as StackedPr[], branch)
}

export function registerStackedPrsHandlers(store: Store): void {
  const worktree = async (requestedPath: string) => {
    const path = await resolveRegisteredWorktreePath(requestedPath, store)
    const options = getLocalGitOptionsForRegisteredWorktree(store, requestedPath, path)
    return { path, options }
  }

  ipcMain.handle(
    'stackedPrs:list',
    async (
      _event,
      args: { worktreePath: string; branch: string }
    ): Promise<StackedPrsListResult> => {
      try {
        const { path, options } = await worktree(args.worktreePath)
        // gh reads the repo from the worktree's remotes and uses the user's own login.
        const prs = await listStack(path, options.wslDistro, args.branch)
        // The diffs read origin's copy of each PR branch and its parent. Only those: fetching all of
        // origin takes minutes in a big monorepo. Explicit refspecs, for single-branch clones too.
        const refs = new Set(prs.flatMap((pr) => [pr.baseRefName, pr.headRefName]))
        if (refs.size > 0) {
          await gitExecFileAsync(
            [
              'fetch',
              '--quiet',
              'origin',
              ...[...refs].map((ref) => `+refs/heads/${ref}:${originRef(ref)}`)
            ],
            gitOptionsForWorktree(path, options)
          )
        }
        return { prs }
      } catch (error) {
        return { prs: [], error: errorText(error) }
      }
    }
  )

  ipcMain.handle(
    'stackedPrs:compare',
    async (
      _event,
      args: { worktreePath: string; baseRef: string; headRef: string }
    ): Promise<GitCommitCompareResult> => {
      const summary = {
        commitOid: '',
        parentOid: null as string | null,
        compareRef: args.headRef,
        baseRef: args.baseRef,
        changedFiles: 0,
        status: 'ready' as GitCommitCompareResult['summary']['status']
      }
      try {
        const { path, options } = await worktree(args.worktreePath)
        const [baseOid, headOid] = await Promise.all([
          resolveRefOid(path, originRef(args.baseRef), options),
          resolveRefOid(path, originRef(args.headRef), options)
        ])
        // Three-dot, as GitHub shows a PR: only what the head adds since it left its parent.
        const mergeBase = await resolveMergeBase(path, baseOid, headOid, options)
        const entries = await loadCommitChanges(path, mergeBase, headOid, options)
        return {
          summary: {
            ...summary,
            commitOid: headOid,
            parentOid: mergeBase,
            changedFiles: entries.length
          },
          entries
        }
      } catch (error) {
        return {
          summary: { ...summary, status: 'error', errorMessage: errorText(error) },
          entries: []
        }
      }
    }
  )
}
