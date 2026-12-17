import { useEffect, useState } from 'react'
import {
  sameJavaRoot,
  type JavaNavSessionStatus,
  type JavaNavStatus
} from '../../../../../shared/java-nav/java-nav-status'

/** The current time, ticking every `everyMs` while `active`. */
export function useNow(active: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(id)
  }, [active, everyMs])
  return now
}

/** The Java language servers' state, kept current by main's pushes. */
export function useJavaNavStatus(): JavaNavStatus | null {
  const [status, setStatus] = useState<JavaNavStatus | null>(null)
  useEffect(() => {
    const api = window.api.javaNav
    if (!api) {
      return
    }
    let live = true
    void api.status().then((next) => live && setStatus(next))
    const unsubscribe = api.onStatus((next) => live && setStatus(next))
    return () => {
      live = false
      unsubscribe()
    }
  }, [])
  return status
}

export type JavaRootView = {
  session: JavaNavSessionStatus | null
  /** Why this root shows no server: engine off, install problem, or a notice for the root. */
  message: string | null
  tone: 'off' | 'idle' | 'busy' | 'ready' | 'error'
}

/** What the status bar shows for one worktree. */
export function javaRootView(status: JavaNavStatus, root: string): JavaRootView {
  const session = status.sessions.find((s) => sameJavaRoot(s.root, root)) ?? null
  const notice = status.notices.find((n) => sameJavaRoot(n.root, root))
  if (!status.enabled) {
    return { session: null, message: null, tone: 'off' }
  }
  if (session) {
    const tone =
      session.state === 'ready'
        ? 'ready'
        : session.state === 'failed'
          ? 'error'
          : session.state === 'stopped'
            ? 'idle'
            : 'busy'
    return { session, message: session.error ?? null, tone }
  }
  if (status.problem) {
    return { session: null, message: status.problem, tone: 'error' }
  }
  return { session: null, message: notice?.message ?? null, tone: 'idle' }
}
