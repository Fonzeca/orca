import type { GitCommitCompareResult } from '../git/diff/git-diff-compare-types'

/** An open PR as `gh pr list --json` reports it. */
export type StackedPr = {
  number: number
  title: string
  url: string
  isDraft: boolean
  reviewDecision: string | null
  headRefName: string
  baseRefName: string
}

/** The stacked PR a diff tab (and the review notes left on it) belongs to. */
export type StackedPrRef = {
  number: number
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
  branches: { name: string; pr?: { number: number; state: string } | null }[]
}

/** The open PRs of the stack gh-stack tracks for the checked-out branch, bottom first. */
export const openStackPrNumbers = (view: GhStackView): number[] =>
  view.branches.flatMap((branch) => (branch.pr?.state === 'OPEN' ? [branch.pr.number] : []))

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
      .sort((a, b) => a.number - b.number)[0]
  for (let next = above(current.headRefName); next; next = above(next.headRefName)) {
    stack.push(next)
    seen.add(next.number)
  }
  return stack
}
