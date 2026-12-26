import type {
  AgentRun,
  AgentsJson,
  BoardContext,
  ErrorJson,
  OrchStatus,
  QuotaMetered,
  TokenCounts,
} from '../../types/board'
import {
  FAMILY_HUE,
  TILES_ROW_MIN,
  adviceOf, adviceState,
  contextSentence,
  contextState,
  family,
  fiveVerdict,
  promoDate,
  promoFactor,
  promoOf,
  resetOf,
  thousands,
} from './cockpit'
import {
  Bar,
  Card,
  Legend,
  Pill,
  SplitLine,
  StackedBar,
  StatTile,
  air,
  cellsFor,
  hasSvg,
  innerOf,
  isDesktop,
  roleProps,
  type Part,
} from './kit'
import {
  ageNote,
  asOf,
  counterOf,
  expectedOf,
  gapOf,
  gapWords,
  readingOf,
  runningOf,
  shownQuota,
  type ShownQuota,
} from './quota'
import { HUE_OF, kindOf, label as columnLabel, titleOf, viewsOf, type Column } from './missions'
import { AGENT_HUE, PALETTE, TONE, textColor } from './tokens'

const MINUTE = 60_000
const DAY = 86_400_000
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// Without a report the period is the last week.
const FALLBACK_PERIOD = 7 * DAY
// The lanes show the last 90 minutes.
export const LANES_SPAN = 90 * MINUTE
const LANES_SHOWN = 10
// The engine refuses an Svg over 131,072 characters; 500 points stay far below.
export const CURVE_POINTS = 500
// Pane width from which the per-mission table has one column per figure.
export const TABLE_AT = 100
const LANE_LABEL = 14
const MODELS = ['Opus', 'Sonnet', 'Haiku']

const isFailed = (value: unknown): value is ErrorJson =>
  typeof value === 'object' && value !== null && 'error' in value

const pad = (value: number) => String(value).padStart(2, '0')
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`
const dayOf = (ms: number) =>
  `${new Date(ms).getFullYear()}-${pad(new Date(ms).getMonth() + 1)}-${pad(new Date(ms).getDate())}`

// A figure the data lacks or garbles counts as nothing, never as NaN.
const safe = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

const money = (value: number) => `$${safe(value).toFixed(2)}`

const compact = (tokens: number) =>
  tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(1)} M`
    : tokens >= 1000
      ? `${Math.round(tokens / 1000)}k`
      : String(Math.round(tokens))

