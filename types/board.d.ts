// Types of the `board` module (hooks/board). Every `$.state` key the board uses
// is declared here: `plugin validate --strict` refuses a key that is not
// declared.

// A value read by a sensor and the time it was read. A sensor that fails keeps
// its previous value with the old `at`, so the pane can say how stale it is.
export type Sensed<T> = { value: T; at: number }

export type LightWorktree = {
  branch: string
  path: string
  head: string
  // The first entry of `git worktree list` is the repository's own checkout.
  isMain: boolean
}

export type LightAgent = {
  id: string
  type: string
  description: string
  status: string
  // When the board first saw the agent running: the roster has no start time.
  firstSeenAt: number
}

export type LightRateLimit = {
  kind: string
  percentUsed: number
  resetsAt?: string
}

export type LightUsage = {
  rateLimits: LightRateLimit[]
  contextPercent?: number
}

export type LightState = {
  exists: boolean
  // `Q<n>` of the state file's Questions section still waiting (rule D-2).
  pending: string[]
  isAudioOn: boolean
  // A `Launches: paused` line: the orchestrator starts no agent.
  isPaused?: boolean
}

// Missions (hooks/board/notes.ts, missions.tsx).
export type NoteType =
  | 'decided'
  | 'measures'
  | 'risks'
  | 'open'
  | 'verified'
  | 'brief'
  | 'other'

// One sub-section of a notes file: its title and its first paragraph.
export type NotesItem = { title: string; type: NoteType; text: string }

// The text written for the user at the head of a mission's notes: the day of its
// last rewrite (`YYYY-MM-DD`) and its sub-sections, `title` empty before the
// first `###`, `text` one line per paragraph or bullet.
export type NotesSummary = {
  date: string
  parts: { title: string; text: string }[]
}

// A parsed notes file, kept with the stamp (`mtimeMs:size`) it was read at.
export type NotesFile = {
  stamp: string
  raw: string
  items: NotesItem[]
  // Of `notes/<Id>.md` only. `null`: read, none; absent: kept from a version
  // that did not read it.
  summary: NotesSummary | null
}

// One line of the state file's mission table.
export type MissionRow = {
  id: string
  // `E1-E29` or `E3, E4`: shown, never a link target.
  isRange: boolean
  branch: string | null
  title: string
  hashes: string[]
  // `NOTES.local.md` sections the line cites, as numbers.
  sections: string[]
  // Work branches the whole line cites, in order.
  cited?: string[]
  // Absolute folders the whole line cites.
  folders?: RowFolder[]
}

export type RowFolder = {
  // With `/`, without a trailing one.
  path: string
  // `(session …)` follows it: the form that names another session's folder.
  isSession: boolean
}

export type MissionsLight = {
  // `mtimeMs:size` of the state file the rows come from.
  stateStamp: string | null
  rows: MissionRow[]
  // By file name under `notes/` (`E7.md`, `E7.review-1.md`).
  notes: Record<string, NotesFile>
  // By section number of `NOTES.local.md`.
  sections: Record<string, NotesFile & { title: string }>
  notesStamp: string | null
  // By agent id: the branch of the brief the store holds, when it holds one.
  briefs: Record<string, string>
}

// One merge of the base's first-parent line.
export type HistoryMerge = { hash: string; at: number; subject: string }

// A merge a `Merged:` line of a notes file states, with the sub-mission the
// line names.
export type HistoryClaim = { hash: string; at: number | null; sub: string | null }

// What is kept of one main notes file: facts, not its text.
export type NoteFacts = {
  // `mtimeMs:size`; empty after a failed read, which is tried again.
  stamp: string
  changedAt: number
  title: string | null
  // A `- [ ]` outside code blocks.
  hasOpenBox: boolean
  claims: HistoryClaim[]
  // Hashes an older note says were merged, with the Ids of the same line.
  mentions: { hash: string; named: string[]; sub: string | null }[]
  isUnread: boolean
}

// A row of the table as the history needs it.
export type HistoryRow = {
  id: string
  isRange: boolean
  isMerged: boolean
  hashes: string[]
}

