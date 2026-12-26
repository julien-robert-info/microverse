import type { EngineInterface } from 'claude-code'

import type {
  BoardData,
  ErrorJson,
  HeldQuota,
  LightRateLimit,
  QuotaCounter,
  QuotaJson,
  QuotaMetered,
  QuotaRead,
  QuotaSent,
} from '../../types/board'
import { samePath } from './sensors'

const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/
const RESEND_MS = 5 * 60_000
const WRITE_TIMEOUT_MS = 10_000

type Window = { used: number; resetsAt: number }

export type QuotaReading = {
  // What statusline.js reads on stdin.
  payload: {
    session_id: string
    rate_limits: Record<string, { used_percentage: number; resets_at: number }>
  }
  // The same figures as the state keeps them (resets in seconds).
  sent: Omit<QuotaSent, 'at'>
}

const windowOf = (
  limits: { kind: string; percentUsed: number; resetsAt?: string }[],
  kind: string,
): Window | null => {
  const found = limits.find(limit => limit.kind === kind)
  // statusline.js multiplies by 1000: seconds here. A window with no usable
  // reset is left out, never written as 0.
  const resetsAt = Date.parse(found?.resetsAt ?? '') / 1000
  if (found === undefined || !Number.isFinite(found.percentUsed) || !Number.isFinite(resetsAt)) {
    return null
  }

  return { used: found.percentUsed, resetsAt }
}

// The counters of the session as statusline.js takes them, or null when there
// is nothing to record. `spend_limit` is not a counter of the launch pace.
export async function readQuota($: EngineInterface): Promise<QuotaReading | null> {
  const { rateLimits } = await $.session.usage()
  const five = windowOf(rateLimits ?? [], 'five_hour')
  const week = windowOf(rateLimits ?? [], 'seven_day')
  if (five === null && week === null) {
    return null
  }
  const sessionId = await $.session.id()
  if (!SESSION_ID.test(sessionId)) {
    return null
  }
  const limit = (window: Window) => ({
    used_percentage: window.used,
    resets_at: window.resetsAt,
  })

  return {
    payload: {
      session_id: sessionId,
      rate_limits: {
        ...(five !== null && { five_hour: limit(five) }),
        ...(week !== null && { seven_day: limit(week) }),
      },
    },
    sent: { five, week },
  }
}

const same = (a: Window | null, b: Window | null) =>
  a === null || b === null ? a === b : a.used === b.used && a.resetsAt === b.resetsAt

// A repeated, unchanged reading would make `at` look recent while the counters
// are not: it goes out only on a change or after RESEND_MS.
export const isDue = (
  previous: QuotaSent | null,
  next: Omit<QuotaSent, 'at'>,
  now: number,
): boolean =>
  previous === null ||
  !same(previous.five, next.five) ||
  !same(previous.week, next.week) ||
  now - previous.at >= RESEND_MS ||
  now < previous.at

// The write goes through statusline.js: it owns the atomic file and the
// history, and `$.fs.write` cannot append. Throws when the run fails.
export async function sendQuota($: EngineInterface, payload: QuotaReading['payload']) {
  const run = await $.process.run(['node', `${$.plugin.root}/scripts/statusline.js`], {
    stdin: JSON.stringify(payload),
    timeoutMs: WRITE_TIMEOUT_MS,
  })
  if (run.exitCode !== 0) {
    throw new Error(`exit ${run.exitCode}`)
  }
}

// Same as `STALE_FIVE_HOUR` in scripts/orch-lib.js: under it, a counter reading
// is as good as a live one and says nothing about its age.
export const STALE_READING_MS = 15 * 60_000

export type Reading = {
  percent: number
  resetsAt: number | undefined
  source: 'live' | 'counter'
  // Milliseconds since the reading was taken; 0 for a live one.
  age: number
}

const LIVE_KIND = { five: 'five_hour', week: 'seven_day' } as const

// One window's reading, the same for the Cockpit and Usage: the live rate
// limit when it has a finite percentage, else the counter `orch-status` kept.
// This is the only place `resetsAt` goes from ISO to milliseconds.
export const readingOf = (
  live: LightRateLimit[],
  kind: 'five' | 'week',
  counter: QuotaCounter | undefined,
  now: number,
): Reading | undefined => {
  const found = live.find(limit => limit.kind === LIVE_KIND[kind])
  if (found !== undefined && Number.isFinite(found.percentUsed)) {
    const resetsAt = Date.parse(found.resetsAt ?? '')

    return {
      percent: found.percentUsed,
      resetsAt: Number.isFinite(resetsAt) ? resetsAt : undefined,
      source: 'live',
      age: 0,
    }
  }

  return counter === undefined || counter === null
    ? undefined
    : {
        percent: counter.used,
        resetsAt: counter.resetsAt,
        source: 'counter',
        age: now - counter.observedAt,
      }
}

