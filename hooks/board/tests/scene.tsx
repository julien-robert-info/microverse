// The synthetic board that the tests of the Quota tab and of the cost breakdown
// both draw from.
import type { BoardData } from '../../../types/board'
import { lookFor, withLook } from '../kit'

export const SURFACES = ['terminal', 'desktop'] as const
export const ROOT = '/work/demo'
export const HOUR = 3_600_000
export const MINUTE = 60_000
export const DAY = 24 * HOUR
export const NOW = 1_767_000_000_000
export const COLUMNS = 100

// Components as plain strings: an element is then a node to walk.
export const fake = (surface: (typeof SURFACES)[number]) =>
  withLook(
    {
      Box: 'Box',
      Text: 'Text',
      Button: 'Button',
      Link: 'Link',
      ...(surface === 'desktop' ? { Svg: 'Svg' } : {}),
    } as never,
    lookFor(surface, 'dark'),
  )

export type Node = {
  type?: unknown
  key?: unknown
  props?: Record<string, unknown>
  children?: unknown
}

export const kids = (node: Node): Node[] =>
  [node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)

export const all = (node: Node): Node[] => [node, ...kids(node).flatMap(all)]
export const keyOf = (node: Node) => String(node.key ?? node.props?.key ?? '')
export const byKey = (tree: Node, key: string) => all(tree).find(one => keyOf(one) === key)
export const texts = (node: Node): string[] =>
  all(node)
    .filter(one => one.type === 'Text')
    .flatMap(one => [one.children, one.props?.children].flat(Infinity))
    .filter((one): one is string => typeof one === 'string')

export const sensed = <T,>(value: T) => ({ value, at: NOW })

export type RunShape = {
  id: string
  type?: string
  model: string
  description: string
  started?: number
  ended?: number
  cost: number
  tokens?: Partial<Record<'input' | 'write5m' | 'write1h' | 'read' | 'output', number>>
  finished?: boolean
}

export const runOf = (one: RunShape) => ({
  agentId: one.id,
  type: one.type ?? 'demo:morty',
  model: one.model,
  description: one.description,
  started: one.started ?? NOW - 5 * HOUR,
  ended: one.ended ?? NOW - 4 * HOUR,
  requests: 1,
  tokens: { input: 0, write5m: 0, write1h: 0, read: 0, output: 0, ...one.tokens },
  cost: one.cost,
  advisor: { calls: 0, cost: 0 },
  finished: one.finished ?? true,
})

export const HIT = { input: 100, write5m: 50, write1h: 50, read: 800, output: 200 }

// Three missions (E1 merged, E2 waiting for a merge, E3 with no state) and two
// runs linked to none.
export const RUNS: RunShape[] = [
  { id: 'a1', model: 'claude-opus-4', description: 'E1 task', cost: 4, tokens: HIT },
  { id: 'a2', model: 'claude-sonnet-4', description: 'E1 review', cost: 1 },
  { id: 'b1', model: 'claude-sonnet-4', description: 'E2 task', cost: 6, tokens: { input: 300, read: 100, output: 100 } },
  { id: 'c1', model: 'claude-haiku-4', description: 'E3 task', cost: 0.5 },
  { id: 'x1', model: 'claude-opus-4', description: 'misc one', cost: 0.3 },
  { id: 'x2', model: 'claude-haiku-4', description: 'misc two', cost: 0.2 },
]

export type Scene = {
  runs?: RunShape[]
  history?: { at: number; used: number }[]
  week?: { used: number; resetsAt: number } | null
  expected?: number
  isFinishing?: boolean
  roster?: string[]
  // Live rate limits of the session (`light.usage`).
  live?: { kind: string; percentUsed: number; resetsAt?: string }[]
  // The 5 h counter: its value and how old the reading is.
  five?: { used: number; ageMs: number }
  // What `orch-status` gave for quota.
  quota?: 'off' | 'error'
  // What an older install gave: a shape that lacks fields of today's types,
  // on purpose.
  older?: 'no-periods' | 'no-pace' | 'off'
  running?: number
  // The last heavy read failed and kept this one.
  isStale?: boolean
  // The instant of the light read.
  at?: number
  // The quota promotion `orch-status` carries.
  event?: {
    factor: number
    start: number
    end: number
    counters: ('five-hour' | 'seven-day')[]
  } | null
  // The next promotion it carries; `absent` is the output of an older install.
  next?: Scene['event'] | 'absent'
}

// Where `orch-quota` found each option: none is set.
const OPTION_SOURCES = {
  week_target: 'default',
  end_reserve: 'default',
  end_reserve_days: 'default',
  five_hour_limit: 'default',
  quota_file: 'default',
  max_agents: 'default',
  quota_mode: 'default',
}

const periodsOf = (scene: Scene) => {
  const resetsAt = scene.week === null ? NOW + 4 * DAY : (scene.week?.resetsAt ?? NOW + 4 * DAY)
  const split = resetsAt - 5 * DAY

  return [
    { name: 'first days', start: resetsAt - 7 * DAY, end: split, target: 68 },
    { name: 'last days', start: split, end: resetsAt, target: 98 },
  ]
}