export type HistoryEntry = {
  id: string
  title: string | null
  changedAt: number
  // `isKnown` is null while the merges are not read.
  merges: (HistoryClaim & { isKnown: boolean | null })[]
  at: number | null
  isUnread: boolean
}

export type HistoryPlaces = {
  finished: HistoryEntry[]
  open: HistoryEntry[]
  none: HistoryEntry[]
  // Merges no mission claims.
  others: HistoryMerge[]
}

// The notes of a mission that the light reading does not hold, read on demand
// for its detail.
export type OpenedNotes = {
  id: string
  isLoading: boolean
  // The notes file is gone or could not be read.
  isMissing: boolean
  files: Record<string, NotesFile>
}

// A line of `notes/answered-questions.md`: `text` is null on a line that
// answers several questions at once.
export type AnswerLine = { numbers: string[]; file: string | null; text: string | null }

// That file, read when a mission is opened. No file is an empty one.
export type AnswersRead = { stamp: string; isFailed: boolean; lines: AnswerLine[] }

// The reading behind the Missions tab, filled in passes of a few files.
export type History = {
  root: string
  // By file name under `notes/`, main files only.
  notes: Record<string, NoteFacts>
  // Files still to read.
  pending: number
  // Null until git answered once.
  merges: HistoryMerge[] | null
  mergesFailed: boolean
  listFailed: boolean
  isNotesCapped: boolean
  isMergesCapped: boolean
  opened: OpenedNotes | null
  // Absent until a mission is opened.
  answers?: AnswersRead
  // The last commits, read only for a project with no mission and no merge;
  // null when git failed.
  commits?: HistoryMerge[] | null
}

// What `git` says about the hashes the table cites.
export type MissionsHeavy = {
  hashes: Record<string, { ancestor: boolean; at: number | null }>
  briefs: Record<string, string>
}

// Light reading: no node process, no model token. One per project root.
export type Light = {
  // Absolute path of the repository's root.
  project: string
  // What `$.session.root()` gave: the key of the reading. It differs from
  // `project` in spelling on Windows (`D:\` against `D:/`), and in place when
  // the session runs in a subfolder or a worktree.
  root: string
  at: number
  worktrees: Sensed<LightWorktree[]> | null
  agents: Sensed<LightAgent[]> | null
  usage: Sensed<LightUsage> | null
  state: Sensed<LightState> | null
  missions?: MissionsLight
  // Fresh signs of the other sessions.
  signs?: TalkSign[]
  questions?: QuestionsLight
  failures: string[]
}

export type ErrorJson = { error: string }

export type QuotaCounter = {
  used: number
  resetsAt: number
  observedAt: number
  source: string
} | null

export type QuotaAdvice = { level: string; text: string; more: number }

// Where each option's value came from.
export type QuotaOptionSource = 'flag' | 'env' | 'local' | 'project' | 'user' | 'weekday_reserve' | 'default'

export type QuotaOptionSources = {
  week_target: QuotaOptionSource
  end_reserve: QuotaOptionSource
  end_reserve_days: QuotaOptionSource
  five_hour_limit: QuotaOptionSource
  quota_file: QuotaOptionSource
  max_agents: QuotaOptionSource
  quota_mode: QuotaOptionSource
}

// The cost of the finished runs of a role or a cell, in API-equivalent dollars.
export type QuotaRunCost = { n: number; median: number | null }

// `calibration.json` (docs/quota-contract.md § 4). The optional keys are absent
// from a file written by an older install, printed when a new computation fails.
export type QuotaCalibration = {
  at: number
  source: 'extension' | 'statusline'
  eventsKey?: string
  ratio5: number | null
  n5: number
  ratio7: number | null
  n7: number
  base5?: number | null
  base7?: number | null
  since: number | null
  change: string | null
  roles: { rick: QuotaRunCost; morty: QuotaRunCost; council: QuotaRunCost }
  cells?: Record<string, QuotaRunCost>
}

// A dated promotion, times in ms.
export type QuotaEvent = {
  id: string
  factor: number
  start: number
  end: number
  counters: ('five-hour' | 'seven-day')[]
  source: string
}

