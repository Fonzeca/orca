import { describe, expect, it } from 'vitest'
import {
  LogRing,
  nextSessionState,
  parseEclipseLog,
  sameJavaRoot,
  type JavaNavLogLine,
  type JavaNavSessionEvent,
  type JavaNavSessionState
} from './java-nav-status'

const run = (events: JavaNavSessionEvent['type'][]): JavaNavSessionState =>
  events.reduce<JavaNavSessionState>((s, type) => nextSessionState(s, { type }), 'starting')

describe('Java server state', () => {
  it('goes starting → syncing → ready on a first Bazel import', () => {
    expect(run(['import-started'])).toBe('syncing')
    expect(run(['import-started', 'ready'])).toBe('ready')
    expect(run(['ready'])).toBe('ready')
  })

  it('a resync goes back to syncing and returns to ready', () => {
    expect(run(['ready', 'resync-started'])).toBe('syncing')
    expect(run(['ready', 'resync-started', 'resync-finished'])).toBe('ready')
  })

  it('ignores events that do not apply', () => {
    expect(run(['resync-started'])).toBe('starting')
    expect(run(['ready', 'import-started'])).toBe('ready')
  })

  it('failed and stopped are final', () => {
    expect(run(['import-started', 'failed'])).toBe('failed')
    expect(run(['failed', 'ready'])).toBe('failed')
    expect(run(['ready', 'stopped', 'resync-started'])).toBe('stopped')
    expect(run(['stopped', 'failed'])).toBe('stopped')
  })
})

describe('LogRing', () => {
  const line = (n: number): JavaNavLogLine => ({
    time: n,
    level: 'info',
    source: 'orca',
    text: String(n)
  })

  it('keeps the last lines in order', () => {
    const ring = new LogRing(3)
    for (let n = 1; n <= 2; n++) {
      ring.push(line(n))
    }
    expect(ring.toArray().map((l) => l.time)).toEqual([1, 2])
    for (let n = 3; n <= 7; n++) {
      ring.push(line(n))
    }
    expect(ring.toArray().map((l) => l.time)).toEqual([5, 6, 7])
  })
})

describe('parseEclipseLog', () => {
  it('reads each message with its severity', () => {
    const log = [
      '!SESSION 2026-12-17 ---',
      '!ENTRY org.eclipse.jdt.ls.core 1 0 2026-12-17 16:36:13.535',
      '!MESSAGE Progressive import: reporting 2 new project(s)',
      '',
      '!ENTRY com.salesforce.bazel.eclipse.core 4 0 2026-12-17 16:36:13.537',
      '!MESSAGE Error synchronizing workspace',
      '!STACK 0',
      'java.lang.IllegalArgumentException: boom',
      '!ENTRY x 2 0 now',
      '!MESSAGE careful'
    ].join('\r\n')
    expect(parseEclipseLog(log)).toEqual([
      { level: 'info', text: 'Progressive import: reporting 2 new project(s)' },
      { level: 'error', text: 'Error synchronizing workspace' },
      { level: 'warn', text: 'careful' }
    ])
  })
})

describe('sameJavaRoot', () => {
  it('ignores separators, trailing slashes and Windows drive case', () => {
    expect(sameJavaRoot('/repo/a/', '/repo/a')).toBe(true)
    expect(sameJavaRoot('C:\\Repo\\A', 'c:/repo/a/')).toBe(true)
    expect(sameJavaRoot('/Repo/a', '/repo/a')).toBe(false)
  })
})
