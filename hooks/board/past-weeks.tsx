import type { BoardContext, PastMissing, PastProblem, PastWeek, PastWeeks } from '../../types/board'
import { Action, Card, Gauge, innerOf, roleProps } from './kit'
import { samePath } from './sensors'
import type { State } from './tokens'

// How old the held answer gets before opening the tab reads quoca again.
export const PAST_WEEKS_EVERY_MS = 120_000
// The weeks held, and how many the card shows until asked for all of them.
const ROWS = 52
const SHOWN = 12
const EXPIRY_MS = 51 * 7 * 86_400_000
const ALL_KEY = 'weeks:more'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DATE_CELLS = 7
const GAUGE_MIN = 8
const GAUGE_MAX = 30
const CELL_PIXELS = 8

const REPOSITORY = 'julien-robert-info/quoca'
const INSTALL = [
  `In the app: Plugins, Add marketplace, ${REPOSITORY}, then Add plugin.`,
  `In a terminal: /plugin install quoca --marketplace ${REPOSITORY}`,
]

const MISSING: Record<PastMissing, string[]> = {
  'not installed': [
    'Past weeks come from quoca, a free plugin that keeps a year of quota readings.',
    ...INSTALL,
  ],
  'not started': [
    'quoca is installed but has not started yet: reload the plugins or open a new conversation.',
  ],
  disabled: ['quoca is disabled: turn it on in Plugins to see past weeks here.'],
  broken: ['quoca is enabled but its files are missing: install it again.', ...INSTALL],
}

const isMissing = (value: unknown): value is PastMissing =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(MISSING, value)
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isFigure = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

// Null for a week that cannot be drawn truthfully: one bad segment would
// otherwise change the figure without a word.
const weekOf = (week: unknown): PastWeek | null => {
  if (!isObject(week) || week.current === true) {
    return null
  }
  const { start, segments, promotions, fiveHour } = week
  if (!isFigure(start) || !Array.isArray(segments)) {
    return null
  }
  const used = segments.map(one => (isObject(one) ? one.used : undefined))
  if (!used.every(isFigure)) {
    return null
  }
  const factors = (Array.isArray(promotions) ? promotions : [])
    .map(one => (isObject(one) ? one.factor : undefined))
    .filter((factor): factor is number => isFigure(factor) && factor > 0)
  const full = isObject(fiveHour) ? fiveHour.full : undefined

  return {
    start,
    used,
    factors: [...new Set(factors)],
    full: isFigure(full) && full > 0 ? full : 0,
  }
}

export type PastAnswer =
  | { good: { rows: PastWeek[]; target: number | null; warnings: string[] } }
  | { problem: PastProblem }

const failed = (reason: string): PastAnswer => ({ problem: { kind: 'failed', reason } })

// One answer of `orch-board-quota --json`.
export const pastAnswerOf = (json: unknown): PastAnswer => {
  if (!isObject(json)) {
    return failed('unreadable output')
  }
  if (json.v !== 1) {
    return { problem: { kind: 'unsupported' } }
  }
  if (typeof json.error === 'string') {
    return { problem: { kind: 'error' } }
  }
  if (isMissing(json.missing)) {
    return { problem: { kind: 'missing', why: json.missing } }
  }
  if (typeof json.failed === 'string') {
    return failed(json.failed)
  }
  if (!Array.isArray(json.weeks)) {
    return failed('its answer has no weeks')
  }
  const target = isObject(json.limits) ? json.limits.target : undefined

  return {
    good: {
      rows: json.weeks
        .map(weekOf)
        .filter(one => one !== null)
        .sort((one, other) => other.start - one.start)
        .slice(0, ROWS),
      target: isFigure(target) ? target : null,
      warnings: (Array.isArray(json.warnings) ? json.warnings : []).filter(
        (one): one is string => typeof one === 'string',
      ),
    },
  }
}

// What is held after an answer. Rows already shown are never taken away: a
// failure, or an answer with fewer of them, keeps the last good one.
export const heldAfter = (
  current: PastWeeks | null,
  root: string,
  answer: PastAnswer,
  at: number,
): PastWeeks => {
  const held = current !== null && samePath(current.root, root) ? current.good : null
  if ('problem' in answer) {
    return { root, readAt: at, good: held, problem: answer.problem }
  }
  // quoca keeps a year of readings: the oldest rows can expire, so they do not
  // count as lost.
  if (held !== null && answer.good.rows.length < held.rows.filter(one => one.start >= at - EXPIRY_MS).length) {
    return { root, readAt: at, good: held, problem: { kind: 'failed', reason: 'fewer weeks than before' } }
  }

  return { root, readAt: at, good: { ...answer.good, at }, problem: null }
}

