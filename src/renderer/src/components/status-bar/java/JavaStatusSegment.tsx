import React, { useState } from 'react'
import { Coffee } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../composition/status-bar-context-menu-policy'
import { JavaStatusPanel, useJavaStateLabel } from './JavaStatusPanel'
import { javaRootView, useJavaNavStatus, useNow, type JavaRootView } from './use-java-nav-status'

const DOT_CLASS: Record<JavaRootView['tone'], string> = {
  off: 'bg-muted-foreground/40',
  idle: 'bg-muted-foreground/60',
  busy: 'bg-amber-500 animate-pulse',
  ready: 'bg-emerald-500',
  error: 'bg-red-500'
}

/** Status bar dot for the active worktree's Java language server; click for details and logs. */
export function JavaStatusSegment(): React.JSX.Element | null {
  const t = useTranslate()
  const status = useJavaNavStatus()
  const worktree = useActiveWorktree()
  const root = worktree?.path
  const worktreeId = worktree?.id
  // Shown once the worktree has Java open, or already has a server (or a reason it has none).
  const javaOpen = useAppStore((state) =>
    state.openFiles.some((f) => f.worktreeId === worktreeId && f.filePath.endsWith('.java'))
  )
  const stateLabel = useJavaStateLabel()
  const [open, setOpen] = useState(false)
  // Coarse: only the tooltip's "started N s ago" reads it.
  const now = useNow(Boolean(status?.sessions.length), 5000)
  if (!status || !root) {
    return null
  }
  const view = javaRootView(status, root)
  if (!view.session && !javaOpen && view.message === null) {
    return null
  }
  const label = stateLabel(view)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
              aria-label={t('components.statusBar.java.aria', 'Java: {{state}}', { state: label })}
            >
              <Coffee className="size-3 text-muted-foreground" />
              <span className={cn('size-1.5 rounded-full', DOT_CLASS[view.tone])} />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6} className="max-w-sm">
          <div className="space-y-0.5 text-left">
            <div className="font-medium">Java · {label}</div>
            <div className="break-all opacity-80">{root}</div>
            {status.install ? (
              <div className="break-all opacity-80">
                jdtls {status.install.serverDir} · Java {status.install.java} ·{' '}
                {status.install.maxMemory}
              </div>
            ) : null}
            {view.session ? (
              <div className="opacity-80">
                {t('components.statusBar.java.started', 'Started {{seconds}} s ago', {
                  seconds: Math.max(0, Math.round((now - view.session.startedAt) / 1000))
                })}
              </div>
            ) : null}
            {view.session?.progress ? (
              <div className="opacity-80">{view.session.progress}</div>
            ) : null}
            {view.message ? <div className="text-red-400">{view.message}</div> : null}
          </div>
        </TooltipContent>
      </Tooltip>
      {open ? (
        <PopoverContent
          side="top"
          align="end"
          sideOffset={8}
          {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
          className="w-[36rem] max-w-[calc(100vw-2rem)] p-0"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <JavaStatusPanel status={status} root={root} view={view} />
        </PopoverContent>
      ) : null}
    </Popover>
  )
}