const span = (ms: number) => {
  const minutes = Math.max(0, Math.round(safe(ms) / MINUTE))

  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${pad(minutes % 60)}`
}

const tokensOf = (tokens: Partial<TokenCounts> | undefined) => ({
  fresh: safe(tokens?.input) + safe(tokens?.write5m) + safe(tokens?.write1h),
  read: safe(tokens?.read),
  output: safe(tokens?.output),
})

// Tokens of a set of runs, and the share of the input served from the cache;
// null when no input token was read.
export const tallyOf = (runs: AgentRun[]) => {
  const sum = runs.reduce(
    (total, run) => {
      const one = tokensOf(run.tokens)

      return {
        fresh: total.fresh + one.fresh,
        read: total.read + one.read,
        output: total.output + one.output,
      }
    },
    { fresh: 0, read: 0, output: 0 },
  )
  const input = sum.fresh + sum.read

  return {
    tokens: input + sum.output,
    cache: input > 0 ? Math.round((sum.read / input) * 100) : null,
  }
}

export type SpendRow = {
  key: string
  id: string | null
  title: string
  column: Column | null
  // Cost per model family; `Other` holds the models none of them names.
  costs: Record<string, number>
  total: number
  tokens: number
  cache: number | null
}

const rowOf = (
  key: string,
  id: string | null,
  title: string,
  column: Column | null,
  runs: AgentRun[],
): SpendRow => {
  const costs: Record<string, number> = { Opus: 0, Sonnet: 0, Haiku: 0, Other: 0 }
  for (const run of runs) {
    const name = family(run.model)
    const own = MODELS.includes(name) ? name : 'Other'
    costs[own] += safe(run.cost)
  }

  return {
    key,
    id,
    title,
    column,
    costs,
    total: runs.reduce((sum, run) => sum + safe(run.cost), 0),
    ...tallyOf(runs),
  }
}

// One row per mission that has a run, by decreasing cost, then the runs linked
// to no mission.
export const spendRows = (board: BoardContext['board']): SpendRow[] => {
  const { views, loose } = viewsOf(board)
  const notes = board.light?.missions?.notes
  const rows = views
    .filter(view => view.runs.length > 0)
    .map(view =>
      rowOf(
        `mission:${view.row.id}`,
        view.row.id,
        titleOf(view.row.id, notes?.[`${view.row.id}.md`]?.raw) ??
          (view.column === 'merged' ? '' : view.row.title),
        view.column,
        view.runs,
      ),
    )
    .sort((one, other) => other.total - one.total)

  return loose.length > 0
    ? [...rows, rowOf('unattributed', null, 'Unattributed', null, loose)]
    : rows
}

export type Productivity = {
  finished: number
  // Null when no mission is finished.
  perMission: number | null
  cache: number | null
  tokens: number
  time: number
  runs: number
}

// Missions finished: merged since the period began, or waiting for a merge.
export const productivityOf = (
  board: BoardContext['board'],
  runs: AgentRun[],
  since: number,
): Productivity => {
  const { views } = viewsOf(board)
  const done = views.filter(
    view =>
      view.column === 'merge' ||
      (view.column === 'merged' && view.mergedAt !== null && view.mergedAt >= since),
  )
  // Only the runs inside the period count, and only the missions that have
  // one with a cost: a mission whose runs all lie outside it would dilute the
  // average with a zero.
  const inPeriod = new Set(runs.map(run => run.agentId))
  const costed = done
    .map(view => view.runs.filter(run => inPeriod.has(run.agentId) && safe(run.ended) >= since && safe(run.cost) > 0))
    .filter(own => own.length > 0)
  const cost = costed.flat().reduce((sum, run) => sum + safe(run.cost), 0)

  return {
    finished: done.length,
    perMission: costed.length > 0 ? cost / costed.length : null,
    ...tallyOf(runs),
    time: runs.reduce((sum, run) => sum + Math.max(0, safe(run.ended) - safe(run.started)), 0),
    runs: runs.length,
  }
}

// `reset`: the counter was reset inside its window, and starts again from there.
type Reading = { at: number; used: number; reset?: boolean }
type Point = { at: number; value: number }

export type Pace = {
  windowStart: number
  resetsAt: number
  // Straight pieces of the expected line, one per period. A piece starts at the
  // usage when its period began, or, before it began, at the target of the
  // period before.
  segments: Point[][]
  // The expected usage at `now`, in points.
  expected: number
}

export type QuotaPeriod = { name: string; start: number; end: number; target: number }

// The expected pace of `orch-quota` (`quotaState`), as a pure function of the
// readings of the window and of the periods `orch-quota` cut it into (ordered,
// contiguous): each goes from the usage at its start up to its target at its
// end. Null without a reading or without well-formed periods.
export const paceOf = (input: {
  history: Reading[]
  periods: QuotaPeriod[]
  now: number
}): Pace | null => {
  const { periods, now } = input
  const history = input.history
    .filter(one => Number.isFinite(one.at) && Number.isFinite(one.used))
    .sort((one, other) => one.at - other.at)
  if (
    history.length === 0 ||
    !Number.isFinite(now) ||
    !Array.isArray(periods) ||
    periods.length === 0 ||
    !periods.every(
      one =>
        one !== null &&
        typeof one === 'object' &&
        [one.start, one.end, one.target].every(Number.isFinite),
    )
  ) {
    return null
  }
  const windowStart = periods[0].start
  const resetsAt = periods.at(-1)!.end

  // The usage when a period began: the last reading before it, else 0 at the
  // window start, else the first reading inside the period, else the latest one.
  const startOf = (start: number) => {
    const before = history.filter(one => one.at <= start).at(-1)
    if (before !== undefined) {
      return before.used
    }

    return start === windowStart ? 0 : (history.find(one => one.at >= start) ?? history.at(-1)!).used
  }
  const value = (from: Point, to: Point, at: number) => {
    const elapsed = Math.min(1, Math.max(0, (at - from.at) / (to.at - from.at)))

    return from.value + (to.value - from.value) * elapsed
  }

  // A counter reset inside a period restarts its line from there.
  const segments = periods.map((period, index): Point[] => {
    const reset = history.filter(one => one.reset === true && one.at > period.start && one.at < period.end).at(-1)

    return [
      reset !== undefined
        ? { at: reset.at, value: reset.used }
        : {
            at: period.start,
            value: index > 0 && now < period.start ? periods[index - 1].target : startOf(period.start),
          },
      { at: period.end, value: period.target },
    ]
  })
  // The period that holds `now`: the first that has not ended, else the last.
  const found = periods.findIndex(period => period.end > now)
  const [from, to] = segments[found === -1 ? segments.length - 1 : found]

  return { windowStart, resetsAt, segments, expected: value(from, to, now) }
}

// At most `limit` readings, the first and the last always kept.
export const decimate = <T,>(points: T[], limit = CURVE_POINTS): T[] => {
  if (points.length <= limit) {
    return points
  }
  const step = (points.length - 1) / (limit - 1)

  return Array.from({ length: limit }, (_, index) => points[Math.round(index * step)])
}

const WIDTH = 600
const HEIGHT = 170
const PAD = { left: 34, right: 10, top: 8, bottom: 22 }

// The week curve as an SVG document: used, expected pace, dotted target, now,
// and the zone of a quota promotion behind them.
export const curveSvg = (input: {
  history: Reading[]
  pace: Pace
  target: number
  now: number
  event?: { start: number; end: number }
}) => {
  const { pace, target, now, event } = input
  const length = pace.resetsAt - pace.windowStart
  const x = (at: number) =>
    (PAD.left + (Math.min(pace.resetsAt, Math.max(pace.windowStart, at)) - pace.windowStart) / length * (WIDTH - PAD.left - PAD.right)).toFixed(1)
  const y = (value: number) =>
    (PAD.top + (1 - Math.min(100, Math.max(0, value)) / 100) * (HEIGHT - PAD.top - PAD.bottom)).toFixed(1)
  const line = (points: Point[]) => points.map(one => `${x(one.at)},${y(one.value)}`).join(' ')
  const used = decimate(
    input.history
      .filter(one => Number.isFinite(one.at) && Number.isFinite(one.used))
      .sort((one, other) => one.at - other.at),
  ).map(one => ({ at: one.at, value: one.used }))

  const midnights: number[] = []
  const day = new Date(pace.windowStart)
  day.setHours(0, 0, 0, 0)
  for (day.setDate(day.getDate() + 1); day.getTime() < pace.resetsAt; day.setDate(day.getDate() + 1)) {
    midnights.push(day.getTime())
  }
  const bounds = [pace.windowStart, ...midnights, pace.resetsAt]
  const labels = bounds.slice(0, -1).flatMap((from, index) => {
    const to = bounds[index + 1]

    return to - from < DAY / 3
      ? []
      : [
          `<text x="${x((from + to) / 2)}" y="${HEIGHT - 6}" text-anchor="middle" font-size="10" fill="${PALETTE.text3}">${DAYS[new Date(from + 1).getDay()]}</text>`,
        ]
  })
  const grid = [0, 50, 100].map(
    value =>
      `<line x1="${PAD.left}" x2="${WIDTH - PAD.right}" y1="${y(value)}" y2="${y(value)}" stroke="${PALETTE.text3}" stroke-opacity="0.3"/>` +
      `<text x="${PAD.left - 4}" y="${Number(y(value)) + 3}" text-anchor="end" font-size="10" fill="${PALETTE.text3}">${value} %</text>`,
  )
  const marks = midnights.map(
    at =>
      `<line x1="${x(at)}" x2="${x(at)}" y1="${PAD.top}" y2="${HEIGHT - PAD.bottom}" stroke="${PALETTE.text3}" stroke-opacity="0.15"/>`,
  )
  const nowAt = x(now)
  // `x` clamps to the window, so a promotion outside it has no width left.
  const zoneWidth = event === undefined ? 0 : Number(x(event.end)) - Number(x(event.start))
  const zone =
    event !== undefined && zoneWidth > 0
      ? [
          `<rect x="${x(event.start)}" y="${PAD.top}" width="${zoneWidth.toFixed(1)}" height="${HEIGHT - PAD.top - PAD.bottom}" fill="${PALETTE.blue}" fill-opacity="0.12"/>`,
        ]
      : []

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">`,
    ...zone,
    ...grid,
    ...marks,
    ...labels,
    `<line x1="${PAD.left}" x2="${WIDTH - PAD.right}" y1="${y(target)}" y2="${y(target)}" stroke="${PALETTE.yellow}" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="1 4"/>`,
    ...pace.segments.map(
      segment =>
        `<polyline points="${line(segment)}" fill="none" stroke="${PALETTE.text2}" stroke-width="1.5" stroke-dasharray="6 4"/>`,
    ),
    `<polyline points="${line(used)}" fill="none" stroke="${PALETTE.accent}" stroke-width="2.5" stroke-linejoin="round"/>`,
    `<line x1="${nowAt}" x2="${nowAt}" y1="${PAD.top}" y2="${HEIGHT - PAD.bottom}" stroke="${PALETTE.text}" stroke-opacity="0.7"/>`,
    `<text x="${nowAt}" y="${PAD.top + 8}" font-size="10" fill="${PALETTE.text}" text-anchor="${Number(nowAt) > WIDTH - 40 ? 'end' : 'start'}" dx="${Number(nowAt) > WIDTH - 40 ? -3 : 3}">now</text>`,
    '</svg>',
  ].join('')
}

