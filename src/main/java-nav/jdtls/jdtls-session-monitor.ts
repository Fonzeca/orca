import { closeSync, openSync, readSync, statSync } from 'node:fs'
import {
  nextSessionState,
  parseEclipseLog,
  type JavaNavSessionEvent,
  type JavaNavSessionStatus
} from '../../../shared/java-nav/java-nav-status'
import { jdtlsLog } from './java-nav-log'

const TAIL_INTERVAL_MS = 1000
const MAX_TAIL_BYTES = 1 << 20

type Progress = {
  task?: string
  subTask?: string
  status?: string
  message?: string
  title?: string
  kind?: string
  workDone?: number
  totalWork?: number
  percentage?: number
  complete?: boolean
}

/**
 * State, progress and errors of one jdtls, for the status bar: from its LSP notifications and from
 * the tail of its .metadata/.log, where the Bazel importer reports.
 */
export class JdtlsSessionMonitor {
  readonly status: JavaNavSessionStatus
  private offset = 0
  private pending = ''
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    root: string,
    private readonly logFile: string,
    private readonly onChange: () => void
  ) {
    this.status = { root, state: 'starting', startedAt: Date.now() }
    // Earlier runs' entries are not this session's.
    this.offset = this.size()
    this.timer = setInterval(() => this.readLog(), TAIL_INTERVAL_MS)
    this.timer.unref?.()
  }

  event(event: JavaNavSessionEvent, error?: string): void {
    const state = nextSessionState(this.status.state, event)
    if (state === 'syncing' && this.status.state !== 'syncing') {
      // A new sync counts its own projects and errors.
      this.status.projects = undefined
      this.status.error = undefined
    }
    if (state === 'ready' && this.status.readyAt === undefined) {
      this.status.readyAt = Date.now()
    }
    if (state === 'ready') {
      this.status.progress = undefined
      this.status.percentage = undefined
    }
    if (error !== undefined) {
      this.status.error = error
    }
    this.status.state = state
    if (state === 'failed' || state === 'stopped') {
      this.readLog()
      this.stop()
    }
    this.onChange()
  }

  /** language/status, language/progressReport and $/progress. */
  notification(method: string, params: unknown): void {
    const p = (params ?? {}) as Progress & { type?: string; value?: Progress }
    if (method === 'language/status' && p.message && p.type !== 'ServiceReady') {
      this.setProgress(p.message)
    } else if (method === 'language/progressReport') {
      const done = p.complete === true
      const text = [p.task, p.status ?? p.subTask].filter(Boolean).join(': ')
      const pct =
        !done && p.totalWork ? Math.round(((p.workDone ?? 0) / p.totalWork) * 100) : undefined
      this.setProgress(done ? undefined : text, pct)
    } else if (method === '$/progress' && p.value) {
      const v = p.value
      const done = v.kind === 'end'
      this.setProgress(
        done ? undefined : [v.title, v.message].filter(Boolean).join(': '),
        v.percentage
      )
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private setProgress(text: string | undefined, percentage?: number): void {
    if (this.status.progress === text && this.status.percentage === percentage) {
      return
    }
    this.status.progress = text || undefined
    this.status.percentage = percentage
    this.onChange()
  }

  private size(): number {
    try {
      return statSync(this.logFile).size
    } catch {
      return 0
    }
  }

  private readLog(): void {
    const size = this.size()
    if (size < this.offset) {
      // Rotated: jdtls started a new .log.
      this.offset = 0
    }
    if (size === this.offset) {
      return
    }
    const length = Math.min(size - this.offset, MAX_TAIL_BYTES)
    const buffer = Buffer.alloc(length)
    let fd: number | null = null
    try {
      fd = openSync(this.logFile, 'r')
      readSync(fd, buffer, 0, length, this.offset)
    } catch {
      return
    } finally {
      if (fd !== null) {
        closeSync(fd)
      }
    }
    this.offset += length
    const text = this.pending + buffer.toString('utf8')
    const cut = text.lastIndexOf('\n') + 1
    this.pending = text.slice(cut)
    for (const entry of parseEclipseLog(text.slice(0, cut))) {
      jdtlsLog(this.status.root, entry.level, entry.text)
      this.onLogEntry(entry.level, entry.text)
    }
  }

  /** What the Bazel importer says about its sync. */
  private onLogEntry(level: 'info' | 'warn' | 'error', text: string): void {
    const busy = this.status.state === 'starting' || this.status.state === 'syncing'
    const projects = /Progressive import: reporting (\d+) new project/.exec(text)
    if (/^(Importing Bazel workspace|Synchronizing workspace)/.test(text)) {
      if (this.status.state === 'starting') {
        this.event({ type: 'import-started' })
      }
      this.setProgress(text)
    } else if (projects) {
      this.status.projects = (this.status.projects ?? 0) + Number(projects[1])
      this.status.progress = busy ? text : this.status.progress
      this.onChange()
    } else if (/^Synchronization of workspace .* finished successfully/.test(text)) {
      this.status.error = undefined
      this.setProgress(busy ? text : undefined)
    } else if (level === 'error' && /bazel|synchroniz|project view|import/i.test(text)) {
      this.status.error = text
      this.onChange()
    }
  }
}
