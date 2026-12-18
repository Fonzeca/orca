import { ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { GitCommitCompareResult } from '../../shared/git/diff/git-diff-compare-types'
import {
  stackForBranch,
  stackLayers,
  type GhStackView,
  type StackedPr,
  type StackedPrsListResult
} from '../../shared/stacked-prs/stacked-prs'
import { ghExecFileAsync } from '../git/command-runner/hosted-cli/gh-exec-file'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { gitOptionsForWorktree } from '../git/command-runner/git-runtime-options'
import { loadCommitChanges } from '../git/source-control/comparisons/branch-change-entries'
import { resolveRefOid } from '../git/source-control/comparisons/compare-ref-oids'
import { resolveRegisteredWorktreePath } from './worktrees/removal/registered-worktree-roots-cache'
import { getLocalGitOptionsForRegisteredWorktree } from './worktrees/local-worktree-runtime-options'

const PR_FIELDS = 'number,title,url,isDraft,reviewDecision,headRefName,baseRefName'

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

// ponytail: PR branches are read from the `origin` remote; same-repo stacks only, as GitHub's own.
const originRef = (branch: string): string => `refs/remotes/origin/${branch}`

/**
 * The stack around `branch`: gh-stack's own record when it tracks one, branches not pushed yet
 * included (one `gh pr view` per PR), else the chain of the user's open PRs. Only the user's: big
 * repos have far more than a page.
 */
async function listStack(
  cwd: string,
  options: NonNullable<Parameters<typeof gitOptionsForWorktree>[1]>,
  branch: string
): Promise<StackedPr[]> {
  const gh = (args: string[]) => ghExecFileAsync(args, { cwd, wslDistro: options.wslDistro })
  try {
    const layers = stackLayers(
      JSON.parse((await gh(['stack', 'view', '--json'])).stdout) as GhStackView
    )
    if (layers.length > 0) {
      return await Promise.all(
        layers.map(async ({ branch: head, parent, pr }): Promise<StackedPr> => {
          if (pr !== null) {
            const found = JSON.parse(
              (await gh(['pr', 'view', String(pr), '--json', PR_FIELDS])).stdout
            ) as StackedPr
            // The stack's order, which local diffs follow, over a base GitHub may not have caught up on.
            return { ...found, baseRefName: parent }
          }
          const { stdout } = await gitExecFileAsync(
            ['log', '-1', '--format=%s', `refs/heads/${head}`],
            gitOptionsForWorktree(cwd, options)
          )
          return {
            number: null,
            title: stdout.trim() || head,
            url: '',
            isDraft: false,
            reviewDecision: null,
            headRefName: head,
            baseRefName: parent
          }
        })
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
        const prs = await listStack(path, options, args.branch)
        // The diffs read origin's copy of each PR branch and its parent. Only those: fetching all of
        // origin takes minutes in a big monorepo. Explicit refspecs, for single-branch clones too.
        // Branches not pushed yet are not on origin; their diffs read the local branch.
        const localOnly = new Set(
          prs.filter((pr) => pr.number === null).map((pr) => pr.headRefName)
        )
        const refs = new Set(
          prs
            .flatMap((pr) => (pr.number === null ? [] : [pr.baseRefName, pr.headRefName]))
            .filter((ref) => !localOnly.has(ref))
        )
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
        // The local branches as they are now, commits not pushed yet included; origin's copy for
        // branches not checked out here.
        const oidsOf = async (branch: string): Promise<string[]> =>
          (
            await Promise.all(
              [`refs/heads/${branch}`, originRef(branch)].map((ref) =>
                resolveRefOid(path, ref, options).catch(() => null)
              )
            )
          ).filter((oid): oid is string => oid !== null)
        const [baseOids, [headOid]] = await Promise.all([
          oidsOf(args.baseRef),
          oidsOf(args.headRef)
        ])
        if (!headOid || baseOids.length === 0) {
          throw new Error(`${headOid ? args.baseRef : args.headRef} is neither local nor on origin`)
        }
        // Three-dot, as GitHub shows a PR: only what the head adds since it left its parent. With
        // the parent both local and on origin, the newer fork point of the two.
        const { stdout } = await gitExecFileAsync(
          ['merge-base', headOid, ...baseOids],
          gitOptionsForWorktree(path, options)
        )
        const mergeBase = stdout.trim()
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
