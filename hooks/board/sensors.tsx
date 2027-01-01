import type { AgentInfo, EngineInterface, PluginOptions } from 'claude-code'

import type {
  AgentsJson,
  CostReading,
  Heavy,
  HubState,
  HubStatus,
  Light,
  LightAgent,
  LightState,
  LightUsage,
  LightWorktree,
  OrchStatus,
  QuotaJson,
  Sensed,
} from '../../types/board'

type Engine = EngineInterface

export const PROFILE = '.claude/orchestration/profile.json'
const HUB_MARKER = '.claude/orchestration/hub.json'
const STATE_FILE = 'CLAUDE.local.md'
// A session id is a folder name under the project: same test as quota.ts.
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/
export const FINISHED = ['completed', 'failed', 'killed']
const HEAVY_TIMEOUT_MS = 60_000
const QUOTA_TIMEOUT_MS = 30_000
// Above the 8 s `orch-board-quota` gives quoca.
const PAST_WEEKS_TIMEOUT_MS = 10_000
const COSTS_TIMEOUT_MS = 20_000
const COSTS_PERIOD_MS = 30 * 24 * 60 * 60 * 1000
// Far above what a period holds, and within what `$.process.run` keeps of an
// output.
const COSTS_LIMIT = 5000
// Same variable as orch-status's own git calls: a read must not take the
// index lock a running agent may need.
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0' }
// For the runs given `optionArgs`: it marks those flags as taken from the
// options, so that the quoca plugin, when active, reads its own settings.
const QUOTA_ENV = { ...GIT_ENV, MICROVERSE_OPTION_FLAGS: '1' }

// Option name -> flag, as scripts/status-command.js passes them (after B3).
const FLAGS: [string, string][] = [
  ['week_target', '--target'],
  ['end_reserve', '--reserve'],
  ['end_reserve_days', '--reserve-days'],
  ['weekday_reserve', '--weekday-reserve'],
  ['five_hour_limit', '--five-hour'],
  ['quota_file', '--file'],
  ['quota_mode', '--mode'],
]

const reasonOf = (error: unknown) =>
  String(error).replace(/\s+/g, ' ').slice(0, 80)

export const at = (root: string, relative: string) =>
  `${root.replace(/[\\/]+$/, '')}/${relative}`

// `$.session.root()` may answer `D:\work\x` where git prints `D:/work/x`: paths
// are compared in one spelling.
export const samePath = (left: string, right: string) => {
  const spell = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')

  return spell(left).toLowerCase() === spell(right).toLowerCase()
}

// An option with no value, or one the host left as `${user_config.x}`, is not
// passed: the script then uses its own default.
export const optionArgs = (options: PluginOptions): string[] =>
  FLAGS.flatMap(([name, flag]) => {
    const value = options[name]
    if (value === undefined || Array.isArray(value)) {
      return []
    }
    const text = String(value).trim()

    return text === '' || /^\$\{.*\}$/.test(text) ? [] : [flag, text]
  })

// Where the pane opens by itself at the start of a session: `desktop` (the
// default, and what any unreadable value means), `always` or `off`.
export const autoOpenOf = (options: PluginOptions): 'desktop' | 'always' | 'off' => {
  const value = options.board_autoopen
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''

  return text === 'always' || text === 'off' ? text : 'desktop'
}

// What orch-quota needs to stop counting this session's finished agents: the
// session's id and how many agents of the registry still run. `meeseeks` are
// left out, as countRunning does. Read at the moment of the heavy read: the
// light roster only refreshes while the pane is open. No option when either
// call fails or the id is not one a folder name can be.
export async function liveArgs($: Engine): Promise<string[]> {
  try {
    const id = await $.session.id()
    const roster: AgentInfo[] = await $.agent.list()
    if (!SESSION_ID.test(id)) {
      return []
    }
    const count = roster.filter(
      agent => !FINISHED.includes(agent.status) && !agent.type.endsWith('meeseeks'),
    ).length

    return ['--live-session', id, '--live-count', String(count)]
  } catch {
    return []
  }
}

