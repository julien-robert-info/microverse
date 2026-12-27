import { expect, test } from 'claude-code/testing'

import type { BoardData } from '../../../types/board'
import { renderCockpit } from '../cockpit'
import { STALE_READING_MS, ageNote, readingOf } from '../quota'
import { lookFor, withLook } from '../kit'
import { PALETTE, TONE, textColor } from '../tokens'
import { CURVE_POINTS, curveSvg, decimate, laneOf, paceOf, productivityOf, renderUsage, spendRows } from '../usage'

const SURFACES = ['terminal', 'desktop'] as const
const ROOT = '/work/demo'
const HOUR = 3_600_000
const MINUTE = 60_000
const DAY = 24 * HOUR
const NOW = 1_767_000_000_000
const COLUMNS = 100

// Components as plain strings: an element is then a node to walk.
const fake = (surface: (typeof SURFACES)[number]) =>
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

type Node = {
  type?: unknown
  key?: unknown
  props?: Record<string, unknown>
  children?: unknown
}

const kids = (node: Node): Node[] =>
  [node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)

const all = (node: Node): Node[] => [node, ...kids(node).flatMap(all)]
const keyOf = (node: Node) => String(node.key ?? node.props?.key ?? '')
const byKey = (tree: Node, key: string) => all(tree).find(one => keyOf(one) === key)
const texts = (node: Node): string[] =>
  all(node)
    .filter(one => one.type === 'Text')
    .flatMap(one => [one.children, one.props?.children].flat(Infinity))
    .filter((one): one is string => typeof one === 'string')

const sensed = <T,>(value: T) => ({ value, at: NOW })

