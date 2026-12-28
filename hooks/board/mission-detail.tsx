import type { BoardContext, NoteType, NotesItem, NotesSummary } from '../../types/board'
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
import {
  captionOf,
  nameOf,
  progressOf,
  renderInstruct,
  renderMissionButtons,
  standingsOf,
} from './mission-list'
import {
  RAW_LINES,
  STEPS,
  STEP_AT,
  TYPE_LABELS,
  avatarOf,
  fileHref,
  firstParagraph,
  kindOf,
  label,
  minutes,
  shortType,
  viewsOf,
} from './missions'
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
  const [year, month, dayOfMonth] = date.split('-').map(Number)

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

// The detail of one mission, plain words first: what it is, where it stands,
// what waits for the user, what was decided and when each step happened. The
// notes, the runs and the review are one tab away. `close` is the button that
// leaves it, drawn at the right of the title.
export const renderMissionDetail = (context: BoardContext, close: unknown = null) => {
  const { ui, board, actions, columns } = context
  const { Box, Link, Text } = ui
  const id = board.view.detail?.id
  const missions = board.light?.missions
  const { views } = viewsOf(board)
  const view = views.find(one => one.row.id === id)
  if (id === undefined || missions === undefined || view === undefined) {
    return (
      <Box flexDirection="column" gap={1} alignItems="flex-start">
        {close}
        <Text dimColor wrap="wrap">
          {`Mission ${id ?? ''} is not in the state file.`}
        </Text>
      </Box>
    )
  }
  const project = board.light?.project ?? ''
  const files = filesOf(missions, id)
  const reviewFiles = files.filter(name => name !== `${id}.md`)
  const mainFiles = files.filter(name => name === `${id}.md`)
  const isRaw = board.view.toggled.includes(`mission:raw:${id}`)
  const sectionItems = view.row.sections.flatMap(number => missions.sections[number]?.items ?? [])
  const counts = byType([...mainFiles.flatMap(name => missions.notes[name].items), ...sectionItems])
  const reviewCounts = byType(reviewFiles.flatMap(name => missions.notes[name].items))
  const status = board.heavy?.status?.value
  const first = (kind: string) =>
    view.runs.filter(run => kindOf(run.type) === kind).sort((one, other) => one.started - other.started)[0]
  const current = STEP_AT[view.column]
  const steps = STEPS.map((name, index) => ({
    label: name,
    state: index < current ? ('done' as const) : index === current ? ('doing' as const) : ('todo' as const),
  }))
  const reviews = view.runs.filter(run => kindOf(run.type) === 'council').length
  const history = [
    ...(first('rick') === undefined ? [] : [`designed ${day(first('rick').started)}`]),
    ...(first('morty') === undefined ? [] : [`coded ${day(first('morty').started)}`]),
    ...(reviews === 0 ? [] : [`${reviews} ${reviews === 1 ? 'review' : 'reviews'}`]),
    ...(view.mergedAt === null || view.mergedAt === undefined
      ? view.column === 'merged'
        ? ['merged']
        : []
      : [`merged ${day(view.mergedAt)}`]),
  ].join(', ')
  // A running agent that already has a run record is listed once, by the record.
  const liveOnly = view.running.filter(agent => !view.runs.some(one => one.agentId === agent.id))
  const raw = [
    ...mainFiles.map(name => ({ name, text: missions.notes[name].raw })),
    ...view.row.sections.map(number => ({
      name: `NOTES.local.md § ${number}`,
      text: missions.sections[number]?.raw ?? '',
    })),
  ]
  // The tabs are exclusive; a stale key of a tab that is gone falls back to the
  // overview.
  const available = TABS.filter(tab => tab !== 'review' || reviewFiles.length > 0)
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
  const costs = view.runs.reduce((sum, run) => sum + run.cost, 0)
  const spent = view.runs.reduce((sum, run) => sum + (run.ended - run.started), 0)
  // Totals of runs not read yet are a gap, not zero.
  const known = status !== undefined

  const standing = standingsOf(board).all.find(one => one.view.row.id === id)?.standing ?? {
    word: label(view.column),
    waitsFor: [],
  }
  const brief = summaryFor(missions, id)
  const labels = brief === null ? TAB_LABELS : BRIEF_LABELS
  const stale = brief === null ? null : staleNote(brief.date, view.mergedAt)
  const summary =
    brief === null ? firstParagraph(withoutSummary(missions.notes[`${id}.md`]?.raw ?? '')) : ''
  const decided = counts.find(one => one.type === 'decided')?.items ?? []
  const facts = [
    captionOf(context, { view, standing }),
    ...(known && view.runs.length > 0
      ? [
          `$${costs.toFixed(2)}`,
          `${minutes(spent)} of agent time`,
          `${view.runs.length} ${view.runs.length === 1 ? 'run' : 'runs'}`,
        ]
      : []),
  ]
  const gauge = widthOf(columns)

  return (
    <Box flexDirection="column" gap={1} minWidth={0}>
      <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
        <Box flexDirection="row" gap={1} justifyContent="space-between" minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text {...roleProps(ui, 'heading')} wrap="wrap">
              {`${id} ${nameOf(context, view)}`.trim()}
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
        {Gauge(ui, {
          percent: Math.min(100, progressOf(view)),
          cells: gauge.cells,
          pixels: gauge.pixels,
          state: standing.state ?? 'progress',
        })}
        <Text {...roleProps(ui, 'caption')} wrap="wrap">
          {facts.join(' · ')}
        </Text>
      </Box>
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
      {renderInstruct(context, id)}

      {Tabs(ui, {
        keyOf: tab => tabKey(tab, id),
        items: available.map(tab => ({ id: tab, label: labels[tab] })),
        active,
        onSelect: select,
      })}

      {active === 'overview' && (
        <Box flexDirection="column" gap={1} minWidth={0}>
          {brief !== null && summaryCard(context, brief, stale)}
          {renderAtWork(context, view.running, { talks: view.talks })}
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
          {Card(ui, {
            children: (
              <Box flexDirection="column" minWidth={0} rowGap={air(ui, 0.5)}>
                <Text {...roleProps(ui, 'heading')}>Timeline</Text>
                {view.column !== 'merged' && Steps(ui, { steps })}
                {(history !== '' || view.column === 'merged') && (
                  <Text wrap="wrap">
                    {history === '' ? 'Merged.' : `${history[0].toUpperCase()}${history.slice(1)}.`}
                  </Text>
                )}
              </Box>
            ),
          })}
          {view.row.branch !== null && (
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
            <Text dimColor>State line</Text>
            {files.map(name => (
              <Link key={`source:${name}`} href={fileHref(project, `notes/${name}`)}>{`notes/${name}`}</Link>
            ))}
            {view.row.sections.map(number => (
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
          {!isRaw && counts.length === 0 && (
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
          {view.runs.map(run => (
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
                <Text>{`$${run.cost.toFixed(2)}`}</Text>
              </Box>
            </Box>
          ))}
          {status !== undefined && view.runs.length + liveOnly.length === 0 && (
            <Text dimColor wrap="wrap">
              No run linked.
            </Text>
          )}
        </Box>
      )}
    </Box>
  )
}
