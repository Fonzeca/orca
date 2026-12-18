import type { GitCommitCompareResult } from '../git/diff/git-diff-compare-types'

/**
 * An open PR as `gh pr list --json` reports it, or a branch of a gh-stack stack with no PR yet
 * (`number` null, `url` empty): it exists only locally until pushed.
 */
export type StackedPr = {
  number: number | null
  title: string
  url: string
  isDraft: boolean
  reviewDecision: string | null
  headRefName: string
  baseRefName: string
}

/** The stacked PR a diff tab (and the review notes left on it) belongs to. */
export type StackedPrRef = {
  number: number | null
  url: string
  headRef: string
  baseRef: string
}

export type StackedPrsListResult = { prs: StackedPr[]; error?: string }

export type StackedPrsApi = {
  /** Open PRs chained through base → head around `branch`, bottom (on the trunk) first. */
  list: (args: { worktreePath: string; branch: string }) => Promise<StackedPrsListResult>
  /** Files a PR changes against its parent, read from the fetched origin refs (no checkout). */
  compare: (args: {
    worktreePath: string
    baseRef: string
    headRef: string
  }) => Promise<GitCommitCompareResult>
}

/** What `gh stack view --json` (github/gh-stack) needs here: the stack's branches, bottom first. */
export type GhStackView = {
  trunk: string
  branches: {
    name: string
    isMerged?: boolean
    pr?: { number: number; state: string } | null
  }[]
}

export type StackLayer = { branch: string; parent: string; pr: number | null }

/**
 * The unmerged branches of the stack gh-stack tracks for the checked-out branch, bottom first, each
 * on the one below it (the lowest on the trunk). Branches without a PR are kept: not pushed yet.
 */
export function stackLayers(view: GhStackView): StackLayer[] {
  const layers: StackLayer[] = []
  for (const branch of view.branches) {
    if (branch.isMerged || (branch.pr && branch.pr.state !== 'OPEN')) {
      continue
    }
    layers.push({
      branch: branch.name,
      parent: layers.at(-1)?.branch ?? view.trunk,
      pr: branch.pr?.number ?? null
    })
  }
  return layers
}

/** How a stacked PR is named in tabs and notes: its number, or its branch while it has no PR. */
export const stackedPrLabel = (pr: { number: number | null; headRef: string }): string =>
  pr.number === null ? pr.headRef : `PR #${pr.number}`

/**
 * The chain of open PRs through `branch`: down through each PR's base while another PR heads it,
 * up through PRs based on each head. GitHub's native stacks chain the same way.
 */
export function stackForBranch(prs: readonly StackedPr[], branch: string): StackedPr[] {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]))
  const current = byHead.get(branch)
  if (!current) {
    return []
  }
  const stack = [current]
  const seen = new Set([current.number])
  for (let below = byHead.get(current.baseRefName); below && !seen.has(below.number);) {
    stack.unshift(below)
    seen.add(below.number)
    below = byHead.get(below.baseRefName)
  }
  // ponytail: a branch with several PRs on top follows the lowest-numbered one; show a tree if stacks fork.
  const above = (head: string): StackedPr | undefined =>
    prs
      .filter((pr) => pr.baseRefName === head && !seen.has(pr.number))
      .sort((a, b) => (a.number ?? 0) - (b.number ?? 0))[0]
  for (let next = above(current.headRefName); next; next = above(next.headRefName)) {
    stack.push(next)
    seen.add(next.number)
  }
  return stack
}
