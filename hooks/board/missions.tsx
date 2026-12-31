import type {
  AgentRun,
  AgentsJson,
  BoardContext,
  BoardData,
  CostReading,
  HistoryEntry,
  HistoryPlaces,
  MissionRow,
  NoteType,
  OrchStatus,
} from '../../types/board'
import { splitCosts, type CostSplit } from './costs'
import { MAIN_NOTES, mergesById, placeHistory, type PlaceInput } from './history'
import { Avatar } from './kit'
import { folderName, isOwnTree, linkAgent, ownTreeOf, rowOfText, type LinkTree } from './link'
import { filesOf } from './notes'
import { placeSigns } from './talks'
import { AGENT_HUE, PALETTE, STATE, TONE } from './tokens'

export type Column = 'design' | 'brief' | 'building' | 'review' | 'merge' | 'merged' | 'other'

const COLUMNS: { name: Column; label: string }[] = [
  { name: 'design', label: 'Design' },
  { name: 'brief', label: 'Brief' },
  { name: 'building', label: 'Building' },
  { name: 'review', label: 'Review' },
  { name: 'merge', label: 'To merge' },
  { name: 'merged', label: 'Merged' },
  { name: 'other', label: 'Other' },
]
export const TYPE_LABELS: Record<NoteType, string> = {
  decided: 'Decided',
  measures: 'Measures',
  risks: 'Risks',
  open: 'Open points',
  verified: 'Verified',
  brief: 'Brief',
  other: 'Other',
}
export const RAW_LINES = 400
export const HUE_OF: Record<Column, string> = {
  design: TONE.muted,
  brief: TONE.muted,
  building: STATE.progress,
  review: STATE.progress,
  merge: STATE.progress,
  merged: STATE.well,
  other: TONE.muted,
}

type Running = { id: string; type: string; description: string; firstSeenAt: number }

// The conversation, or another session, at work. Apart from `running`: it has
// no agent to open or to count.
export type Talking = {
  label: string
  // Unknown for the work of another repository.
  branch: string | null
  since: number
  isSession?: boolean
}

export type MissionView = {
  row: MissionRow
  column: Column
  running: Running[]
  talks: Talking[]
  runs: AgentRun[]
  // Last cited hash that is an ancestor of the base, as a time.
  mergedAt: number | null
  // The branch exists as a worktree or as an unmerged branch.
  hasBranch: boolean
}

export const label = (name: Column) => COLUMNS.find(column => column.name === name)?.label ?? name

export const stamp = (ms: number | null | undefined) =>
  ms === null || ms === undefined ? '—' : new Date(ms).toISOString().slice(0, 16).replace('T', ' ')

export const minutes = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))} min`

export const fileHref = (project: string, relative: string) =>
  `file:///${project.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')}/${relative}`

export const kindOf = (type: string) =>
  /rick$/.test(type) ? 'rick' : /morty$/.test(type) ? 'morty' : /council$/.test(type) ? 'council' : null

// Rule E-4, first rule that applies. `running` holds the live agents linked to
// the mission; meeseeks and any other type do not count. The conversation at
// work on it counts as a morty.
export const columnOf = (facts: {
  row: MissionRow
  running: Running[]
  hasTree: boolean
  isTreeMerged: boolean
  hasBranch: boolean
  isAncestor: boolean
  isTalking?: boolean
  hasNotes: boolean
  hasBriefTitle: boolean
}): Column => {
  const kinds = facts.running.map(agent => kindOf(agent.type))
  if (kinds.includes('morty') || facts.isTalking === true) {
    return 'building'
  }
  if (kinds.includes('council')) {
    return 'review'
  }
  if (kinds.includes('rick')) {
    return 'design'
  }
  if (facts.hasTree && !facts.isTreeMerged) {
    return 'merge'
  }
  if (facts.isTreeMerged || (!facts.hasBranch && facts.isAncestor)) {
    return 'merged'
  }
  if (!facts.hasBranch && facts.hasBriefTitle) {
    return 'brief'
  }
  if (facts.hasNotes) {
    return 'design'
  }

  return 'other'
}

// A mission that goes on after a first merge cites its new branch in its line:
// that one speaks for it while it is not merged, unless it is another mission's.
// Failing that, the branch of a worktree whose folder names the mission.
const onItsWork = (rows: MissionRow[], unmerged: Set<string>, ownTrees: LinkTree[]): MissionRow[] => {
  const owned = new Set(rows.map(row => row.branch))
  const isOnBranch = (row: MissionRow) => row.isRange || (row.branch !== null && unmerged.has(row.branch))
  const cited = rows.map(row => {
    if (isOnBranch(row)) {
      return row
    }
    const branch = (row.cited ?? []).find(one => unmerged.has(one) && !owned.has(one))

    return branch === undefined ? row : { ...row, branch }
  })
  const taken = new Set(cited.map(row => row.branch))
  const named = ownTrees
    .filter(tree => unmerged.has(tree.branch) && !taken.has(tree.branch))
    .map(tree => ({ branch: tree.branch, id: rowOfText(folderName(tree.path), rows) }))

  return cited.map(row => {
    const branch = isOnBranch(row) ? undefined : named.find(one => one.id === row.id)?.branch

    return branch === undefined ? row : { ...row, branch }
  })
}

