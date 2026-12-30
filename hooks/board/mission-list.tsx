import type {
  BoardContext,
  BoardData,
  HistoryEntry,
  HistoryMerge,
  HistoryPlaces,
  PendingQuestion,
} from '../../types/board'
import {
  Action,
  Card,
  FoldHeader,
  Gauge,
  Pill,
  SplitLine,
  air,
  innerOf,
  fillRow,
  isDesktop,
  roleProps,
  stateBox,
} from './kit'
import { amountWords, centsOf, joinSpend, money, runsWord, spendWords, type CostSplit } from './costs'
import { renderBreakdown } from './breakdown'
import { followUp } from './gestures'
import { MERGE_CAP, NOTES_CAP, RECENT_SHOWN, mergesById, placeHistory, type PlaceInput } from './history'
import { rowOfText } from './link'
import {
  STEPS,
  STEP_AT,
  breakdownOf,
  costsOf,
  firstParagraph,
  shortDate,
  titleOf,
  viewsOf,
  type MissionView,
} from './missions'
import { gestureSend } from './outbox'
import { STATE, TONE, type State } from './tokens'

// Finished missions shown at first, and added by each `Show 20 more`.
const FINISHED_PAGE = 20
// Cards of the Cockpit; the others are one press away.
const CARDS_SHOWN = 4
const REPORT_SHOWN = 5
// A mission card narrower than this leaves its gauge no room.
const CARD_MIN = 34
// Under this width the facts of a row under way take a line of their own: at its
// right they would leave the title nothing.
const FACTS_BESIDE = 72

export type MissionState = {
  word: string
  // Absent: neutral, nothing is under way.
  state?: State
  // The questions that hold it.
  waitsFor: string[]
}

// What a mission is doing, as one word. A question about it comes first: the
// user is the one it waits for.
export const stateOfMission = (view: MissionView, questions: string[]): MissionState => {
  if (view.column === 'merged') {
    return { word: 'Merged', state: 'well', waitsFor: [] }
  }
  if (questions.length > 0) {
    return { word: 'Waits for you', state: 'waiting', waitsFor: questions }
  }
  switch (view.column) {
    case 'merge':
      return { word: 'To merge', state: 'progress', waitsFor: [] }
    case 'review':
      return { word: 'In review', state: 'progress', waitsFor: [] }
    case 'building':
      return { word: 'Building', state: 'progress', waitsFor: [] }
    case 'design':
      return { word: 'Design', waitsFor: [] }
    case 'brief':
      return { word: 'Brief ready', waitsFor: [] }
    default:
      return { word: 'No step read', waitsFor: [] }
  }
}

// The mission a question belongs to is the one its notes file is named after,
// or the ones whose line names the question.
const questionsBy = (pending: PendingQuestion[], views: MissionView[]) => {
  const rows = views.map(each => each.row)
  const read = pending.map(one => {
    const file = one.file?.split(/[\\/]/).pop() ?? ''

    return {
      id: one.id,
      mission: file === '' ? null : rowOfText(file, rows),
      named: new RegExp(`\\b${one.id}\\b`),
    }
  })

  return (view: MissionView) =>
    read.filter(one => one.mission === view.row.id || one.named.test(view.row.title)).map(one => one.id)
}

export type Standing = { view: MissionView; standing: MissionState }

// Git alone tells the merged missions: until it has been read once, every one
// of them would show as under way. A later failure keeps the last reading.
export const gitReading = (board: BoardData): 'read' | 'loading' | 'failed' =>
  board.heavy?.status?.value !== undefined ? 'read' : board.heavy?.failure ? 'failed' : 'loading'

const unread = ({ ui, board }: BoardContext) => {
  const { Text } = ui

  return (
    <Text {...roleProps(ui, 'secondary')} wrap="wrap">
      {gitReading(board) === 'failed'
        ? 'The missions could not be read. Refresh to try again.'
        : 'Loading the missions…'}
    </Text>
  )
}

export const standingsOf = (board: BoardData): { all: Standing[]; loose: number } => {
  const { views, loose } = viewsOf(board)
  const questionsOf = questionsBy(board.light?.questions?.pending ?? [], views)

  return {
    all: views.map(view => ({ view, standing: stateOfMission(view, questionsOf(view)) })),
    loose: loose.length,
  }
}

// Under way for the Cockpit: a step was read and something moves or waits. A
// brief not launched is only ready, a row without a step says nothing.
const isUnderWay = ({ view, standing }: Standing) =>
  !view.row.isRange &&
  view.column !== 'merged' &&
  (standing.state !== undefined || view.column === 'design')

