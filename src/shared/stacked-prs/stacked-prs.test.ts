import { describe, expect, it } from 'vitest'
import { formatDiffComments } from '../file-review/diff-comments-format'
import { stackForBranch, stackLayers, type StackedPr } from './stacked-prs'

const pr = (number: number, baseRefName: string, headRefName: string): StackedPr => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  isDraft: false,
  reviewDecision: null,
  headRefName,
  baseRefName
})

const numbers = (prs: StackedPr[]): (number | null)[] => prs.map((p) => p.number)

describe('stackForBranch', () => {
  const prs = [pr(3, 'b', 'c'), pr(1, 'main', 'a'), pr(9, 'main', 'other'), pr(2, 'a', 'b')]

  it('orders the chain from the trunk up, from any branch in it', () => {
    expect(numbers(stackForBranch(prs, 'a'))).toEqual([1, 2, 3])
    expect(numbers(stackForBranch(prs, 'b'))).toEqual([1, 2, 3])
    expect(numbers(stackForBranch(prs, 'c'))).toEqual([1, 2, 3])
  })

  it('is a single PR when nothing stacks on it, and empty without a PR', () => {
    expect(numbers(stackForBranch(prs, 'other'))).toEqual([9])
    expect(stackForBranch(prs, 'main')).toEqual([])
  })

  it('follows the lowest-numbered PR on a fork and survives cycles', () => {
    expect(numbers(stackForBranch([...prs, pr(7, 'a', 'b2')], 'a'))).toEqual([1, 2, 3])
    expect(numbers(stackForBranch([pr(1, 'y', 'x'), pr(2, 'x', 'y')], 'x'))).toEqual([2, 1])
  })
})

describe('review notes on a stacked PR', () => {
  it('name the PR, its branch and parent before the file', () => {
    const text = formatDiffComments([
      {
        id: '1',
        worktreeId: 'w',
        filePath: 'src/Greeter.java',
        source: 'diff',
        lineNumber: 8,
        body: 'Rename farewell',
        createdAt: 0,
        side: 'modified',
        stackedPr: { number: 12, url: 'https://x/pull/12', headRef: 'feat-b', baseRef: 'feat-a' }
      }
    ])
    expect(text).toBe(
      [
        'Stacked PR: #12 (branch feat-b, diff against feat-a) https://x/pull/12',
        'File: src/Greeter.java',
        'Line: 8',
        'User comment: "Rename farewell"'
      ].join('\n')
    )
  })
})

describe('stackLayers', () => {
  it('keeps the unmerged branches of a gh stack view, pushed or not, each on the one below', () => {
    const view = {
      trunk: 'main',
      branches: [
        { name: 'feat/one', isMerged: true, pr: { number: 11, state: 'MERGED' } },
        { name: 'feat/two', pr: { number: 12, state: 'OPEN' } },
        { name: 'feat/three', pr: null },
        { name: 'feat/four', pr: { number: 14, state: 'OPEN' } }
      ]
    }
    expect(stackLayers(view)).toEqual([
      { branch: 'feat/two', parent: 'main', pr: 12 },
      { branch: 'feat/three', parent: 'feat/two', pr: null },
      { branch: 'feat/four', parent: 'feat/three', pr: 14 }
    ])
  })
})

describe('review notes on a branch not pushed yet', () => {
  it('name the branch and its parent, with no PR', () => {
    const [line] = formatDiffComments([
      {
        id: '1',
        worktreeId: 'w',
        filePath: 'src/Greeter.java',
        source: 'diff',
        lineNumber: 8,
        body: 'x',
        createdAt: 0,
        side: 'modified',
        stackedPr: { number: null, url: '', headRef: 'feat-c', baseRef: 'feat-b' }
      }
    ]).split('\n')
    expect(line).toBe('Stacked branch (not pushed yet): feat-c (diff against feat-b)')
  })
})
