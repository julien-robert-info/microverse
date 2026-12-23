import { expect, test } from 'claude-code/testing'

import type { BoardData } from '../../../types/board'
import { renderCockpit } from '../cockpit'
import { STALE_READING_MS, ageNote, readingOf } from '../quota'
import { lookFor, withLook } from '../kit'
import { CURVE_POINTS, decimate, laneOf, paceOf, productivityOf, renderUsage, spendRows } from '../usage'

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
  running?: number
  // The last heavy read failed and kept this one.
  isStale?: boolean
}

const quotaOf = (scene: Scene) => ({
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
  period: null,
  periods: (() => {
    const resetsAt = scene.week === null ? NOW + 4 * DAY : (scene.week?.resetsAt ?? NOW + 4 * DAY)
    const split = resetsAt - 5 * DAY

    return [
      { name: 'first days', start: resetsAt - 7 * DAY, end: split, target: 68 },
      { name: 'last days', start: split, end: resetsAt, target: 98 },
    ]
  })(),
  pace: { expected: scene.expected ?? 23, actual: 17, delta: -6, left: 81 },
  running: { total: scene.running ?? 2, others: 0 },
  agentCost: { points: 2, runs: null },
  advice: { level: 'launch', text: 'Launch', more: 2 },
  warnings: [],
  history: scene.history ?? [
    { at: NOW - 2 * DAY, used: 5 },
    { at: NOW - DAY, used: 11 },
    { at: NOW - HOUR, used: 17 },
  ],
})

const boardOf = (scene: Scene = {}, tab: 'usage' | 'cockpit' = 'usage'): BoardData => {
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
      scene.quota === 'off'
        ? { mode: 'off', reason: 'no quota file' }
        : scene.quota === 'error'
          ? { error: 'no quota file' }
          : quotaOf(scene),
    context: { error: 'none' },
  }

  return {
    light: {
      project: ROOT,
      root: ROOT,
      at: NOW,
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
    answer: { pending: null, sent: [] },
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

  test(`T3 an empty history says there is no reading yet (${surface})`, async () => {
    const tree = draw(surface, { history: [] })

    expect(texts(tree)).toContain('no reading yet')
    expect(all(tree).some(one => one.type === 'Svg')).toBe(false)
  })

  test(`T4 the week curve is an Svg with an alt on the desktop, a sentence in the terminal (${surface})`, async () => {
    const tree = draw(surface)
    const svg = all(tree).find(one => one.type === 'Svg')
    const sentence = '17 % used, expected 23 %, target 98 % at reset'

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
const LIVE_WEEK = { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-01-04T09:00:00Z' }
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

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toEqual(
      expect.arrayContaining(['19 %', 'reading 40 min old']),
    )
    expect(texts(drawCockpit(surface, scene)).join(' ')).toMatch(/limit 90 % · reading 40 min old/)
  })

  test(`E33l-B-T5 the live reading shows when quota is in error (${surface})`, async () => {
    const scene = { live: [LIVE_FIVE], quota: 'error' as const }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('7 %')
    // Without a live reading the dash stays.
    expect(texts(byKey(draw(surface, { quota: 'error' }), 'tile:five')!)).toContain('–')
  })

  test(`E33l-B-T6 the week sentence uses the live 41 %, the points stay the history (${surface})`, async () => {
    expect(texts(draw(surface, { live: [LIVE_WEEK] })).join(' ')).toMatch(/41 % used, expected/)
    expect(texts(draw(surface)).join(' ')).toMatch(/17 % used, expected/)
  })

  test(`E33l-B-T7 quota off gives a dash on the tiles and keeps the Cockpit line (${surface})`, async () => {
    const scene = { live: [LIVE_FIVE, LIVE_WEEK], quota: 'off' as const }

    expect(texts(byKey(draw(surface, scene), 'tile:five')!)).toContain('–')
    expect(texts(byKey(draw(surface, scene), 'tile:running')!)).toContain('–')
    expect(texts(drawCockpit(surface, scene)).join(' ')).toContain('Quota off: no quota file')
  })

  test(`E33l-B-T11 a failed read after a good one dates Running, Room and the legend (${surface})`, async () => {
    const scene = { isStale: true, running: 3 }
    const at = ` · as of ${hhmm(NOW - 3 * MINUTE)}`
    const tree = draw(surface, scene)

    expect(texts(byKey(tree, 'tile:running')!)).toEqual(expect.arrayContaining(['3', `agents${at}`]))
    expect(texts(byKey(tree, 'tile:room')!)).toContain(`Launch${at}`)
    expect(texts(drawCockpit(surface, scene))).toContain(`3 running on the account${at}`)
  })

  test(`E33l-B-T12 a good read after a failed one has no as-of note (${surface})`, async () => {
    expect(texts(draw(surface, { isStale: false, running: 3 })).join(' ')).not.toMatch(/as of/)
    expect(texts(drawCockpit(surface, { running: 3 }))).toContain('3 running on the account')
  })

  test(`E33l-B-T13 the default tiles are unchanged (${surface})`, async () => {
    const tree = draw(surface)

    expect(texts(byKey(tree, 'tile:five')!)).toEqual(['5 h window', '19 %'])
    expect(texts(byKey(tree, 'tile:running')!)).toEqual(['Running', '2', 'agents'])
    expect(texts(byKey(tree, 'tile:room')!)).toEqual(['Room', '2', 'Launch'])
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