// What moves or waits comes before a design at rest, else the table's order.
export const underWay = (all: Standing[]) => {
  const own = all.filter(isUnderWay)

  return [
    ...own.filter(one => one.standing.state !== undefined),
    ...own.filter(one => one.standing.state === undefined),
  ]
}

export const readyToLaunch = (all: Standing[]) =>
  all.filter(({ view, standing }) => !view.row.isRange && view.column === 'brief' && standing.state === undefined)
    .length

const minutes = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))} min`

export const nameOf = (context: BoardContext, view: MissionView) =>
  titleOf(view.row.id, context.board.light?.missions?.notes[`${view.row.id}.md`]?.raw) ??
  (view.column === 'merged' ? '' : view.row.title)

const headingOf = (context: BoardContext, view: MissionView) =>
  `${view.row.id} ${nameOf(context, view)}`.trim()

// How long the mission's agent has been at work, or null without one.
const agentFor = (context: BoardContext, view: MissionView) => {
  const agent = view.running[0]

  return agent === undefined ? null : minutes((context.board.light?.at ?? 0) - agent.firstSeenAt)
}

// The conversation at work on the mission: `conversation 4 min`.
const talksFor = (context: BoardContext, view: MissionView) =>
  view.talks.map(talk => `${talk.label} ${minutes((context.board.light?.at ?? 0) - talk.since)}`)

const checkOf = (context: BoardContext, view: MissionView) => {
  const check = view.row.branch === null ? undefined : context.board.checks[view.row.branch]

  return check === undefined
    ? null
    : check.state === 'running'
      ? 'checking…'
      : check.verdict === 'green'
        ? 'checks green'
        : 'checks need fixes'
}

const instructKey = (id: string) => `instruct:${id}`

// The user's words for one mission, sent to the conversation.
export const renderInstruct = (context: BoardContext, id: string) => {
  const { ui, actions, board } = context
  const { Box, Input, Text } = ui
  const progress = followUp(gestureSend(board.outbox?.items ?? [], 'instruct', id))
  if (progress !== null) {
    return (
      <Text {...roleProps(ui, 'caption')} color={TONE.muted}>
        {`your message: ${progress}`}
      </Text>
    )
  }

  return Input === undefined || !board.view.toggled.includes(instructKey(id)) ? null : (
    <Box paddingTop={air(ui, 1)}>
      <Input
        key={`instruct:${id}`}
        label={`Tell ${id}`}
        placeholder="what to change, check or add"
        submitLabel="send"
        onSubmit={(text: string) => actions.instruct(id, text)}
      />
    </Box>
  )
}

export const renderMissionButtons = (context: BoardContext, id: string, isDetail = false) => {
  const { ui, actions } = context
  const { Box, Input } = ui

  return (
    <Box flexDirection="row" gap={1} flexWrap="wrap">
      {!isDetail &&
        Action(ui, {
          keyName: `open:${id}`,
          label: 'Open',
          onPress: () => actions.openDetail('mission', id),
        })}
      {Input !== undefined &&
        Action(ui, {
          keyName: `instruct:open:${id}`,
          label: 'Instruct',
          onPress: () => actions.toggle(instructKey(id)),
        })}
    </Box>
  )
}

// Where a mission stands on its way from design to merge.
export const progressOf = (view: MissionView) =>
  Math.round(((Math.max(0, STEP_AT[view.column]) + 1) * 100) / STEPS.length)

// Where a mission stands, in words: its state and for how long, the questions
// that hold it, its checks.
export const captionOf = (context: BoardContext, { view, standing }: Standing) => {
  const since = [agentFor(context, view), ...talksFor(context, view)].filter(part => part !== null).join(' · ')

  return [
    since === '' ? standing.word : `${standing.word}, ${since}`,
    standing.waitsFor.length > 0 ? standing.waitsFor.join(', ') : null,
    checkOf(context, view),
  ]
    .filter(part => part !== null)
    .join(' · ')
}

const missionCard = (context: BoardContext, one: Standing, width: number, isRowFull: boolean) => {
  const { ui } = context
  const { Box, Text } = ui
  const { view, standing } = one
  const inner = innerOf(ui, width)
  // The gauge takes a little under half of the row, the words the rest.
  const cells = Math.max(6, Math.floor(inner.cells * 0.42))

  return (
    <Box
      key={`mission:${view.row.id}`}
      width={width}
      flexShrink={0}
      flexDirection="column"
      {...(isRowFull ? fillRow(ui) : {})}
    >
      {Card(ui, {
        box: standing.state === undefined ? {} : stateBox(ui, standing.state),
        children: (
          <Box flexDirection="column" minWidth={0} rowGap={air(ui, 1)}>
            <Text {...roleProps(ui, 'heading')} wrap="truncate">
              {headingOf(context, view)}
            </Text>
            <Box flexDirection="row" gap={1} alignItems="center" minWidth={0}>
              <Box flexShrink={0}>
                {Gauge(ui, { percent: progressOf(view), cells, state: standing.state ?? 'progress' })}
              </Box>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Text {...roleProps(ui, 'caption')} wrap="truncate">
                  {captionOf(context, one)}
                </Text>
              </Box>
            </Box>
            {renderMissionButtons(context, view.row.id)}
            {renderInstruct(context, view.row.id)}
          </Box>
        ),
      })}
    </Box>
  )
}

// The missions under way, on the Cockpit: two cards a row where they fit.
export const renderMissionCards = (context: BoardContext) => {
  const { ui, board, columns, actions } = context
  const { Box, Text } = ui
  if (board.light?.missions === undefined) {
    return null
  }
  if (gitReading(board) !== 'read') {
    return unread(context)
  }
  const own = underWay(standingsOf(board).all)
  const gap = isDesktop(ui) ? 2 : 1
  const perRow = columns >= 2 * CARD_MIN + gap ? 2 : 1
  const width = Math.floor((columns - (perRow - 1) * gap) / perRow)
  const cards = own.slice(0, CARDS_SHOWN)
  const hidden = own.length - CARDS_SHOWN
  const all = (label: string) => (
    <Box flexDirection="row">
      {Action(ui, { keyName: 'missions:all', label, onPress: () => actions.setTab('missions') })}
    </Box>
  )

  return (
    <Box flexDirection="column" rowGap={1} minWidth={0}>
      {own.length === 0 && <Text {...roleProps(ui, 'secondary')}>Nothing in progress.</Text>}
      {own.length > 0 && (
        <Box flexDirection="row" flexWrap="wrap" columnGap={gap} rowGap={air(ui, 1)} minWidth={0}>
          {cards.map((one, index) =>
            // Alone on the last row, a card keeps the width of the others.
            missionCard(context, one, width, index < cards.length - (cards.length % perRow)),
          )}
        </Box>
      )}
      {own.length === 0 && all('All missions')}
      {hidden > 0 && all(`${hidden} more in Missions`)}
    </Box>
  )
}

// One mission of the Missions tab, pressed whole: its name, its state, then what
// is known of it.
const missionLine = (context: BoardContext, { view, standing }: Standing) => {
  const { ui, actions, board, columns } = context
  const { Box, Button, Text } = ui
  // The line and the breakdown under the total read the same split.
  const split = breakdownOf(board)
  const spend = split?.byMission.get(view.row.id)
  const agent = view.running[0]
  const facts = [
    shortDate(view.column === 'merged' ? view.mergedAt : null),
    !isOneMission(board, view)
      ? null
      : costsOf(board) !== null
        ? costWords(split!, view.row.id)
        : spend !== undefined && (spend.cents > 0 || spend.unpriced > 0)
          ? spendWords(spend)
          : null,
    agent === undefined
      ? null
      : `${agent.type.split(':').pop()} ${minutes((board.light?.at ?? 0) - agent.firstSeenAt)}`,
    ...talksFor(context, view),
    checkOf(context, view),
    ...standing.waitsFor,
  ].filter(part => part !== null)
  const heading = headingOf(context, view)
  const isFinished = view.column === 'merged'
  const branch = isFinished ? null : (view.row.branch ?? view.talks[0]?.branch ?? null)
  const isBeside = columns >= FACTS_BESIDE

  return (
    <Button
      key={`open:${view.row.id}`}
      plain
      label={[heading, standing.word, ...facts].join(' · ')}
      onPress={() => actions.openDetail('mission', view.row.id)}
    >
      <Box flexDirection="row" gap={1} alignItems="center" minWidth={0} paddingY={air(ui, 0.5)}>
        {/* Beside the facts the title keeps its length, up to half the row. */}
        <Box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          minWidth={isBeside ? Math.min(heading.length, Math.floor(columns / 2)) : 0}
        >
          <Text wrap="truncate">{heading}</Text>
          {branch !== null && (
            <Text {...roleProps(ui, 'caption')} wrap="truncate">
              {branch}
            </Text>
          )}
          {!isBeside && facts.length > 0 && (
            <Text {...roleProps(ui, 'caption')} wrap="truncate">
              {facts.join(', ')}
            </Text>
          )}
        </Box>
        {isBeside && facts.length > 0 && (
          <Box flexShrink={1} minWidth={0}>
            <Text {...roleProps(ui, 'caption')} wrap="truncate">
              {facts.join(', ')}
            </Text>
          </Box>
        )}
        <Box flexShrink={0}>
          {Pill(ui, {
            label: standing.word,
            hue: standing.state === undefined ? TONE.muted : STATE[standing.state],
          })}
        </Box>
      </Box>
    </Button>
  )
}

// A range or grouped row names no mission of its own, unless a notes file does:
// it gets no run, and so says nothing about costs.
export const isOneMission = (board: BoardData, view: MissionView) =>
  !view.row.isRange || board.history?.notes[`${view.row.id}.md`] !== undefined

export const costWords = (split: CostSplit, id: string) => {
  const spend = split.byMission.get(id)

  if (spend !== undefined) {
    return spendWords(spend)
  }
  const parent = split.countedIn.get(id)

  return parent === undefined ? 'Cost not recorded' : `Cost counted in ${parent}`
}

// The reading under way, or why the last one failed. The last good figures stay
// drawn beside either.
export const costsNotice = ({ ui, board, actions }: BoardContext, retryKey = 'costs:retry') => {
  const { Box, Text } = ui
  const costs = board.costs
  if (costs?.isLoading === true) {
    return <Text {...roleProps(ui, 'secondary')}>Reading costs…</Text>
  }
  if (costs === undefined || costs === null || costs.error === null) {
    return null
  }

  return (
    <Box flexDirection="column" alignItems="flex-start" minWidth={0}>
      <Text {...roleProps(ui, 'secondary')} wrap="wrap">
        {`Costs not read: ${costs.error}`}
      </Text>
      {Action(ui, { keyName: retryKey, label: 'Retry', onPress: () => actions.loadCosts() })}
    </Box>
  )
}

const COSTS_KEY = 'costs:loose'

// The total of the runs read, its attributed part and the rest, which unfolds to
// its runs.
const costsTotal = ({ ui, board, actions }: BoardContext, split: CostSplit) => {
  const { Box, Button, Text } = ui
  const attributed = joinSpend([...split.byMission.values()])
  const all = joinSpend([attributed, split.loose])
  const { loose, olderCents } = split
  const count = olderCents > 0 ? `${runsWord(loose.runs.length)} and older runs` : runsWord(loose.runs.length)
  // The total counts the runs without a price for both parts.
  const spent = amountWords(attributed)
  const amount = amountWords(loose, olderCents)
  const line = [
    `Total ${spendWords(all, olderCents)}`,
    spent === null ? null : `attributed ${spent}`,
    `${amount === null ? 'Not attributed' : `Not attributed ${amount}`}, ${count}`,
  ]
    .filter(part => part !== null)
    .join(' · ')
  const isFoldable = loose.runs.length > 0 || olderCents > 0
  const isOpen = isFoldable && board.view.toggled.includes(COSTS_KEY)

  return (
    <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.25)}>
      {isFoldable ? (
        <Button key={COSTS_KEY} plain label={line} onPress={() => actions.toggle(COSTS_KEY)}>
          <Text wrap="wrap">{`${isOpen ? '▾' : '▸'} ${line}`}</Text>
        </Button>
      ) : (
        <Text wrap="wrap">{line}</Text>
      )}
      {isOpen &&
        [...loose.runs]
          .sort((one, other) => (other.cost ?? 0) - (one.cost ?? 0))
          .map(run => (
            <Text key={`cost:${run.agentId}`} {...roleProps(ui, 'secondary')} wrap="wrap">
              {[run.description, run.model, run.cost === null ? 'no price' : money(centsOf(run.cost))].join(' · ')}
            </Text>
          ))}
      {isOpen && olderCents > 0 && (
        <Text {...roleProps(ui, 'secondary')} wrap="wrap">{`older runs · ${money(olderCents)}`}</Text>
      )}
      <Text {...roleProps(ui, 'caption')} wrap="wrap">
        {`Agent runs since ${shortDate(split.since)}, not the conversation.`}
      </Text>
    </Box>
  )
}

const costsBlock = (context: BoardContext) => {
  const { ui, board, actions } = context
  const { Box } = ui
  const split = costsOf(board)
  if (board.costs === undefined || board.costs === null) {
    return (
      <Box flexDirection="row">
        {Action(ui, { keyName: 'costs:load', label: 'Load costs', onPress: () => actions.loadCosts() })}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" minWidth={0}>
      {costsNotice(context)}
      {split !== null && costsTotal(context, split)}
    </Box>
  )
}

// A line of a card, drawn only when its card shows it.
type Line = { id: string; draw: () => unknown }

const standingLine = (context: BoardContext) => (one: Standing): Line => ({
  id: one.view.row.id,
  draw: () => missionLine(context, one),
})

// The lines of a card, one split line between two.
const linesOf = (context: BoardContext, own: Line[]) =>
  own.flatMap((one, index) => [
    index === 0 ? null : SplitLine(context.ui, `line:${one.id}`),
    one.draw(),
  ])

const linesCard = (context: BoardContext, title: string, own: Line[], total: number, tail?: unknown) => {
  const { ui } = context
  const { Box, Text } = ui

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0}>
        <Box flexDirection="row" gap={1} minWidth={0} paddingBottom={air(ui, 0.5)}>
          <Text {...roleProps(ui, 'heading')}>{title}</Text>
          <Text {...roleProps(ui, 'secondary')}>{`${total}`}</Text>
        </Box>
        {linesOf(context, own)}
        {tail}
      </Box>
    ),
  })
}

const pageKey = (page: number) => `finished:page:${page}`

export type Group = 'finished' | 'open' | 'none'

// What is known of a mission without a row: its latest merge, the sub-missions
// its merges name, or when its notes moved.
export const historyFacts = (entry: HistoryEntry) => {
  const subs = [...new Set(entry.merges.map(one => one.sub).filter(sub => sub !== null))]

  return [
    entry.at === null ? `notes changed ${shortDate(entry.changedAt)}` : shortDate(entry.at),
    subs.length === 0 ? null : subs.join(', '),
    entry.merges.some(one => one.isKnown === false) ? 'not among the merges read' : null,
    entry.isUnread ? 'notes could not be read' : null,
  ].filter(part => part !== null)
}

// One mission of the history, pressed whole like a row of the table. Only a
// finished one has a pill: the other groups already say their state, which a
// search result, out of its group, says itself.
const historyLine = (context: BoardContext, entry: HistoryEntry, group: Group, isFound = false): Line => ({
  id: entry.id,
  draw: () => {
    const { ui, actions } = context
    const { Box, Button, Text } = ui
    const heading = `${entry.id} ${entry.title ?? ''}`.trim()
    const split = costsOf(context.board)
    const [date, ...rest] = historyFacts(entry)
    const facts = [date, ...(split === null ? [] : [costWords(split, entry.id)]), ...rest]
    const state =
      group === 'finished' ? 'Merged' : !isFound ? null : group === 'open' ? 'Still open' : 'No result recorded'

    return (
      <Button
        key={`open:${entry.id}`}
        plain
        label={[heading, ...(state === null ? [] : [state]), ...facts].join(' · ')}
        onPress={() => actions.openDetail('mission', entry.id)}
      >
        <Box flexDirection="row" gap={1} alignItems="center" minWidth={0} paddingY={air(ui, 0.5)}>
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate">{heading}</Text>
            <Text {...roleProps(ui, 'caption')} wrap="truncate">
              {facts.join(', ')}
            </Text>
          </Box>
          {state !== null && (
            <Box flexShrink={0}>
              {Pill(ui, { label: state, hue: group === 'finished' ? STATE.well : TONE.muted })}
            </Box>
          )}
        </Box>
      </Button>
    )
  },
})

// What the history and the table give to attribute the merges.
const placeInputOf = (board: BoardData, all: Standing[]): PlaceInput | null => {
  const history = board.history
  if (history === undefined || history === null) {
    return null
  }

  return {
    notes: history.notes,
    merges: history.merges,
    rows: all.map(({ view }) => ({
      id: view.row.id,
      isRange: view.row.isRange,
      isMerged: view.column === 'merged',
      hashes: view.row.hashes,
    })),
    isComplete: history.pending === 0 && !history.listFailed && (history.merges !== null || history.mergesFailed),
    isJudged: gitReading(board) === 'read',
  }
}

// The history as placed against the table, and whether it is all read.
export const historyOf = (board: BoardData, all: Standing[]): HistoryPlaces => {
  const input = placeInputOf(board, all)

  return input === null ? { finished: [], open: [], none: [], others: [] } : placeHistory(input)
}

// The merges attributed to any mission, with or without a row.
export const mergesOf = (board: BoardData, all: Standing[]): ((id: string) => HistoryEntry['merges']) => {
  const input = placeInputOf(board, all)

  return input === null ? () => [] : mergesById(input)
}

export const isFinishedMission = (board: BoardData, id: string) => {
  const { all } = standingsOf(board)

  return (
    all.some(({ view }) => view.row.id === id && view.column === 'merged') ||
    historyOf(board, all).finished.some(entry => entry.id === id)
  )
}

// Case and accents aside.
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

// A mission answers a search by its Id, its title, or the Id of a sub-mission
// one of its merges names.
const searchFor = (query: string) => (id: string, title: string, merges: HistoryEntry['merges']) =>
  [`${id} ${title}`, ...merges.flatMap(merge => merge.sub ?? [])].some(text => plain(text).includes(query))

// A group folded until asked for; its key in `toggled` unfolds it.
const foldCard = (context: BoardContext, key: string, title: string, count: number, body: () => unknown) => {
  const { ui, board, actions } = context
  const { Box } = ui
  const isOpen = board.view.toggled.includes(key)

  return (
    count > 0 &&
    Card(ui, {
      children: (
        <Box flexDirection="column" minWidth={0}>
          {FoldHeader(ui, {
            keyName: `fold:${key}`,
            open: isOpen,
            label: title,
            count,
            onPress: () => actions.toggle(key),
          })}
          {isOpen && body()}
        </Box>
      ),
    })
  )
}

const otherLines = (context: BoardContext, merges: HistoryMerge[]) => {
  const { ui } = context
  const { Box, Text } = ui

  // The lines of the other groups pad themselves; here only the first one needs
  // to stand off the folding button.
  return (
    <Box flexDirection="column" minWidth={0} paddingTop={air(ui, 0.5)}>
      {merges.map(merge => (
        <Box key={`other:${merge.hash}`} flexDirection="row" gap={1} minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text wrap="truncate">{merge.subject.replace(/^merge:\s*/, '')}</Text>
          </Box>
          <Box flexShrink={0}>
            <Text {...roleProps(ui, 'caption')}>{shortDate(merge.at)}</Text>
          </Box>
        </Box>
      ))}
    </Box>
  )
}

// What the history could not read or has not read yet, so that a short list is
// never taken for the whole one.
const historyNotices = ({ ui, board }: BoardContext) => {
  const { Text } = ui
  const history = board.history
  const isReading =
    history === undefined ||
    history === null ||
    history.pending > 0 ||
    (history.merges === null && !history.mergesFailed)

  // A file that failed has no stamp; one over the read limit keeps its own.
  const tooLarge = Object.values(history?.notes ?? {}).filter(one => one.isUnread && one.stamp !== '').length

  return [
    isReading ? 'Reading notes…' : null,
    tooLarge === 0 ? null : `Too large to read: ${tooLarge} notes ${tooLarge === 1 ? 'file' : 'files'}`,
    history?.mergesFailed === true ? 'Merges could not be read' : null,
    history?.listFailed === true ? 'The notes could not be listed' : null,
    history?.isMergesCapped === true ? `Only the ${MERGE_CAP} latest merges are read` : null,
    history?.isNotesCapped === true ? `Only the ${NOTES_CAP} notes changed last are read` : null,
  ]
    .filter(line => line !== null)
    .map(line => (
      <Text key={`notice:${line}`} {...roleProps(ui, 'secondary')} wrap="wrap">
        {line}
      </Text>
    ))
}

// A project that records no mission shows its latest git work: the merges, or
// the commits once git has answered that there is no merge. A read that failed
// stands for neither.
const recentCard = (context: BoardContext) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const history = board.history
  const merges = history?.merges ?? []
  const card = (title: string, own: HistoryMerge[]) =>
    Card(ui, {
      children: (
        <Box flexDirection="column" minWidth={0}>
          <Text {...roleProps(ui, 'heading')}>{title}</Text>
          {otherLines(context, own.slice(0, RECENT_SHOWN))}
        </Box>
      ),
    })
  if (merges.length > 0) {
    return card('Recent merges', merges)
  }
  if (history?.mergesFailed === true) {
    return null
  }
  const commits = history?.commits
  if (commits === undefined || commits === null) {
    return (
      <Text {...roleProps(ui, 'secondary')}>
        {commits === null ? 'Commits could not be read' : 'Reading notes…'}
      </Text>
    )
  }

  return commits.length > 0 && card('Recent commits', commits)
}

const reportCard = (context: BoardContext) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const report = board.heavy?.status?.value?.report
  if (report === undefined || report === null) {
    return null
  }
  const merges = [...(report.merged ?? [])].reverse()

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.25)}>
        <Box flexDirection="row" gap={1} minWidth={0} paddingBottom={air(ui, 0.5)}>
          <Text {...roleProps(ui, 'heading')}>Since the last report</Text>
          <Text {...roleProps(ui, 'secondary')}>
            {`${merges.length} ${merges.length === 1 ? 'merge' : 'merges'}`}
          </Text>
        </Box>
        {merges.length === 0 && <Text {...roleProps(ui, 'secondary')}>Nothing merged yet.</Text>}
        {merges.slice(0, REPORT_SHOWN).map(merge => (
          <Box key={`merge:${merge.sha}`} flexDirection="row" gap={1} minWidth={0}>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="truncate">{merge.subject.replace(/^merge:\s*/, '')}</Text>
            </Box>
            <Box flexShrink={0}>
              <Text {...roleProps(ui, 'id')}>{merge.sha}</Text>
            </Box>
            <Box flexShrink={0}>
              <Text {...roleProps(ui, 'caption')}>{shortDate(merge.at ?? null) ?? '—'}</Text>
            </Box>
          </Box>
        ))}
        {merges.length > REPORT_SHOWN && (
          <Text {...roleProps(ui, 'caption')}>{`+${merges.length - REPORT_SHOWN} more`}</Text>
        )}
      </Box>
    ),
  })
}

// The sections of the shared notes that a mission's row points at.
const notesCard = (context: BoardContext, all: Standing[]) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const sections = board.light?.missions?.sections ?? {}
  const notes = all
    .filter(({ view }) => view.column !== 'merged' && view.column !== 'other')
    .map(({ view }) => ({
      id: view.row.id,
      excerpts: view.row.sections
        .slice(0, 2)
        .map(number => ({ number, section: sections[number] }))
        .filter(one => one.section !== undefined),
    }))
    .filter(one => one.excerpts.length > 0)
    .slice(0, 3)
  if (notes.length === 0) {
    return null
  }

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        <Text {...roleProps(ui, 'heading')}>Mission notes</Text>
        {notes.map(({ id, excerpts }) => {
          const key = `notes:${id}`
          const isOpen = board.view.toggled.includes(key)

          return (
            <Box key={key} flexDirection="column" minWidth={0}>
              <Box flexDirection="row" gap={1} minWidth={0}>
                {FoldHeader(ui, {
                  keyName: `fold:${key}`,
                  open: isOpen,
                  label: id,
                  onPress: () => actions.toggle(key),
                })}
                {!isOpen && (
                  <Box flexGrow={1} flexShrink={1} minWidth={0}>
                    <Text {...roleProps(ui, 'secondary')} wrap="truncate">
                      {firstParagraph(excerpts[0].section?.raw ?? '')}
                    </Text>
                  </Box>
                )}
              </Box>
              {isOpen &&
                excerpts.map(({ number, section }) => (
                  <Box key={`excerpt:${id}:${number}`} flexDirection="column" minWidth={0}>
                    <Text wrap="truncate">{`${id} · § ${number} ${section?.title ?? ''}`}</Text>
                    <Text {...roleProps(ui, 'secondary')} wrap="wrap">
                      {firstParagraph(section?.raw ?? '')}
                    </Text>
                  </Box>
                ))}
            </Box>
          )
        })}
      </Box>
    ),
  })
}

export const renderMissions = (context: BoardContext) => {
  const { ui, board, actions } = context
  const { Box, Text, Input } = ui
  if (board.light?.missions === undefined) {
    return null
  }
  const { all } = standingsOf(board)
  const loose = breakdownOf(board)?.loose.runs.length ?? 0
  // Until git is read the rows say nothing of where they stand; what the notes
  // state of themselves still shows.
  const isUnread = all.length > 0 && gitReading(board) !== 'read'
  const placed = historyOf(board, all)
  // While searched, only what answers is listed, whatever its group, fold or
  // page. It reads nothing more than the list does.
  const filter = board.view.filter ?? ''
  const query = plain(filter.trim())
  const isSearching = query !== ''
  const answers = searchFor(query)
  const merges = isSearching ? mergesOf(board, all) : null
  const rows = (isUnread ? [] : all).filter(
    ({ view }) => merges === null || answers(view.row.id, nameOf(context, view), merges(view.row.id)),
  )
  const found = (own: HistoryEntry[]) =>
    isSearching ? own.filter(entry => answers(entry.id, entry.title ?? '', entry.merges)) : own
  const places = {
    finished: found(placed.finished),
    open: found(placed.open),
    none: found(placed.none),
    others: placed.others,
  }
  const hasMissions = all.length + placed.finished.length + placed.open.length + placed.none.length > 0
  const open = rows.filter(one => one.view.column !== 'merged')
  const current = [...open.filter(one => !one.view.row.isRange), ...open.filter(one => one.view.row.isRange)]
  // Latest merge first; rows without a date keep the table's order, newest
  // line first.
  const finished = [
    ...rows
      .filter(one => one.view.column === 'merged')
      .reverse()
      .map(one => ({ ...standingLine(context)(one), at: one.view.mergedAt ?? 0 })),
    ...places.finished.map(entry => ({ ...historyLine(context, entry, 'finished'), at: entry.at ?? 0 })),
  ].sort((one, other) => other.at - one.at)
  let pages = 1
  while (board.view.toggled.includes(pageKey(pages))) {
    pages += 1
  }
  const shown = finished.slice(0, pages * FINISHED_PAGE)
  const matches = isSearching
    ? [
        ...current.map(standingLine(context)),
        ...finished,
        ...places.open.map(entry => historyLine(context, entry, 'open', true)),
        ...places.none.map(entry => historyLine(context, entry, 'none', true)),
      ]
    : []
  const search = Input !== undefined && (hasMissions || filter !== '') && (
    <Box flexDirection="row" gap={1} alignItems="center" minWidth={0}>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        <Input
          key="mission:search"
          label="Search"
          placeholder="Id or title"
          value={filter}
          onInput={(text: string) => actions.setFilter(text)}
          onSubmit={(text: string) => actions.setFilter(text)}
        />
      </Box>
      {filter !== '' && (
        <Box flexShrink={0}>
          {Action(ui, { keyName: 'mission:search:clear', label: 'Clear', onPress: () => actions.setFilter('') })}
        </Box>
      )}
    </Box>
  )
  const history = board.history
  const hasNoNotes =
    history?.pending === 0 && !history.listFailed && Object.keys(history.notes).length === 0
  // No row, no notes file and all read; a state file that could not be read
  // says nothing of its rows.
  const isOrdinary =
    all.length === 0 &&
    hasNoNotes &&
    (history.merges !== null || history.mergesFailed) &&
    !board.light.failures.some(failure => failure.startsWith('missions:'))
  const group = (key: Group, title: string, own: HistoryEntry[]) =>
    foldCard(context, `history:${key}`, title, own.length, () =>
      linesOf(context, own.map(entry => historyLine(context, entry, key))),
    )

  // What is still to read stays said, so that no match never looks final.
  if (isSearching) {
    return (
      <Box flexDirection="column" gap={1} minWidth={0}>
        {search}
        {isUnread && unread(context)}
        {historyNotices(context)}
        {matches.length > 0 ? (
          linesCard(context, 'Matches', matches, matches.length)
        ) : (
          <Text {...roleProps(ui, 'secondary')} wrap="wrap">
            {`No mission matches "${filter.trim()}".`}
          </Text>
        )}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1} minWidth={0}>
      {search}
      {all.length === 0 && hasNoNotes && (
        <Text {...roleProps(ui, 'secondary')}>
          {isOrdinary ? 'No mission recorded here.' : 'No mission table in the state file.'}
        </Text>
      )}
      {isUnread && unread(context)}
      {historyNotices(context)}
      {costsBlock(context)}
      {renderBreakdown(context, isUnread)}
      {rows.length > 0 && current.length === 0 && (
        <Text {...roleProps(ui, 'secondary')}>Nothing in progress.</Text>
      )}
      {current.length > 0 &&
        linesCard(context, 'In progress', current.map(standingLine(context)), current.length)}
      {finished.length > 0 &&
        linesCard(
          context,
          'Finished',
          shown,
          finished.length,
          finished.length > shown.length && (
            <Box flexDirection="row" paddingTop={air(ui, 1)}>
              {Action(ui, {
                keyName: 'finished:more',
                label: `Show ${Math.min(FINISHED_PAGE, finished.length - shown.length)} more`,
                onPress: () => actions.toggle(pageKey(pages)),
              })}
            </Box>
          ),
        )}
      {group('open', 'Still open', places.open)}
      {group('none', 'No result recorded', places.none)}
      {isOrdinary
        ? recentCard(context)
        : foldCard(context, 'history:others', 'Other merges', places.others.length, () =>
            otherLines(context, places.others),
          )}
      {!isUnread && reportCard(context)}
      {!isUnread && notesCard(context, all)}
      {!isUnread && loose > 0 && costsOf(board) === null && (
        <Text {...roleProps(ui, 'caption')}>
          {`${loose} ${loose === 1 ? 'run' : 'runs'} not attributed to a mission`}
        </Text>
      )}
    </Box>
  )
}