// `orch-quota --json` with counters.
export type QuotaMetered = {
  v: 1
  mode: 'metered'
  // The main worktree of the working directory, else that directory.
  project: string
  counters: { five: QuotaCounter; week: QuotaCounter }
  // The dated promotion in force, then the next one to begin.
  event: QuotaEvent | null
  nextEvent: QuotaEvent | null
  limits: { target: number; reserve: number; reserveDays: number; fiveHour: number }
  period: { name: string; start: number; end: number; target: number }
  // Every period of the window, ordered and contiguous, as `orch-quota` cut them.
  periods: { name: string; start: number; end: number; target: number }[]
  pace: { expected: number; actual: number; delta: number; left: number }
  // `null`: the count was given with `--running`.
  running: { total: number; others: number | null; conversations: number | null; points: number | null }
  agentCost: {
    points: number
    runs: number | null
    cell: string | null
    source: 'given' | 'cell' | 'model' | 'role' | 'default'
  }
  // `null`: no usable registry, or the project is not in it.
  priority: { rank: number; paused: boolean; reserve: number; ahead: string[] } | null
  maxAgents: number
  optionSources: QuotaOptionSources
  advice: QuotaAdvice
  warnings: string[]
  history: { at: number; used: number; reset?: true }[]
  // Only with `--calibrate`.
  calibration?: QuotaCalibration | null
}

// `orch-quota --json` when the plan has no quota windows: no counters, no pace.
export type QuotaOff = {
  v: 1
  mode: 'off'
  reason: string
  running: { total: number; others: number | null; conversations: number | null; points: null }
  maxAgents: number
  optionSources: QuotaOptionSources
  advice: QuotaAdvice
  warnings?: string[]
}

// What `orch-quota --json` prints. `orch-status` removes `v` from the object it
// passes on: a reader of `OrchStatus` must not rely on it.
export type QuotaJson = QuotaMetered | QuotaOff

// The quota the Cockpit holds apart from the heavy reading: the newest answer
// of `orch-quota` itself or of `orch-status`, without `v`.
export type HeldQuota = {
  value: QuotaJson
  // When the run that gave it started, which orders two answers, and ended.
  startedAt: number
  at: number
  // From the Board's own `orch-quota` run, which wins a tie.
  isDirect: boolean
}

export type QuotaRead = {
  project: string
  // Null while no run has given a quota.
  reading: HeldQuota | null
  // The `orch-quota` run that failed after the reading, or with none.
  failure: { line: string; startedAt: number } | null
}

// A week of quoca's history. `used` has one figure per segment the counter was
// read in, none when the week was not read.
export type PastWeek = { start: number; used: number[]; factors: number[]; full: number }

export type PastMissing = 'not installed' | 'not started' | 'disabled' | 'broken'

// Why the last read of quoca gave no weeks.
export type PastProblem =
  | { kind: 'missing'; why: PastMissing }
  | { kind: 'error' }
  | { kind: 'unsupported' }
  | { kind: 'failed'; reason: string }

export type PastWeeks = {
  root: string
  // When quoca was last asked, and answered or not.
  readAt: number
  // The last good answer.
  good: { rows: PastWeek[]; target: number | null; warnings: string[]; at: number } | null
  problem: PastProblem | null
}

// The error form of `orch-quota --json`.
export type QuotaError = { v: 1; error: string }

export type ContextJson = {
  session: string
  model: string
  tokens: number
  threshold: number
  percent: number
  verdict: string
}

export type TokenCounts = {
  input: number
  write5m: number
  write1h: number
  read: number
  output: number
}

export type AgentRun = {
  agentId: string
  type: string
  model: string
  description: string
  started: number
  ended: number
  requests: number
  tokens: TokenCounts
  // Null when the model has no price.
  cost: number | null
  advisor: { calls: number; cost: number }
  finished: boolean
}

export type AgentsJson = {
  since: number
  runs: AgentRun[]
  total: { cost: number; advisor: { calls: number; cost: number } }
}

export type CostRun = AgentRun