const sentenceOf = (problem: Exclude<PastProblem, { kind: 'missing' }>) => {
  switch (problem.kind) {
    case 'error':
      return 'No weekly reading yet.'
    case 'unsupported':
      return 'This quoca version is not supported by the Board.'
    case 'failed':
      return problem.reason === 'timeout'
        ? 'quoca did not answer.'
        : `quoca is too old or failed: ${problem.reason}`
  }
}

const ageOf = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) {
    return `${minutes} min`
  }

  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`
}

const dateOf = (start: number) => `${MONTHS[new Date(start).getMonth()]} ${new Date(start).getDate()}`

const figureOf = ({ used, factors, full }: PastWeek) => {
  const [first, ...rest] = used.map(one => `${Math.round(one)} %`)

  return [
    first === undefined
      ? 'no reading'
      : rest.length === 0
        ? first
        : `${first}, then ${rest.join(', then ')} after ${rest.length === 1 ? 'a reset' : 'resets'}`,
    ...factors.map(factor => `quota ×${factor}`),
    ...(full > 0 ? [`${full} full 5 h window${full === 1 ? '' : 's'}`] : []),
  ].join(', ')
}

// Without a target neither tone can be claimed.
const toneOf = (highest: number, target: number | null): State =>
  target === null ? 'progress' : highest >= target ? 'blocked' : 'well'

// The last card of the Quota tab.
export const renderPastWeeks = (context: BoardContext) => {
  const { ui, board, columns, actions } = context
  const { Box, Link, Text } = ui
  const held = board.pastWeeks ?? null
  const good = held?.good ?? null
  const problem = held?.problem ?? null
  const inner = innerOf(ui, columns).cells
  const gauge = Math.min(GAUGE_MAX, Math.max(GAUGE_MIN, Math.floor(inner * 0.4)))
  const caption = (key: string, text: string) => (
    <Text key={key} {...roleProps(ui, 'caption')} wrap="wrap">
      {text}
    </Text>
  )
  const row = (week: PastWeek, index: number) => (
    <Box key={`week:${index}`} flexDirection="row" alignItems="center" gap={1} minWidth={0}>
      <Box width={DATE_CELLS} flexShrink={0}>
        <Text {...roleProps(ui, 'secondary')}>{dateOf(week.start)}</Text>
      </Box>
      <Box width={gauge} flexShrink={0}>
        {week.used.length > 0 &&
          Gauge(ui, {
            percent: Math.max(...week.used),
            cells: gauge,
            pixels: gauge * CELL_PIXELS,
            state: toneOf(Math.max(...week.used), good?.target ?? null),
          })}
      </Box>
      <Box flexGrow={1} minWidth={0}>
        <Text wrap="wrap">{figureOf(week)}</Text>
      </Box>
    </Box>
  )
  const missing = (why: PastMissing) => (
    <Box key="missing" flexDirection="column" minWidth={0}>
      {MISSING[why].map((text, index) => caption(`missing:${index}`, text))}
      {why === 'not installed' && <Link href={`https://github.com/${REPOSITORY}`}>quoca on GitHub</Link>}
    </Box>
  )
  const body = (() => {
    if (good !== null && good.rows.length > 0) {
      const beyond = good.rows.length - SHOWN
      const isAll = beyond > 0 && board.view.toggled.includes(ALL_KEY)

      return [
        <Box key="weeks" flexDirection="column" minWidth={0}>
          {(isAll ? good.rows : good.rows.slice(0, SHOWN)).map(row)}
        </Box>,
        beyond > 0 && (
          <Box key="more" flexDirection="row">
            {Action(ui, {
              keyName: ALL_KEY,
              label: isAll ? 'Show fewer' : `Show ${beyond} more`,
              onPress: () => actions.toggle(ALL_KEY),
            })}
          </Box>
        ),
        problem !== null &&
          caption('age', `Not updated: these figures are ${ageOf((board.light?.at ?? Date.now()) - good.at)} old.`),
        problem?.kind === 'missing' && missing(problem.why),
        ...good.warnings.map((warning, index) => caption(`warning:${index}`, warning)),
      ]
    }
    if (problem !== null) {
      return [problem.kind === 'missing' ? missing(problem.why) : caption('problem', sentenceOf(problem))]
    }
    if (good !== null) {
      return [
        caption('none', 'No past week yet.'),
        ...good.warnings.map((warning, index) => caption(`warning:${index}`, warning)),
      ]
    }

    return [caption('reading', 'Reading past weeks…')]
  })()

  return (
    <Box key="usage:past" flexDirection="column" minWidth={0}>
      {Card(ui, {
        children: (
          <Box flexDirection="column" gap={1} minWidth={0}>
            <Text key="title" {...roleProps(ui, 'heading')}>
              Past weeks
            </Text>
            {body}
          </Box>
        ),
      })}
    </Box>
  )
}
