import type { BoardContext, HistoryEntry, NoteType, NotesItem, NotesSummary } from '../../types/board'
import { renderAtWork } from './agents'
import {
  Action,
  Card,
  FoldHeader,
  Gauge,
  Steps,
  Tabs,
  air,
  roleProps,
  widthOf,
} from './kit'
import { runsWord, spendWords } from './costs'
import {
  captionOf,
  costWords,
  costsNotice,
  historyFacts,
  nameOf,
  progressOf,
  renderInstruct,
  renderMissionButtons,
  standingsOf,
  type Group,
  type MissionState,
} from './mission-list'
import {
  RAW_LINES,
  STEPS,
  STEP_AT,
  TYPE_LABELS,
  avatarOf,
  breakdownOf,
  costsOf,
  fileHref,
  firstParagraph,
  gitReading,
  historyOf,
  isOneMission,
  kindOf,
  label,
  mergesOf,
  minutes,
  shortDate,
  shortType,
  viewsOf,
  type MissionView,
} from './missions'
import { MERGE_CAP, NOTES_CAP } from './history'
import { parseBlocks } from './questions'
import { NOTE_TYPES, filesOf, summaryFor, withoutSummary } from './notes'
import { PALETTE } from './tokens'

// Hue of the left bar of each type of notes.
const TYPE_HUE: Record<NoteType, string> = {
  decided: PALETTE.blue,
  open: PALETTE.yellow,
  measures: PALETTE.teal,
  risks: PALETTE.red,
  verified: PALETTE.green,
  brief: PALETTE.violet,
  other: PALETTE.text2,
}

type Tab = 'overview' | 'notes' | 'runs' | 'review'
const TABS: Tab[] = ['overview', 'notes', 'runs', 'review']
const TAB_LABELS: Record<Tab, string> = {
  overview: 'Overview',
  notes: 'Design notes',
  runs: 'Runs',
  review: 'Review',
}
// With a summary written for the user, it leads and the notes are the detail.
const BRIEF_LABELS: Record<Tab, string> = {
  ...TAB_LABELS,
  overview: 'In brief',
  notes: 'Technical notes',
}

const tabKey = (tab: string, id: string) => `mission:tab:${tab}:${id}`

// One card per type of notes: a coloured bar, a fold header with the count, the
// items with their title and their text.
const cardsOf = (
  context: BoardContext,
  entries: { type: NoteType; items: NotesItem[] }[],
  scope: string,
) => {
  const { Box, Text } = context.ui
  const { board, actions } = context

  return entries.map(({ type, items: own }) => {
    const key = `mission:${scope}:${type}`
    const isOpen = !board.view.toggled.includes(key)

    return (
      <Box key={key}>
        {Card(context.ui, {
          hue: TYPE_HUE[type],
          children: (
            <Box flexDirection="column" minWidth={0}>
              {FoldHeader(context.ui, {
                keyName: `fold:${key}`,
                open: isOpen,
                label: TYPE_LABELS[type],
                count: own.length,
                onPress: () => actions.toggle(key),
              })}
              {isOpen &&
                own.map((item, index) => (
                  <Box key={`${key}:${index}`} flexDirection="column" minWidth={0}>
                    <Text weight="semibold" wrap="wrap">
                      {item.title}
                    </Text>
                    {item.text !== '' && (
                      <Text dimColor wrap="wrap">
                        {item.text}
                      </Text>
                    )}
                  </Box>
                ))}
            </Box>
          ),
        })}
      </Box>
    )
  })
}

const byType = (items: NotesItem[]) =>
  NOTE_TYPES.map(type => ({ type, items: items.filter(item => item.type === type) })).filter(
    one => one.items.length > 0,
  )

// Decisions listed on the overview; the design notes hold them all.
const DECISIONS_SHOWN = 6

const day = (ms: number) =>
  new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

// The local day of a time, comparable to the date of a summary marker.
const isoDay = (ms: number) => {
  const at = new Date(ms)
  const two = (value: number) => String(value).padStart(2, '0')

  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
}