// What the agents of the last 30 days cost, as `orch-usage` listed it.
export type CostReading = {
  since: number
  runs: CostRun[]
  // Every run of the period, listed or not.
  total: number
  // The branches of the briefs the store holds for those runs, by agent Id.
  briefs: Record<string, string>
}

// The reading behind `Load costs`, for one project root.
export type Costs = {
  root: string
  isLoading: boolean
  // Why the last reading failed; the one before it stays.
  error: string | null
  reading: CostReading | null
}

export type StateSection = { title: string; kind: string; lines: string[] }

export type StatusWorktree = {
  branch: string
  path: string
  rel: string
  merged: boolean
  last: string | null
  dirty: boolean
}

// `orch-status --json`, version 1 (rule B6).
export type OrchStatus = {
  v: 1
  project: string
  base: { name: string; tip: string }
  lastReport: { sha: string; line: string } | null
  state: { exists: boolean; sections: StateSection[] }
  worktrees: StatusWorktree[]
  free: { branch: string; sha: string; subject: string }[]
  report: {
    since: { sha: string; at: number }
    base: string
    merged: { sha: string; subject: string; at: number }[]
    agents: AgentsJson | ErrorJson
    quota: QuotaJson | ErrorJson
    context: ContextJson | ErrorJson
  } | null
  agents: AgentsJson | null
  quota: QuotaJson | ErrorJson
  context: ContextJson | ErrorJson
}

// Heavy reading: the last good `orch-status --json` and, apart, the line of
// the run that failed since (one line, replaced by the next run).
export type Heavy = {
  project: string
  status: Sensed<OrchStatus> | null
  failure: string | null
  missions?: MissionsHeavy
}

export type DetailKind = 'mission' | 'question' | 'agent'

export type View = {
  tab: 'cockpit' | 'missions' | 'usage' | 'settings'
  detail: { kind: DetailKind; id: string; from?: string } | null
  // Keys of the folds flipped from their default.
  toggled: string[]
  // The question opened in the list. Absent or null: the first one without an
  // answer.
  question?: string | null
  // What the Missions tab is searched for; kept for the session only.
  filter?: string
}

// `orch-config --json`: the plugin options as the scripts read them.
export type OrchSpec = {
  type: 'number' | 'string' | 'file'
  min?: number
  max?: number
  default?: number | string
  // The choices of a text field.
  options?: string[]
}

export type OrchOption = {
  value: number | string | null
  // `user`, `project`, `local`, `default` or `weekday_reserve` (the old name
  // of `end_reserve`, which supplied the value).
  source: string
  file?: string
  spec: OrchSpec
  group: string
}

export type OrchConfig = {
  options: Record<string, OrchOption>
  groups: Record<string, string[]>
  project: {
    model: string | null
    advisorModel: string | null
    autoCompactWindow: number | null
    compactMismatch: boolean
  }
  notes: string[]
  // Set when the quoca plugin computes the quota: the quota group is then its
  // settings, not microverse's.
  quoca?: { root: string }
}

// What the Settings tab keeps. `answer` is what the last change of `key` came
// to, shown under that setting; it lives here, not in the module: a successful
// write reloads the module. `locked` lists the options whose `$.config.set`
// threw, shown read-only from then on.
export type SettingsState = {
  config?: OrchConfig
  at?: number
  error?: string
  draft?: { key: string; value: string | number }
  answer?: { key: string; text: string }
  locked?: string[]
}

// The part of a `$.config.list()` row the tab compares and checks.
export type EngineRow = { key: string; value: unknown; isLocked: boolean }

// One check of `agent-check --json` (schema B4).
export type CheckItem = {
  name: string
  state: 'ok' | 'fail' | 'skip'
  detail: string
  lines: string[]
}

// agent-check result of a branch, by branch name. `running` has no checks yet.
export type CheckResult = {
  at: number
  // `error`: nothing could be checked (E33g); `error` below says why.
  state: 'running' | 'done' | 'error'
  verdict?: 'green' | 'needs-fixes'
  checks: CheckItem[]
  error?: string
  // A click that found the check already running.
  note?: string
}

