import type {
  AgentsJson,
  BoardContext,
  ErrorJson,
  QuotaMetered,
} from '../../types/board'
import { missionOf, renderAgentDetail, renderAtWork } from './agents'
import {
  Action,
  air,
  isDesktop,
  Pill,
  Tabs,
  StatLine,
  StatPair,
  StatTile,
  lookFor,
  lookOf,
  roleProps,
  withLook,
  type Look,
  type Stat,
} from './kit'
import { gitReading, readyToLaunch, renderMissionCards, renderMissions, standingsOf, underWay } from './mission-list'
import { renderMissionDetail } from './mission-detail'
import { viewsOf } from './missions'
import { renderGestures } from './gestures'
import { renderQuestionDetail, renderQuestions } from './questions'
import {
  ageNote,
  asOf,
  counterOf,
  expectedOf,
  gapOf,
  gapWords,
  readingOf,
  shownQuota,
  type Reading,
} from './quota'
import { renderSettings } from './settings'
import { PALETTE, TONE, type State } from './tokens'
import { renderUsage } from './usage'

// The open detail, whatever the layout: what a press scrolls to.
export const DETAIL_KEY = 'detail'

// Pane body width (columns) from which the detail drawer sits on the right.
export const WIDE_AT = 130
// The drawer takes 40 % of the row; the gap between the two zones is 2 columns.
const DRAWER_SHARE = 0.4
const GAP_COLUMNS = 2
// Under this width the three tiles of a tab stack instead of sitting side by side.
const TILE_MIN = 22
export const TILES_ROW_MIN = 3 * TILE_MIN + 2
// The quota card holds two figures and counts for two tiles: with the missions and the context
// it fills one row, or sits above them, or the three stack.
const tilesPerRow = (columns: number, gap: number, tiles: number) =>
  [4, 2].find(count => count <= tiles && columns >= count * TILE_MIN + (count - 1) * gap) ?? 1
// Columns under which a terminal draws the tiles as lines.
const COMPACT_UNDER = 60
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

export const resetOf = (kind: 'five' | 'week', ms: number | undefined) =>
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

export const thousands = (tokens: number) =>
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

export const adviceOf = (quota: QuotaMetered) =>
  quota.advice.level === 'launch' && quota.advice.more > 0
    ? `Room for ${quota.advice.more} more ${quota.advice.more === 1 ? 'agent' : 'agents'}`
    : quota.advice.text

// The colour of an advice follows its level: it says whether to launch.
export const adviceState = (level: string): State | undefined =>
  level === 'launch'
    ? 'well'
    : ['smooth', 'no-room', 'five-hour'].includes(level)
      ? 'waiting'
      : ['stop', 'week-limit', 'no-resume'].includes(level)
        ? 'blocked'
        : undefined

// What is left before auto-compaction, in words.
export const contextSentence = (tokens: number, threshold: number) =>
  tokens > threshold
    ? `over the threshold by ${thousands(tokens - threshold)}`
    : `${thousands(threshold - tokens)} left before auto-compaction`

export const contextState = (percent: number): State =>
  percent >= 90 ? 'blocked' : percent >= 70 ? 'waiting' : 'well'

export type Verdict = { state?: State; word: string }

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

