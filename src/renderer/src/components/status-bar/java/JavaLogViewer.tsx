import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  JavaNavLogLevel,
  JavaNavLogLine
} from '../../../../../shared/java-nav/java-nav-status'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const POLL_MS = 1000
const SHOWN_LINES = 500
const LEVELS: (JavaNavLogLevel | 'all')[] = ['all', 'info', 'warn', 'error']
const RANK: Record<JavaNavLogLevel, number> = { info: 0, warn: 1, error: 2 }

const formatLine = (line: JavaNavLogLine): string =>
  `${new Date(line.time).toLocaleTimeString()} ${line.level.toUpperCase().padEnd(5)} ${line.source === 'jdtls' ? 'jdtls' : 'orca '} ${line.text}`

/** Orca's [java-nav] lines and jdtls' .metadata/.log for one worktree, refreshed while shown. */
export function JavaLogViewer({ root }: { root: string }): React.JSX.Element {
  const t = useTranslate()
  const [lines, setLines] = useState<JavaNavLogLine[]>([])
  const [level, setLevel] = useState<JavaNavLogLevel | 'all'>('all')
  const box = useRef<HTMLPreElement>(null)
  const pinned = useRef(true)

  useEffect(() => {
    const api = window.api.javaNav
    if (!api) {
      return
    }
    let live = true
    const load = (): void => {
      void api.logs(root).then((next) => live && setLines(next))
    }
    load()
    const id = setInterval(load, POLL_MS)
    return () => {
      live = false
      clearInterval(id)
    }
  }, [root])

  const shown = lines
    .filter((line) => level === 'all' || RANK[line.level] >= RANK[level])
    .slice(-SHOWN_LINES)
  const text = shown.map(formatLine).join('\n')

  // Follow new lines unless the user scrolled up to read.
  useLayoutEffect(() => {
    if (box.current && pinned.current) {
      box.current.scrollTop = box.current.scrollHeight
    }
  }, [text])

  const levelLabel = (l: JavaNavLogLevel | 'all'): string =>
    l === 'all'
      ? t('components.statusBar.java.logs.all', 'All')
      : l === 'info'
        ? t('components.statusBar.java.logs.info', 'Info+')
        : l === 'warn'
          ? t('components.statusBar.java.logs.warn', 'Warnings+')
          : t('components.statusBar.java.logs.error', 'Errors')

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1">
          {LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              className={cn(
                'rounded px-1.5 py-0.5 text-[11px]',
                level === l
                  ? 'bg-accent text-foreground'
                  : 'text-muted-foreground hover:bg-accent/60'
              )}
              onClick={() => setLevel(l)}
            >
              {levelLabel(l)}
            </button>
          ))}
        </div>
        <div className="flex gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void navigator.clipboard.writeText(text)}
          >
            {t('components.statusBar.java.logs.copy', 'Copy')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void window.api.javaNav?.openLogs(root)}>
            {t('components.statusBar.java.logs.open', 'Open logs folder')}
          </Button>
        </div>
      </div>
      <pre
        ref={box}
        onScroll={(event) => {
          const el = event.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16
        }}
        className="h-64 select-text overflow-auto whitespace-pre-wrap break-all rounded bg-muted/40 p-2 font-mono text-[10.5px] leading-snug"
      >
        {text || t('components.statusBar.java.logs.empty', 'No log lines yet.')}
      </pre>
    </div>
  )
}