// Said only when the merge is of a later day than the summary.
const staleNote = (date: string, mergedAt: number | null) => {
  if (mergedAt === null || isoDay(mergedAt) <= date) {
    return null
  }
  // A missing part makes the same invalid date as `NaN`.
  const [year = NaN, month = NaN, dayOfMonth = NaN] = date.split('-').map(Number)

  return `Written on ${day(new Date(year, month - 1, dayOfMonth).getTime())}, before the last merge`
}

// The summary, one part after the other: its sub-title, then a line per
// paragraph or bullet.
const summaryCard = (context: BoardContext, brief: NotesSummary, note: string | null) => {
  const { ui } = context
  const { Box, Text } = ui

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        {note !== null && (
          <Text {...roleProps(ui, 'caption')} wrap="wrap">
            {note}
          </Text>
        )}
        {brief.parts.map((part, index) => (
          <Box key={`brief:${index}`} flexDirection="column" minWidth={0}>
            {part.title !== '' && (
              <Text {...roleProps(ui, 'heading')} wrap="wrap">
                {part.title}
              </Text>
            )}
            {part.text !== '' &&
              part.text.split('\n').map((line, number) => (
                <Text key={`brief:${index}:${number}`} wrap="wrap">
                  {line}
                </Text>
              ))}
          </Box>
        ))}
      </Box>
    ),
  })
}

const GROUP_WORDS: Record<Group, string> = {
  finished: 'Merged',
  open: 'Still open',
  none: 'No result recorded',
}

// A mission the history alone holds, and the group its list draws it in; a
// group withheld while the reading goes on leaves the facts of its file.
const pastOf = (context: BoardContext, id: string): { entry: HistoryEntry; group: Group | null } | null => {
  const places = historyOf(context.board, standingsOf(context.board).all)
  for (const group of ['finished', 'open', 'none'] as const) {
    const entry = places[group].find(one => one.id === id)
    if (entry !== undefined) {
      return { entry, group }
    }
  }
  const facts = context.board.history?.notes[`${id}.md`]

  return facts === undefined
    ? null
    : {
        entry: {
          id,
          title: facts.title,
          changedAt: facts.changedAt,
          merges: [],
          at: null,
          isUnread: facts.isUnread,
        },
        group: null,
      }
}

// What a mission delivered: every merge proved for it, latest first. `No result
// recorded` is said only once the notes and git are read.
const resultCard = (context: BoardContext, id: string) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const history = board.history
  const { all } = standingsOf(board)
  const merges = mergesOf(board, all)(id)
  const subjects = new Map((history?.merges ?? []).map(merge => [merge.hash, merge.subject]))
  const note = history?.notes[`${id}.md`]
  const git = gitReading(board)
  const gaps = [
    history === undefined || history === null || history.pending > 0 ? 'Reading notes…' : null,
    history?.merges === null && !history.mergesFailed ? 'Merges not read yet' : null,
    history?.mergesFailed === true ? 'Merges could not be read' : null,
    history?.listFailed === true ? 'The notes could not be listed' : null,
    note?.isUnread === true ? 'The notes file could not be read' : null,
    merges.length === 0 && history?.isNotesCapped === true && note === undefined
      ? `Only the ${NOTES_CAP} notes changed last are read`
      : null,
    merges.length === 0 && history?.isMergesCapped === true ? `Only the ${MERGE_CAP} latest merges are read` : null,
    // Until git says which rows are merged, their merges are not attributed.
    all.length > 0 && git === 'loading' ? 'The state of the rows is not read yet' : null,
    all.length > 0 && git === 'failed' ? 'The state of the rows could not be read' : null,
  ].filter(line => line !== null)

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        <Text {...roleProps(ui, 'heading')}>Result</Text>
        {merges.map(merge => (
          <Text key={`merge:${merge.hash}`} wrap="wrap">
            {[
              merge.hash.slice(0, 7),
              shortDate(merge.at),
              subjects.get(merge.hash)?.replace(/^merge:\s*/, '') ?? null,
              merge.sub,
              merge.isKnown === false ? 'not among the merges read' : null,
            ]
              .filter(part => part !== null)
              .join(' · ')}
          </Text>
        ))}
        {gaps.map(line => (
          <Text key={`gap:${line}`} {...roleProps(ui, 'secondary')} wrap="wrap">
            {line}
          </Text>
        ))}
        {merges.length === 0 && gaps.length === 0 && (
          <Text {...roleProps(ui, 'secondary')}>No result recorded</Text>
        )}
      </Box>
    ),
  })
}