// Last quota reading sent to the status line recorder.
export type QuotaSent = {
  at: number
  five: { used: number; resetsAt: number } | null
  week: { used: number; resetsAt: number } | null
}

// The answers picked on the Board and not sent yet. What left the Board lives
// in the outbox.
export type AnswerState = {
  // One per question, in the order picked. Optional: absent means none.
  picks?: AnswerPick[]
  // Questions whose pick the last send left out because it no longer applied.
  dropped?: string[]
  // Why the answers did not leave. Optional: an older stored value has none.
  refusal?: {
    question: string
    // `unknown`: the engine refused without a cause. Never read as `no_composer`.
    // `unread`: the files could not be read again, nothing was filled.
    // `unanswered`: the app did not answer, the text may have landed.
    // `dropped`: the send was dropped, and the box was filled instead.
    cause: 'dialog' | 'no_composer' | 'unanswered' | 'draft' | 'unknown' | 'unread' | 'dropped'
    // What the engine or a hook said when it dropped the send.
    reason?: string
  } | null
  // The last text the board wrote into the box; null (or absent) when the box
  // holds nothing of ours.
  filled?: string | null
}

// `boxed`: written in the prompt box, waiting for the person to send it.
export type OutboxStage = 'boxed' | 'queued' | 'sent' | 'read' | 'unconfirmed'

// One message the Board sent, or put in the box, and how far it got.
export type OutboxItem = {
  id: string
  kind: 'answers' | 'gesture'
  text: string
  // Empty for a gesture.
  answers: AnswerPick[]
  gesture?: GestureName | 'instruct'
  // The mission an instruction is about.
  mission?: string
  at: number
  stage: OutboxStage
  // The turn that carries it; absent when none was recognised.
  turnId?: string
  // `turnId` is the turn that ran when the person sent the message, which may
  // not be the one that carries it: a later turn with its text takes it over.
  viaSubmit?: true
  readAt?: number
}

export type Outbox = {
  items: OutboxItem[]
  // Questions of which the prompt box may still hold an answer that is not to
  // be sent from it.
  older?: string[]
}

// A picked answer; `option` is the letter of an option pick, absent for the
// user's own words.
export type AnswerPick = AnswerToken & { option?: string }

// One question's answer as it appears in the box: `Q37 a` or `Q37 <free text>`.
export type AnswerToken = { question: string; token: string }

// Questions to the user (hooks/board/questions.tsx).
export type QuestionOption = { letter: string; title: string; effect: string }

// A fenced block or a Markdown table of a question block, lines kept as written.
export type QuestionFigure = {
  // `svg` when `lang` is `svg`, `text` for the rest (a table has an empty `lang`).
  kind: 'svg' | 'text'
  lang: string
  source: string
  alt: string
  // How many paragraphs of `context` come before it.
  at: number
}

// A `### Q<n>. <question>` block of a notes file (rule D-1).
export type QuestionBlock = {
  id: string
  title: string
  context: string
  // Absent from a cache entry made before figures existed: read it as `[]`.
  figures: QuestionFigure[]
  options: QuestionOption[]
  // A letter of `options`, or null.
  recommended: string | null
  // The text that argues for it. Absent when the block gives none, and from a
  // cache entry made before it was kept.
  reason?: string
  waits: string | null
}

export type PendingQuestion = {
  id: string
  // `notes/<mission>.md`, when the bullet names one.
  file: string | null
  title: string
}

export type AnsweredQuestion = { id: string; answer: string; date: string | null }

export type QuestionsLight = {
  // `mtimeMs:size` of the state file the lists come from.
  stateStamp: string | null
  pending: PendingQuestion[]
  answered: AnsweredQuestion[]
  // By file name under `notes/`: the blocks of the files the bullets name, and
  // of every notes file once a detail was opened (rule D-3).
  files: Record<string, { stamp: string; blocks: QuestionBlock[] }>
  isScanned: boolean
  // When the last reading that found everything started.
  startedAt?: number
}