// The three readers below are function declarations: the engine follows `$`
// into an imported function only when it is one.
export function hasProfile($: Engine, root: string): Promise<boolean> {
  return $.fs.exists(at(root, PROFILE)).catch(() => false)
}

// Rule R-L2: the marker the hub folder carries. A profile wins over it: a
// project is never read as the hub. Whether the registry names the folder is
// checked by `orch-hub status` itself, whose error the view shows.
export async function modeOf($: Engine, root: string): Promise<'project' | 'hub' | null> {
  if (await hasProfile($, root)) {
    return 'project'
  }

  const marker = at(root, HUB_MARKER)
  if (!(await $.fs.exists(marker).catch(() => false))) {
    return null
  }
  // The marker is `{"v":1}`: a file of another shape is not the hub's.
  try {
    return (JSON.parse(await $.fs.read(marker)) as { v?: unknown }).v === 1 ? 'hub' : null
  } catch {
    return null
  }
}

const HUB_TIMEOUT_MS = 30_000
const BLOCK_MAX = 16 * 1024

// `orch-hub <args>` from the hub folder: no `optionArgs` or `liveArgs`, which
// belong to orch-status. Throws the reason on a run that did not exit 0.
export async function runHub(
  $: Engine,
  root: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string }> {
  return $.process.run(['node', `${$.plugin.root}/bin/orch-hub`, ...args], {
    cwd: root,
    timeoutMs: HUB_TIMEOUT_MS,
  })
}

const isHubStatus = (json: unknown): json is HubStatus =>
  typeof json === 'object' &&
  json !== null &&
  (json as { v?: unknown }).v === 1 &&
  Array.isArray((json as { projects?: unknown }).projects)

// One `orch-hub status --json` read: files only, no git. The previous good
// value stays when this one fails and the reason is kept apart.
export async function readHub($: Engine, root: string, previous: HubState | null): Promise<HubState> {
  const base: HubState = previous ?? {
    status: null,
    readAt: null,
    error: null,
    open: null,
    blocks: {},
    refusal: null,
  }
  const fail = (line: string): HubState => ({ ...base, error: `orch-hub: ${line}` })
  let out: { exitCode: number; stdout: string }
  try {
    out = await runHub($, root, ['status', '--json'])
  } catch (error) {
    return fail(reasonOf(error))
  }
  let json: unknown
  try {
    json = JSON.parse(out.stdout.trim())
  } catch {
    return fail('unreadable output')
  }
  const message = (json as { error?: unknown } | null)?.error
  if (typeof message === 'string') {
    return fail(reasonOf(message))
  }
  if (!isHubStatus(json) || out.exitCode !== 0) {
    return fail(isHubStatus(json) ? `exit ${out.exitCode}` : 'unreadable output')
  }

  return { ...base, status: json, readAt: await $.clock.now(), error: null }
}

// The raw block of a question, for the detail. The text is parsed by the
// caller, as the project mode parses a notes file.
export async function readHubBlock(
  $: Engine,
  root: string,
  name: string,
  id: string,
): Promise<{ markdown: string | null; error: string | null }> {
  try {
    const out = await runHub($, root, ['question', name, id, '--json'])
    const json = JSON.parse(out.stdout.trim()) as { block?: unknown; error?: unknown }
    if (out.exitCode === 0 && typeof json.block === 'string') {
      return { markdown: json.block.slice(0, BLOCK_MAX), error: null }
    }

    return { markdown: null, error: reasonOf(json.error ?? `exit ${out.exitCode}`) }
  } catch (error) {
    return { markdown: null, error: reasonOf(error) }
  }
}

const sectionOf = (lines: string[], title: RegExp): string[] => {
  const start = lines.findIndex(
    line => /^#{1,6}\s/.test(line) && title.test(line),
  )
  if (start < 0) {
    return []
  }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^#{1,6}\s/.test(line))

  return end < 0 ? rest : rest.slice(0, end)
}

