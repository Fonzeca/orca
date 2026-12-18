import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ExternalLink, GitBranch, Layers, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import type { StackedPr } from '../../../../../shared/stacked-prs/stacked-prs'

const shortBranch = (ref: string | undefined): string => (ref ?? '').replace(/^refs\/heads\//, '')

// The last stack found per worktree and branch, kept across restarts: listing runs gh once per PR
// and fetches from origin, so it only runs again on Refresh (or when nothing is saved yet).
const cacheKey = (worktreePath: string, branch: string): string =>
  `orca.stackedPrs:${worktreePath}:${branch}`

const savedStack = (key: string): StackedPr[] | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
    return Array.isArray(saved) ? (saved as StackedPr[]) : null
  } catch {
    return null
  }
}

/**
 * The open PRs stacked around the workspace's branch. Picking one shows what it changes against the PR
 * below it (its parent), read from git without touching the workspace's checkout.
 */
export default function StackPanel(): React.JSX.Element {
  const t = useTranslate()
  const worktree = useActiveWorktree()
  const worktreeId = worktree?.id
  const worktreePath = worktree?.path
  const branch = shortBranch(worktree?.branch)
  const [stack, setStack] = useState<StackedPr[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [reloads, setReloads] = useState(0)
  const forceReload = useRef(false)

  useEffect(() => {
    const api = window.api.stackedPrs
    if (!api || !worktreePath || !branch) {
      return
    }
    const key = cacheKey(worktreePath, branch)
    const saved = forceReload.current ? null : savedStack(key)
    forceReload.current = false
    setError(null)
    if (saved) {
      setStack(saved)
      return
    }
    let live = true
    setStack(null)
    void api.list({ worktreePath, branch }).then((result) => {
      if (!result.error) {
        localStorage.setItem(key, JSON.stringify(result.prs))
      }
      if (live) {
        setStack(result.prs)
        setError(result.error ?? null)
      }
    })
    return () => {
      live = false
    }
  }, [worktreePath, branch, reloads])

  const openDiff = useCallback(
    async (pr: StackedPr) => {
      const api = window.api.stackedPrs
      if (!api || !worktreeId || !worktreePath) {
        return
      }
      setSelected(pr.headRefName)
      setOpening(pr.headRefName)
      try {
        const { summary, entries } = await api.compare({
          worktreePath,
          baseRef: pr.baseRefName,
          headRef: pr.headRefName
        })
        if (summary.status !== 'ready') {
          toast.error(summary.errorMessage ?? `Could not compare ${pr.headRefName}`)
          return
        }
        // Travels with the tab into its snapshot, so notes left on it name this PR.
        const compare = {
          ...summary,
          stackedPr: {
            number: pr.number,
            url: pr.url,
            headRef: pr.headRefName,
            baseRef: pr.baseRefName
          }
        }
        useAppStore
          .getState()
          .openCommitAllDiffs(worktreeId, worktreePath, compare, entries, pr.title)
      } finally {
        setOpening(null)
      }
    },
    [worktreeId, worktreePath]
  )

  const header = (
    <div className="flex items-center justify-between px-3 py-2">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {t('auto.components.right.sidebar.index.stack', 'Stacked PRs')}
      </span>
      <Button
        variant="ghost"
        size="xs"
        aria-label={t('auto.components.right.sidebar.stack.refresh', 'Refresh')}
        onClick={() => {
          forceReload.current = true
          setReloads((n) => n + 1)
        }}
      >
        <RefreshCw className={cn(stack === null && !error && 'animate-spin')} />
      </Button>
    </div>
  )

  const message = (text: string): React.JSX.Element => (
    <div className="flex flex-col h-full">
      {header}
      <div className="flex flex-col items-center px-4 pt-8 text-center text-muted-foreground">
        <Layers size={28} className="mb-3 opacity-50" />
        <p className="text-sm break-words">{text}</p>
      </div>
    </div>
  )

  if (!window.api.stackedPrs || !worktreePath || !branch) {
    return message(
      t('auto.components.right.sidebar.stack.noBranch', 'Open a workspace on a branch.')
    )
  }
  if (error) {
    return message(error)
  }
  if (stack === null) {
    return message(t('auto.components.right.sidebar.stack.loading', 'Looking for open PRs…'))
  }
  if (stack.length === 0) {
    return message(
      t('auto.components.right.sidebar.stack.empty', 'No open PR for {{branch}}.', { branch })
    )
  }

  // Top of the stack first, as stacking tools draw it; the trunk it sits on closes the list.
  const rows = stack.toReversed()
  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {header}
      <ul className="flex flex-col px-1.5 pb-2">
        {rows.map((pr) => {
          const here = pr.headRefName === branch
          return (
            <li key={pr.headRefName}>
              <div
                role="button"
                tabIndex={0}
                onClick={() => void openDiff(pr)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void openDiff(pr)
                  }
                }}
                title={t(
                  'auto.components.right.sidebar.stack.rowTitleBranch',
                  'Show {{branch}} against {{base}}',
                  { branch: pr.headRefName, base: pr.baseRefName }
                )}
                className={cn(
                  'group flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent',
                  selected === pr.headRefName && 'bg-accent'
                )}
              >
                <span
                  className={cn(
                    'mt-1 size-2 shrink-0 rounded-full border border-muted-foreground',
                    here && 'border-primary bg-primary'
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 text-sm">
                    {pr.number === null ? (
                      <span className="shrink-0 rounded border border-dashed px-1 text-2xs text-muted-foreground">
                        {t('auto.components.right.sidebar.stack.local', 'not pushed')}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">#{pr.number}</span>
                    )}
                    <span className="truncate">{pr.title}</span>
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <GitBranch className="size-3 shrink-0" />
                    <span className="truncate">{pr.headRefName}</span>
                    {pr.isDraft && (
                      <span className="rounded border px-1 text-2xs">
                        {t('auto.components.right.sidebar.stack.draft', 'Draft')}
                      </span>
                    )}
                    {here && (
                      <span className="rounded border border-primary px-1 text-2xs text-primary">
                        {t('auto.components.right.sidebar.stack.checkedOut', 'checked out')}
                      </span>
                    )}
                    {opening === pr.headRefName && <RefreshCw className="size-3 animate-spin" />}
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="xs"
                  className={cn('opacity-0 group-hover:opacity-100', !pr.url && 'invisible')}
                  disabled={!pr.url}
                  aria-label={t(
                    'auto.components.right.sidebar.stack.openOnGitHub',
                    'Open on GitHub'
                  )}
                  onClick={(event) => {
                    event.stopPropagation()
                    void window.api.shell.openUrl(pr.url)
                  }}
                >
                  <ExternalLink />
                </Button>
              </div>
            </li>
          )
        })}
        <li className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
          <GitBranch className="size-3" />
          {stack[0]!.baseRefName}
        </li>
      </ul>
    </div>
  )
}