// Per agent id: what the board saw the agent do.
export type Activity = {
  lastTool: string
  calls: number
  step: string
  startedAt: number
  updatedAt: number
  // E33g: the one-line summary of the last tool call, and the last calls.
  lastSummary?: string
  tools?: AgentTool[]
  // The roster call was refused: not the same as "not read yet" (no entry).
  unavailable?: boolean
  // Commits ahead of the base, null when it could not be counted.
  ahead?: number | null
  // Read when the detail opens.
  brief?: BriefRecord | null
  branch?: AgentBranch
}

// What the brief store holds under `brief:<agentId>`.
export type BriefRecord = {
  at: number
  type: string
  model: string
  description: string
  branch: string | null
  mission: string | null
  text: string
}

export type AgentTool = { tool: string; summary: string; state: 'ok' | 'error' | 'running' }

// `added` and `removed` are null for a binary file, which git counts as `-`.
export type AgentFile = { path: string; added: number | null; removed: number | null }

// The branch of an agent, null where git could not answer.
export type AgentBranch = {
  at: number
  files: AgentFile[] | null
  // Files changed in all, beyond the eight listed.
  total: number | null
  // Files not committed.
  dirty: number | null
}

// The turn of the conversation and the folder it was last read in.
export type Talk = {
  turnId: string
  folder: string
  // When each own worktree was first seen in this turn, by its path.
  since: Record<string, number>
}

// What a session publishes in `$.store` under `talk:<session id>` while it
// works.
export type TalkSign = {
  v: 1
  root: string
  // Where its turn works; empty when the session does not say.
  folder: string
  isTurn: boolean
  // Agents not finished; null when they cannot be listed.
  agents: number | null
  // The first write since the last erase.
  since: number
  at: number
}

export type BoardData = {
  // Only the reading of the turn now running.
  talk?: Talk | null
  // Absent or null until the Missions tab asked for it.
  history?: History | null
  // Absent or null: not loaded.
  costs?: Costs | null
  light: Light | null
  heavy: Heavy | null
  // Optional: absent means the quota was not read apart.
  quota?: QuotaRead | null
  // Absent or null: quoca not asked yet, or being asked for the first time.
  pastWeeks?: PastWeeks | null
  view: View
  // By branch.
  checks: Record<string, CheckResult>
  answer: AnswerState
  // Optional: absent means nothing was sent.
  outbox?: Outbox
  // By agent id.
  activity: Record<string, Activity>
  // The Settings tab, absent in a render that has none to show.
  settings?: SettingsState
  // `$.config.list()` rows of the plugin, read at render; null when unreadable.
  engineRows?: EngineRow[] | null
}

// The components `$.ui.resolve(e)` hands a render. Written out because the file
// named by plugin.json `types` may not import anything.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type UiComponent = (props: any) => any

export type BoardUi = {
  Box: UiComponent
  Text: UiComponent
  Button: UiComponent
  Code: UiComponent
  Input: UiComponent
  Link: UiComponent
  Select: UiComponent
  // Only a surface that draws images has it.
  Svg?: UiComponent
}

export type GestureName = 'launch' | 'pause' | 'resume' | 'report'