// Where a run sits in the lanes, in cells of a track of `cells` covering the 90
// minutes before `now`. Null when it is not in them: older, or not started yet.
// A run still going is drawn up to `now`.
export const laneOf = (
  run: { started: number; ended: number },
  isGoing: boolean,
  now: number,
  cells: number,
): { offset: number; length: number } | null => {
  const from = now - LANES_SPAN
  const end = Math.min(now, isGoing ? now : run.ended)
  if (!Number.isFinite(run.started) || !Number.isFinite(end) || end < from || run.started > now) {
    return null
  }
  const cell = (at: number) => ((Math.max(from, at) - from) / LANES_SPAN) * cells
  const offset = Math.min(cells - 1, Math.floor(cell(run.started)))
  const last = Math.min(cells, Math.max(offset + 1, Math.ceil(cell(end))))

  return { offset, length: last - offset }
}

const shortType = (type: string) => type.replace(/^.*:/, '')

const seriesOf = (status: OrchStatus | undefined): AgentsJson | undefined => {
  const series = status?.report?.agents ?? status?.agents ?? undefined

  return series === undefined || series === null || isFailed(series) ? undefined : series
}

// Without quota windows there are no counters: the tiles show a dash.
const quotaOf = ({ value }: ShownQuota): QuotaMetered | undefined =>
  value === undefined || isFailed(value) || value.mode === 'off' ? undefined : value

