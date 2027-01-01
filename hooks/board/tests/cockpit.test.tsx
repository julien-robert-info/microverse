import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'

import { WIDE_AT, adviceState, renderCockpit } from '../cockpit'
import { lookFor, withLook } from '../kit'
import { GAUGE_HUE, PALETTE, STATE, tint, type State } from '../tokens'
import type { MissionRow } from '../../../types/board'
import { partial, wait } from './fakes'

type Kit = Parameters<TestBody>

const PANE = {
  plugin: 'microverse',
  component: 'Pane',
  requestId: 'microverse-board',
  props: {
    title: 'Board',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const
const ROOT = '/work/demo'
const START = 1_767_000_000_000
const HOUR = 3_600_000

const run = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

type Shape = {
  level?: string
  text?: string
  more?: number
  tokens?: number
  counters?: boolean
  report?: boolean
  off?: string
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

// An `orch-status --json` answer with the parts the tests vary.
const status = (shape: Shape = {}) => {
  const {
    level = 'launch',
    text = 'Launch',
    more = 2,
    tokens = 85_000,
    counters = false,
    report = false,
    off,
  } = shape
  const agents = {
    since: START,
    runs: [
      {
        agentId: 'a',
        type: 'demo:worker',
        model: 'claude-opus-4',
        description: 'task',
        started: START,
        ended: START,
        requests: 1,
        tokens: { input: 1, write5m: 0, write1h: 0, read: 0, output: 1 },
        cost: 3,
        advisor: { calls: 0, cost: 0 },
        finished: true,
      },
    ],
    total: { cost: 3, advisor: { calls: 0, cost: 0 } },
  }
  const window = { name: 'whole window', start: START - 120 * HOUR, end: START + 48 * HOUR, target: 98 }
  const metered = {
    v: 1,
    mode: 'metered',
    project: ROOT,
    counters: counters
      ? {
          five: { used: 61, resetsAt: START + 2 * HOUR, observedAt: START, source: 'statusline' },
          week: { used: 33, resetsAt: START + 48 * HOUR, observedAt: START, source: 'statusline' },
        }
      : { five: null, week: null },
    limits: { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 },
    event: null,
    nextEvent: null,
    period: window,
    periods: [window],
    pace: { expected: 40, actual: 35, delta: -5, left: 63 },
    running: { total: 1, others: 0, conversations: 0, points: 2 },
    agentCost: { points: 2, runs: null, cell: null, source: 'default' },
    priority: null,
    maxAgents: 8,
    optionSources: OPTION_SOURCES,
    advice: { level, text, more },
    warnings: [],
    history: [],
  }
  const quota =
    off === undefined
      ? metered
      : {
          v: 1,
          mode: 'off',
          reason: off,
          running: { total: 1, others: 0, conversations: 0, points: null },
          maxAgents: 8,
          optionSources: OPTION_SOURCES,
          advice: { level: 'off', text: 'no quota: no pacing', more: 0 },
        }
  const context = {
    session: 's1',
    model: 'm',
    tokens,
    threshold: 150_000,
    percent: Math.round((tokens / 150_000) * 100),
    verdict: 'Fine',
  }

  return {
    v: 1,
    project: ROOT,
    base: { name: 'main', tip: '1111111' },
    lastReport: report ? { sha: 'abcdef1234567', line: 'Merge the secret subject' } : null,
    state: { exists: true, sections: [] },
    worktrees: [],
    free: [],
    report: report
      ? { since: { sha: '9999999', at: START }, base: 'main', merged: [], agents, quota, context }
      : null,
    agents,
    quota,
    context,
  }
}

const done = () => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

const world = (on: Kit[1], shape: Shape = {}, limits = true) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', () => ({ value: '' }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') {
      return run(`worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }
    if (e.argv[1]?.endsWith('orch-quota') === true) {
      return run(JSON.stringify(status(shape).quota))
    }

    return run(JSON.stringify(status(shape)))
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, percent: 42 },
      rateLimits: limits
        ? [
            { kind: 'five_hour', percentUsed: 78, resetsAt: '2026-01-01T22:40:00Z' },
            { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-01-04T09:00:00Z' },
          ]
        : [],
    },
  }))
  on('agent.list', () => ({
    value: [partial<AgentInfo>({ id: 'a1', type: 'demo:worker', description: 'task', status: 'running' })],
  }))

  return mock.clock(on, { now: START })
}

const mounted = async (
  $: Kit[0],
  on: Kit[1],
  surface: string,
  shape: Shape = {},
  limits = true,
) => {
  world(on, shape, limits)
  await $.session.start({ cwd: ROOT, surface, isInteractive: true })
  await $.turn.complete(done())
  await wait(20)

  return $.ui.mount({ ...PANE, surface })
}

// The tile's own border: the first one under its key.
const borderOf = (node: unknown): unknown => {
  if (node === undefined || node === null || typeof node !== 'object') return undefined
  const one = node as Node

  return one.props?.borderColor ?? kids(one).map(borderOf).find(hue => hue !== undefined)
}

const onQuota = async (ui: Awaited<ReturnType<typeof mounted>>) => {
  await ui.press({ key: 'tab:usage' })
}

type Node = { type?: unknown; key?: unknown; props?: Record<string, unknown>; children?: unknown }

const kids = (node: Node): Node[] =>
  [node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)

test('T4 no coloured Text sits inside a Text on the desktop Cockpit', async () => {
  const ui = withLook(
    {
      Box: 'Box',
      Text: 'Text',
      Button: 'Button',
      Markdown: 'Markdown',
      Input: 'Input',
      Link: 'Link',
    } as never,
    lookFor('desktop', 'dark'),
  )
  const sensed = <T,>(value: T) => ({ value, at: START })
  const found: string[] = []
  const walk = (node: Node, inText: boolean) => {
    const isText = node.type === 'Text'
    if (isText && inText && node.props?.color !== undefined) {
      found.push(String(node.props.color))
    }
    for (const child of kids(node)) {
      walk(child, inText || isText)
    }
  }

  for (const columns of [60, WIDE_AT + 10]) {
    const tree = renderCockpit({
      ui: ui as never,
      columns,
      look: lookFor('desktop', 'dark'),
      actions: {} as never,
      board: {
        light: {
          project: ROOT,
          root: ROOT,
          at: START,
          worktrees: null,
          agents: sensed([
            { id: 'a1', type: 'demo:worker', description: 'task', status: 'running', firstSeenAt: START },
          ]),
          usage: sensed({ rateLimits: [{ kind: 'five_hour', percentUsed: 78 }] }),
          state: sensed({ exists: true, pending: ['Q1', 'Q2'], isAudioOn: true }),
          failures: ['one failure'],
        },
        heavy: { project: ROOT, status: sensed(status({ report: true }) as never), failure: null },
        view: { tab: 'cockpit', detail: null, toggled: [] },
        checks: {},
        answer: { sent: [] },
        activity: {},
      },
    }) as Node
    walk(tree, false)
  }

  expect(found).toEqual([])
})

for (const surface of SURFACES) {
  test(`T5 the header line holds the date and the sha, not the report subject (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { report: true })
    const at = new Date(START)
    const pad = (value: number) => String(value).padStart(2, '0')
    const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`

    expect(await ui.find({ type: 'Text', text: `main · report ${stamp} · abcdef1` })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /secret subject/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`T6 the active tab stands out by its weight, the others are dimmed (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface)
    const active = await ui.find({ type: 'Text', text: surface === 'desktop' ? /^Cockpit$/ : /^▸ Cockpit$/ })
    const other = await ui.find({ type: 'Text', text: /^Quota$/ })

    expect(active?.props?.weight).toBe('semibold')
    expect(active?.props?.dimColor).toBeUndefined()
    expect(other?.props?.weight).toBeUndefined()
    expect(other?.props?.dimColor).toBe(true)
    await ui.unmount()
  })

  test(`T8 the context says what is left before auto-compaction (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { tokens: 123_000 })

    expect(await ui.find({ type: 'Text', text: /27k left before auto-compaction/ })).toBeDefined()
    await ui.unmount()
  })

  test(`T8 past the threshold it says by how much (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { tokens: 155_000 })

    expect(await ui.find({ type: 'Text', text: /over the threshold by 5k/ })).toBeDefined()
    await ui.unmount()
  })

  test(`T9 without rate limits both bars come from the quota counters (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { counters: true }, false)

    expect(await ui.find({ type: 'Text', text: /^61 %$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^5 h$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^33 %$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Week$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^No reading$/ })).toBeUndefined()
    await ui.unmount()
  })
}

for (const surface of SURFACES) {
  test(`T4 quota off: a grey line replaces the two windows and no failure text (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { off: 'quota_mode=off', counters: true })
    const line = await ui.find({ type: 'Text', text: 'Quota off: quota_mode=off' })

    expect(line).toBeDefined()
    expect(line?.props?.dimColor).toBe(true)
    expect(await ui.find({ key: 'tile:missions' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Pace unavailable/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^No reading$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /^5 h$|^Week$/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /running on the account/ })).toBeUndefined()
    await ui.unmount()
  })
}