export const fiveVerdict = (reading: Reading | undefined, quota: QuotaMetered | undefined): Verdict => {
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

export const weekVerdict = (reading: Reading | undefined, quota: QuotaMetered | undefined): Verdict => {
  if (reading === undefined) {
    return NO_READING
  }
  if (quota?.advice.level === 'stop') {
    return { state: 'blocked', word: 'Target reached' }
  }
  if (quota?.advice.level === 'week-limit') {
    return { state: 'waiting', word: 'Near the target' }
  }
  const expected = expectedOf(quota, reading)
  if (expected === undefined) {
    return rawVerdict(reading.percent)
  }
  const gap = gapOf(reading.percent, expected)

  return { state: gap > AHEAD ? 'waiting' : 'well', word: gapWords(gap) }
}

// The card of both windows warns as soon as one of them does.
const worstOf = (states: (State | undefined)[]): State | undefined =>
  (['blocked', 'waiting', 'well'] as const).find(state => states.includes(state))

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
  const settings = hasQuota ? quota : undefined

  const gap = isDesktop(ui) ? 2 : 1

  // One caption: when all is well the reset is enough, otherwise the state word
  // opens it, so that a state is never told by its colour alone.
  // On a narrow terminal framed tiles would push the questions off the screen:
  // each figure is then one line.
  const isCompact = !isDesktop(ui) && lookOf(ui).surface === 'terminal' && mainContext.columns < COMPACT_UNDER
  // Without quota windows, the missions and the context share the row.
  const perRow = isCompact ? 1 : tilesPerRow(mainContext.columns, gap, isOff ? 2 : 4)
  const tileWidth = Math.floor((mainContext.columns - (perRow - 1) * gap) / perRow)
  const tile = (stat: Stat) =>
    isCompact ? StatLine(ui, stat) : StatTile(ui, { ...stat, width: tileWidth })

  const windowStat = (kind: 'five' | 'week', reading: Reading | undefined, verdict: Verdict): Stat => {
    const label = kind === 'five' ? '5 h' : 'Week'

    if (reading === undefined) {
      return {
        keyName: `tile:${kind}`,
        label,
        state: missing.verdict.state,
        value: '—',
        notes: [[missing.verdict.word, ...missing.notes].join(', ')],
      }
    }
    const reset = reading.resetsAt === undefined ? null : resetOf(kind, reading.resetsAt)
    const age = ageNote(reading, shown.failure !== undefined)
    const isQuiet = kind === 'five' && verdict.state === 'well' && reset !== null
    const note = [isQuiet ? null : verdict.word, reset === null ? null : `resets ${reset}`, age]
      .filter(part => part !== null)
      .join(', ')

    return {
      keyName: `tile:${kind}`,
      label,
      state: verdict.state,
      value: `${Math.round(reading.percent)} %`,
      gauge: { percent: reading.percent },
      notes: [note.charAt(0).toUpperCase() + note.slice(1)],
    }
  }

  // No state file is no count, not a count of zero.
  const hasTable = light?.missions !== undefined && light.missions.stateStamp !== null
  const reading = gitReading(board)
  const isCounted = hasTable && reading === 'read'
  const { all } = standingsOf(board)
  const current = underWay(all).length
  const { unlinked, sessions } = viewsOf(board)
  const isTalking = [...unlinked, ...all.flatMap(one => one.view.talks)].some(talk => !talk.isSession)
  const atWork = [
    agents.length === 0 ? null : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`,
    isTalking ? 'conversation' : null,
    sessions === 0 ? null : `${sessions} ${sessions === 1 ? 'session' : 'sessions'}`,
  ].filter(part => part !== null)
  const ready = readyToLaunch(all)
  const missionsTile = tile({
    keyName: 'tile:missions',
    label: 'Missions',
    state: isCounted && current > 0 ? 'progress' : undefined,
    value: isCounted ? String(current) : '—',
    notes: [
      light?.agents == null
        ? 'No reading'
        : atWork.length === 0
          ? 'No agent at work'
          : agents.length === 0 && sessions === 0
            ? 'Conversation at work'
            : `${atWork.join(', ')} at work`,
      ...(isCounted ? [`${ready} ready to launch`] : hasTable ? [reading === 'failed' ? 'Read failed' : 'Loading…'] : []),
    ],
  })

  // What this conversation can still hold before it is compacted.
  const used = status === undefined || isFailed(status.context) ? undefined : status.context
  const contextTile = tile({
    keyName: 'tile:context',
    label: 'Context',
    state: used === undefined ? undefined : contextState(used.percent),
    value: used === undefined ? '—' : `${used.percent} %`,
    ...(used === undefined ? {} : { gauge: { percent: used.percent } }),
    notes: [
      used !== undefined
        ? contextSentence(used.tokens, used.threshold)
        : status !== undefined && isFailed(status.context)
          ? `Unavailable: ${status.context.error}`
          : 'Loading…',
    ],
  })

  const windows: [Stat, Stat] = [
    windowStat('five', five, fiveVerdict(five, settings)),
    windowStat('week', week, weekVerdict(week, settings)),
  ]
  const quotaTiles = isOff
    ? []
    : isCompact
      ? windows.map(tile)
      : [
          StatPair(ui, {
            keyName: 'tile:quota',
            width: perRow === 1 ? tileWidth : 2 * tileWidth + gap,
            state: worstOf(windows.map(stat => stat.state)),
            stats: windows,
          }),
        ]
  const workTiles = [missionsTile, contextTile]
  const rows =
    perRow === 4
      ? [[...quotaTiles, ...workTiles]]
      : perRow === 2
        ? [quotaTiles, workTiles].filter(row => row.length > 0)
        : [...quotaTiles, ...workTiles].map(one => [one])
  const tiles = (
    <Box flexDirection="column" gap={perRow > 1 ? gap : air(ui, 0.8)} minWidth={0}>
      {isOff && <Text dimColor>{`Quota off: ${quota.reason}`}</Text>}
      {rows.map((row, index) => (
        <Box key={`tiles:${index}`} flexDirection="row" gap={gap} minWidth={0}>
          {row}
        </Box>
      ))}
    </Box>
  )

  const gestures = (
    <Box flexDirection="row" flexWrap="wrap" columnGap={1} rowGap={air(ui, 0.5)} alignItems="center" minWidth={0}>
      {renderGestures(mainContext)}
      {promo !== undefined && Pill(ui, promoPill(promo, readAt))}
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
        {Action(ui, { keyName: 'refresh', label: 'Refresh', onPress: () => actions.refresh() })}
      </Box>
    </Box>
  )

  // An agent of a mission is on its card; the others have only this one, and so
  // has the work on no mission, of the conversation or another session.
  const others = agents.filter(agent => missionOf(mainContext, agent) === null)
  const otherAgents = renderAtWork(mainContext, others, {
    title: unlinked.length > 0 ? 'Other work' : 'Other agents',
    isNamed: true,
    talks: unlinked,
  })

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
      renderUsage(mainContext)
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
              <Box key={DETAIL_KEY} flexDirection="column" minWidth={0}>
                {detail.kind !== 'mission' && <Box flexDirection="row">{close}</Box>}
                {drawer}
              </Box>
            </Box>
          )}
        </Box>
      ) : detail === null ? (
        <Box key="layout:narrow" flexDirection="column" gap={1}>
          {body}
        </Box>
      ) : (
        <Box key="layout:detail" flexDirection="column">
          <Box key={DETAIL_KEY} flexDirection="column" gap={1} minWidth={0}>
            {detail.kind !== 'mission' && <Box flexDirection="row">{close}</Box>}
            {drawer}
          </Box>
        </Box>
      )}
      {footer}
    </Box>
  )
}