export type BoardActions = {
  refresh: () => unknown
  setTab: (tab: View['tab']) => unknown
  closeDetail: () => unknown
  // Starts a reading of what the agents cost, without waiting for it.
  loadCosts: () => unknown
  // `from` is the key of what was pressed, when it is not the list's own: closing
  // the detail scrolls back to it.
  openDetail: (kind: DetailKind, id: string, from?: string) => unknown
  // Flips a fold from its default: adds the key to `view.toggled`, or removes it.
  toggle: (key: string) => unknown
  // The text the Missions tab is searched for; empty leaves the search.
  setFilter: (text: string) => unknown
  // Opens the detail of a question and, once, reads the notes files for its block.
  openQuestion: (id: string) => unknown
  // Unfolds the context of a question in the list, or folds it back; reads the
  // notes files once when its block is not known yet.
  showContext: (id: string) => unknown
  // Opens a question in the list; the others show as one row each.
  focusQuestion: (id: string) => unknown
  // Picks an option, or removes it when it is already the pick. Nothing is
  // written to the prompt box.
  chooseAnswer: (id: string, letter: string) => unknown
  // Picks the recommended option of every open question without an answer.
  chooseRecommended: () => unknown
  // The user's own words, from an `Input`; the only text a render hands over.
  addFreeAnswer: (id: string, text: string) => unknown
  removeAnswer: (id: string) => unknown
  // Sends the picks to the conversation, or fills the prompt box where the app
  // cannot send. It takes no text: the text is built from the picks, checked
  // against the files as they stand.
  sendAnswers: () => unknown
  // Puts an unconfirmed message in the prompt box instead.
  putInBox: (id: string) => unknown
  // A button of the Cockpit: asks the conversation for a fixed request, by name.
  sendGesture: (name: GestureName) => unknown
  // The user's own words about one mission.
  instruct: (id: string, text: string) => unknown
  // Forgets a tracked message, which gives its questions back.
  dismissSend: (id: string) => unknown
  // E33g: opens an agent's detail and reads its brief and branch; runs
  // agent-check on a branch.
  openAgent: (id: string) => unknown
  runCheck: (branch: string) => unknown
  // Settings tab, first step: validates what was picked or typed and keeps it
  // as the draft; nothing is written.
  settingsDraft: (key: string, raw: string) => unknown
  // Second step: writes the draft through `$.config.set`.
  settingsApply: () => unknown
}

// What every section renderer of the Cockpit receives.
export type BoardContext = {
  ui: BoardUi
  board: BoardData
  // `e.props.bodyColumns`: the width the pane body has.
  columns: number
  actions: BoardActions
}

// ---- Hub mode (E57 B5): `orch-hub status --json`, as docs/hub-contract.md gives it.

export type HubProject = {
  name: string
  root: string
  rank: number
  paused: boolean
  trust: string
  // Milliseconds of the last conversation timestamp; null when none.
  lastActivity: number | null
  agents: number
  // Null unless the profile is approved: no section is then read.
  state: { exists: boolean; missions: string; questions: string; lastReport: string | null } | null
  inbox: { pending: number; answers?: string[] }
}

export type HubStatus = {
  v: 1
  hub: string
  projects: HubProject[]
  inbox: { pending: { hub: number } }
  warnings: string[]
}

// The block of a question, read on demand by `orch-hub question`; `error` when
// the read was refused.
export type HubBlock = { block: QuestionBlock | null; error: string | null }

export type HubState = {
  // Null until the first reading; `error` is the one of the last failed reading
  // (the previous `status` stays on screen).
  status: HubStatus | null
  readAt: number | null
  error: string | null
  // Opened question detail.
  open: { name: string; id: string } | null
  blocks: Record<string, HubBlock>
  // Why the last write was refused, shown at the foot of the list.
  refusal: string | null
}

export type HubActions = {
  refresh: () => unknown
  // `rank` is the new one: 1 goes first.
  setRank: (name: string, rank: number) => unknown
  setPaused: (name: string, paused: boolean) => unknown
  openQuestion: (name: string, id: string) => unknown
  closeQuestion: () => unknown
  answerOption: (name: string, id: string, letter: string) => unknown
  answerFree: (name: string, id: string, text: string) => unknown
}

export type HubContext = {
  ui: BoardUi
  hub: HubState
  now: number
  columns: number
  actions: HubActions
}

declare module 'claude-code' {
  interface PluginState {
    microverse: {
      hub: Shaped<HubState>
      light: Shaped<Light | null>
      heavy: Shaped<Heavy | null>
      quota: Shaped<QuotaRead | null>
      view: Shaped<View>
      checks: Shaped<Record<string, CheckResult>>
      quotaSent: Shaped<QuotaSent | null>
      answer: Shaped<AnswerState>
      outbox: Shaped<Outbox>
      // The id of the running turn of the conversation.
      mainTurn: Shaped<string | null>
      talk: Shaped<Talk | null>
      activity: Shaped<Record<string, Activity>>
      settings: Shaped<SettingsState>
      history: Shaped<History | null>
      costs: Shaped<Costs | null>
      pastWeeks: Shaped<PastWeeks | null>
    }
  }
}