// The questions of a mission and what was answered, as written: those whose
// answer cites its notes file and those its notes hold a block for. A pending
// one is left to where it is answered.
const answersCard = (context: BoardContext, id: string, texts: string[]) => {
  const { ui, board } = context
  const { Box, Text } = ui
  const answers = board.history?.answers
  const lines = answers?.lines ?? []
  const blocks = texts.flatMap(text => parseBlocks(text))
  const pending = new Set((board.light?.questions?.pending ?? []).map(question => question.id))
  const numbers = [
    ...new Set([
      ...lines.filter(line => line.file === `${id}.md`).flatMap(line => line.numbers),
      ...blocks.map(block => block.id),
    ]),
  ]
    .filter(number => !pending.has(number))
    .sort((one, other) => Number(one.slice(1)) - Number(other.slice(1)))
  if (numbers.length === 0 && answers?.isFailed !== true) {
    return null
  }
  const answersOf = (number: string) => {
    if (answers === undefined) {
      return ['Reading notes…']
    }
    if (answers.isFailed) {
      return ['The answered questions could not be read']
    }
    // Two notes files may use one number: the lines citing this one win.
    const cited = lines.filter(line => line.numbers.includes(number))
    const own = cited.filter(line => line.file === `${id}.md`)
    const written = (own.length > 0 ? own : cited)
      .flatMap(line => (line.text === null || line.text === '' ? [] : [line.text]))

    return written.length === 0 ? ['Answer not recorded'] : written
  }

  return Card(ui, {
    children: (
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        <Text {...roleProps(ui, 'heading')}>Questions and answers</Text>
        {numbers.length === 0 && (
          <Text {...roleProps(ui, 'secondary')} wrap="wrap">
            The answered questions could not be read
          </Text>
        )}
        {numbers.map(number => (
          <Box key={`qa:${number}`} flexDirection="column" minWidth={0}>
            <Text weight="semibold" wrap="wrap">
              {`${number} ${blocks.find(block => block.id === number)?.title ?? ''}`.trim()}
            </Text>
            {answersOf(number).map((line, index) => (
              <Text key={`qa:${number}:${index}`} {...roleProps(ui, 'secondary')} wrap="wrap">
                {line}
              </Text>
            ))}
          </Box>
        ))}
      </Box>
    ),
  })
}

// A mission with a row and where it stands, or one the history alone holds.
type Shown =
  | { view: MissionView; standing: MissionState; past: null }
  | { view: undefined; standing: null; past: NonNullable<ReturnType<typeof pastOf>> }

const shownOf = (context: BoardContext, id: string | undefined): Shown | null => {
  const view = viewsOf(context.board).views.find(one => one.row.id === id)
  if (view !== undefined) {
    const standing = standingsOf(context.board).all.find(one => one.view.row.id === id)?.standing ?? {
      word: label(view.column),
      waitsFor: [],
    }

    return { view, standing, past: null }
  }
  const past = id === undefined ? null : pastOf(context, id)

  return past === null ? null : { view: undefined, standing: null, past }
}

