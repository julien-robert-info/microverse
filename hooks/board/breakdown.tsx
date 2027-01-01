// The two folds of the Missions tab under its total: where the cost goes, drawn
// from the cost split, and who runs when, drawn from the live runs.
import type { AgentRun, BoardContext, ErrorJson, TokenCounts } from '../../types/board'
import { amountWords, joinSpend, money, runsWord, spendWords, type CostSplit, type Spend } from './costs'
import {
  Card,
  FoldHeader,
  Legend,
  Pill,
  SplitLine,
  StackedBar,
  air,
  cellsFor,
  innerOf,
  roleProps,
  type Part,
} from './kit'
import { group } from './groups'
import { FAMILY_HUE, MODELS, MODEL_KEYS, type ModelKey } from './models'
import {
  HUE_OF,
  breakdownOf,
  costsOf,
  historyOf,
  isOneMission,
  kindOf,
  label as columnLabel,
  seriesOf,
  shortDate,
  shortType,
  titleOf,
  viewsOf,
  type Column,
} from './missions'
import { AGENT_HUE, PALETTE, textColor } from './tokens'

const MINUTE = 60_000
// The lanes show the last 90 minutes.
export const LANES_SPAN = 90 * MINUTE
const LANES_SHOWN = 10
// List width from which the per-mission table has one column per figure; the
// column of the other models asks for as much again as one of them.
export const TABLE_AT = 100
const MODEL_COLUMN = 9
const LANE_LABEL = 14
const WHERE_KEY = 'costs:where'
const LANES_KEY = 'costs:lanes'

const isFailed = (value: unknown): value is ErrorJson =>
  typeof value === 'object' && value !== null && 'error' in value