// `unlinked` is the work on no mission; `sessions` counts the other sessions
// shown at work.
type Views = { views: MissionView[]; loose: AgentRun[]; unlinked: Talking[]; sessions: number }

// Every draw gets its own `board`, and several cards of one draw ask for the
// same views.
const viewsByBoard = new WeakMap<BoardData, Views>()

// The runs of the series and the agents now running, each linked to a mission
// (rule E-2) or not.
export const viewsOf = (board: BoardData): Views => {
  const known = viewsByBoard.get(board)
  if (known !== undefined) {
    return known
  }
  const views = readViews(board)
  viewsByBoard.set(board, views)

  return views
}

const readViews = (board: BoardData): Views => {
  const missions = board.light?.missions
  const status = board.heavy?.status?.value
  const facts = board.heavy?.missions
  const briefs = { ...facts?.briefs, ...missions?.briefs }
  const lightTrees = (board.light?.worktrees?.value ?? []).filter(tree => !tree.isMain)
  const trees = [
    ...lightTrees.map(tree => ({ branch: tree.branch, path: tree.path })),
    ...(status?.worktrees ?? []).map(tree => ({ branch: tree.branch, path: tree.path })),
  ]
  const merged = new Set((status?.worktrees ?? []).filter(tree => tree.merged).map(tree => tree.branch))
  const unmerged = new Set([
    ...lightTrees.map(tree => tree.branch).filter(branch => !merged.has(branch)),
    ...(status?.worktrees ?? []).filter(tree => !tree.merged).map(tree => tree.branch),
  ])
  const free = new Set((status?.free ?? []).map(entry => entry.branch))
  const rows = onItsWork(
    missions?.rows ?? [],
    new Set([...unmerged, ...free]),
    (board.light?.worktrees?.value ?? []).filter(isOwnTree),
  )
  const tree =
    board.talk == null ? null : ownTreeOf(board.talk.folder, board.light?.worktrees?.value ?? [])
  const since = tree === null ? undefined : board.talk?.since[tree.path]
  // A worktree read since the last reading of the folder has no time yet.
  const talking =
    tree === null || since === undefined
      ? null
      : {
          work: { label: 'conversation', branch: tree.branch, since },
          mission: linkAgent(
            { agentId: '', description: folderName(tree.path), briefBranch: tree.branch },
            rows,
            trees,
          ),
        }
  const others = placeSigns(
    board.light?.signs ?? [],
    board.light?.project ?? '',
    board.light?.worktrees?.value ?? [],
    rows,
    trees,
  )
  const atWork = talking === null ? others : [talking, ...others]
  const runs = seriesOf(status)?.runs ?? []

  const live = (board.light?.agents?.value ?? []).map(agent => ({
    agent,
    mission: linkAgent(
      { agentId: agent.id, description: agent.description, briefBranch: briefs[agent.id] },
      rows,
      trees,
    ),
  }))
  const linked = runs.map(run => ({
    run,
    mission: linkAgent(
      { agentId: run.agentId, description: run.description, briefBranch: briefs[run.agentId] },
      rows,
      trees,
    ),
  }))

  const views = rows.map((row): MissionView => {
    const running = live.filter(one => one.mission === row.id).map(one => one.agent)
    const files = missions === undefined ? [] : filesOf(missions, row.id)
    const main = missions?.notes[`${row.id}.md`]
    const ancestors = row.hashes
      .map(hash => facts?.hashes[hash])
      .filter(fact => fact?.ancestor === true)
    const dates = ancestors.map(fact => fact?.at ?? 0)
    const hasTree = row.branch !== null && unmerged.has(row.branch)
    const isTreeMerged = row.branch !== null && merged.has(row.branch)
    const hasBranch = hasTree || (row.branch !== null && free.has(row.branch))
    const talks = atWork.filter(one => one.mission === row.id).map(one => one.work)

    return {
      row,
      running,
      talks,
      runs: linked.filter(one => one.mission === row.id).map(one => one.run),
      mergedAt: dates.length > 0 ? Math.max(...dates) || null : null,
      hasBranch,
      column: columnOf({
        row,
        running,
        hasTree,
        isTreeMerged,
        hasBranch,
        isAncestor: ancestors.length > 0,
        isTalking: talks.length > 0,
        hasNotes: main !== undefined,
        hasBriefTitle: main?.items.some(item => item.type === 'brief') === true,
      }),
    }
  })

  return {
    views,
    loose: linked.filter(one => one.mission === null).map(one => one.run),
    unlinked: atWork.filter(one => one.mission === null).map(one => one.work),
    sessions: others.length,
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// `Dec 22`, in UTC like the other dates of the Board.
export const shortDate = (ms: number | null) =>
  ms === null ? null : `${MONTHS[new Date(ms).getUTCMonth()]} ${new Date(ms).getUTCDate()}`

// The runs the status script listed for the report or for the last days.
export const seriesOf = (status: OrchStatus | undefined): AgentsJson | undefined => {
  const series = status?.report?.agents ?? status?.agents ?? undefined

  return series === undefined || !('runs' in series) ? undefined : series
}

const liveRunsOf = (series: AgentsJson | undefined) =>
  (series?.runs ?? []).filter(run => typeof run === 'object' && run !== null)

// What `splitCosts` attributes runs with, whatever their source.
const splitFor = (board: BoardData, live: AgentRun[], reading: CostReading): CostSplit => {
  const missions = board.light?.missions
  const status = board.heavy?.status?.value
  const lightTrees = (board.light?.worktrees?.value ?? []).filter(tree => !tree.isMain)

  return splitCosts({
    live,
    reading,
    rows: viewsOf(board).views.map(view => view.row),
    stems: Object.keys(board.history?.notes ?? {})
      .filter(name => MAIN_NOTES.test(name))
      .map(name => name.slice(0, -3)),
    trees: [...lightTrees, ...(status?.worktrees ?? [])].map(tree => ({ branch: tree.branch, path: tree.path })),
    briefs: { ...reading.briefs, ...board.heavy?.missions?.briefs, ...missions?.briefs },
  })
}

const splitByBoard = new WeakMap<BoardData, CostSplit>()

// What the agents cost, mission by mission, once their costs were read. The
// runs are attributed at each draw, so rows and history that arrive after them
// correct it, and `views[].runs`, which the state reads, stays untouched.
export const costsOf = (board: BoardData): CostSplit | null => {
  const reading = board.costs?.reading
  if (reading === undefined || reading === null) {
    return null
  }
  const cached = splitByBoard.get(board)
  if (cached !== undefined) {
    return cached
  }
  const split = splitFor(board, liveRunsOf(seriesOf(board.heavy?.status?.value)), reading)
  splitByBoard.set(board, split)

  return split
}

const liveSplitByBoard = new WeakMap<BoardData, CostSplit>()

// The split of the costs once read; until then the same one over the live runs
// alone, whose total counts the runs the script did not list. Null while there
// is neither.
export const breakdownOf = (board: BoardData): CostSplit | null => {
  const loaded = costsOf(board)
  if (loaded !== null) {
    return loaded
  }
  const cached = liveSplitByBoard.get(board)
  if (cached !== undefined) {
    return cached
  }
  const series = seriesOf(board.heavy?.status?.value)
  if (series === undefined) {
    return null
  }
  const split = splitFor(board, [], {
    since: series.since,
    runs: liveRunsOf(series),
    total: series.total?.cost ?? 0,
    briefs: {},
  })
  liveSplitByBoard.set(board, split)

  return split
}

export { titleOf } from './history'

// Git alone tells the merged missions: until it has been read once, every one
// of them would show as under way. A later failure keeps the last reading.
export const gitReading = (board: BoardData): 'read' | 'loading' | 'failed' =>
  board.heavy?.status?.value !== undefined ? 'read' : board.heavy?.failure ? 'failed' : 'loading'

// A range or grouped row names no mission of its own, unless a notes file does:
// it gets no run, and so says nothing about costs.
export const isOneMission = (board: BoardData, view: MissionView) =>
  !view.row.isRange || board.history?.notes[`${view.row.id}.md`] !== undefined

// What the history and the table give to attribute the merges.
const placeInputOf = (board: BoardData, all: { view: MissionView }[]): PlaceInput | null => {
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
export const historyOf = (board: BoardData, all: { view: MissionView }[]): HistoryPlaces => {
  const input = placeInputOf(board, all)

  return input === null ? { finished: [], open: [], none: [], others: [] } : placeHistory(input)
}

// The merges attributed to any mission, with or without a row.
export const mergesOf = (
  board: BoardData,
  all: { view: MissionView }[],
): ((id: string) => HistoryEntry['merges']) => {
  const input = placeInputOf(board, all)

  return input === null ? () => [] : mergesById(input)
}

export const firstParagraph = (raw: string) => {
  const lines = raw.split(/\r?\n/)
  const first = lines.findIndex(line => line.trim() !== '' && !/^#/.test(line))
  if (first < 0) {
    return ''
  }
  const end = lines.slice(first).findIndex(line => line.trim() === '')
  const text = lines
    .slice(first, end < 0 ? undefined : first + end)
    .join(' ')
    .replace(/[`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

  return text.length > 160 ? `${text.slice(0, 159)}…` : text
}

// Steps of a mission, as the columns they follow. The mission's column says
// which one is in progress; `merge` is "Ready".
export const STEPS = ['Design', 'Brief', 'Build', 'Review', 'Ready', 'Merged']
export const STEP_AT: Record<Column, number> = {
  design: 0,
  brief: 1,
  building: 2,
  review: 3,
  merge: 4,
  merged: STEPS.length,
  other: -1,
}

// `microverse:rick` gives `rick`.
export const shortType = (type: string) => type.replace(/^.*:/, '')

export const avatarOf = (ui: BoardContext['ui'], type: string) => {
  const kind = kindOf(type)

  return Avatar(ui, {
    letter: (kind?.[0] ?? '?').toUpperCase(),
    hue: kind === null ? PALETTE.text2 : AGENT_HUE[kind],
  })
}