// A bullet may continue on indented lines.
const bulletsOf = (section: string[]): string[] => {
  const bullets: string[] = []
  for (const line of section) {
    if (/^[-*]\s/.test(line)) {
      bullets.push(line.slice(2).replace(/[`*]/g, '').trim())
    } else if (/^\s+\S/.test(line)) {
      const last = bullets.pop()
      if (last !== undefined) {
        bullets.push(`${last} ${line.replace(/[`*]/g, '').trim()}`)
      }
    }
  }

  return bullets
}

// Rule D-2: a `Q<n>` in a bullet that is not an answer waits; one in an answer
// bullet is settled, even if an earlier bullet still lists it.
export const pendingIn = (section: string[]): string[] => {
  const ids = (text: string) => text.match(/\bQ\d+\b/g) ?? []
  const pending: string[] = []
  const answered = new Set<string>()
  for (const bullet of bulletsOf(section)) {
    // "Répondu", "Répondue(s)", "Répondus" and "Answered", whatever follows.
    if (/^(répondu(?:e|s|es)?|answered)(?![\p{L}])/iu.test(bullet)) {
      ids(bullet).forEach(id => answered.add(id))
    } else {
      pending.push(...ids(bullet))
    }
  }

  return [...new Set(pending)].filter(id => !answered.has(id))
}

// The project mode finds the section in the whole file; the hub already gets
// the section alone, without its heading, and calls pendingIn directly.
export const readQuestions = (lines: string[]): string[] =>
  pendingIn(sectionOf(lines, /question/i))

// Same test as bin/orch-doctor and the microverse-speak plugin.
const isAudioOn = (lines: string[]) =>
  lines.some(
    line =>
      /^\s*(?:-\s+)?audio report: on/i.test(line) &&
      !/edge-tts missing/i.test(line),
  )

const isPaused = (lines: string[]) =>
  lines.some(line => /^\s*(?:-\s+)?launches: paused\b/i.test(line))

export const worktreesOf = (porcelain: string): LightWorktree[] =>
  porcelain
    .split(/\r?\n\r?\n/)
    .map((block, index) => ({ block, index }))
    .filter(({ block }) => /^worktree /m.test(block))
    .map(({ block, index }) => ({
      branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? '(detached)',
      path: (/^worktree (.+)$/m.exec(block)?.[1] ?? '').replace(/\\/g, '/'),
      head: (/^HEAD (\w+)$/m.exec(block)?.[1] ?? '').slice(0, 7),
      isMain: index === 0,
    }))

// Runs one light sensor. A failure adds one line and keeps the sensor's last
// value with its own time.
const sense = async <T,>(
  label: string,
  now: number,
  previous: Sensed<T> | null | undefined,
  failures: string[],
  read: () => Promise<T>,
): Promise<Sensed<T> | null> => {
  try {
    return { value: await read(), at: now }
  } catch (error) {
    failures.push(`${label}: ${reasonOf(error)}`)

    return previous ?? null
  }
}

// The light reading of `root` (the project the pane shows). Nothing here
// starts node or spends a model token.
export async function readLight(
  $: Engine,
  root: string,
  previous: Light | null,
): Promise<Light> {
  // `root` is what the session gave, `project` what git says the repository
  // is: the previous reading is kept only for the same session root.
  const keep = previous !== null && samePath(previous.root, root) ? previous : null
  const now = await $.clock.now()
  const failures: string[] = []

  const worktrees = await sense(
    'git',
    now,
    keep?.worktrees,
    failures,
    async () => {
      const run = await $.process.run(['git', 'worktree', 'list', '--porcelain'], {
        cwd: root,
        env: GIT_ENV,
      })
      if (run.exitCode !== 0) {
        throw new Error(`exit ${run.exitCode}`)
      }

      return worktreesOf(run.stdout)
    },
  )
  const agents = await sense('agents', now, keep?.agents, failures, async () => {
    const roster: AgentInfo[] = await $.agent.list()
    const seen = new Map(
      (keep?.agents?.value ?? []).map(agent => [agent.id, agent.firstSeenAt]),
    )

    return roster
      .filter(agent => !FINISHED.includes(agent.status))
      .map(
        (agent): LightAgent => ({
          id: agent.id,
          type: agent.type,
          description: agent.description,
          status: agent.status,
          firstSeenAt: seen.get(agent.id) ?? now,
        }),
      )
  })
  const usage = await sense('usage', now, keep?.usage, failures, async () => {
    // No `breakdown`: with it the call sends one request per tool.
    const reading = await $.session.usage()
    const value: LightUsage = {
      rateLimits: reading.rateLimits
        .filter(limit => limit.kind === 'five_hour' || limit.kind === 'seven_day')
        .map(limit => ({
          kind: limit.kind,
          percentUsed: limit.percentUsed,
          resetsAt: limit.resetsAt,
        })),
      contextPercent: reading.context.percent,
    }

    return value
  })
  const state = await sense('state', now, keep?.state, failures, async () => {
    const path = at(root, STATE_FILE)
    if (!(await $.fs.exists(path))) {
      return { exists: false, pending: [], isAudioOn: false } as LightState
    }
    const text = await $.fs.read(path)
    const lines = String(text).split(/\r?\n/)

    return {
      exists: true,
      pending: readQuestions(lines),
      isAudioOn: isAudioOn(lines),
      isPaused: isPaused(lines),
    } as LightState
  })

  // The first worktree is the repository's own checkout, wherever the session
  // was started from.
  const main = worktrees?.value.find(tree => tree.isMain)

  return {
    project: main?.path ?? root,
    root,
    at: now,
    worktrees,
    agents,
    usage,
    state,
    failures,
  }
}

const isOrchStatus =(json: unknown): json is OrchStatus =>
  typeof json === 'object' && json !== null && (json as { v?: unknown }).v === 1

// One `orch-status --json` run. The previous good value stays when this run
// fails; the failure is one line, replaced by the next run.
export async function readHeavy(
  $: Engine,
  root: string,
  options: PluginOptions,
  previous: Heavy | null,
): Promise<Heavy> {
  const keep =
    previous !== null && samePath(previous.project, root) ? previous.status : null
  const fail = (line: string): Heavy => ({
    project: root,
    status: keep,
    failure: `orch-status: ${line}`,
  })
  let out: { exitCode: number; stdout: string }
  try {
    out = await $.process.run(
      [
        'node',
        `${$.plugin.root}/bin/orch-status`,
        '--json',
        ...optionArgs(options),
        ...(await liveArgs($)),
      ],
      { cwd: root, env: QUOTA_ENV, timeoutMs: HEAVY_TIMEOUT_MS },
    )
  } catch (error) {
    return fail(reasonOf(error))
  }
  let json: unknown
  try {
    json = JSON.parse(out.stdout.trim())
  } catch {
    return fail('unreadable output')
  }
  if (!isOrchStatus(json)) {
    return fail('unreadable output')
  }
  const message = (json as { error?: unknown }).error
  if (typeof message === 'string') {
    return fail(reasonOf(message))
  }
  if (out.exitCode !== 0) {
    return fail(`exit ${out.exitCode}`)
  }

  return {
    project: root,
    status: { value: json, at: await $.clock.now() },
    failure: null,
  }
}

const isCostsJson = (json: unknown): json is AgentsJson & { v: 1 } => {
  const { v, since, runs, total } = (json ?? {}) as Partial<AgentsJson> & { v?: unknown }

  return v === 1 && typeof since === 'number' && Array.isArray(runs) && typeof total?.cost === 'number'
}

// The agent runs of the last days with their cost; a failed reading is one line.
// The briefs are the caller's to add.
export async function readCosts(
  $: Engine,
  root: string,
): Promise<{ reading: Omit<CostReading, 'briefs'> } | { error: string }> {
  let out: { exitCode: number; stdout: string; isStdoutTruncated: boolean }
  try {
    const since = new Date((await $.clock.now()) - COSTS_PERIOD_MS).toISOString()
    out = await $.process.run(
      [
        'node',
        `${$.plugin.root}/bin/orch-usage`,
        '--agents',
        '--json',
        '--since',
        since,
        '--limit',
        String(COSTS_LIMIT),
      ],
      { cwd: root, timeoutMs: COSTS_TIMEOUT_MS },
    )
  } catch (error) {
    return { error: reasonOf(error) }
  }
  if (out.isStdoutTruncated) {
    return { error: 'output cut: too long to read' }
  }
  let json: unknown
  try {
    json = JSON.parse(out.stdout.trim())
  } catch {
    return { error: 'unreadable output' }
  }
  const message = (json as { error?: unknown } | null)?.error
  if (typeof message === 'string') {
    return { error: reasonOf(message) }
  }
  if (out.exitCode !== 0) {
    return { error: `exit ${out.exitCode}` }
  }
  if (!isCostsJson(json)) {
    return { error: 'unreadable output' }
  }

  return { reading: { since: json.since, runs: json.runs, total: json.total.cost } }
}

// What the Cockpit reads of an `orch-quota` answer. `orch-status` also prints
// `v: 1`, so the version alone does not tell a quota.
const isQuotaJson = (json: unknown): boolean => {
  const isObject = (value: unknown) => typeof value === 'object' && value !== null
  if (!isObject(json)) {
    return false
  }
  const { v, mode, running, advice, counters, limits, reason } = json as Record<string, unknown>
  if (v !== 1 || !isObject(running) || !isObject(advice)) {
    return false
  }

  return mode === 'off'
    ? typeof reason === 'string'
    : mode === 'metered' && isObject(counters) && isObject(limits)
}

// quoca's report through `orch-board-quota`, which always prints one object;
// anything else reads as its own `failed` form.
export async function readPastWeeks($: Engine, root: string): Promise<unknown> {
  try {
    const out = await $.process.run(
      ['node', `${$.plugin.root}/bin/orch-board-quota`, '--json'],
      { cwd: root, env: GIT_ENV, timeoutMs: PAST_WEEKS_TIMEOUT_MS },
    )

    return JSON.parse(out.stdout.trim())
  } catch (error) {
    const line = reasonOf(error)

    return { v: 1, failed: error instanceof SyntaxError ? 'unreadable output' : /time.?d? ?out/i.test(line) ? 'timeout' : line }
  }
}

// The quota alone, so a slow or failed `orch-status` does not hold it back.
// The object returned has the shape of `OrchStatus.quota`: no `v`.
export async function readQuotaAlone(
  $: Engine,
  root: string,
  options: PluginOptions,
): Promise<{ value: QuotaJson } | { failure: string }> {
  const fail = (line: string) => ({ failure: `orch-quota: ${line}` })
  let out: { exitCode: number; stdout: string }
  try {
    out = await $.process.run(
      [
        'node',
        `${$.plugin.root}/bin/orch-quota`,
        '--json',
        '--no-write',
        ...optionArgs(options),
        ...(await liveArgs($)),
      ],
      { cwd: root, env: QUOTA_ENV, timeoutMs: QUOTA_TIMEOUT_MS },
    )
  } catch (error) {
    return fail(reasonOf(error))
  }
  let json: unknown
  try {
    json = JSON.parse(out.stdout.trim())
  } catch {
    return fail('unreadable output')
  }
  // The error form exits 1: its message says more than the code.
  const message = (json as { error?: unknown } | null)?.error
  if (typeof message === 'string') {
    return fail(reasonOf(message))
  }
  if (out.exitCode !== 0) {
    return fail(`exit ${out.exitCode}`)
  }
  if (!isQuotaJson(json)) {
    return fail('unreadable output')
  }
  const { v: _, ...value } = json as QuotaJson

  return { value: value as QuotaJson }
}
