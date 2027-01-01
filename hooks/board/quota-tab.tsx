import type { BoardContext, ErrorJson, QuotaMetered } from '../../types/board'
import {
  TILES_ROW_MIN,
  adviceOf, adviceState,
  fiveVerdict,
  promoDate,
  promoFactor,
  promoOf,
  resetOf,
  weekVerdict,
} from './cockpit'
import {
  Bar,
  Card,
  Legend,
  Picture,
  StatTile,
  air,
  cellsFor,
  fitted,
  hasSvg,
  innerOf,
  isDesktop,
  roleProps,
  type Part,
} from './kit'
import { renderPastWeeks } from './past-weeks'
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
import { PALETTE, TONE } from './tokens'

const DAY = 86_400_000
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
// The engine refuses an Svg over 131,072 characters; 500 points stay far below.
export const CURVE_POINTS = 500

const isFailed = (value: unknown): value is ErrorJson =>
  typeof value === 'object' && value !== null && 'error' in value

const pad = (value: number) => String(value).padStart(2, '0')
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`

// A figure the data lacks or garbles counts as nothing, never as NaN.
const safe = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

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
  const first = Array.isArray(periods) ? periods[0] : undefined
  if (
    history.length === 0 ||
    !Number.isFinite(now) ||
    first === undefined ||
    !periods.every(
      one =>
        one !== null &&
        typeof one === 'object' &&
        [one.start, one.end, one.target].every(Number.isFinite),
    )
  ) {
    return null
  }
  const windowStart = first.start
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
  const segments = periods.map((period, index): [Point, Point] => {
    const previous = periods[index - 1]
    const reset = history.filter(one => one.reset === true && one.at > period.start && one.at < period.end).at(-1)

    return [
      reset !== undefined
        ? { at: reset.at, value: reset.used }
        : {
            at: period.start,
            value: previous !== undefined && now < period.start ? previous.target : startOf(period.start),
          },
      { at: period.end, value: period.target },
    ]
  })
  // The period that holds `now`: the first that has not ended, else the last.
  const found = periods.findIndex(period => period.end > now)
  const current = segments[found === -1 ? segments.length - 1 : found]
  if (current === undefined) {
    return null
  }
  const [from, to] = current

  return { windowStart, resetsAt, segments, expected: value(from, to, now) }
}

// At most `limit` readings, the first and the last always kept.
export const decimate = <T,>(points: T[], limit = CURVE_POINTS): T[] => {
  if (points.length <= limit) {
    return points
  }
  const step = (points.length - 1) / (limit - 1)

  // `slice` keeps the element typed `T`, where an indexed read adds `undefined`.
  return Array.from({ length: limit }, (_, index) => Math.round(index * step)).flatMap(at =>
    points.slice(at, at + 1),
  )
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

    return to === undefined || to - from < DAY / 3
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

// Without quota windows there are no counters: the tiles show a dash.
const quotaOf = ({ value }: ShownQuota): QuotaMetered | undefined =>
  value === undefined || isFailed(value) || value.mode === 'off' ? undefined : value

export const renderQuotaTab = (context: BoardContext) => {
  const { ui, board, columns } = context
  const { Box, Text } = ui
  const now = board.light?.at ?? Date.now()
  const shown = shownQuota(board)
  const quota = quotaOf(shown)
  const isOff =
    shown.value !== undefined && !isFailed(shown.value) && shown.value.mode === 'off'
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
        {Picture(
          ui,
          {
            source: curveSvg({ history, pace, target, now, event: promo }),
            alt: `Week usage: ${sentence}`,
            ...fitted(WIDTH, HEIGHT, innerOf(ui, columns).pixels),
          },
          'curve',
        )}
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
  const running = runningOf(board)
  const gap = isDesktop(ui) ? 2 : 1
  const inRow = columns >= TILES_ROW_MIN
  const tileWidth = inRow ? Math.floor((columns - 2 * gap) / 3) : columns
  const windowTile = (
    kind: 'five' | 'week',
    reading: typeof five,
    verdict: ReturnType<typeof fiveVerdict>,
    bound: string | undefined,
  ) => {
    const age = reading === undefined ? null : ageNote(reading, shown.failure !== undefined)

    return StatTile(ui, {
      keyName: `tile:${kind}`,
      width: tileWidth,
      label: kind === 'five' ? '5 hours' : 'Week',
      state: verdict.state,
      value: reading === undefined ? '–' : `${Math.round(reading.percent)} %`,
      ...(reading === undefined ? {} : { gauge: { percent: reading.percent } }),
      notes: [
        [
          verdict.word,
          ...(reading?.resetsAt === undefined ? [] : [`resets ${resetOf(kind, reading.resetsAt)}`]),
          ...(age === null ? [] : [age]),
        ].join(', '),
        ...(bound === undefined ? [] : [bound]),
      ],
    })
  }
  const tiles = (
    <Box key="account" flexDirection={inRow ? 'row' : 'column'} gap={inRow ? gap : air(ui, 0.8)} minWidth={0}>
      {windowTile('five', five, fiveVerdict(five, quota), quota && `Limit ${quota.limits.fiveHour} %`)}
      {windowTile('week', weekReading, weekVerdict(weekReading, quota), quota && `Target ${quota.limits.target} %`)}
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
    </Box>
  )
  const paceError =
    shown.value !== undefined && isFailed(shown.value) ? shown.value.error : undefined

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
      {renderPastWeeks(context)}
    </Box>
  )
}
