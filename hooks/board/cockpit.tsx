import type {
  AgentsJson,
  BoardContext,
  ErrorJson,
  QuotaMetered,
} from '../../types/board'
import { missionOf, renderAgentDetail } from './agents'
import {
  Action,
  air,
  isDesktop,
  Card,
  Gauge,
  Legend,
  Pill,
  Tabs,
  StackedBar,
  StatTile,
  cellsFor,
  lookFor,
  roleProps,
  withLook,
  type Look,
} from './kit'
import { readyToLaunch, renderMissionCards, renderMissions, standingsOf, underWay } from './mission-list'
import { renderMissionDetail } from './mission-detail'
import { renderGestures } from './gestures'
import { renderQuestionDetail, renderQuestions } from './questions'
import {
  ageNote,
  asOf,
  counterOf,
  readingOf,
  runningOf,
  shownQuota,
  type Reading,
} from './quota'
import { renderSettings } from './settings'
import { PALETTE, TONE, type State } from './tokens'
import { renderUsage } from './usage'

// Pane body width (columns) from which the detail drawer sits on the right.
export const WIDE_AT = 130
// The drawer takes 40 % of the row; the gap between the two zones is 2 columns.
const DRAWER_SHARE = 0.4
const GAP_COLUMNS = 2
// A vitals card is at least this wide (borders and padding included).
const CARD_MIN = 28
// Under this width the three tiles stack instead of sitting side by side.
const TILE_MIN = 22
const TILES_ROW_MIN = 3 * TILE_MIN + 2
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 24 * HOUR

// The look is computed by the caller from `e.surface` and the theme setting.
export type CockpitContext = BoardContext & { look?: Look }

const isFailed = (value: unknown): value is ErrorJson =>
  typeof value === 'object' && value !== null && 'error' in value

const pad = (value: number) => String(value).padStart(2, '0')