// Same wording as `fmtAge` in scripts/orch-lib.js (minutes, then hours).
const ageOf = (ms: number) =>
  ms < 3_600_000 ? `${Math.floor(ms / 60_000)} min` : `${Math.floor(ms / 3_600_000)} h`

// Said only when the fallback plays, and is old enough to differ from a live
// one or is kept after a failed read.
export const ageNote = (reading: Reading, isKept = false): string | null =>
  reading.source === 'counter' && (isKept || reading.age > STALE_READING_MS)
    ? `reading ${ageOf(Math.max(0, reading.age))} old`
    : null

const DAY_MS = 24 * 3_600_000

// The usage expected by now, unless a live reading is already in the window
// after the one it was computed for.
export const expectedOf = (
  quota: QuotaMetered | undefined,
  reading: Reading | undefined,
): number | undefined => {
  const expected = quota?.pace?.expected
  const computedFor = quota?.counters.week?.resetsAt
  const isPast =
    reading?.resetsAt !== undefined &&
    computedFor !== undefined &&
    reading.resetsAt - computedFor > DAY_MS

  return expected === undefined || !Number.isFinite(expected) || isPast ? undefined : expected
}

// Points of the week ahead of (positive) or behind the expected usage, from the
// rounded figures, so that the gap is the difference the reader sees.
export const gapOf = (used: number, expected: number): number =>
  Math.round(used) - Math.round(expected)

export const gapWords = (gap: number): string =>
  gap === 0
    ? 'on pace'
    : `${Math.abs(gap)} ${Math.abs(gap) === 1 ? 'point' : 'points'} ${gap > 0 ? 'ahead of' : 'behind'} pace`

export type Running = { total: number; isStale: boolean; at: number | undefined }

const pad = (value: number) => String(value).padStart(2, '0')

// ` · as of HH:MM` for a figure that comes from an earlier read.
export const asOf = (running: Running): string =>
  running.isStale && running.at !== undefined
    ? ` · as of ${pad(new Date(running.at).getHours())}:${pad(new Date(running.at).getMinutes())}`
    : ''

const sameProject = (current: QuotaRead | null, project: string): QuotaRead =>
  current !== null && samePath(current.project, project)
    ? current
    : { project, reading: null, failure: null }

// The answer of the run that started last stays, whatever order the two arrive
// in; started together, the Board's own run does.
export const offerQuota = (
  current: QuotaRead | null,
  project: string,
  reading: HeldQuota,
): QuotaRead => {
  const base = sameProject(current, project)
  const held = base.reading
  if (
    held !== null &&
    (reading.startedAt < held.startedAt ||
      (reading.startedAt === held.startedAt && !reading.isDirect))
  ) {
    return base
  }
  const failure =
    base.failure !== null && base.failure.startedAt > reading.startedAt ? base.failure : null

  return { project, reading, failure }
}

// A failed run keeps the reading; one that started before it says nothing.
export const failQuota = (
  current: QuotaRead | null,
  project: string,
  line: string,
  startedAt: number,
): QuotaRead => {
  const base = sameProject(current, project)

  return base.reading !== null && base.reading.startedAt >= startedAt
    ? base
    : { ...base, failure: { line, startedAt } }
}

export type ShownQuota = {
  // Undefined while nothing has answered.
  value: QuotaJson | ErrorJson | undefined
  // When the value was read.
  at: number | undefined
  // The value comes from before a read that failed.
  isStale: boolean
  // Why the quota's own read failed.
  failure: string | undefined
}

// The quota every tab shows: the one held apart, else the one in the heavy
// reading (state stored before the quota was held apart).
export const shownQuota = (board: BoardData): ShownQuota => {
  const failure = board.quota?.failure?.line
  const reading = board.quota?.reading
  if (reading !== undefined && reading !== null) {
    return { value: reading.value, at: reading.at, isStale: failure !== undefined, failure }
  }
  const status = board.heavy?.status

  return {
    value: status?.value.quota,
    at: status?.at,
    isStale: failure !== undefined || (status != null && board.heavy?.failure !== null),
    failure,
  }
}

// A window's counter. A kept one whose window has reset since is not shown.
export const counterOf = (
  shown: ShownQuota,
  kind: 'five' | 'week',
  now: number,
): QuotaCounter | undefined => {
  const quota = shown.value
  if (quota === undefined || 'error' in quota || quota.mode === 'off') {
    return undefined
  }
  const counter = quota.counters[kind]

  return shown.isStale && counter !== null && counter.resetsAt <= now ? undefined : counter
}

// The agents running on the account, for the Running tile and the Cockpit
// legend. Stale when a read failed since and the figure is the previous good
// one. Undefined when quota is off, failed or not read yet.
export const runningOf = (board: BoardData): Running | undefined => {
  const shown = shownQuota(board)
  const quota = shown.value
  if (quota === undefined || 'error' in quota || quota.mode === 'off') {
    return undefined
  }

  return { total: quota.running.total, isStale: shown.isStale, at: shown.at }
}