const pad = (value: number) => String(value).padStart(2, '0')
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`
const dayOf = (ms: number) =>
  `${new Date(ms).getFullYear()}-${pad(new Date(ms).getMonth() + 1)}-${pad(new Date(ms).getDate())}`

// A figure the data lacks or garbles counts as nothing, never as NaN.
const safe = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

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
  spend: Spend
  // Known without their runs, so without a model: only on the last row.
  olderCents: number
  // Cents, the older runs included.
  total: number
  tokens: number
  cache: number | null
}

const rowOf = (
  key: string,
  id: string | null,
  title: string,
  column: Column | null,
  spend: Spend,
  olderCents = 0,
): SpendRow => ({
  key,
  id,
  title,
  column,
  spend,
  olderCents,
  total: spend.cents + olderCents,
  ...tallyOf(spend.runs),
})

// One row per mission of the split, by decreasing cost, then what no mission
// gets.
export const spendRows = (board: BoardContext['board'], split: CostSplit): SpendRow[] => {
  const { views } = viewsOf(board)
  const notes = board.light?.missions?.notes
  const rows = [...split.byMission]
    .map(([id, spend]) => {
      const view = views.find(one => one.row.id === id)
      const title =
        titleOf(id, notes?.[`${id}.md`]?.raw) ??
        board.history?.notes[`${id}.md`]?.title ??
        (view === undefined || view.column === 'merged' ? '' : view.row.title)

      return rowOf(`mission:${id}`, id, title, view?.column ?? null, spend)
    })
    .sort((one, other) => other.total - one.total)

  return split.loose.runs.length > 0 || split.olderCents > 0
    ? [...rows, rowOf('unattributed', null, 'Not attributed', null, split.loose, split.olderCents)]
    : rows
}

const ENDPOINT = /^(.*?)(\d+)([a-z]*)$/i

// Whether a grouped row stands for this mission: `A1-A5` spans the numbers,
// `E9a-E9d` the letters of one number, `A1, A3` names them one by one. A
// sub-mission such as `A2b` belongs to its number.
const isListedBy = (range: string, id: string) =>
  range.split(/\s*(?:,|\bet\b)\s*/).some(part => {
    const [first, last = first] = part.split(/\s*[-–]\s*/).map(one => ENDPOINT.exec(one))
    if (!first || !last) {
      return false
    }
    const [stem, from, low] = [group(first, 1), group(first, 2), group(first, 3)]
    const [other, to, high] = [group(last, 1), group(last, 2), group(last, 3)]
    const own = id.startsWith(stem) ? /^(\d+)([a-z]*)/i.exec(id.slice(stem.length)) : null
    if (own === null || (other !== '' && other !== stem)) {
      return false
    }
    const number = Number(own[1])
    if (Number(from) !== Number(to)) {
      return number >= Number(from) && number <= Number(to)
    }

    const suffix = group(own, 2)

    return number === Number(from) && (low === '' || (suffix !== '' && suffix >= low && suffix.charAt(0) <= (high || low).charAt(0)))
  })

// The Ids of the missions finished, merged since the period began or waiting for
// a merge: the rows of the table and the missions only the history knows, as the
// Finished list shows them. A grouped row gives way to the missions the history
// has of it. Null while such a row could hide missions not read yet.
const finishedOf = (board: BoardContext['board'], since: number): string[] | null => {
  const { views } = viewsOf(board)
  const grouped = views.filter(view => !isOneMission(board, view))
  const history = board.history
  const isRead =
    history != null &&
    history.pending === 0 &&
    !history.listFailed &&
    history.merges !== null &&
    !history.mergesFailed
  // A notes file that failed to read states no merge, and nothing keeps it
  // pending: under a grouped row it would lower the count.
  const isHiding = Object.entries(history?.notes ?? {}).some(
    ([name, facts]) => facts.isUnread && grouped.some(view => isListedBy(view.row.id, name.slice(0, -3))),
  )
  if (grouped.length > 0 && (!isRead || isHiding)) {
    return null
  }
  const placed = historyOf(board, views.map(view => ({ view }))).finished
  const given = new Set(grouped.filter(view => placed.some(entry => isListedBy(view.row.id, entry.id))))
  const rows = views.filter(
    view =>
      !given.has(view) &&
      (view.column === 'merge' || (view.column === 'merged' && view.mergedAt !== null && view.mergedAt >= since)),
  )
  const dated = placed.filter(entry => entry.at !== null && entry.at >= since)

  return [...new Set([...rows.map(view => view.row.id), ...dated.map(entry => entry.id)])]
}

export type Productivity = {
  // Null when the history is needed to count and is not read.
  finished: number | null
  // Cents; null when no finished mission has a priced run.
  perMission: number | null
  // Runs of the finished missions that the average cannot count.
  unpriced: number
  cache: number | null
  tokens: number
  time: number
  // The listed runs, which the cache and the time are read from.
  runs: number
}

export const productivityOf = (board: BoardContext['board'], split: CostSplit): Productivity => {
  const done = finishedOf(board, split.since)
  const spends = (done ?? []).flatMap(id => split.byMission.get(id) ?? [])
  // A mission with no cost would dilute the average with a zero.
  const costed = spends.filter(spend => spend.cents > 0)
  const all = joinSpend([...split.byMission.values(), split.loose])

  return {
    finished: done?.length ?? null,
    perMission: costed.length > 0 ? joinSpend(costed).cents / costed.length : null,
    unpriced: joinSpend(spends).unpriced,
    ...tallyOf(all.runs),
    time: all.time,
    runs: all.runs.length,
  }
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

// A fold in its own card: its title, its note even while closed.
const foldSection = (
  context: BoardContext,
  key: string,
  title: string,
  note: string | null,
  body: () => unknown,
) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const isOpen = board.view.toggled.includes(key)

  return (
    <Box key={key} flexDirection="column" minWidth={0}>
      {Card(ui, {
        children: (
          <Box flexDirection="column" rowGap={1} minWidth={0}>
            <Box flexDirection="row" flexWrap="wrap" columnGap={1} alignItems="center" minWidth={0}>
              <Box flexGrow={1} flexShrink={0}>
                {FoldHeader(ui, {
                  keyName: key.replace('costs:', 'costs:fold:'),
                  open: isOpen,
                  label: title,
                  onPress: () => actions.toggle(key),
                })}
              </Box>
              {note !== null && (
                <Text {...roleProps(ui, 'secondary')} wrap="wrap">
                  {note}
                </Text>
              )}
            </Box>
            {isOpen && body()}
          </Box>
        ),
      })}
    </Box>
  )
}

const hueOf = (key: ModelKey) => FAMILY_HUE[key] ?? PALETTE.text2

const partsOf = (spend: Spend) => MODEL_KEYS.map(key => ({ label: key, value: spend.models[key], hue: hueOf(key) }))

const amountOf = (row: SpendRow) => amountWords(row.spend, row.olderCents) ?? 'no price'

// What a row counts beyond its amount.
const notesOf = (row: SpendRow) => [
  ...(row.id === null
    ? [`${runsWord(row.spend.runs.length)}${row.olderCents > 0 ? ' and older runs' : ''}`]
    : []),
  ...(row.olderCents > 0 ? [`older runs ${money(row.olderCents)}, no model`] : []),
  ...(row.spend.unpriced > 0 ? [`${runsWord(row.spend.unpriced)} without a price`] : []),
]

const missionTable = (context: BoardContext, split: CostSplit, isUnread: boolean) => {
  const { ui, board, columns, actions } = context
  const { Box, Button, Text } = ui
  const rows = spendRows(board, split)
  const hasOther = rows.some(row => row.spend.models.Other > 0)
  const models: ModelKey[] = hasOther ? [...MODEL_KEYS] : [...MODELS]
  const isTable = columns >= TABLE_AT + (hasOther ? MODEL_COLUMN : 0)
  const biggest = Math.max(0, ...rows.map(one => one.total))
  const press = (row: SpendRow) => () => actions.openDetail('mission', row.id!, `costs:open:${row.id}`)
  // Until git is read a row has no state to show.
  const state = (row: SpendRow) =>
    row.column === null || isUnread ? null : Pill(ui, { label: columnLabel(row.column), hue: HUE_OF[row.column] })
  const barOf = (row: SpendRow, width: number) => {
    const cells = biggest > 0 && row.spend.cents > 0 ? Math.max(1, Math.round((row.spend.cents / biggest) * width)) : 0

    return cells > 0 ? StackedBar(ui, { parts: partsOf(row.spend), cells }) : <Box width={width} height={1} />
  }
  const cell = (key: string, width: number, text: string, isHead = false) => (
    <Box key={key} width={width} flexShrink={0} justifyContent="flex-end">
      <Text dimColor={isHead} wrap="truncate">
        {text}
      </Text>
    </Box>
  )
  const wide = (row: SpendRow) => {
    const notes = notesOf(row)

    return (
      <Box key={`costs:row:${row.key}`} flexDirection="column" paddingY={air(ui, 0.4)} minWidth={0}>
        <Box flexDirection="row" gap={1} alignItems="center" minWidth={0}>
          <Box flexGrow={1} flexShrink={1} flexDirection="row" gap={1} minWidth={0}>
            {row.id === null ? (
              <Text wrap="truncate">{row.title}</Text>
            ) : (
              <Box flexShrink={0}>
                <Button key={`costs:open:${row.id}`} plain onPress={press(row)}>
                  <Text mono weight="semibold">
                    {row.id}
                  </Text>
                </Button>
              </Box>
            )}
            {row.id !== null && (
              <Box flexShrink={1} minWidth={0}>
                <Text wrap="truncate">{row.title}</Text>
              </Box>
            )}
          </Box>
          <Box width={12} flexShrink={0}>
            {barOf(row, 12)}
          </Box>
          {models.map(key =>
            cell(`costs:${row.key}:${key}`, 8, row.spend.models[key] > 0 ? money(row.spend.models[key]) : '–'),
          )}
          {cell(`costs:${row.key}:total`, 8, amountOf(row))}
          {cell(`costs:${row.key}:tokens`, 8, compact(row.tokens))}
          {cell(`costs:${row.key}:cache`, 7, row.cache === null ? '–' : `${row.cache} %`)}
          <Box width={10} flexShrink={0}>
            {state(row)}
          </Box>
        </Box>
        {notes.length > 0 && (
          <Text {...roleProps(ui, 'caption')} wrap="wrap">
            {notes.join(' · ')}
          </Text>
        )}
      </Box>
    )
  }
  // One mission on a narrow list: its cost at the right, the detail under it.
  const narrow = (row: SpendRow) => {
    const caption = [
      ...MODEL_KEYS.filter(key => row.spend.models[key] > 0).map(key => `${key} ${money(row.spend.models[key])}`),
      ...notesOf(row),
      `${compact(row.tokens)} tokens`,
      `cached ${row.cache === null ? '–' : `${row.cache} %`}`,
    ].join(' · ')
    const content = (
      <Box flexDirection="column" flexGrow={1} paddingY={air(ui, 0.5)} minWidth={0}>
        <Box flexDirection="row" gap={1} alignItems="center" minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate" weight="semibold">
              {row.id === null ? row.title : `${row.id} ${row.title}`.trim()}
            </Text>
          </Box>
          {state(row)}
          <Box flexShrink={0}>
            <Text weight="semibold">{amountOf(row)}</Text>
          </Box>
        </Box>
        <Text {...roleProps(ui, 'caption')} wrap="wrap">
          {caption}
        </Text>
      </Box>
    )

    return (
      <Box key={`costs:row:${row.key}`} flexDirection="column" minWidth={0}>
        {row.id === null ? (
          content
        ) : (
          <Button
            key={`costs:open:${row.id}`}
            plain
            label={`${`${row.id} ${row.title}`.trim()}, ${amountOf(row)}`}
            onPress={press(row)}
          >
            {content}
          </Button>
        )}
      </Box>
    )
  }

  return (
    <Box key="costs:table" flexDirection="column" minWidth={0}>
      {isTable && (
        <Box key="costs:head" flexDirection="row" gap={1} minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text dimColor>Mission</Text>
          </Box>
          <Box width={12} flexShrink={0}>
            <Text dimColor>Cost by model</Text>
          </Box>
          {models.map(key => cell(`costs:head:${key}`, 8, key, true))}
          {cell('costs:head:total', 8, 'Cost', true)}
          {cell('costs:head:tokens', 8, 'Tokens', true)}
          {cell('costs:head:cache', 7, 'Cached', true)}
          <Box width={10} flexShrink={0}>
            <Text dimColor>State</Text>
          </Box>
        </Box>
      )}
      {rows.flatMap((row, index) => [
        index === 0 && !isTable ? null : SplitLine(ui, `costs:line:${row.key}`),
        isTable ? wide(row) : narrow(row),
      ])}
      {rows.length === 0 && <Text dimColor>No agent run yet.</Text>}
    </Box>
  )
}

const modelBar = (context: BoardContext, split: CostSplit) => {
  const { ui, columns } = context
  const { Box, Text } = ui
  const all = joinSpend([...split.byMission.values(), split.loose])
  const sum = all.cents + split.olderCents
  const parts: Part[] = [
    ...partsOf(all),
    // The runs the script did not list have no model: a part of their own.
    { label: 'Older runs', value: split.olderCents, hue: PALETTE.text3 },
  ]
    .filter(part => part.value > 0)
    .map(part => ({ ...part, label: `${part.label} ${money(part.value)} (${Math.round((part.value / sum) * 100)} %)` }))

  return (
    <Box key="costs:models" flexDirection="column" gap={air(ui, 0.8)} minWidth={0}>
      {parts.length > 0 &&
        StackedBar(ui, { parts, cells: Math.max(cellsFor(columns), 20), pixels: innerOf(ui, columns).pixels })}
      {parts.length > 0 && Legend(ui, { parts })}
      {all.unpriced > 0 && (
        <Text {...roleProps(ui, 'caption')} wrap="wrap">
          {`${runsWord(all.unpriced)} without a price, not in the bar`}
        </Text>
      )}
    </Box>
  )
}

const factsRow = (context: BoardContext, split: CostSplit, isUnread: boolean) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const prod = productivityOf(board, split)
  const fact = (key: string, title: string, value: string, note?: string) => (
    <Box key={`costs:tile:${key}`} flexDirection="column" flexGrow={1} flexShrink={1} minWidth={14}>
      <Text {...roleProps(ui, 'caption')}>{title}</Text>
      <Text weight="semibold">{value}</Text>
      {note !== undefined && <Text {...roleProps(ui, 'caption')}>{note}</Text>}
    </Box>
  )
  const isCut = split.olderCents > 0

  return (
    <Box key="costs:facts" flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={air(ui, 0.8)} minWidth={0}>
      {fact('finished', 'Finished missions', isUnread || prod.finished === null ? '–' : String(prod.finished))}
      {fact(
        'per-mission',
        'Cost per mission',
        isUnread || prod.perMission === null ? '–' : money(Math.round(prod.perMission)),
        !isUnread && prod.unpriced > 0 ? `agents only, ${prod.unpriced} unpriced` : 'agents only',
      )}
      {fact('cache', 'From the cache', prod.cache === null ? '–' : `${prod.cache} %`, `of ${compact(prod.tokens)} tokens`)}
      {fact('time', 'Agent time', span(prod.time), `${runsWord(prod.runs)}${isCut ? ' listed' : ''}`)}
    </Box>
  )
}

const whereSection = (context: BoardContext, isUnread: boolean) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const status = board.heavy?.status?.value
  const split = breakdownOf(board)
  const spent = status?.report?.agents ?? status?.agents ?? undefined
  // Loaded costs reach back further than the live runs they replace.
  const reportAt = status?.report?.since?.at
  // A report that failed has no date, while the runs are still read since its
  // commit: the date of the runs says the period.
  const isUndated = status?.report != null && reportAt === undefined
  const period =
    split !== null && (isUndated || costsOf(board) !== null)
      ? `since ${shortDate(split.since)}`
      : reportAt === undefined
        ? 'last 7 days'
        : `since the last report, ${dayOf(reportAt)}`
  const note = (() => {
    if (split === null) {
      return null
    }
    const all = joinSpend([...split.byMission.values(), split.loose])
    const older = split.olderCents > 0 ? ' and older runs' : ''

    return `${spendWords(all, split.olderCents)} · ${runsWord(all.runs.length)}${older} · ${period}`
  })()

  return foldSection(context, WHERE_KEY, 'Where the cost goes', note, () => (
    <Box flexDirection="column" rowGap={1} minWidth={0}>
      {status === undefined && split === null && <Text dimColor>Loading…</Text>}
      {isFailed(spent) && <Text dimColor wrap="wrap">{`Unavailable: ${spent.error}`}</Text>}
      {status !== undefined && split === null && !isFailed(spent) && <Text dimColor>No agent run read.</Text>}
      {split !== null && modelBar(context, split)}
      {split !== null && factsRow(context, split, isUnread)}
      {split !== null && missionTable(context, split, isUnread)}
    </Box>
  ))
}

// The last 90 minutes, one lane per run; nothing when no run is in them.
const lanesSection = (context: BoardContext) => {
  const { ui, board, columns } = context
  const { Box, Text } = ui
  const now = board.light?.at ?? Date.now()
  const runs = (seriesOf(board.heavy?.status?.value)?.runs ?? []).filter(
    run => typeof run === 'object' && run !== null,
  )
  const live = new Set((board.light?.agents?.value ?? []).map(agent => agent.id))
  const track = Math.max(20, Math.min(72, columns - 4 - LANE_LABEL - 1))
  const lanes = runs
    .map(run => ({
      run,
      lane: laneOf(run, run.finished !== true || live.has(run.agentId), now, track),
    }))
    .filter(one => one.lane !== null)
    .sort((one, other) => one.run.started - other.run.started)
  const shown = lanes.slice(-LANES_SHOWN)
  if (shown.length === 0) {
    return null
  }

  return foldSection(context, LANES_KEY, 'Who runs when', 'the last 90 minutes', () => (
    <Box key="lanes" flexDirection="column" minWidth={0}>
      {shown.map(({ run, lane }) => {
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
      {lanes.length > shown.length && <Text dimColor>{`+${lanes.length - shown.length} earlier`}</Text>}
    </Box>
  ))
}

export const renderBreakdown = (context: BoardContext, isUnread: boolean) => [
  whereSection(context, isUnread),
  lanesSection(context),
]