const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`

const dayOf = (ms: number) =>
  `${new Date(ms).getFullYear()}-${pad(new Date(ms).getMonth() + 1)}-${pad(new Date(ms).getDate())}`

const resetOf = (kind: 'five' | 'week', ms: number | undefined) =>
  ms === undefined ? '' : kind === 'five' ? clock(ms) : `${DAYS[new Date(ms).getDay()]} ${clock(ms)}`

type Promo = NonNullable<QuotaMetered['event']>

// The quota promotion in force at `now`, its end excluded. A status can be
// older than the promotion it carries, and older than its start: both the event
// and the next one are tested against the clock of the Board, and when both
// hold the pick is that of `orch-quota`. An older install gives no `nextEvent`.
export const promoOf = (quota: QuotaMetered | undefined, now: number): Promo | undefined =>
  [quota?.event, quota?.nextEvent]
    .filter((one): one is Promo => one != null && one.factor > 1 && one.start <= now && now < one.end)
    .sort((a, b) => b.factor - a.factor || b.end - a.end)[0]

// The next promotion when it begins within a week: the header badge alone
// announces it.
const soonOf = (quota: QuotaMetered | undefined, now: number): Promo | undefined => {
  const next = quota?.nextEvent

  return next != null && next.factor > 1 && now < next.start && next.start - now <= 7 * DAY ? next : undefined
}

export const promoFactor = (factor: number) => `x${Number(factor.toPrecision(3))}`

// With the day of the month: the end may lie more than a week ahead.
export const promoDate = (ms: number) =>
  `${DAYS[new Date(ms).getDay()]} ${new Date(ms).getDate()} ${MONTHS[new Date(ms).getMonth()]} ${clock(ms)}`

const promoPill = (event: Promo, now: number) => {
  const only = event.counters.length === 1 ? event.counters[0] : undefined
  const what = only === 'seven-day' ? 'Week quota' : only === 'five-hour' ? '5 h quota' : 'Quota'
  const name = `${what} ${promoFactor(event.factor)}`
  if (now < event.start) {
    return { label: `${name} from ${promoDate(event.start)}`, hue: TONE.muted }
  }
  const left = event.end - now
  if (left > DAY) {
    return { label: `${name} until ${promoDate(event.end)}`, hue: TONE.muted }
  }
  const time =
    left >= HOUR ? `${Math.floor(left / HOUR)} h` : `${Math.max(1, Math.floor(left / MINUTE))} min`

  return { label: `${name} · ${time} left`, hue: TONE.warning }
}

const thousands = (tokens: number) =>
  tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens)

export const family = (model: string) =>
  /opus/i.test(model)
    ? 'Opus'
    : /sonnet/i.test(model)
      ? 'Sonnet'
      : /haiku/i.test(model)
        ? 'Haiku'
        : model

export const FAMILY_HUE: Record<string, string> = {
  Opus: PALETTE.violet,
  Sonnet: PALETTE.teal,
  Haiku: PALETTE.blue,
}

// Series cost per model family, as a share of the cost of the runs.
export const costShares = (agents: AgentsJson) => {
  const byFamily = new Map<string, number>()
  for (const run of agents.runs) {
    byFamily.set(family(run.model), (byFamily.get(family(run.model)) ?? 0) + run.cost)
  }
  const sum = [...byFamily.values()].reduce((one, other) => one + other, 0)

  return sum > 0
    ? [...byFamily].map(([name, cost]) => ({
        name,
        share: Math.round((cost / sum) * 100),
      }))
    : []
}

const adviceOf = (quota: QuotaMetered) =>
  quota.advice.level === 'launch' && quota.advice.more > 0
    ? `Room for ${quota.advice.more} more ${quota.advice.more === 1 ? 'agent' : 'agents'}`
    : quota.advice.text

// The colour of an advice follows its level: it says whether to launch.
export const adviceHue = (level: string) =>
  level === 'launch'
    ? TONE.success
    : ['smooth', 'no-room', 'five-hour'].includes(level)
      ? TONE.warning
      : ['stop', 'week-limit', 'no-resume'].includes(level)
        ? TONE.error
        : TONE.muted

// What is left before auto-compaction, in words.
export const contextSentence = (tokens: number, threshold: number) =>
  tokens > threshold
    ? `over the threshold by ${thousands(tokens - threshold)}`
    : `${thousands(threshold - tokens)} left before auto-compaction`

const contextState = (percent: number): State =>
  percent >= 90 ? 'blocked' : percent >= 70 ? 'waiting' : 'well'

type Verdict = { state?: State; word: string }

const NO_READING: Verdict = { word: 'No reading' }

// Without a readable setting only the raw percentage can speak.
const rawVerdict = (percent: number): Verdict =>
  percent >= 90
    ? { state: 'blocked', word: 'Very high' }
    : percent >= 70
      ? { state: 'waiting', word: 'High' }
      : { state: 'well', word: 'OK' }

// Points under the 5 h limit from which it is near.
const NEAR_LIMIT = 15
// Points ahead of the pacing line from which the week is ahead.
const AHEAD = 5

const fiveVerdict = (reading: Reading | undefined, quota: QuotaMetered | undefined): Verdict => {
  if (reading === undefined) {
    return NO_READING
  }
  const limit = quota?.limits.fiveHour
  if (limit === undefined || !Number.isFinite(limit)) {
    return rawVerdict(reading.percent)
  }

  return reading.percent >= limit
    ? { state: 'blocked', word: 'Limit reached' }
    : reading.percent >= limit - NEAR_LIMIT
      ? { state: 'waiting', word: 'Near the limit' }
      : { state: 'well', word: 'OK' }
}

const weekVerdict = (reading: Reading | undefined, quota: QuotaMetered | undefined): Verdict => {
  if (reading === undefined) {
    return NO_READING
  }
  if (quota?.advice.level === 'stop') {
    return { state: 'blocked', word: 'Target reached' }
  }
  if (quota?.advice.level === 'week-limit') {
    return { state: 'waiting', word: 'Near the target' }
  }
  const delta = quota?.pace?.delta
  if (delta === undefined || !Number.isFinite(delta)) {
    return rawVerdict(reading.percent)
  }

  return delta > AHEAD
    ? { state: 'waiting', word: 'Ahead of pace' }
    : { state: 'well', word: 'On pace' }
}

export const renderCockpit = (context: CockpitContext) => {
  const ui = withLook(context.ui, context.look ?? lookFor('terminal', null))
  const { Box, Text } = ui
  const { board, columns, actions } = context
  const { light, heavy, view } = board
  const status = heavy?.status?.value
  const isWide = columns >= WIDE_AT
  const detail = view.detail
  // Each section is drawn in its own zone: it gets that zone's width.
  const hasDrawer = isWide && detail !== null
  const drawerColumns = Math.floor(columns * DRAWER_SHARE)
  const mainContext = {
    ...context,
    ui,
    columns: hasDrawer ? columns - drawerColumns - GAP_COLUMNS : columns,
  }
  const drawerContext = { ...context, ui, columns: isWide ? drawerColumns : columns }
  const heading = (title: string) => <Text {...roleProps(ui, 'heading')}>{title}</Text>
  const cells = cellsFor(mainContext.columns)

  const project = (status?.project ?? light?.project ?? '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop()
  const agents = light?.agents?.value ?? []
  const pending = light?.state?.value.pending ?? []
  const isAudioOn = light?.state?.value.isAudioOn === true
  const shown = shownQuota(board)
  const quota = shown.value
  const live = light?.usage?.value.rateLimits ?? []
  const series = status?.report?.agents ?? status?.agents ?? undefined
  const failures = [
    ...(light?.failures ?? []),
    ...(shown.failure === undefined ? [] : [shown.failure]),
    ...(heavy?.failure ? [heavy.failure] : []),
  ]
  const updatedAt = Math.max(light?.at ?? 0, heavy?.status?.at ?? 0)

  const sha = status?.lastReport?.sha.slice(0, 7)
  const reportAt = status?.report?.since.at
  const line =
    status === undefined
      ? undefined
      : sha !== undefined && reportAt !== undefined
        ? `${status.base.name} · report ${dayOf(reportAt)} ${clock(reportAt)} · ${sha}`
        : status.base.name

  const isOff = quota !== undefined && !isFailed(quota) && quota.mode === 'off'
  const hasQuota = quota !== undefined && !isFailed(quota) && quota.mode !== 'off'
  const readAt = light?.at ?? Date.now()
  const promo = hasQuota ? (promoOf(quota, readAt) ?? soonOf(quota, readAt)) : undefined

  const tabs = Tabs(ui, {
    keyOf: id => `tab:${id}`,
    items: [
      { id: 'cockpit', label: 'Cockpit' },
      { id: 'missions', label: 'Missions' },
      { id: 'usage', label: 'Quota' },
      { id: 'settings', label: 'Settings' },
    ],
    active: view.tab,
    onSelect: id => actions.setTab(id as typeof view.tab),
  })

  const five = readingOf(live, 'five', counterOf(shown, 'five', readAt), readAt)
  const week = readingOf(live, 'week', counterOf(shown, 'week', readAt), readAt)
  // Without a figure, a failed read, one still awaited and no reading differ.
  const why = shown.failure ?? (quota !== undefined && isFailed(quota) ? quota.error : undefined)
  const missing: { verdict: Verdict; notes: string[] } =
    why !== undefined
      ? { verdict: { state: 'blocked', word: 'Read failed' }, notes: [why] }
      : { verdict: quota === undefined ? { word: 'Loading…' } : NO_READING, notes: [] }
  const running = runningOf(board)
  const settings = hasQuota ? quota : undefined
  const pacing = settings?.pace ?? undefined

  const gap = isDesktop(ui) ? 2 : 1
  const inRow = mainContext.columns >= TILES_ROW_MIN
  const tileWidth = inRow
    ? Math.floor((mainContext.columns - 2 * gap) / 3)
    : mainContext.columns

  // One caption: when all is well the reset is enough, otherwise the state word
  // opens it, so that a state is never told by its colour alone.
  const windowTile = (kind: 'five' | 'week', reading: Reading | undefined, verdict: Verdict) => {
    const label = kind === 'five' ? '5 h' : 'Week'

    if (reading === undefined) {
      return StatTile(ui, {
        keyName: `tile:${kind}`,
        width: tileWidth,
        label,
        state: missing.verdict.state,
        value: '—',
        notes: [[missing.verdict.word, ...missing.notes].join(', ')],
      })
    }
    const reset = reading.resetsAt === undefined ? null : resetOf(kind, reading.resetsAt)
    const age = ageNote(reading, shown.failure !== undefined)
    const isQuiet = kind === 'five' && verdict.state === 'well' && reset !== null
    const note = [isQuiet ? null : verdict.word, reset === null ? null : `resets ${reset}`, age]
      .filter(part => part !== null)
      .join(', ')

    return StatTile(ui, {
      keyName: `tile:${kind}`,
      width: tileWidth,
      label,
      state: verdict.state,
      value: `${Math.round(reading.percent)} %`,
      gauge: { percent: reading.percent },
      notes: [note.charAt(0).toUpperCase() + note.slice(1)],
    })
  }

  // No state file is no count, not a count of zero.
  const hasTable = light?.missions !== undefined && light.missions.stateStamp !== null
  const { all } = standingsOf(board)
  const current = underWay(all).length
  const ready = readyToLaunch(all)
  const missionsTile = StatTile(ui, {
    keyName: 'tile:missions',
    width: tileWidth,
    label: 'Missions',
    state: hasTable && current > 0 ? 'progress' : undefined,
    value: hasTable ? String(current) : '—',
    notes: [
      light?.agents == null
        ? 'No reading'
        : agents.length === 0
          ? 'No agent at work'
          : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} at work`,
      ...(hasTable ? [`${ready} ready to launch`] : []),
    ],
  })

  const tiles = (
    <Box flexDirection={inRow && !isOff ? 'row' : 'column'} gap={inRow && !isOff ? gap : air(ui, 0.8)} minWidth={0}>
      {isOff ? (
        <Text dimColor>{`Quota off: ${quota.reason}`}</Text>
      ) : (
        windowTile('five', five, fiveVerdict(five, settings))
      )}
      {!isOff && windowTile('week', week, weekVerdict(week, settings))}
      {missionsTile}
    </Box>
  )

  const gestures = (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={air(ui, 0.5)} alignItems="center" minWidth={0}>
      {renderGestures(mainContext)}
      {promo !== undefined && Pill(ui, promoPill(promo, readAt))}
    </Box>
  )

  const facts = [
    ...(settings === undefined ? [] : [`5 h limit ${settings.limits.fiveHour} %`, `week target ${settings.limits.target} %`]),
    ...(pacing === undefined
      ? []
      : [`expected ${pacing.expected} % · actual ${pacing.actual} % (${pacing.delta > 0 ? '+' : ''}${pacing.delta})`]),
  ]
  const pace = (
    <Box flexDirection="column" minWidth={0}>
      <Box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}>
        {heading('Launch pace')}
        {hasQuota && Pill(ui, { label: adviceOf(quota), hue: adviceHue(quota.advice.level) })}
        {running !== undefined && (
          <Text {...roleProps(ui, 'caption')}>{`${running.total} running on the account${asOf(running)}`}</Text>
        )}
      </Box>
      {quota !== undefined && isFailed(quota) && (
        <Text dimColor>{`Pace unavailable: ${quota.error}`}</Text>
      )}
      {facts.length > 0 && <Text {...roleProps(ui, 'secondary')}>{facts.join(' · ')}</Text>}
    </Box>
  )

  const ctx = status !== undefined && !isFailed(status.context) ? status.context : undefined
  const contextBox = Card(ui, {
    box: { flexGrow: 1, minWidth: CARD_MIN },
    children: (
      <Box flexDirection="column" gap={1} minWidth={0}>
        {heading('Context')}
        {status === undefined && <Text dimColor>Loading…</Text>}
        {status !== undefined && isFailed(status.context) && (
          <Text dimColor>{`Unavailable: ${status.context.error}`}</Text>
        )}
        {ctx !== undefined && (
          <Box flexDirection="column" minWidth={0}>
            <Text>
              <Text weight="bold">{`${ctx.percent} %`}</Text>
              {` ${thousands(ctx.tokens)} of ${thousands(ctx.threshold)} tokens`}
            </Text>
            {Gauge(ui, { percent: ctx.percent, cells, state: contextState(ctx.percent) })}
            <Text {...roleProps(ui, 'caption')}>{contextSentence(ctx.tokens, ctx.threshold)}</Text>
          </Box>
        )}
      </Box>
    ),
  })

  const parts =
    series !== undefined && !isFailed(series)
      ? costShares(series).map(one => ({
          label: `${one.name} ${one.share} %`,
          value: one.share,
          hue: FAMILY_HUE[one.name] ?? PALETTE.text2,
        }))
      : []
  const cost = Card(ui, {
    box: { flexGrow: 1, minWidth: CARD_MIN },
    children: (
      <Box flexDirection="column" gap={1} minWidth={0}>
        {heading('Series cost')}
        {series === undefined && <Text dimColor>{status === undefined ? 'Loading…' : 'No agent run yet.'}</Text>}
        {series !== undefined && isFailed(series) && <Text dimColor>{`Unavailable: ${series.error}`}</Text>}
        {series !== undefined && !isFailed(series) && (
          <Box flexDirection="column" minWidth={0}>
            <Text>
              <Text weight="bold">{`$${series.total.cost.toFixed(2)}`}</Text>
              {` · ${series.runs.length} ${series.runs.length === 1 ? 'run' : 'runs'}`}
            </Text>
            {parts.length > 0 && StackedBar(ui, { parts, cells })}
            {parts.length > 0 && Legend(ui, { parts })}
          </Box>
        )}
      </Box>
    ),
  })

  const vitals = (
    <Box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}>
      {contextBox}
      {cost}
    </Box>
  )

  const footer = (
    <Box flexDirection="column">
      {failures.map(failure => (
        <Text {...roleProps(ui, 'caption')} wrap="truncate">{`! ${failure}`}</Text>
      ))}
      <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center">
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text {...roleProps(ui, 'caption')} wrap="truncate">
            {[
              project === undefined || project === '' ? null : project,
              line ?? null,
              updatedAt > 0 ? `updated ${clock(updatedAt)}` : null,
              isAudioOn ? 'audio report on' : null,
              `${columns} cols`,
            ]
              .filter(part => part !== null)
              .join(' · ')}
          </Text>
        </Box>
        {/* The Quota screen carries its own Refresh at the top: the key stays unique. */}
        {view.tab !== 'usage' &&
          Action(ui, { keyName: 'refresh', label: 'Refresh', onPress: () => actions.refresh() })}
      </Box>
    </Box>
  )

  // An agent of a mission is on its card; the others have only this line.
  const others = agents.filter(agent => missionOf(mainContext, agent) === null)
  const otherAgents = others.length > 0 && (
    <Box flexDirection="row" flexWrap="wrap" gap={1} alignItems="center" minWidth={0}>
      <Text {...roleProps(ui, 'secondary')}>Other agents</Text>
      {others.map(agent =>
        Action(ui, {
          keyName: `agent:open:${agent.id}`,
          label: agent.description,
          onPress: () => actions.openAgent(agent.id),
        }),
      )}
    </Box>
  )

  const cockpit = (
    <Box flexDirection="column" gap={1 + air(ui, 0.3)}>
      {tiles}
      {gestures}
      {renderQuestions(mainContext)}
      {renderMissionCards(mainContext)}
      {otherAgents}
    </Box>
  )
  const body =
    view.tab === 'missions' ? (
      renderMissions(mainContext)
    ) : view.tab === 'usage' ? (
      <Box flexDirection="column" gap={1}>
        {pace}
        {renderUsage(mainContext)}
        {vitals}
      </Box>
    ) : view.tab === 'settings' ? (
      renderSettings(mainContext)
    ) : (
      cockpit
    )

  const close =
    detail === null
      ? null
      : Action(ui, {
          keyName: isWide ? 'detail:close' : 'detail:back',
          label: isWide ? 'Close' : 'Back',
          onPress: () => actions.closeDetail(),
        })
  const drawer =
    detail === null ? null : detail.kind === 'mission' ? (
      renderMissionDetail(drawerContext, close)
    ) : detail.kind === 'question' ? (
      renderQuestionDetail(drawerContext)
    ) : detail.kind === 'agent' ? (
      renderAgentDetail(drawerContext)
    ) : (
      <Box flexDirection="column">
        <Text weight="semibold">{`${detail.kind} ${detail.id}`}</Text>
        <Text dimColor>Detail not available yet.</Text>
      </Box>
    )

  return (
    <Box flexDirection="column" gap={1}>
      {tabs}
      {isWide ? (
        <Box key="layout:wide" flexDirection="row" gap={2}>
          <Box
            key="main"
            flexDirection="column"
            flexGrow={1}
            flexShrink={1}
            minWidth={0}
            overflow="hidden"
            gap={1}
          >
            {body}
          </Box>
          {detail !== null && (
            <Box
              key="drawer"
              flexDirection="column"
              width={drawerColumns}
              flexShrink={0}
            >
              {detail.kind !== 'mission' && <Box flexDirection="row">{close}</Box>}
              {drawer}
            </Box>
          )}
        </Box>
      ) : detail === null ? (
        <Box key="layout:narrow" flexDirection="column" gap={1}>
          {body}
        </Box>
      ) : (
        <Box key="layout:detail" flexDirection="column" gap={1}>
          {detail.kind !== 'mission' && <Box flexDirection="row">{close}</Box>}
          {drawer}
        </Box>
      )}
      {footer}
    </Box>
  )
}