// The detail of one mission, plain words first: what it is, where it stands,
// what waits for the user, what was decided and when each step happened. The
// notes, the runs and the review are one tab away. `close` is the button that
// leaves it, drawn at the right of the title.
export const renderMissionDetail = (context: BoardContext, close: unknown = null) => {
  const { ui, board, actions, columns } = context
  const { Box, Link, Text } = ui
  const id = board.view.detail?.id
  const missions = board.light?.missions
  const shown = shownOf(context, id)
  if (id === undefined || missions === undefined || shown === null) {
    return (
      <Box flexDirection="column" gap={1} alignItems="flex-start">
        {close}
        <Text dimColor wrap="wrap">
          {`Mission ${id ?? ''} is not in the state file.`}
        </Text>
      </Box>
    )
  }
  const { view, standing, past } = shown
  const project = board.light?.project ?? ''
  // The files read when this mission was opened, for those the light sensor
  // does not follow.
  const opened = board.history?.opened?.id === id ? board.history.opened : null
  const notes = { ...opened?.files, ...missions.notes }
  const files = filesOf({ ...missions, notes }, id)
  const reviewFiles = files.filter(name => name !== `${id}.md`)
  const mainFiles = files.filter(name => name === `${id}.md`)
  const isRaw = board.view.toggled.includes(`mission:raw:${id}`)
  const sections = view?.row.sections ?? []
  const runs = view?.runs ?? []
  const mergedAt = view === undefined ? past.entry.at : view.mergedAt
  const textOf = (name: string) => notes[name]?.raw ?? ''
  const itemsOf = (name: string) => notes[name]?.items ?? []
  const sectionItems = sections.flatMap(number => missions.sections[number]?.items ?? [])
  const counts = byType([...mainFiles.flatMap(itemsOf), ...sectionItems])
  const reviewCounts = byType(reviewFiles.flatMap(itemsOf))
  const status = board.heavy?.status?.value
  const first = (kind: string) =>
    runs.filter(run => kindOf(run.type) === kind).sort((one, other) => one.started - other.started)[0]
  const current = view === undefined ? 0 : STEP_AT[view.column]
  const steps = STEPS.map((name, index) => ({
    label: name,
    state: index < current ? ('done' as const) : index === current ? ('doing' as const) : ('todo' as const),
  }))
  const reviews = runs.filter(run => kindOf(run.type) === 'council').length
  const design = first('rick')
  const code = first('morty')
  const history = [
    ...(design === undefined ? [] : [`designed ${day(design.started)}`]),
    ...(code === undefined ? [] : [`coded ${day(code.started)}`]),
    ...(reviews === 0 ? [] : [`${reviews} ${reviews === 1 ? 'review' : 'reviews'}`]),
    ...(mergedAt === null || mergedAt === undefined
      ? view?.column === 'merged'
        ? ['merged']
        : []
      : [`merged ${day(mergedAt)}`]),
  ].join(', ')
  // A running agent that already has a run record is listed once, by the record.
  const liveOnly = (view?.running ?? []).filter(agent => !runs.some(one => one.agentId === agent.id))
  const raw = [
    ...mainFiles.map(name => ({ name, text: textOf(name) })),
    ...sections.map(number => ({
      name: `NOTES.local.md § ${number}`,
      text: missions.sections[number]?.raw ?? '',
    })),
  ]
  // The tabs are exclusive; a stale key of a tab that is gone falls back to the
  // overview.
  // Runs are linked to rows only.
  const available = TABS.filter(
    tab => (tab !== 'review' || reviewFiles.length > 0) && (tab !== 'runs' || view !== undefined),
  )
  const active =
    available.find(tab => tab !== 'overview' && board.view.toggled.includes(tabKey(tab, id))) ??
    'overview'
  const select = async (next: string) => {
    for (const tab of TABS) {
      if (tab !== 'overview' && tab !== next && board.view.toggled.includes(tabKey(tab, id))) {
        await actions.toggle(tabKey(tab, id))
      }
    }
    if (next !== 'overview' && !board.view.toggled.includes(tabKey(next, id))) {
      await actions.toggle(tabKey(next, id))
    }
  }
  // Once read, the costs of the last days replace the figures of the runs
  // listed, for a mission with a row or without.
  const split = costsOf(board)
  const spend = id === undefined ? undefined : split?.byMission.get(id)
  // Until then the live runs, attributed as in the list.
  const live = split !== null || id === undefined ? undefined : breakdownOf(board)?.byMission.get(id)
  const spentFacts =
    split === null || (view !== undefined && !isOneMission(board, view))
      ? null
      : spend === undefined
        ? [costWords(split, id ?? '')]
        : [
            spendWords(spend),
            `${minutes(spend.time)} of agent time`,
            `${runsWord(spend.runs.length)} since ${shortDate(split.since)}`,
          ]

  const brief = summaryFor({ ...missions, notes }, id)
  const labels = brief === null ? TAB_LABELS : BRIEF_LABELS
  const stale = brief === null ? null : staleNote(brief.date, mergedAt)
  const summary =
    brief === null ? firstParagraph(withoutSummary(notes[`${id}.md`]?.raw ?? '')) : ''
  const decided = counts.find(one => one.type === 'decided')?.items ?? []
  const facts =
    view === undefined
      ? [
          past.group === null ? null : GROUP_WORDS[past.group],
          ...historyFacts(past.entry),
          ...(spentFacts ?? []),
        ].filter(part => part !== null)
      : [
          captionOf(context, { view, standing }),
          ...(spentFacts ??
            (live === undefined
              ? []
              : [spendWords(live), `${minutes(live.time)} of agent time`, runsWord(live.runs.length)])),
        ]
  const gauge = widthOf(columns)
  // A row has its state whatever the notes say; a mission of the history is
  // nothing but its notes, so their reading is said.
  const reading =
    view !== undefined
      ? null
      : opened === null || opened.isLoading
        ? 'Reading notes…'
        : opened.isMissing
          ? 'The notes file is gone or could not be read.'
          : null

  return (
    <Box flexDirection="column" gap={1} minWidth={0}>
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        <Box flexDirection="row" gap={1} justifyContent="space-between" minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text {...roleProps(ui, 'heading')} wrap="wrap">
              {`${id} ${view === undefined ? (past.entry.title ?? '') : nameOf(context, view)}`.trim()}
            </Text>
          </Box>
          {close !== null && <Box flexShrink={0}>{close}</Box>}
        </Box>
        {summary !== '' && (
          <Text {...roleProps(ui, 'secondary')} wrap="wrap">
            {summary}
          </Text>
        )}
      </Box>
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        {view !== undefined &&
          Gauge(ui, {
            percent: Math.min(100, progressOf(view)),
            cells: gauge.cells,
            pixels: gauge.pixels,
            state: standing.state ?? 'progress',
          })}
        <Text {...roleProps(ui, 'caption')} wrap="wrap">
          {facts.join(' · ')}
        </Text>
        {costsNotice(context, 'costs:retry:detail')}
      </Box>
      {view !== undefined && (
        <Box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}>
          {standing.waitsFor.map(question =>
            Action(ui, {
              keyName: `mission:answer:${question}`,
              label: `Answer ${question}`,
              primary: true,
              onPress: () => actions.openQuestion(question),
            }),
          )}
          {renderMissionButtons(context, id, true)}
        </Box>
      )}
      {view !== undefined && renderInstruct(context, id)}
      {reading !== null && (
        <Text {...roleProps(ui, 'secondary')} wrap="wrap">
          {reading}
        </Text>
      )}

      {Tabs(ui, {
        keyOf: tab => tabKey(tab, id),
        items: available.map(tab => ({ id: tab, label: labels[tab] })),
        active,
        onSelect: select,
      })}

      {active === 'overview' && (
        <Box flexDirection="column" gap={1} minWidth={0}>
          {brief !== null && summaryCard(context, brief, stale)}
          {view !== undefined && renderAtWork(context, view.running, { talks: view.talks })}
          {brief === null && decided.length > 0 &&
            Card(ui, {
              children: (
                <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
                  <Text {...roleProps(ui, 'heading')}>Decisions</Text>
                  {decided.slice(0, DECISIONS_SHOWN).map((item, index) => (
                    <Text key={`decision:${index}`} wrap="wrap">
                      {item.title === '' ? item.text : item.title}
                    </Text>
                  ))}
                  {decided.length > DECISIONS_SHOWN && (
                    <Text {...roleProps(ui, 'caption')}>
                      {`${decided.length - DECISIONS_SHOWN} more in the design notes`}
                    </Text>
                  )}
                </Box>
              ),
            })}
          {resultCard(context, id)}
          {answersCard(
            context,
            id,
            files.map(textOf),
          )}
          {view !== undefined && Card(ui, {
            children: (
              <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
                <Text {...roleProps(ui, 'heading')}>Timeline</Text>
                {view.column !== 'merged' && Steps(ui, { steps })}
                {(history !== '' || view.column === 'merged') && (
                  <Text wrap="wrap">
                    {history === '' ? 'Merged.' : `${history.charAt(0).toUpperCase()}${history.slice(1)}.`}
                  </Text>
                )}
              </Box>
            ),
          })}
          {view !== undefined && view.row.branch !== null && (
            <Text {...roleProps(ui, 'caption')} wrap="wrap">
              {`Branch ${view.row.branch}`}
            </Text>
          )}
        </Box>
      )}

      {active === 'notes' && (
        <Box flexDirection="column" gap={1} minWidth={0}>
          <Box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}>
            <Text dimColor>Sources</Text>
            {view !== undefined && <Text dimColor>State line</Text>}
            {files.map(name => (
              <Link key={`source:${name}`} href={fileHref(project, `notes/${name}`)}>{`notes/${name}`}</Link>
            ))}
            {sections.map(number => (
              <Link key={`source:§${number}`} href={fileHref(project, 'NOTES.local.md')}>
                {`NOTES.local.md § ${number}`}
              </Link>
            ))}
          </Box>
          <Box flexDirection="row" gap={1}>
            {Action(context.ui, {
              keyName: 'mission:structured',
              label: 'Structured',
              primary: !isRaw,
              onPress: () => isRaw && actions.toggle(`mission:raw:${id}`),
            })}
            {Action(context.ui, {
              keyName: 'mission:raw',
              label: 'Raw',
              primary: isRaw,
              onPress: () => !isRaw && actions.toggle(`mission:raw:${id}`),
            })}
          </Box>
          {!isRaw && counts.length === 0 && reading === null && (
            <Text dimColor wrap="wrap">
              No notes for this mission.
            </Text>
          )}
          {!isRaw && cardsOf(context, counts, id)}
          {isRaw &&
            raw.map(file => (
              <Box key={`raw:${file.name}`} flexDirection="column" minWidth={0}>
                <Text dimColor wrap="wrap">
                  {file.name}
                </Text>
                {file.text
                  .split(/\r?\n/)
                  .slice(0, RAW_LINES)
                  .map((line, index) => (
                    <Text key={`raw:${file.name}:${index}`} wrap="wrap">
                      {line === '' ? ' ' : line}
                    </Text>
                  ))}
              </Box>
            ))}
        </Box>
      )}

      {active === 'review' && (
        <Box flexDirection="column" gap={1} minWidth={0}>
          {reviewCounts.length === 0 && (
            <Text dimColor wrap="wrap">
              No structured notes in the review files.
            </Text>
          )}
          {cardsOf(context, reviewCounts, `${id}:review`)}
        </Box>
      )}

      {active === 'runs' && (
        <Box flexDirection="column" gap={1} minWidth={0}>
          {status === undefined && (
            <Text dimColor wrap="wrap">
              Loading…
            </Text>
          )}
          {liveOnly.map(agent => (
            <Box
              key={`run:live:${agent.id}`}
              flexDirection="row"
              gap={1}
              justifyContent="space-between"
              minWidth={0}
            >
              <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                {avatarOf(context.ui, agent.type)}
                <Box flexDirection="column" flexShrink={1} minWidth={0}>
                  <Text weight="semibold" wrap="wrap">
                    {shortType(agent.type)}
                  </Text>
                  <Text dimColor wrap="wrap">{`running · ${agent.description}`}</Text>
                </Box>
              </Box>
              <Box flexShrink={0}>
                <Text color="warning">●</Text>
              </Box>
            </Box>
          ))}
          {runs.map(run => (
            <Box
              key={`run:${run.agentId}`}
              flexDirection="row"
              gap={1}
              justifyContent="space-between"
              minWidth={0}
            >
              <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
                {avatarOf(context.ui, run.type)}
                <Box flexShrink={1} minWidth={0}>
                  <Text wrap="wrap">
                    {`${shortType(run.type)} · ${run.model} · ${minutes(run.ended - run.started)}`}
                  </Text>
                </Box>
              </Box>
              <Box flexShrink={0}>
                <Text>{typeof run.cost === 'number' ? `$${run.cost.toFixed(2)}` : 'no price'}</Text>
              </Box>
            </Box>
          ))}
          {status !== undefined && runs.length + liveOnly.length === 0 && (
            <Text dimColor wrap="wrap">
              No run linked.
            </Text>
          )}
        </Box>
      )}
    </Box>
  )
}