type RunShape = {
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

const runOf = (one: RunShape) => ({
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

const HIT = { input: 100, write5m: 50, write1h: 50, read: 800, output: 200 }

// Three missions (E1 merged, E2 waiting for a merge, E3 with no state) and two
// runs linked to none.
const RUNS: RunShape[] = [
  { id: 'a1', model: 'claude-opus-4', description: 'E1 task', cost: 4, tokens: HIT },
  { id: 'a2', model: 'claude-sonnet-4', description: 'E1 review', cost: 1 },
  { id: 'b1', model: 'claude-sonnet-4', description: 'E2 task', cost: 6, tokens: { input: 300, read: 100, output: 100 } },
  { id: 'c1', model: 'claude-haiku-4', description: 'E3 task', cost: 0.5 },
  { id: 'x1', model: 'claude-opus-4', description: 'misc one', cost: 0.3 },
  { id: 'x2', model: 'claude-haiku-4', description: 'misc two', cost: 0.2 },
]

type Scene = {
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

const quotaOf = (scene: Scene) => {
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

const boardOf = (scene: Scene = {}, tab: 'usage' | 'cockpit' | 'settings' = 'usage'): BoardData => {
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

const draw = (
  surface: (typeof SURFACES)[number],
  scene: Scene = {},
  columns = COLUMNS,
) =>
  renderUsage({ ui: fake(surface), board: boardOf(scene), columns, actions: {} as never }) as Node

for (const surface of SURFACES) {
  test(`T1 the table sums cost per model, orders by cost, unattributed last (${surface})`, async () => {
    const rows = spendRows(boardOf())

    expect(rows.map(one => one.key)).toEqual([
      'mission:E2',
      'mission:E1',
      'mission:E3',
      'unattributed',
    ])
    expect(rows.map(one => one.total)).toEqual([6, 5, 0.5, 0.5])
    expect(rows[1].costs).toMatchObject({ Opus: 4, Sonnet: 1, Haiku: 0 })
    expect(rows[3].costs).toMatchObject({ Opus: 0.3, Haiku: 0.2 })
    // 800 read of 1,000 input tokens; the output is counted in the tokens only.
    expect(rows[1].cache).toBe(80)
    expect(rows[1].tokens).toBe(1200)
    expect(rows[0].cache).toBe(25)

    const tree = draw(surface)
    const own = (key: string) => texts(byKey(tree, `row:${key}`)!)
    expect(own('mission:E1')).toEqual(expect.arrayContaining(['$4.00', '$1.00', '$5.00', '1k', '80 %', 'Merged']))
    expect(own('mission:E2')).toEqual(expect.arrayContaining(['$6.00', '25 %', 'To merge']))
    expect(own('unattributed')).toEqual(expect.arrayContaining(['Unattributed', '$0.50']))
    const order = all(tree)
      .map(keyOf)
      .filter(key => key.startsWith('row:'))
    expect(order).toEqual(['row:mission:E2', 'row:mission:E1', 'row:mission:E3', 'row:unattributed'])
    // Two finished missions (merged, to merge): (5 + 6) / 2.
    expect(texts(byKey(tree, 'tile:finished')!)).toContain('2')
    expect(texts(byKey(tree, 'tile:per-mission')!)).toContain('$5.50')
    expect(texts(byKey(tree, 'tile:time')!)).toContain('6 runs')
  })

  test(`T2 no finished mission gives a dash, not a division (${surface})`, async () => {
    const tree = draw(surface, {
      isFinishing: false,
      runs: [{ id: 'c1', model: 'claude-haiku-4', description: 'E3 task', cost: 0.5 }],
    })

    expect(texts(byKey(tree, 'tile:finished')!)).toContain('0')
    expect(texts(byKey(tree, 'tile:per-mission')!)).toContain('–')
    // No cache token at all.
    expect(texts(byKey(tree, 'tile:cache')!)).toContain('–')
    expect(texts(tree).join(' ')).not.toMatch(/NaN|Infinity/)
  })

  test(`E33k-T5 a merged mission whose runs all lie outside the period gives a dash (${surface})`, async () => {
    const old = { started: NOW - 20 * DAY, ended: NOW - 19 * DAY }
    const scene = {
      runs: [{ id: 'a1', model: 'claude-opus-4', description: 'E1 task', cost: 4, ...old }],
    }

    // E1 (merged) and E2 (to merge) are finished; the only run is 19 days old.
    expect(productivityOf(boardOf(scene), scene.runs.map(runOf), NOW - 7 * DAY)).toMatchObject({
      finished: 2,
      perMission: null,
    })
    const tree = draw(surface, scene)
    expect(texts(byKey(tree, 'tile:per-mission')!)).toContain('–')
    expect(texts(byKey(tree, 'tile:per-mission')!).join(' ')).not.toContain('$')
  })

  test(`E33k-T6 only finished missions with a costed run in the period make the average (${surface})`, async () => {
    const scene = {
      runs: [
        { id: 'b1', model: 'claude-sonnet-4', description: 'E2 task', cost: 6 },
        { id: 'a1', model: 'claude-opus-4', description: 'E1 task', cost: 4, started: NOW - 20 * DAY, ended: NOW - 19 * DAY },
        { id: 'a2', model: 'claude-opus-4', description: 'E1 review', cost: 0 },
      ],
    }
    const prod = productivityOf(boardOf(scene), (scene.runs ?? []).map(runOf), NOW - 7 * DAY)

    // E1 and E2 are finished; E1 has no costed run inside the period.
    expect(prod).toMatchObject({ finished: 2, perMission: 6 })
    expect(texts(byKey(draw(surface, scene), 'tile:per-mission')!)).toContain('$6.00')
  })

  test(`T3 an empty history keeps the figures of the week and says there is no curve (${surface})`, async () => {
    const tree = draw(surface, { history: [] })

    expect(texts(tree)).toContain('17 % used, 23 % expected, 6 points behind pace')
    expect(texts(tree)).toContain('no curve yet: too few readings')
    expect(all(byKey(tree, 'curve')!).some(one => one.type === 'Svg')).toBe(false)
  })

  test(`T4 the week curve is an Svg with an alt on the desktop, a sentence in the terminal (${surface})`, async () => {
    const tree = draw(surface)
    const svg = all(tree).find(one => one.type === 'Svg')
    const sentence = '17 % used, expected 23 % (6 points behind pace), target 98 % at reset'

    if (surface === 'desktop') {
      expect(svg).toBeDefined()
      expect(String(svg!.props?.alt)).toContain(sentence)
      expect(String(svg!.props?.source).length).toBeLessThan(131_072)
      expect(String(svg!.props?.source)).toMatch(/^<svg /)
    } else {
      expect(svg).toBeUndefined()
      expect(texts(tree)).toContain(sentence)
    }
  })

  test(`T5 a run still going reaches now in the lanes (${surface})`, async () => {
    const tree = draw(surface, {
      runs: [
        { id: 'g1', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 30 * MINUTE, ended: NOW - 10 * MINUTE, finished: false },
        { id: 'g2', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 60 * MINUTE, ended: NOW - 40 * MINUTE },
      ],
    })
    const track = byKey(tree, 'lane:track:g1')!
    const widths = (key: string) => kids(byKey(tree, key)!).map(one => one.props?.width as number)
    const total = track.props?.width as number
    const end = (key: string) => widths(key).reduce((sum, one) => sum + one, 0)

    expect(end('lane:track:g1')).toBe(total)
    // Started 30 minutes ago: it begins two thirds of the way along the 90 minutes.
    expect(Math.abs((byKey(tree, 'lane:gap:g1')?.props?.width as number) - total * (60 / 90))).toBeLessThanOrEqual(1)
    // A finished run stops where it ended: 40 minutes ago.
    expect(end('lane:track:g2')).toBeLessThan(total)
    expect(laneOf({ started: NOW - 30 * MINUTE, ended: NOW - 10 * MINUTE }, true, NOW, 90)).toEqual({
      offset: 60,
      length: 30,
    })
    expect(laneOf({ started: NOW + MINUTE, ended: NOW + 2 * MINUTE }, true, NOW, 90)).toBeNull()
  })

  test(`T6 a run older than 90 minutes is not in the lanes but is in the table (${surface})`, async () => {
    const tree = draw(surface, {
      runs: [
        { id: 'o1', model: 'claude-opus-4', description: 'E2 task', cost: 2.5, started: NOW - 3 * HOUR, ended: NOW - 2 * HOUR },
        { id: 'n1', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 20 * MINUTE, ended: NOW - 5 * MINUTE },
      ],
    })

    expect(byKey(tree, 'lane:o1')).toBeUndefined()
    expect(byKey(tree, 'lane:n1')).toBeDefined()
    expect(texts(byKey(tree, 'row:mission:E2')!)).toContain('$3.50')
    expect(texts(byKey(tree, 'tile:time')!)).toContain('2 runs')
  })
}

test('T7 the expected pace follows the periods on the first and the last days', async () => {
  // Window of 168 h from a fixed UTC instant; the reserve starts at 51 h.
  const windowStart = Date.UTC(2026, 0, 2, 21, 0)
  const at = (hours: number) => windowStart + hours * HOUR
  const periods = [
    { name: 'first days', start: at(0), end: at(51), target: 68 },
    { name: 'last days', start: at(51), end: at(168), target: 98 },
  ]
  const readings = [
    { at: at(1), used: 5 },
    { at: at(13), used: 17 },
    { at: at(50), used: 40 },
    { at: at(87), used: 55 },
  ]

  // What orch-quota's quotaState gives at these two instants, worked by hand:
  // the first days are 51 h long and climb to 68 %; the last days run 117 h from
  // the 40 % read at their start to 98 %.
  const cases = [
    { now: at(15), expected: (68 * 15) / 51 },
    { now: at(111), expected: 40 + (58 * 60) / 117 },
  ]

  for (const { now, expected } of cases) {
    const seen = readings.filter(one => one.at <= now)
    const pace = paceOf({ history: seen, periods, now })

    expect(pace).not.toBeNull()
    expect(Math.abs(pace!.expected - expected)).toBeLessThanOrEqual(1)
    expect(pace!.windowStart).toBe(windowStart)
    expect(pace!.resetsAt).toBe(at(168))
  }
  // The last days start from the usage read before them (40 %), not from the planned 68 %.
  const inside = paceOf({ history: readings, periods, now: at(111) })
  expect(inside!.segments[1][0].value).toBe(40)
  const before = paceOf({ history: readings, periods, now: at(15) })
  expect(before!.segments[1][0].value).toBe(68)
})

test('T7d a counter reset restarts the line of its period', async () => {
  const start = Date.UTC(2026, 0, 2, 21, 0)
  const end = start + 7 * DAY
  const history = [
    { at: start + DAY, used: 60 },
    { at: start + 3 * DAY, used: 2, reset: true },
    { at: start + 4 * DAY, used: 10 },
  ]
  const pace = paceOf({ history, periods: [{ name: 'whole window', start, end, target: 98 }], now: start + 5 * DAY })

  expect(pace!.segments[0]).toEqual([
    { at: start + 3 * DAY, value: 2 },
    { at: end, value: 98 },
  ])
  expect(pace!.expected).toBe(50)
})

test('T7c one period is one segment from the start to the target', async () => {
  const windowStart = Date.UTC(2026, 0, 2, 21, 0)
  const periods = [{ name: 'whole window', start: windowStart, end: windowStart + 7 * DAY, target: 98 }]
  const pace = paceOf({ history: [{ at: windowStart + HOUR, used: 4 }], periods, now: windowStart + 3.5 * DAY })

  expect(pace!.segments).toHaveLength(1)
  expect(pace!.segments[0]).toEqual([
    { at: windowStart, value: 0 },
    { at: windowStart + 7 * DAY, value: 98 },
  ])
  expect(pace!.expected).toBe(49)
})

test('T7d no periods or no reading gives no pace', async () => {
  const periods = [{ name: 'whole window', start: 0, end: 7 * DAY, target: 98 }]
  const history = [{ at: HOUR, used: 4 }]

  expect(paceOf({ history, periods: [], now: NOW })).toBeNull()
  expect(paceOf({ history, periods: undefined as never, now: NOW })).toBeNull()
  expect(paceOf({ history, periods: [{ ...periods[0], end: Number.NaN }], now: NOW })).toBeNull()
  expect(paceOf({ history: [], periods, now: NOW })).toBeNull()
})

test('T7b more than 500 points are decimated, the first and the last kept', async () => {
  const points = Array.from({ length: 2000 }, (_, index) => ({ at: index, used: index % 100 }))
  const kept = decimate(points)

  expect(kept).toHaveLength(CURVE_POINTS)
  expect(kept[0]).toBe(points[0])
  expect(kept.at(-1)).toBe(points.at(-1))
})

test('T8 the Usage tab has one refresh button and keeps the tab keys; the Cockpit keeps its own', async () => {
  const cockpit = (tab: 'usage' | 'cockpit', columns = COLUMNS) =>
    renderCockpit({
      ui: fake('desktop'),
      columns,
      look: lookFor('desktop', 'dark'),
      actions: {} as never,
      board: boardOf({}, tab),
    }) as Node
  const count = (tree: Node, key: string) => all(tree).filter(one => keyOf(one) === key).length

  for (const tab of ['usage', 'cockpit'] as const) {
    const tree = cockpit(tab)

    expect(count(tree, 'refresh')).toBe(1)
    expect(count(tree, 'tab:cockpit')).toBe(1)
    expect(count(tree, 'tab:usage')).toBe(1)
  }
  expect(texts(cockpit('usage')).join(' ')).not.toContain('Not yet available')
  // A narrow pane stacks the table and stays whole.
  const narrow = cockpit('usage', 60)
  expect(count(narrow, 'refresh')).toBe(1)
  expect(count(narrow, 'row:mission:E2')).toBe(1)
  expect(texts(narrow)).not.toContain('Tokens')
})

// E33l-B: one live reading for the Cockpit and Usage, and the age of a stale one.
const LIVE_FIVE = { kind: 'five_hour', percentUsed: 7, resetsAt: '2026-01-01T22:40:00Z' }
const LIVE_WEEK = { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-01-02T09:20:00Z' }
const hhmm = (ms: number) =>
  `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`

const drawCockpit = (surface: (typeof SURFACES)[number], scene: Scene = {}) =>
  renderCockpit({
    ui: fake(surface),
    columns: COLUMNS,
    look: lookFor(surface, 'dark'),
    actions: {} as never,
    board: boardOf(scene, 'cockpit'),
  }) as Node

for (const surface of SURFACES) {
  test(`E33l-B-T1 a live five_hour 7 % wins over the counter's 19 %, with no age note (${surface})`, async () => {
    const tile = texts(byKey(draw(surface, { live: [LIVE_FIVE] }), 'tile:five')!)

    expect(tile).toContain('7 %')
    expect(tile.join(' ')).not.toMatch(/reading/)
  })

  test(`E33l-B-T2 the Cockpit and Usage show the same rounded 5 h value (${surface})`, async () => {
    // A fraction that rounds the same way on both screens.
    const scene = { live: [{ ...LIVE_FIVE, percentUsed: 7.4 }] }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('7 %')
    expect(texts(drawCockpit(surface, scene))).toContain('7 %')
  })

  test(`E33l-B-T3 a counter read 5 min ago shows 19 % with no note (${surface})`, async () => {
    const scene = { five: { used: 19, ageMs: 5 * MINUTE } }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('19 %')
    expect(texts(byKey(draw(surface, scene), 'tile:five')!).join(' ')).not.toMatch(/reading/)
    expect(texts(drawCockpit(surface, scene)).join(' ')).not.toMatch(/reading/)
  })

  test(`E33l-B-T4 a counter read 40 min ago says so on both screens (${surface})`, async () => {
    const scene = { five: { used: 19, ageMs: 40 * MINUTE } }

    const tile = texts(byKey(draw(surface, scene), 'tile:five')!)

    expect(tile).toContain('19 %')
    expect(tile.join(' ')).toMatch(/, reading 40 min old/)
    expect(texts(byKey(drawCockpit(surface, scene), 'tile:five')!).join(' ')).toMatch(/19 % .*, reading 40 min old/)
  })

  test(`E33l-B-T5 the live reading shows when quota is in error (${surface})`, async () => {
    const scene = { live: [LIVE_FIVE], quota: 'error' as const }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('7 %')
    // Without a live reading the dash stays.
    expect(texts(byKey(draw(surface, { quota: 'error' }), 'tile:five')!)).toContain('–')
  })

  test(`E33l-B-T6 the week sentence uses the live 41 %, the points stay the history (${surface})`, async () => {
    const [live, history] =
      surface === 'desktop'
        ? [/This week 41 % used, 23 % expected, 18 points ahead of pace/, /This week 17 % used, 23 % expected, 6 points behind pace/]
        : [/41 % used, expected 23 % \(18 points ahead of pace\)/, /17 % used, expected 23 % \(6 points behind pace\)/]

    expect(texts(draw(surface, { live: [LIVE_WEEK] })).join(' ')).toMatch(live)
    expect(texts(draw(surface)).join(' ')).toMatch(history)
  })

  test(`the week tile follows the live reading, then the history (${surface})`, async () => {
    const live = texts(byKey(draw(surface, { live: [LIVE_WEEK] }), 'tile:week')!)
    const history = texts(byKey(draw(surface), 'tile:week')!)

    expect(live.slice(0, 2)).toEqual(['Week', '41 %'])
    expect(live.join(' ')).toMatch(/resets /)
    expect(live).toContain('Target 98 %')
    expect(history.slice(0, 2)).toEqual(['Week', '17 %'])
  })

  test(`the context is a tile of the Cockpit, not of the Quota tab (${surface})`, async () => {
    expect(byKey(draw(surface), 'tile:context')).toBeUndefined()
    expect(byKey(drawCockpit(surface), 'tile:context')).toBeDefined()
  })

  test(`E33l-B-T7 quota off gives a dash on the tiles and keeps the Cockpit line (${surface})`, async () => {
    const scene = { live: [LIVE_FIVE, LIVE_WEEK], quota: 'off' as const }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('–')
    expect(texts(byKey(draw(surface, scene), 'tile:week')!)).toContain('–')
    expect(texts(byKey(draw(surface, scene), 'tile:room')!)).toContain('–')
    expect(texts(drawCockpit(surface, scene)).join(' ')).toContain('Quota off: no quota file')
  })

  test(`E33l-B-T11 a failed read after a good one dates the running agents and the room (${surface})`, async () => {
    const scene = { isStale: true, running: 3 }
    const at = ` · as of ${hhmm(NOW - 3 * MINUTE)}`
    const tree = draw(surface, scene)

    expect(texts(byKey(tree, 'tile:room')!)).toContain(`3 running on the account${at}`)
  })

  test(`E33l-B-T12 a good read after a failed one has no as-of note (${surface})`, async () => {
    expect(texts(draw(surface, { isStale: false, running: 3 })).join(' ')).not.toMatch(/as of/)
    expect(texts(byKey(draw(surface, { running: 3 }), 'tile:room')!)).toContain('3 running on the account')
  })

  test(`E33l-B-T13 the default tiles are unchanged (${surface})`, async () => {
    const tree = draw(surface)

    expect(texts(byKey(tree, 'tile:five')!)).toEqual(['5 hours', '19 %', expect.stringMatching(/^OK, resets \d\d:\d\d$/), 'Limit 90 %'])
    expect(texts(byKey(tree, 'tile:room')!)).toEqual([
      'Agents to launch',
      '2',
      'Room for 2 more agents',
      '2 running on the account',
    ])
  })
}

test('E33l-B-T14 readingOf falls back to the counter on a NaN percentage and drops an unreadable reset', async () => {
  const counter = { used: 19, resetsAt: NOW + HOUR, observedAt: NOW - 40 * MINUTE, source: 'statusline' }

  expect(readingOf([{ kind: 'five_hour', percentUsed: Number.NaN, resetsAt: 'x' }], 'five', counter, NOW)).toEqual({
    percent: 19,
    resetsAt: NOW + HOUR,
    source: 'counter',
    age: 40 * MINUTE,
  })
  expect(readingOf([{ kind: 'five_hour', percentUsed: 7, resetsAt: 'not a date' }], 'five', counter, NOW)).toEqual({
    percent: 7,
    resetsAt: undefined,
    source: 'live',
    age: 0,
  })
  expect(readingOf([{ kind: 'seven_day', percentUsed: 7 }], 'five', undefined, NOW)).toBeUndefined()
  expect(readingOf([LIVE_FIVE], 'five', counter, NOW)?.resetsAt).toBe(Date.parse(LIVE_FIVE.resetsAt))
})

test('E33l-B-R2 the age note needs a counter older than 15 min and counts hours past 60 min', async () => {
  const of = (age: number, source: 'live' | 'counter' = 'counter') =>
    ageNote({ percent: 1, resetsAt: undefined, source, age })

  expect(of(STALE_READING_MS)).toBeNull()
  expect(of(STALE_READING_MS + 1)).toBe('reading 15 min old')
  expect(of(2 * HOUR + 5 * MINUTE)).toBe('reading 2 h old')
  expect(of(3 * HOUR, 'live')).toBeNull()
})

// E49d2: the running quota promotion, as a header badge and a zone on the curve.
// Local dates, so that no expected text depends on the timezone.
const PROMO_START = new Date(2026, 11, 21, 20, 0).getTime()
const PROMO_END = new Date(2027, 0, 4, 1, 0).getTime()
const DATE = 'Mon 4 Jan 01:00'
const BOTH = ['five-hour', 'seven-day'] as ('five-hour' | 'seven-day')[]
const PROMO = { factor: 2, start: PROMO_START, end: PROMO_END, counters: BOTH }
const DURING = PROMO_END - 10 * DAY
const WINDOW = 7 * DAY

// A scene read at `at`, whose week window ends at `resetsAt`.
const promoScene = (over: Scene = {}, resetsAt = (over.at ?? DURING) + 3 * DAY): Scene => ({
  at: DURING,
  event: PROMO,
  week: { used: 17, resetsAt },
  history: [{ at: resetsAt - 6 * DAY, used: 5 }],
  ...over,
})

const screen = (
  surface: (typeof SURFACES)[number],
  scene: Scene,
  tab: 'usage' | 'cockpit' | 'settings' = 'cockpit',
) =>
  renderCockpit({
    ui: fake(surface),
    columns: COLUMNS,
    look: lookFor(surface, 'dark'),
    actions: {} as never,
    board: boardOf(scene, tab),
  }) as Node

// The header badge, the only text of the screen that speaks of a quota and `x`.
const badges = (tree: Node) =>
  all(tree)
    .filter(one => one.type === 'Text')
    .filter(one => /^(Week quota|5 h quota|Quota) x[\d.]+ /.test(texts(one).join('')))
const badgeOf = (tree: Node) => badges(tree).map(one => ({ label: texts(one)[0], color: one.props?.color }))

const sourceOf = (tree: Node) => String(all(tree).find(one => one.type === 'Svg')!.props?.source)
const zoneOf = (svg: string) => {
  const found = /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"[^>]*fill-opacity="0.12"\/>/.exec(svg)

  return found === null ? null : { x: found[1], y: found[2], width: found[3], height: found[4] }
}

for (const surface of SURFACES) {
  test(`E49d2-T1 during a promotion the Cockpit shows the badge with its end date, the Quota tab says it (${surface})`, async () => {
    expect(badgeOf(screen(surface, promoScene()))).toEqual([
      { label: `Quota x2 until ${DATE}`, color: undefined },
    ])
    expect(texts(screen(surface, promoScene(), 'usage')).join(' ')).toContain(`quota x2 until ${DATE}`)
  })

  test(`E49d2-T2 the badge counts down in the last 24 h (${surface})`, async () => {
    const cases: [number, string, string][] = [
      [DAY + 1, `Quota x2 until ${DATE}`, TONE.muted],
      [DAY, 'Quota x2 · 24 h left', TONE.warning],
      [5 * HOUR + 30 * MINUTE, 'Quota x2 · 5 h left', TONE.warning],
      [HOUR, 'Quota x2 · 1 h left', TONE.warning],
      [40 * MINUTE, 'Quota x2 · 40 min left', TONE.warning],
      [10_000, 'Quota x2 · 1 min left', TONE.warning],
    ]

    for (const [left, label, hue] of cases) {
      expect(badgeOf(screen(surface, promoScene({ at: PROMO_END - left })))).toEqual([
        { label, color: hue === TONE.muted ? undefined : textColor(hue) },
      ])
    }
  })

  test(`E49d2-T3 a status older than the end of the promotion shows nothing (${surface})`, async () => {
    for (const at of [PROMO_END, PROMO_END + 3 * HOUR]) {
      const scene = promoScene({ at })

      expect(badges(screen(surface, scene))).toEqual([])
      expect(texts(screen(surface, scene, 'usage')).join(' ')).not.toMatch(/quota x/i)
    }
  })

  test(`E49d2-T4 no badge before the start, without an event, with quota off or in error (${surface})`, async () => {
    const scenes: Scene[] = [
      promoScene({ at: PROMO_START - 1 }),
      promoScene({ event: null }),
      promoScene({ event: undefined }),
      promoScene({ event: { ...PROMO, factor: 1 } }),
      promoScene({ quota: 'off' }),
      promoScene({ quota: 'error' }),
    ]

    for (const scene of scenes) {
      for (const tab of ['cockpit', 'usage'] as const) {
        expect(texts(screen(surface, scene, tab)).join(' ')).not.toMatch(/quota x/i)
      }
    }
    expect(badges(screen(surface, promoScene({ at: PROMO_START })))).toHaveLength(1)
  })

  test(`E49d2-T5 a promotion of one counter names it, and only the week one marks the curve (${surface})`, async () => {
    const week = promoScene({ event: { ...PROMO, counters: ['seven-day'] } })
    const five = promoScene({ event: { ...PROMO, counters: ['five-hour'] } })

    expect(badgeOf(screen(surface, week))[0].label).toBe(`Week quota x2 until ${DATE}`)
    expect(badgeOf(screen(surface, five))[0].label).toBe(`5 h quota x2 until ${DATE}`)
    const weekCurve = draw(surface, week)
    const fiveCurve = draw(surface, five)
    expect(texts(weekCurve).join(' ')).toContain(`, quota x2 until ${DATE}`)
    expect(texts(fiveCurve).join(' ')).not.toMatch(/quota x/i)
    if (surface === 'desktop') {
      expect(zoneOf(sourceOf(weekCurve))).not.toBeNull()
      expect(texts(weekCurve)).toContain('Quota x2')
      expect(zoneOf(sourceOf(fiveCurve))).toBeNull()
    }
  })

  test(`E49d2-T7 the curve sentence says the promotion, with the full date beyond a week (${surface})`, async () => {
    const sentence = `17 % used, expected 23 % (6 points behind pace), target 98 % at reset, quota x2 until ${DATE}`
    const tree = draw(surface, promoScene({ at: PROMO_END - 10 * DAY }))

    if (surface === 'desktop') {
      expect(String(all(tree).find(one => one.type === 'Svg')!.props?.alt)).toBe(`Week usage: ${sentence}`)
    } else {
      expect(texts(tree)).toContain(sentence)
    }
    // In the last 24 h the badge counts hours, the sentence keeps the date.
    expect(texts(draw(surface, promoScene({ at: PROMO_END - HOUR }))).join(' ')).toContain(`until ${DATE}`)
  })

  test(`E49d2-T9 a factor of 1.5 is written x1.5 (${surface})`, async () => {
    const scene = promoScene({ event: { ...PROMO, factor: 1.5 } })

    expect(badgeOf(screen(surface, scene))[0].label).toBe(`Quota x1.5 until ${DATE}`)
    expect(texts(draw(surface, scene)).join(' ')).toContain(`quota x1.5 until ${DATE}`)
    const third = promoScene({ event: { ...PROMO, factor: 4 / 3 } })
    expect(badgeOf(screen(surface, third))[0].label).toBe(`Quota x1.33 until ${DATE}`)
  })
}

test('E49d2-T6 the zone spans the part of the window the promotion covers', async () => {
  // The plot runs from x 34 to 590 and from y 8 to 148.
  const resetsAt = DURING + 3.5 * DAY
  const zone = (start: number, end: number) =>
    zoneOf(sourceOf(draw('desktop', promoScene({ event: { ...PROMO, start, end } }, resetsAt))))
  const from = resetsAt - WINDOW

  expect(zone(from - DAY, resetsAt + DAY)).toEqual({ x: '34.0', y: '8', width: '556.0', height: '140' })
  // It ends inside the window: cut on the right.
  expect(zone(from - DAY, from + 5.25 * DAY)).toEqual({ x: '34.0', y: '8', width: '417.0', height: '140' })
  // It started inside the window: cut on the left.
  expect(zone(from + 1.75 * DAY, resetsAt + DAY)).toEqual({ x: '173.0', y: '8', width: '417.0', height: '140' })

  const history = [{ at: from + DAY, used: 5 }]
  const periods = [{ name: 'whole window', start: from, end: resetsAt, target: 98 }]
  const pace = paceOf({ history, periods, now: DURING })!
  const curve = (start: number, end: number) =>
    curveSvg({ history, pace, target: 98, now: DURING, event: { start, end } })
  expect(zoneOf(curve(from - 3 * DAY, from - DAY))).toBeNull()
  expect(zoneOf(curve(resetsAt + DAY, resetsAt + 3 * DAY))).toBeNull()
  expect(curve(from, resetsAt).indexOf('<rect')).toBeLessThan(curve(from, resetsAt).indexOf('<line'))
  expect(curve(from, resetsAt)).toContain(`fill="${PALETTE.blue}" fill-opacity="0.12"`)
})

test('E49d2-T6 a window wholly past the promotion has no zone nor legend entry', async () => {
  // A stale window: it ended before the promotion started, which is in force.
  const tree = draw('desktop', promoScene({}, PROMO_START - DAY))

  expect(zoneOf(sourceOf(tree))).toBeNull()
  expect(texts(tree)).not.toContain('Quota x2')
})

for (const surface of SURFACES) {
  test(`R5 the quota of an older install still draws both tabs (${surface})`, async () => {
    for (const older of ['no-periods', 'no-pace', 'off'] as const) {
      const usage = texts(draw(surface, { older })).join(' ')
      const cockpit = texts(drawCockpit(surface, { older })).join(' ')

      expect(`${usage} ${cockpit}`).not.toMatch(/NaN|undefined|Infinity/)
      expect(usage).not.toContain('actual')
      if (older === 'off') {
        expect(cockpit).toContain('Quota off: no quota file')
      } else {
        expect(usage).toContain('running on the account')
      }
    }
  })
}

// E49d3b: a promotion not begun when the status was read.
const WHEN = 'Mon 21 Dec 20:00'

// The state read before the start: nothing in force, the promotion is next.
const soonScene = (at: number, next: Scene['next'] = PROMO, over: Scene = {}): Scene =>
  promoScene({ at, event: null, next, ...over })

for (const surface of SURFACES) {
  test(`E49d3b-T6 a promotion 7 days ahead or less is announced with its start (${surface})`, async () => {
    for (const at of [PROMO_START - 7 * DAY, PROMO_START - DAY, PROMO_START - 1]) {
      expect(badgeOf(screen(surface, soonScene(at)))).toEqual([
        { label: `Quota x2 from ${WHEN}`, color: undefined },
      ])
    }
    for (const at of [PROMO_START - 7 * DAY - 1, PROMO_START - 8 * DAY]) {
      expect(badges(screen(surface, soonScene(at)))).toEqual([])
    }
    const week = soonScene(PROMO_START - DAY, { ...PROMO, counters: ['seven-day'] })
    expect(badgeOf(screen(surface, week))[0].label).toBe(`Week quota x2 from ${WHEN}`)
    expect(badges(screen(surface, soonScene(PROMO_START - DAY, { ...PROMO, factor: 1 })))).toEqual([])
  })

  test(`E49d3b-T6 what is announced marks neither the curve nor its sentence (${surface})`, async () => {
    const tree = screen(surface, soonScene(PROMO_START - DAY), 'usage')
    const sentences = texts(tree).join(' ').replace(`Quota x2 from ${WHEN}`, '')

    expect(sentences).not.toMatch(/quota x/i)
    if (surface === 'desktop') {
      expect(zoneOf(sourceOf(tree))).toBeNull()
    }
  })

  test(`E49d3b-T6 from the start the badge of the running promotion takes over, on a state read before (${surface})`, async () => {
    // Nothing in force at the reading, or a promotion that has ended since.
    const ended = { ...PROMO, start: PROMO_START - 3 * DAY, end: PROMO_START - 2 * DAY }

    for (const event of [null, ended]) {
      const scene = soonScene(PROMO_START, PROMO, { event })

      expect(badgeOf(screen(surface, scene))).toEqual([
        { label: `Quota x2 until ${DATE}`, color: undefined },
      ])
      const curve = draw(surface, scene)
      expect(texts(curve).join(' ')).toContain(`, quota x2 until ${DATE}`)
      if (surface === 'desktop') {
        expect(zoneOf(sourceOf(curve))).not.toBeNull()
      }
    }
  })

  test(`E49d3b-T6 a running promotion is shown before the next one (${surface})`, async () => {
    const next = { ...PROMO, factor: 3, start: PROMO_END + DAY, end: PROMO_END + 2 * DAY }
    const scene = promoScene({ at: PROMO_END - 2 * DAY, next })

    expect(badgeOf(screen(surface, scene))).toEqual([
      { label: `Quota x2 until ${DATE}`, color: undefined },
    ])
  })

  test(`E49d3b-T6 of two promotions both begun, the larger factor is shown, then the later end (${surface})`, async () => {
    const event = { ...PROMO, counters: ['seven-day'] }
    const begun = { ...PROMO, counters: ['five-hour'], start: PROMO_START + DAY }
    const at = PROMO_START + 2 * DAY

    const larger = promoScene({ at, event, next: { ...begun, factor: 3 } })
    expect(badgeOf(screen(surface, larger))[0].label).toBe(`5 h quota x3 until ${DATE}`)
    const longer = promoScene({ at, event, next: { ...begun, end: PROMO_END + DAY } })
    expect(badgeOf(screen(surface, longer))[0].label).toMatch(/^5 h quota x2 until /)
  })

  test(`E49d3b-T6 a status of an older install, without nextEvent, shows no badge (${surface})`, async () => {
    const scene = soonScene(PROMO_START - DAY, 'absent')

    for (const tab of ['cockpit', 'usage'] as const) {
      expect(texts(screen(surface, scene, tab)).join(' ')).not.toMatch(/quota x/i)
    }
  })
}
