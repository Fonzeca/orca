import type React from 'react'
import type { JavaNavStatus } from '../../../../../shared/java-nav/java-nav-status'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { JavaLogViewer } from './JavaLogViewer'
import { useNow, type JavaRootView } from './use-java-nav-status'

/** The state words of the indicator, shared by its tooltip, aria label and panel. */
export function useJavaStateLabel(): (view: JavaRootView) => string {
  const t = useTranslate()
  return (view) => {
    if (view.tone === 'off') {
      return t('components.statusBar.java.state.off', 'off')
    }
    switch (view.session?.state) {
      case 'starting':
        return t('components.statusBar.java.state.starting', 'starting')
      case 'syncing':
        return t('components.statusBar.java.state.syncing', 'syncing')
      case 'ready':
        return t('components.statusBar.java.state.ready', 'ready')
      case 'failed':
        return t('components.statusBar.java.state.failed', 'failed')
      case 'stopped':
        return t('components.statusBar.java.state.stopped', 'stopped')
      default:
        return view.tone === 'error'
          ? t('components.statusBar.java.state.unavailable', 'unavailable')
          : t('components.statusBar.java.state.notStarted', 'not started')
    }
  }
}

const elapsed = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

export function JavaStatusPanel({
  status,
  root,
  view
}: {
  status: JavaNavStatus
  root: string
  view: JavaRootView
}): React.JSX.Element {
  const t = useTranslate()
  const stateLabel = useJavaStateLabel()
  const session = view.session
  const busy = session?.state === 'starting' || session?.state === 'syncing'
  const now = useNow(busy)
  const api = window.api.javaNav
  const running = session && session.state !== 'failed' && session.state !== 'stopped'

  return (
    <div className="flex flex-col text-xs">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0">
          <div className="font-medium">Java · {stateLabel(view)}</div>
          <div className="truncate text-[11px] text-muted-foreground" title={root}>
            {root}
          </div>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {!running ? (
            <Button
              size="sm"
              variant="outline"
              disabled={!status.enabled}
              onClick={() => void api?.start(root)}
            >
              {t('components.statusBar.java.start', 'Start now')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={session?.state !== 'ready'}
            onClick={() => void api?.reimport()}
          >
            {t('components.settings.java.reimport', 'Resync projects')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void api?.restart()}>
            {t('components.settings.java.restart', 'Restart')}
          </Button>
        </div>
      </div>

      <div className="space-y-1 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
        {session ? (
          <div>
            {busy
              ? t('components.statusBar.java.elapsed', 'Running for {{time}}', {
                  time: elapsed(now - session.startedAt)
                })
              : session.readyAt
                ? t('components.statusBar.java.readyAfter', 'Ready after {{time}}', {
                    time: elapsed(session.readyAt - session.startedAt)
                  })
                : null}
            {session.projects
              ? ` · ${t('components.statusBar.java.projects', '{{count}} projects imported', { count: session.projects })}`
              : null}
          </div>
        ) : null}
        {session?.progress ? (
          <div className="break-words text-foreground">{session.progress}</div>
        ) : null}
        {busy && session?.percentage !== undefined ? (
          <div className="h-1 overflow-hidden rounded bg-muted">
            <div className="h-full bg-amber-500" style={{ width: `${session.percentage}%` }} />
          </div>
        ) : null}
        {view.message ? <div className="break-words text-red-400">{view.message}</div> : null}
        {status.install ? (
          <div className="break-all">
            jdtls {status.install.serverDir} · Java {status.install.java} ·{' '}
            {status.install.maxMemory}
          </div>
        ) : null}
      </div>

      <JavaLogViewer root={root} />
    </div>
  )
}