export const quotaOf = (scene: Scene) => {
  const periods = periodsOf(scene)
  // The period in force, picked as `orch-quota` does.
  const period = periods.find(one => one.end > NOW) ?? periods.at(-1)

  return {
    v: 1,
    mode: 'metered',
    project: ROOT,
    counters: {
      five: {
        used: scene.five?.used ?? 19,
        resetsAt: NOW + HOUR,
        observedAt: NOW - (scene.five?.ageMs ?? 0),
        source: 'statusline',
      },
      week:
        scene.week === null
          ? null
          : { ...(scene.week ?? { used: 17, resetsAt: NOW + 4 * DAY }), observedAt: NOW, source: 'statusline' },
    },
    limits: { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 },
    period,
    periods,
    pace: { expected: scene.expected ?? 23, actual: 17, delta: -6, left: 81 },
    running: { total: scene.running ?? 2, others: 0, conversations: 0, points: 4 },
    agentCost: { points: 2, runs: null, cell: null, source: 'default' },
    priority: null,
    maxAgents: 8,
    optionSources: OPTION_SOURCES,
    advice: { level: 'launch', text: 'Launch', more: 2 },
    warnings: [],
    event: scene.event ? { id: 'demo-promo', source: 'demo', ...scene.event } : null,
    ...(scene.next === 'absent'
      ? {}
      : { nextEvent: scene.next ? { id: 'demo-next', source: 'demo', ...scene.next } : null }),
    history: scene.history ?? [
      { at: NOW - 2 * DAY, used: 5 },
      { at: NOW - DAY, used: 11 },
      { at: NOW - HOUR, used: 17 },
    ],
  }
}

const olderQuotaOf = (scene: Scene) => {
  if (scene.older === 'off') {
    return { mode: 'off', reason: 'no quota file' }
  }
  const { event: _, nextEvent: __, periods, ...rest } = quotaOf(scene)

  return { ...rest, period: null, pace: null, ...(scene.older === 'no-pace' ? { periods } : {}) }
}

export const boardOf = (scene: Scene = {}, tab: 'usage' | 'cockpit' | 'settings' = 'usage'): BoardData => {
  const runs = (scene.runs ?? RUNS).map(runOf)
  const total = runs.reduce((sum, one) => sum + one.cost, 0)
  const isFinishing = scene.isFinishing !== false
  const status = {
    v: 1,
    project: ROOT,
    base: { name: 'main', tip: '1111111' },
    lastReport: null,
    state: { exists: true, sections: [] },
    worktrees: isFinishing
      ? [
          {
            branch: 'feat/b',
            path: `${ROOT}/.claude/worktrees/agent-b1`,
            rel: '.claude/worktrees/agent-b1',
            merged: false,
            last: null,
            dirty: false,
          },
        ]
      : [],
    free: [],
    report: null,
    agents: { since: NOW - 7 * DAY, runs, total: { cost: total, advisor: { calls: 0, cost: 0 } } },
    quota:
      scene.older !== undefined
        ? olderQuotaOf(scene)
        : scene.quota === 'off'
        ? {
            v: 1,
            mode: 'off',
            reason: 'no quota file',
            running: { total: 0, others: 0, conversations: 0, points: null },
            maxAgents: 8,
            optionSources: OPTION_SOURCES,
            advice: { level: 'off', text: 'no quota: no pacing', more: 0 },
          }
        : scene.quota === 'error'
          ? { error: 'no quota file' }
          : quotaOf(scene),
    context: { error: 'none' },
  }

  return {
    light: {
      project: ROOT,
      root: ROOT,
      at: scene.at ?? NOW,
      worktrees: null,
      agents: sensed((scene.roster ?? []).map(id => ({ id, type: 'demo:morty', description: 'E2 task', status: 'running', firstSeenAt: NOW }))),
      usage: scene.live === undefined ? null : sensed({ rateLimits: scene.live }),
      state: null,
      missions: {
        stateStamp: null,
        rows: ['E1', 'E2', 'E3'].map(id => ({
          id,
          isRange: false,
          branch: `feat/${id === 'E1' ? 'a' : id === 'E2' ? 'b' : 'c'}`,
          title: `Mission ${id}`,
          hashes: id === 'E1' && isFinishing ? ['h1'] : [],
          sections: [],
        })),
        notes: {},
        sections: {},
        notesStamp: null,
        briefs: {},
      },
      failures: [],
    },
    heavy: {
      project: ROOT,
      status: { value: status as never, at: NOW - 3 * MINUTE },
      failure: scene.isStale === true ? 'orch-status: exit 1' : null,
      missions: { hashes: { h1: { ancestor: true, at: NOW - HOUR } }, briefs: {} },
    },
    view: { tab, detail: null, toggled: [] },
    checks: {},
    answer: { sent: [] },
    activity: {},
  } as never
}