for (const surface of SURFACES) {
  const levels: [string, State | null][] = [
    ['launch', 'well'],
    ['smooth', 'waiting'],
    ['stop', 'blocked'],
    ['off', null],
  ]

  for (const [level, state] of levels) {
    test(`T7 advice "${level}" colours its tile ${state ?? 'not at all'} (${surface})`, async ($, on) => {
      const ui = await mounted($, on, surface, { level, text: `Advice ${level}`, more: 0 })
      await onQuota(ui)
      const border = borderOf(await ui.find({ key: 'tile:room' }))

      expect(await ui.find({ type: 'Text', text: `Advice ${level}` })).toBeDefined()
      if (state === null) {
        expect(Object.values(STATE) as unknown[]).not.toContain(border)
      } else {
        expect(border).toBe(STATE[state])
      }
      await ui.unmount()
    })
  }
}

for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
  test(`T10 the Cockpit mounts without a validation error (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface, { report: true })

    for (const key of ['tile:five', 'tile:week', 'tile:context', 'tile:missions']) {
      expect(await ui.find({ key })).toBeDefined()
    }
    expect(await ui.find({ type: 'Text', text: 'Nothing in progress.' })).toBeDefined()
    expect(await ui.find({ key: 'refresh' })).toBeDefined()
    await ui.unmount()
  })
}

test('T11 on vscode the active tab differs without variant and the figure stays bold', async ($, on) => {
  const ui = await mounted($, on, 'vscode')
  const active = await ui.find({ key: 'tab:cockpit' })
  const other = await ui.find({ key: 'tab:usage' })

  expect(active?.props?.variant).toBeUndefined()
  expect(other?.props?.variant).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '▸ Cockpit' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '▸ Quota' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: '▸ Cockpit' }))?.props?.weight).toBe('semibold')
  const figure = await ui.find({ type: 'Text', text: /^78 %$/ })
  expect(figure?.props?.weight).toBe('bold')
  expect(figure?.props?.size).toBeUndefined()
  expect(figure?.props?.mono).toBeUndefined()
  await ui.unmount()
})

// ---- Tiles by state --------------------------------------------------------

const all = (node: Node): Node[] => [node, ...kids(node).flatMap(all)]
const byKey = (tree: Node, key: string) =>
  all(tree).find(one => String(one.key ?? one.props?.key ?? '') === key)
const texts = (node: Node): string[] =>
  all(node)
    .filter(one => one.type === 'Text')
    .flatMap(one => [one.children, one.props?.children].flat(Infinity))
    .filter((one): one is string => typeof one === 'string')

type Direct = {
  surface?: string
  columns?: number
  five?: number
  week?: number
  off?: boolean
  failed?: boolean
  fiveLimit?: number
  level?: string
  delta?: number | null
  weekResetsAt?: string
  questions?: number
  // Null: the roster could not be read.
  agents?: number | null
  rows?: MissionRow[]
  table?: boolean
  detail?: { kind: string; id: string } | null
  // Missions whose notes hold a brief.
  briefed?: string[]
  // The mission a running `morty` works on.
  building?: string
  // The first git read has not ended.
  loading?: boolean
  // It ended without an answer.
  gitFailed?: boolean
  tab?: string
}

const direct = (scene: Direct = {}): Node => {
  const {
    surface = 'desktop',
    columns = 100,
    five,
    week,
    off = false,
    failed = false,
    fiveLimit = 90,
    level = 'launch',
    delta = -5,
    weekResetsAt = '2026-01-04T09:00:00Z',
    questions = 0,
    agents = 0,
    rows = [],
    table = true,
    detail = null,
    briefed = [],
    building,
    loading = false,
    gitFailed = false,
    tab = 'cockpit',
  } = scene
  const base = status(off ? { off: 'quota_mode=off' } : {})
  const quota = failed
    ? { error: 'boom' }
    : off
      ? base.quota
      : {
          ...base.quota,
          limits: { target: 95, reserve: 30, reserveDays: 5, fiveHour: fiveLimit },
          advice: { level, text: 'Advice', more: 0 },
          counters: {
            five: null,
            week:
              week === undefined
                ? null
                : { used: week, resetsAt: Date.parse('2026-01-04T09:00:00Z'), observedAt: START, source: 'statusline' },
          },
          pace: delta === null ? null : { expected: (week ?? 40) - delta, actual: week ?? 40, delta, left: 63 },
        }
  const pending = Array.from({ length: questions }, (_, index) => ({
    id: 'Q' + (index + 1),
    file: null,
    title: 'Choice ' + (index + 1),
  }))
  const rateLimits = [
    ...(five === undefined ? [] : [{ kind: 'five_hour', percentUsed: five, resetsAt: '2026-01-01T22:40:00Z' }]),
    ...(week === undefined ? [] : [{ kind: 'seven_day', percentUsed: week, resetsAt: weekResetsAt }]),
  ]
  const board = {
    light: {
      at: START,
      failures: [],
      usage: { value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits }, at: START },
      agents:
        agents === null
          ? undefined
          : {
              value: [
                ...Array.from({ length: agents }, (_, index) => ({
                  id: `a${index}`,
                  type: 'demo:worker',
                  description: `task ${index}`,
                  status: 'running',
                })),
                ...(building === undefined
                  ? []
                  : [{ id: 'b1', type: 'microverse:morty', description: `${building} task`, status: 'running' }]),
              ],
              at: START,
            },
      state: { value: { exists: true, pending: pending.map(one => one.id), isAudioOn: false }, at: START },
      questions: { stateStamp: '1:1', pending, answered: [], files: {}, isScanned: true },
      missions: {
        stateStamp: table ? '1:1' : null,
        rows,
        briefs: {},
        notes: Object.fromEntries(
          briefed.map(id => [`${id}.md`, { stamp: '1:1', raw: '', items: [{ type: 'brief', title: 'Brief' }] }]),
        ),
      },
    },
    activity: {},
    checks: {},
    answer: { sent: [] },
    heavy: loading
      ? null
      : gitFailed
        ? { project: '/p', status: null, failure: 'orch-status: exit 1' }
        : { status: { value: { ...base, quota }, at: START } },
    view: { tab, detail, toggled: [], answers: {}, picks: {}, sent: [] },
  }
  const ui = withLook(
    { Box: 'Box', Text: 'Text', Button: 'Button', Link: 'Link', ...(surface === 'desktop' ? { Svg: 'Svg' } : {}) } as never,
    lookFor(surface, 'dark'),
  )

  return renderCockpit({
    ui,
    columns,
    look: lookFor(surface, 'dark'),
    actions: {} as never,
    board: board as never,
  }) as Node
}

// Label, figure, then the captions.
const tileOf = (tree: Node, key: string) => texts(byKey(tree, `tile:${key}`)!)

// The word, and the colour of the card around it; null is a card of no state. Both windows
// share the quota card.
const expectTile = (scene: Direct, key: string, word: string, state: State | null) => {
  const tree = direct(scene)
  const tile = byKey(tree, `tile:${key}`)!
  const card = key === 'five' || key === 'week' ? byKey(tree, 'tile:quota')! : tile
  const border = all(card).find(one => one.props?.borderColor !== undefined)?.props?.borderColor

  expect(texts(tile)[2]).toMatch(new RegExp(`^${word}(,|$)`))
  if (state === null) {
    expect(Object.values(STATE).map(hue => tint(hue, 0.4, PALETTE.base)) as unknown[]).not.toContain(border)
  } else {
    expect(border).toBe(tint(STATE[state], 0.4, PALETTE.base))
  }
}

test('T1 the 5 h word follows the limit, and the raw value without a setting', () => {
  const cases: [Direct, string, State | null][] = [
    [{}, 'No reading', null],
    [{ five: 74 }, 'Resets .*', 'well'],
    [{ five: 75 }, 'Near the limit', 'waiting'],
    [{ five: 89 }, 'Near the limit', 'waiting'],
    [{ five: 90 }, 'Limit reached', 'blocked'],
    [{ five: 79, fiveLimit: 95 }, 'Resets .*', 'well'],
    [{ five: 80, fiveLimit: 95 }, 'Near the limit', 'waiting'],
    [{ five: 69, week: 20, failed: true }, 'Resets .*', 'well'],
    [{ five: 70, week: 20, failed: true }, 'High', 'waiting'],
    [{ five: 89, week: 20, failed: true }, 'High', 'waiting'],
    [{ five: 90, week: 20, failed: true }, 'Very high', 'blocked'],
  ]

  for (const [scene, word, state] of cases) {
    expectTile(scene, 'five', word, state)
  }
})

test('T1 the week word: advice before pace, pace before the raw value', () => {
  const cases: [Direct, string, State | null][] = [
    [{}, 'No reading', null],
    [{ week: 20, level: 'stop', delta: -5 }, 'Target reached', 'blocked'],
    [{ week: 20, level: 'week-limit', delta: -5 }, 'Near the target', 'waiting'],
    [{ week: 20, delta: 0 }, 'On pace', 'well'],
    [{ week: 20, delta: 1 }, '1 point ahead of pace', 'well'],
    [{ week: 20, delta: 5 }, '5 points ahead of pace', 'well'],
    [{ week: 20, delta: 6 }, '6 points ahead of pace', 'waiting'],
    [{ week: 95, delta: -3 }, '3 points behind pace', 'well'],
    // The live reading is in the window after the one the pace was read for.
    [{ week: 2, delta: -90, weekResetsAt: '2026-01-10T09:00:00Z' }, 'OK', 'well'],
    [{ week: 69, delta: null }, 'OK', 'well'],
    [{ week: 70, delta: null }, 'High', 'waiting'],
    [{ week: 90, failed: true }, 'Very high', 'blocked'],
  ]

  for (const [scene, word, state] of cases) {
    expectTile(scene, 'week', word, state)
  }
})

test('T1 the missions tile counts the agents, and an unread roster is not an idle one', () => {
  expectTile({}, 'missions', 'No agent at work', null)
  expectTile({ agents: 1 }, 'missions', '1 agent at work', null)
  expectTile({ agents: 3 }, 'missions', '3 agents at work', null)
  expectTile({ agents: null }, 'missions', 'No reading', null)
  expect(tileOf(direct({}), 'missions')[1]).toBe('0')
  expect(tileOf(direct({ table: false }), 'missions')[1]).toBe('—')
})

test('T2 a mission in progress colours the tile, and what is only planned is counted apart', () => {
  const rows = [
    { id: 'A1', isRange: false, branch: 'feat/a1', title: 'in progress', hashes: [], sections: [] },
    { id: 'A2', isRange: false, branch: null, title: 'ready to launch', hashes: [], sections: [] },
  ]
  const scene: Direct = { rows, briefed: ['A2'], building: 'A1' }
  const tile = tileOf(direct(scene), 'missions')

  expect(tile).toEqual(['Missions', '1', '1 agent at work', '1 ready to launch'])
  expectTile(scene, 'missions', '1 agent at work', 'progress')
})

test('T2 before git is read, no mission is counted nor drawn', () => {
  const rows = [{ id: 'A1', isRange: false, branch: 'feat/a1', title: 'in progress', hashes: [], sections: [] }]
  const scene: Direct = { rows, building: 'A1' }
  const tree = direct({ ...scene, loading: true })

  expect(tileOf(tree, 'missions')).toEqual(['Missions', '—', '1 agent at work', 'Loading…'])
  expect(texts(tree)).toContain('Loading the missions…')
  expect(texts(direct(scene))).not.toContain('Loading the missions…')
})

test('T2 when the first git read fails, the missions say so and none is counted', () => {
  const rows = [{ id: 'A1', isRange: false, branch: 'feat/a1', title: 'in progress', hashes: [], sections: [] }]
  const tree = direct({ rows, building: 'A1', gitFailed: true })

  expect(tileOf(tree, 'missions')).toEqual(['Missions', '—', '1 agent at work', 'Read failed'])
  expect(texts(tree)).toContain('The missions could not be read. Refresh to try again.')
})

test('T2 the Missions tab lists nothing before git is read', () => {
  const rows = [{ id: 'A1', isRange: false, branch: 'feat/a1', title: 'in progress', hashes: [], sections: [] }]
  const scene: Direct = { rows, building: 'A1', tab: 'missions' }
  const loading = texts(direct({ ...scene, loading: true }))
  const failed = texts(direct({ ...scene, gitFailed: true }))

  expect(loading).toContain('Loading the missions…')
  expect(loading).not.toContain('In progress')
  expect(failed).toContain('The missions could not be read. Refresh to try again.')
  expect(failed).not.toContain('In progress')
  expect(texts(direct(scene))).toContain('In progress')
})

test('T6 under 60 columns a terminal draws each tile as one line without a frame', () => {
  const scene: Direct = { five: 40, week: 40, questions: 1 }
  const isLine = (surface: Direct['surface'], columns: number) =>
    ['five', 'week', 'context', 'missions'].map(key => {
      const tile = byKey(direct({ ...scene, surface, columns }), `tile:${key}`)!

      return tile.props?.flexDirection === 'row' && all(tile).every(one => one.props?.borderStyle === undefined)
    })

  expect(isLine('terminal', 50)).toEqual([true, true, true, true])
  expect(isLine('terminal', 59)).toEqual([true, true, true, true])
  expect(isLine('terminal', 60)).toEqual([false, false, false, false])
  expect(isLine('desktop', 50)).toEqual([false, false, false, false])
  expect(tileOf(direct({ ...scene, surface: 'terminal', columns: 50 }), 'five').slice(0, 2)).toEqual(['5 h', '40 %'])
})

test('T7 quota off: one grey line instead of the two windows, the missions stay', () => {
  const tree = direct({ off: true, five: 40, week: 40, agents: 1 })

  expect(texts(tree)).toContain('Quota off: quota_mode=off')
  expect(byKey(tree, 'tile:five')).toBeUndefined()
  expect(byKey(tree, 'tile:week')).toBeUndefined()
  expect(tileOf(tree, 'missions').slice(1, 3)).toEqual(['0', '1 agent at work'])
})

test('T7 a failed quota keeps the host readings, and no reading is not 0 %', () => {
  const failed = direct({ failed: true, five: 78, week: 41 })

  expect(tileOf(failed, 'five').slice(1, 3)).toEqual(['78 %', expect.stringMatching(/^High, resets /)])
  expect(tileOf(failed, 'week').slice(1, 3)).toEqual(['41 %', expect.stringMatching(/^OK, resets /)])

  const empty = direct({})
  expect(tileOf(empty, 'five')).toEqual(['5 h', '—', 'No reading'])
  expect(all(byKey(empty, 'tile:five')!).some(one => one.type === 'Svg')).toBe(false)
})

test('T8 the tiles come first, then the gestures, the questions, the missions and the other agents', () => {
  const tree = direct({ five: 10, week: 10, questions: 1, agents: 1 })
  const order = all(tree)
  const text = (wanted: string | RegExp) =>
    order.findIndex(
      one =>
        one.type === 'Text' &&
        (typeof wanted === 'string' ? texts(one)[0] === wanted : wanted.test(texts(one)[0] ?? '')),
    )
  const places = [
    text('5 h'),
    order.findIndex(one => String(one.key ?? one.props?.key ?? '') === 'gesture:launch'),
    text(/^1 question for you/),
    text('Nothing in progress.'),
    text('Other agents'),
  ]

  expect(places.every(place => place >= 0)).toBe(true)
  expect(places).toEqual([...places].sort((one, other) => one - other))
})

for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
  test(`T9 the tiles mount and keep a bold figure (${surface})`, async ($, on) => {
    const ui = await mounted($, on, surface)

    for (const key of ['tile:five', 'tile:week', 'tile:context', 'tile:missions']) {
      expect(await ui.find({ key })).toBeDefined()
    }
    const figure = await ui.find({ type: 'Text', text: /^78 %$/ })
    if (surface === 'vscode') {
      expect(figure?.props?.weight).toBe('bold')
      expect(figure?.props?.size).toBeUndefined()
    } else {
      expect(figure?.props?.size).toBe('title')
    }
    await ui.unmount()
  })
}

// `Bar` and `StackedBar` number their runs inside their own row.
const repeatedKeys = (tree: Node) => {
  const keys = all(tree)
    .map(one => String(one.key ?? one.props?.key ?? ''))
    .filter(key => key !== '' && !key.startsWith('run:') && !key.startsWith('part:'))

  return keys.filter((key, index) => keys.indexOf(key) !== index)
}

// The tiles of each row, top to bottom.
const rowsOf = (tree: Node) =>
  all(tree)
    .filter(one => /^tiles:\d+$/.test(String(one.key ?? one.props?.key)))
    .map(row => kids(row).map(one => String(one.key ?? one.props?.key).replace('tile:', '')))

test('the quota card takes the colour of its worse window, each gauge its own', () => {
  const cases: [Direct, State, State, State][] = [
    [{ five: 20, week: 40 }, 'well', 'well', 'well'],
    [{ five: 80, week: 40 }, 'waiting', 'waiting', 'well'],
    [{ five: 95, week: 40 }, 'blocked', 'blocked', 'well'],
  ]

  for (const [scene, card, five, week] of cases) {
    const quota = byKey(direct(scene), 'tile:quota')!
    const gauge = (key: string) => all(byKey(quota, `tile:${key}`)!).find(one => one.type === 'Svg')?.props?.source

    expect(all(quota).find(one => one.props?.borderColor !== undefined)?.props?.borderColor).toBe(
      tint(STATE[card], 0.4, PALETTE.base),
    )
    expect(gauge('five')).toContain(GAUGE_HUE[five])
    expect(gauge('week')).toContain(GAUGE_HUE[week])
  }
})

test('T6 the tiles on one row, then the quota card above, then stacked, with no key twice', () => {
  const drawer = { kind: 'agent', id: 'a0' }
  const stacked = [['quota'], ['missions'], ['context']]
  const above = [['quota'], ['missions', 'context']]
  const oneRow = [['quota', 'missions', 'context']]
  const scenes: [number, string[][], Direct['detail']][] = [
    [40, stacked, null],
    [60, above, null],
    [77, above, null],
    [100, oneRow, null],
    [160, oneRow, null],
    [160, oneRow, drawer],
  ]

  for (const [columns, rows, detail] of scenes) {
    const tree = direct({ surface: 'desktop', columns, detail, five: 40, week: 40, agents: 12 })

    expect(byKey(tree, 'drawer') !== undefined).toBe(detail !== null)
    expect(rowsOf(tree)).toEqual(rows)
    expect(repeatedKeys(tree)).toEqual([])
  }
})

test('T6 every word of a tile wraps instead of being cut', () => {
  const scenes: Direct[] = [
    {},
    { five: 40, week: 20 },
    { five: 80, week: 20, level: 'week-limit' },
    { five: 95, week: 20, level: 'stop' },
    { five: 70, week: 70, failed: true, agents: 12 },
    { five: 95, week: 20, delta: 9, questions: 12 },
    { agents: null },
  ]

  for (const scene of scenes) {
    const tree = direct({ ...scene, columns: 70 })

    for (const key of ['five', 'week', 'context', 'missions']) {
      const tile = byKey(tree, `tile:${key}`)!
      const word = texts(tile)[2]

      expect(all(tile).find(one => one.type === 'Text' && texts(one)[0] === word)?.props?.wrap).toBe('wrap')
    }
  }
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`agents without a mission are named by their description (${surface})`, () => {
    const tree = direct({ surface, agents: 2 })

    expect(texts(tree)).toContain('Other agents')
    expect(byKey(tree, 'agent:open:a1')!.props!.label).toMatch(/^task 1 · worker/)
  })

  test(`an agent of a mission is not listed among the others (${surface})`, () => {
    const rows = [{ id: 'E7', hashes: [], sections: [], title: 'x', isRange: false }] as never
    const tree = direct({ surface, building: 'E7', rows })

    expect(texts(tree)).not.toContain('Other agents')
    expect(byKey(tree, 'mission:E7')).toBeDefined()
  })
}

test('the advice has the colour of what it allows', () => {
  expect(['launch', 'smooth', 'no-room', 'five-hour', 'stop', 'week-limit', 'no-resume', 'off'].map(adviceState)).toEqual(
    ['well', 'waiting', 'waiting', 'waiting', 'blocked', 'blocked', 'blocked', undefined],
  )
})

test('a report that failed leaves the Cockpit drawn, its header on the base alone', async () => {
  const ui = withLook(
    { Box: 'Box', Text: 'Text', Button: 'Button', Markdown: 'Markdown', Input: 'Input', Link: 'Link' } as never,
    lookFor('desktop', 'dark'),
  )
  const value = { ...status({ report: true }), report: { error: 'no such commit' } }

  const tree = renderCockpit({
    ui: ui as never,
    columns: WIDE_AT,
    look: lookFor('desktop', 'dark'),
    actions: {} as never,
    board: {
      light: null,
      heavy: { project: ROOT, status: { value: value as never, at: START }, failure: null },
      view: { tab: 'cockpit', detail: null, toggled: [] },
      checks: {},
      answer: { sent: [] },
      activity: {},
    },
  }) as Node

  expect(JSON.stringify(tree)).not.toContain('main · report')
})