export const renderUsage = (context: BoardContext) => {
  const { ui, board, columns, actions } = context
  const { Box, Button, Svg, Text } = ui
  const status = board.heavy?.status?.value
  const now = board.light?.at ?? Date.now()
  const series = seriesOf(status)
  const shown = shownQuota(board)
  const quota = quotaOf(shown)
  const isOff =
    shown.value !== undefined && !isFailed(shown.value) && shown.value.mode === 'off'
  const runs = (series?.runs ?? []).filter(one => typeof one === 'object' && one !== null)
  const since = status?.report?.since.at ?? now - FALLBACK_PERIOD
  const cells = cellsFor(columns)
  // The title of a card at the left, its key figure at the right.
  const heading = (title: string, note?: string) => (
    <Box
      key={`heading:${title}`}
      flexDirection="row"
      flexWrap="wrap"
      columnGap={1}
      alignItems="center"
      minWidth={0}
    >
      <Box flexGrow={1} flexShrink={0}>
        <Text {...roleProps(ui, 'heading')}>{title}</Text>
      </Box>
      {note !== undefined && <Text {...roleProps(ui, 'secondary')}>{note}</Text>}
    </Box>
  )
  const section = (key: string, children: unknown) => (
    <Box key={key} flexDirection="column" minWidth={0}>
      {Card(ui, {
        children: (
          <Box flexDirection="column" gap={1} minWidth={0}>
            {children}
          </Box>
        ),
      })}
    </Box>
  )

  // Week curve.
  const week = counterOf(shown, 'week', now) ?? null
  // The live reading, as the Cockpit shows it; the points stay the history.
  const limits = board.light?.usage?.value.rateLimits ?? []
  const weekReading = isOff ? undefined : readingOf(limits, 'week', week, now)
  const history = quota?.history ?? []
  const pace =
    quota === undefined || week === null || !Array.isArray(history)
      ? null
      : paceOf({
          history,
          periods: quota.periods ?? [],
          now,
        })
  const usedKnown = weekReading?.percent ?? history.at(-1)?.used
  const usedNow = usedKnown ?? 0
  const expectedKnown = expectedOf(quota, weekReading) ?? pace?.expected
  const expected = Math.round(expectedKnown ?? 0)
  const gapNote =
    usedKnown === undefined || expectedKnown === undefined
      ? undefined
      : gapWords(gapOf(usedKnown, expectedKnown))
  // Without Svg the drawn curve is a sentence that already holds both figures.
  const isSentence = quota !== undefined && pace !== null && !hasSvg(ui)
  const weekFigures =
    isSentence || usedKnown === undefined
      ? undefined
      : [
          `${Math.round(usedNow)} % used`,
          ...(expectedKnown === undefined ? [] : [`${expected} % expected`]),
          ...(gapNote === undefined ? [] : [gapNote]),
        ].join(', ')
  const curve = (() => {
    if (quota === undefined || pace === null) {
      return <Text dimColor>{usedKnown === undefined ? 'no reading yet' : 'no curve yet: too few readings'}</Text>
    }
    const target = quota.limits.target
    const inForce = promoOf(quota, now)
    const promo = inForce?.counters.includes('seven-day') ? inForce : undefined
    const promoNote =
      promo === undefined ? '' : `, quota ${promoFactor(promo.factor)} until ${promoDate(promo.end)}`
    const sentence = `${Math.round(usedNow)} % used, expected ${expected} %${gapNote === undefined ? '' : ` (${gapNote})`}, target ${target} % at reset${promoNote}`
    const parts: Part[] = [
      { label: 'Used', value: 1, hue: PALETTE.accent },
      { label: 'Expected pace', value: 1, hue: PALETTE.text2 },
      { label: 'Target', value: 1, hue: PALETTE.yellow },
    ]
    // A stale window can lie wholly outside the promotion: no zone to name.
    if (promo !== undefined && promo.start < pace.resetsAt && promo.end > pace.windowStart) {
      parts.push({ label: `Quota ${promoFactor(promo.factor)}`, value: 1, hue: PALETTE.blue })
    }

    return hasSvg(ui) ? (
      <Box flexDirection="column" gap={1} minWidth={0}>
        <Svg
          key="curve"
          source={curveSvg({ history, pace, target, now, event: promo })}
          alt={`Week usage: ${sentence}`}
        />
        {Legend(ui, { parts })}
        <Text {...roleProps(ui, 'caption')} wrap="wrap">{`Target ${target} % at reset, ${DAYS[new Date(pace.resetsAt).getDay()]} ${clock(pace.resetsAt)}${promoNote}`}</Text>
      </Box>
    ) : (
      <Box flexDirection="column" minWidth={0}>
        <Text wrap="wrap">{sentence}</Text>
        {Bar(ui, {
          percent: usedNow,
          cells: Math.max(cells, 20),
          hue: usedNow >= target ? TONE.error : TONE.success,
          markers: [
            { at: expected, hue: PALETTE.text },
            { at: target, hue: TONE.warning },
          ],
        })}
        <Text dimColor wrap="wrap">{`resets ${DAYS[new Date(pace.resetsAt).getDay()]} ${clock(pace.resetsAt)}`}</Text>
      </Box>
    )
  })()

  // What the account and this conversation can still take.
  const five = isOff ? undefined : readingOf(limits, 'five', counterOf(shown, 'five', now), now)
  const fiveNote = five === undefined ? null : ageNote(five, shown.failure !== undefined)
  const fiveState = fiveVerdict(five, quota)
  const running = runningOf(board)
  const gap = isDesktop(ui) ? 2 : 1
  const inRow = columns >= TILES_ROW_MIN
  const tileWidth = inRow ? Math.floor((columns - 2 * gap) / 3) : columns
  const isContextFailed = status !== undefined && isFailed(status.context)
  const used = status === undefined || isFailed(status.context) ? undefined : status.context
  const tiles = (
    <Box key="account" flexDirection={inRow ? 'row' : 'column'} gap={inRow ? gap : air(ui, 0.8)} minWidth={0}>
      {StatTile(ui, {
        keyName: 'tile:five',
        width: tileWidth,
        label: '5 hours',
        state: fiveState.state,
        value: five === undefined ? '–' : `${Math.round(five.percent)} %`,
        ...(five === undefined ? {} : { gauge: { percent: five.percent } }),
        notes: [
          [
            fiveState.word,
            ...(five?.resetsAt === undefined ? [] : [`resets ${resetOf('five', five.resetsAt)}`]),
            ...(fiveNote === null ? [] : [fiveNote]),
          ].join(', '),
          ...(quota === undefined ? [] : [`Limit ${quota.limits.fiveHour} %`]),
        ],
      })}
      {StatTile(ui, {
        keyName: 'tile:room',
        width: tileWidth,
        label: 'Agents to launch',
        state: quota === undefined ? undefined : adviceState(quota.advice.level),
        value: quota === undefined ? '–' : String(Math.max(0, safe(quota.advice.more))),
        notes: [
          ...(quota === undefined ? [] : [adviceOf(quota).replace(/ \(.*\)$/, '')]),
          ...(running === undefined ? [] : [`${running.total} running on the account${asOf(running)}`]),
        ],
      })}
      {StatTile(ui, {
        keyName: 'tile:context',
        width: tileWidth,
        label: 'Context',
        state: used === undefined ? undefined : contextState(used.percent),
        value: used === undefined ? '–' : `${used.percent} %`,
        ...(used === undefined ? {} : { gauge: { percent: used.percent } }),
        notes:
          used !== undefined
            ? [
                `${thousands(used.tokens)} of ${thousands(used.threshold)} tokens`,
                contextSentence(used.tokens, used.threshold),
              ]
            : [isContextFailed ? `Unavailable: ${(status.context as ErrorJson).error}` : 'Loading…'],
      })}
    </Box>
  )
  const paceError =
    shown.value !== undefined && isFailed(shown.value) ? shown.value.error : undefined

  // Cost per model.
  const byModel = rowOf('all', null, '', null, runs)
  const sumCost = byModel.total
  const modelParts: Part[] = [...MODELS, 'Other']
    .filter(name => byModel.costs[name] > 0)
    .map(name => ({
      label: `${name} ${money(byModel.costs[name])} (${Math.round((byModel.costs[name] / sumCost) * 100)} %)`,
      value: byModel.costs[name],
      hue: FAMILY_HUE[name] ?? PALETTE.text2,
    }))

  const prod = productivityOf(board, runs, since)
  const fact = (key: string, label: string, value: string, note?: string) => (
    <Box key={`tile:${key}`} flexDirection="column" flexGrow={1} flexShrink={1} minWidth={14}>
      <Text {...roleProps(ui, 'caption')}>{label}</Text>
      <Text weight="semibold">{value}</Text>
      {note !== undefined && <Text {...roleProps(ui, 'caption')}>{note}</Text>}
    </Box>
  )
  const facts = (
    <Box key="facts" flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={air(ui, 0.8)} minWidth={0}>
      {fact('finished', 'Finished missions', String(prod.finished))}
      {fact('per-mission', 'Cost per mission', prod.perMission === null ? '–' : money(prod.perMission), 'agents only')}
      {fact('cache', 'From the cache', prod.cache === null ? '–' : `${prod.cache} %`, `of ${compact(prod.tokens)} tokens`)}
      {fact('time', 'Agent time', span(prod.time), `${prod.runs} ${prod.runs === 1 ? 'run' : 'runs'}`)}
    </Box>
  )

  // Per-mission table.
  const rows = spendRows(board)
  const biggest = Math.max(0, ...rows.map(one => one.total))
  const barOf = (row: SpendRow, width: number) => {
    const shown = biggest > 0 ? Math.max(1, Math.round((row.total / biggest) * width)) : 0
    const parts = [...MODELS, 'Other'].map(name => ({
      label: name,
      value: row.costs[name],
      hue: FAMILY_HUE[name] ?? PALETTE.text2,
    }))

    return shown > 0 ? StackedBar(ui, { parts, cells: shown }) : <Box width={width} height={1} />
  }
  const open = (row: SpendRow) =>
    row.id === null ? (
      <Text wrap="truncate">{row.title}</Text>
    ) : (
      <Button key={`open:${row.id}`} plain onPress={() => actions.openDetail('mission', row.id!)}>
        <Text mono weight="semibold">
          {row.id}
        </Text>
      </Button>
    )
  const state = (row: SpendRow) =>
    row.column === null ? (
      <Text dimColor>–</Text>
    ) : (
      Pill(ui, { label: columnLabel(row.column), hue: HUE_OF[row.column] })
    )
  const cell = (key: string, width: number, text: string, isHead = false) => (
    <Box key={key} width={width} flexShrink={0} justifyContent="flex-end">
      <Text dimColor={isHead} wrap="truncate">
        {text}
      </Text>
    </Box>
  )
  const isTable = columns >= TABLE_AT
  // One mission on a narrow pane: its cost at the right, the detail under it.
  const line = (row: SpendRow) => {
    const models = [...MODELS, 'Other']
      .filter(name => row.costs[name] > 0)
      .map(name => `${name} ${money(row.costs[name])}`)
    const content = (
      <Box flexDirection="column" flexGrow={1} paddingY={air(ui, 0.5)} minWidth={0}>
        <Box flexDirection="row" gap={1} alignItems="center" minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate" weight="semibold">
              {row.id === null ? row.title : `${row.id} ${row.title}`.trim()}
            </Text>
          </Box>
          {row.column !== null && state(row)}
          <Box flexShrink={0}>
            <Text weight="semibold">{money(row.total)}</Text>
          </Box>
        </Box>
        <Text {...roleProps(ui, 'caption')} wrap="wrap">
          {[...models, `${compact(row.tokens)} tokens`, `cached ${row.cache === null ? '–' : `${row.cache} %`}`].join(' · ')}
        </Text>
      </Box>
    )

    return (
      <Box key={`row:${row.key}`} flexDirection="column" minWidth={0}>
        {row.id === null ? (
          content
        ) : (
          <Button
            key={`open:${row.id}`}
            plain
            label={`${`${row.id} ${row.title}`.trim()}, ${money(row.total)}`}
            onPress={() => actions.openDetail('mission', row.id!)}
          >
            {content}
          </Button>
        )}
      </Box>
    )
  }
  const table = (
    <Box key="table" flexDirection="column" minWidth={0}>
      {isTable && (
        <Box key="head" flexDirection="row" gap={1} minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text dimColor>Mission</Text>
          </Box>
          <Box width={12} flexShrink={0}>
            <Text dimColor>Cost by model</Text>
          </Box>
          {MODELS.map(name => cell(`head:${name}`, 8, name, true))}
          {cell('head:total', 8, 'Cost', true)}
          {cell('head:tokens', 8, 'Tokens', true)}
          {cell('head:cache', 7, 'Cached', true)}
          <Box width={10} flexShrink={0}>
            <Text dimColor>State</Text>
          </Box>
        </Box>
      )}
      {rows.flatMap((row, index) => [
        index === 0 && !isTable ? null : SplitLine(ui, `line:${row.key}`),
        isTable ? (
          <Box
            key={`row:${row.key}`}
            flexDirection="row"
            gap={1}
            alignItems="center"
            paddingY={air(ui, 0.4)}
            minWidth={0}
          >
            <Box flexGrow={1} flexShrink={1} flexDirection="row" gap={1} minWidth={0}>
              {open(row)}
              {row.id !== null && (
                <Box flexShrink={1} minWidth={0}>
                  <Text wrap="truncate">{row.title}</Text>
                </Box>
              )}
            </Box>
            <Box width={12} flexShrink={0}>
              {barOf(row, 12)}
            </Box>
            {MODELS.map(name => cell(`${row.key}:${name}`, 8, money(row.costs[name])))}
            {cell(`${row.key}:total`, 8, money(row.total))}
            {cell(`${row.key}:tokens`, 8, compact(row.tokens))}
            {cell(`${row.key}:cache`, 7, row.cache === null ? '–' : `${row.cache} %`)}
            <Box width={10} flexShrink={0}>
              {state(row)}
            </Box>
          </Box>
        ) : (
          line(row)
        ),
      ])}
      {rows.length === 0 && <Text dimColor>No agent run yet.</Text>}
    </Box>
  )

  // Who runs when: the last 90 minutes, one lane per run.
  const live = new Set((board.light?.agents?.value ?? []).map(agent => agent.id))
  const track = Math.max(20, Math.min(72, columns - 4 - LANE_LABEL - 1))
  const lanes = runs
    .map(run => ({
      run,
      lane: laneOf(run, run.finished !== true || live.has(run.agentId), now, track),
    }))
    .filter(one => one.lane !== null)
    .sort((one, other) => one.run.started - other.run.started)
  const shownLanes = lanes.slice(-LANES_SHOWN)
  const lanesBody = (
    <Box key="lanes" flexDirection="column" minWidth={0}>
      {shownLanes.map(({ run, lane }) => {
        const hue = AGENT_HUE[kindOf(run.type) ?? ''] ?? PALETTE.text2

        return (
          <Box key={`lane:${run.agentId}`} flexDirection="row" gap={1} minWidth={0}>
            <Box width={LANE_LABEL} flexShrink={0}>
              <Text wrap="truncate" color={textColor(hue)}>{`${shortType(run.type)} ${run.agentId.slice(0, 6)}`}</Text>
            </Box>
            <Box key={`lane:track:${run.agentId}`} flexDirection="row" width={track} height={1} flexShrink={0}>
              {lane!.offset > 0 && (
                <Box key={`lane:gap:${run.agentId}`} width={lane!.offset} height={1} flexShrink={0} />
              )}
              <Box
                key={`lane:bar:${run.agentId}`}
                width={lane!.length}
                height={1}
                flexShrink={0}
                backgroundColor={hue}
              />
            </Box>
          </Box>
        )
      })}
      <Box flexDirection="row" gap={1} minWidth={0}>
        <Box width={LANE_LABEL} flexShrink={0} />
        <Box width={track} flexShrink={0} flexDirection="row" justifyContent="space-between">
          <Text {...roleProps(ui, 'caption')}>{clock(now - LANES_SPAN)}</Text>
          <Text {...roleProps(ui, 'caption')}>{`now ${clock(now)}`}</Text>
        </Box>
      </Box>
      {lanes.length > shownLanes.length && (
        <Text dimColor>{`+${lanes.length - shownLanes.length} earlier`}</Text>
      )}
    </Box>
  )

  const period =
    status?.report?.since.at === undefined
      ? 'last 7 days'
      : `since the last report, ${dayOf(status.report.since.at)}`
  const spent = status?.report?.agents ?? status?.agents ?? undefined

  return (
    <Box flexDirection="column" gap={1 + air(ui, 0.3)} minWidth={0}>
      {section('usage:week', [
        heading('This week', weekFigures),
        <Box key="curve" flexDirection="column" minWidth={0}>
          {curve}
        </Box>,
        paceError !== undefined && (
          <Text key="error" dimColor wrap="wrap">{`Pace unavailable: ${paceError}`}</Text>
        ),
      ])}
      {tiles}
      {section('usage:productivity', [
        heading(
          'Where the cost goes',
          series === undefined
            ? undefined
            : `${money(series.total.cost)} · ${prod.runs} ${prod.runs === 1 ? 'run' : 'runs'} ${period}`,
        ),
        ...(status === undefined
          ? [<Text key="loading" dimColor>Loading…</Text>]
          : [
              isFailed(spent) && <Text key="failed" dimColor>{`Unavailable: ${spent.error}`}</Text>,
              modelParts.length > 0 && (
                <Box key="models" flexDirection="column" gap={air(ui, 0.8)} minWidth={0}>
                  {StackedBar(ui, {
                    parts: modelParts,
                    cells: Math.max(cells, 20),
                    pixels: innerOf(ui, columns).pixels,
                  })}
                  {Legend(ui, { parts: modelParts })}
                </Box>
              ),
              facts,
              table,
            ]),
      ])}
      {shownLanes.length > 0 &&
        section('usage:lanes', [heading('Who runs when', 'the last 90 minutes'), lanesBody])}
    </Box>
  )
}
