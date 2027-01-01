import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { ConfigRow } from 'claude-code'

import { renderSettings } from '../settings'
import { lookFor, withLook } from '../kit'
import { type Mounted, must, partial, wait } from './fakes'

type Kit = Parameters<TestBody>

const ROOT = '/work/demo'
const SURFACES = ['terminal', 'desktop'] as const

const PANE = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'microverse',
    component: 'Pane',
    requestId: 'microverse-board',
    surface,
    props: {
      title: 'Board',
      isFocused: false,
      bodyColumns: 100,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  }) as const

const run = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const done = () => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

const number = (value: number, source: string, min: number, max?: number, file?: string) => ({
  value,
  source,
  ...(file === undefined ? {} : { file }),
  spec: { type: 'number', min, ...(max === undefined ? {} : { max }), default: value },
  group: 'quota',
})

type Shape = { target?: number; source?: string; file?: string; reserveSource?: string; mismatch?: boolean; quoca?: boolean }

// An `orch-config --json` answer with the parts the tests vary.
const config = (shape: Shape = {}) => {
  const { target = 98, source = 'user', file = '/home/demo/.claude/settings.json' } = shape
  const reserveSource = shape.reserveSource ?? 'default'

  return {
    options: {
      week_target: number(target, source, 0, 100, source === 'default' ? undefined : file),
      end_reserve: {
        ...number(30, reserveSource, 0, 100, reserveSource === 'default' ? undefined : file),
      },
      end_reserve_days: number(5, 'default', 0, 6),
      weekday_reserve: number(30, reserveSource === 'weekday_reserve' ? 'user' : 'default', 0, 100),
      five_hour_limit: number(90, 'default', 0, 100),
      quota_mode: {
        value: 'auto',
        source: 'default',
        spec: { type: 'string', default: 'auto', options: ['auto', 'off'] },
        group: 'quota',
      },
      quota_file: { value: null, source: 'default', spec: { type: 'file' }, group: 'quota' },
      max_agents: number(2, 'default', 1),
      compact_window: { ...number(150_000, 'default', 100_000, 1_000_000), group: 'context' },
      board_autoopen: {
        value: 'desktop',
        source: 'default',
        spec: { type: 'string', default: 'desktop', options: ['desktop', 'always', 'off'] },
        group: 'board',
      },
      trace_dir: {
        value: '/data/traces',
        source: 'user',
        file: '/home/demo/.claude/settings.json',
        spec: { type: 'string' },
        group: 'trace',
      },
    },
    groups: {
      quota: [
        'week_target',
        'end_reserve',
        'end_reserve_days',
        'weekday_reserve',
        'five_hour_limit',
        'quota_mode',
        'quota_file',
        'max_agents',
      ],
      context: ['compact_window'],
      board: ['board_autoopen'],
      trace: ['trace_dir'],
    },
    project: {
      model: 'sonnet',
      advisorModel: 'opus',
      autoCompactWindow: 183_000,
      compactMismatch: shape.mismatch === true,
    },
    notes: [],
    ...(shape.quoca === true ? { quoca: { root: '/plugins/quoca' } } : {}),
  }
}

type Row = { key: string; value: ConfigRow['value']; isLocked?: boolean }

// The plugin's rows of `/config`, as the engine lists them.
const rowsOf = (extra: Row[] = []): Row[] => [
  { key: 'microverse.week_target', value: 98 },
  { key: 'microverse.end_reserve', value: '' },
  { key: 'microverse.end_reserve_days', value: 5 },
  { key: 'microverse.weekday_reserve', value: 30 },
  { key: 'microverse.five_hour_limit', value: 90 },
  { key: 'microverse.quota_mode', value: 'auto' },
  { key: 'microverse.max_agents', value: 2 },
  { key: 'microverse.compact_window', value: 150_000 },
  { key: 'microverse.board_autoopen', value: 'desktop' },
  ...extra,
]

type Seen = {
  sets: { key: string; value: unknown }[]
  reads: number
  // The scripts run, with what marks their flags as taken from the options.
  runs: { script: string; marked: boolean }[]
}

type World = {
  shape: Shape
  after?: Shape
  rows: Row[]
  set: (args: { key: string; value: unknown }) => unknown
}

const world = (on: Kit[1], setup: Partial<World> = {}) => {
  const seen: Seen = { sets: [], reads: 0, runs: [] }
  const state: World = {
    shape: {},
    rows: rowsOf(),
    set: () => ({ value: true }),
    ...setup,
  }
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
    const script = e.argv[1]?.split('/').pop() ?? ''
    seen.runs.push({ script, marked: e.init?.env?.MICROVERSE_OPTION_FLAGS === '1' })
    if (e.argv[0] === 'git') {
      return run(`worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
    }
    if (e.argv[1]?.endsWith('orch-config') === true) {
      seen.reads += 1

      // After a write the files hold what the test says they hold.
      return run(JSON.stringify(config(seen.sets.length > 0 && state.after !== undefined ? state.after : state.shape)))
    }

    return run('{}')
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, percent: 42 }, rateLimits: [] } }))
  on('agent.list', () => ({ value: [] }))
  on('config.list', () => ({ value: state.rows.map(row => partial<ConfigRow>(row)) }))
  on('config.set', (_, e) => {
    seen.sets.push({ key: e.key, value: e.value })
    const answer = state.set({ key: e.key, value: e.value })
    if (answer instanceof Error) {
      throw answer
    }

    return answer as never
  })

  mock.clock(on, { now: 1_767_000_000_000 })

  return seen
}

const settle = () => wait(30)

const opened = async ($: Kit[0], on: Kit[1], surface: 'terminal' | 'desktop', setup: Partial<World> = {}) => {
  const seen = world(on, setup)
  await $.session.start({ cwd: ROOT, surface, isInteractive: true })
  await $.turn.complete(done())
  await settle()
  const ui = await $.ui.mount(PANE(surface))
  await ui.press({ key: 'tab:settings' })
  await settle()

  return { ui, seen }
}

const shows = async (ui: Mounted, text: RegExp | string) =>
  (await ui.find({ type: 'Text', text })) !== undefined

const has = async (ui: Mounted, key: string) => (await ui.find({ key })) !== undefined

// Whether the text is drawn within the lines of that setting.
const showsUnder = async (ui: Mounted, name: string, text: string) =>
  (await ui.find({ key: `setting:${name}` }))?.text.includes(text) ?? false

for (const surface of SURFACES) {
  test(`T1 the tab shows a card per group with the sources (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface)

    for (const title of ['Quota', 'Context', 'Board', 'Traces', 'Project']) {
      expect(await shows(ui, title)).toBe(true)
    }
    expect(await shows(ui, 'Changes apply to every project')).toBe(true)
    expect(await shows(ui, 'moves to the quota plugin later')).toBe(true)
    expect(await shows(ui, 'week_target')).toBe(true)
    expect(await shows(ui, 'user')).toBe(true)
    expect(await shows(ui, 'default')).toBe(true)
    // The old reserve name has no line of its own.
    expect(await shows(ui, 'weekday_reserve')).toBe(false)
    await ui.unmount()
  })

  test(`T2 week_target 101 is refused with a message and nothing is written (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface)

    await ui.input({ key: 'settings:input:week_target', text: '101' })
    await settle()
    expect(await showsUnder(ui, 'week_target', 'week_target: 101 is outside 0..100')).toBe(true)
    expect(await showsUnder(ui, 'max_agents', 'outside')).toBe(false)
    expect(await has(ui, 'settings:apply')).toBe(false)
    expect(seen.sets).toEqual([])
    await ui.unmount()
  })

  test(`T3 95 then Apply writes microverse.week_target once and reads back (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface, { after: { target: 95 } })
    const before = seen.reads

    await ui.input({ key: 'settings:input:week_target', text: '95' })
    await settle()
    expect(seen.sets).toEqual([])
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(seen.sets).toEqual([{ key: 'microverse.week_target', value: 95 }])
    expect(seen.reads).toBe(before + 1)
    expect(await shows(ui, /^saved — applies /)).toBe(true)
    await ui.unmount()
  })

  test(`T4 a deny shows its reason and keeps the value (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface, { set: () => ({ deny: 'locked' }) })

    await ui.input({ key: 'settings:input:week_target', text: '95' })
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(seen.sets).toHaveLength(1)
    expect(await showsUnder(ui, 'week_target', 'refused: locked')).toBe(true)
    expect(await shows(ui, '98')).toBe(true)
    expect(await shows(ui, /^saved/)).toBe(false)
    await ui.unmount()
  })

  test(`T5 no microverse row in config.list makes every line read-only (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface, { rows: [{ key: 'theme', value: 'dark' }] })

    expect(await has(ui, 'settings:input:week_target')).toBe(false)
    expect(await has(ui, 'settings:select:quota_mode')).toBe(false)
    expect(await shows(ui, 'change it with /config')).toBe(true)
    expect(seen.sets).toEqual([])
    await ui.unmount()
  })

  test(`T5b a throwing config.set turns that line read-only (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, { set: () => new Error('no writer') })

    await ui.input({ key: 'settings:input:week_target', text: '95' })
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(await has(ui, 'settings:input:week_target')).toBe(false)
    expect(await has(ui, 'settings:input:max_agents')).toBe(true)
    expect(await showsUnder(ui, 'week_target', 'week_target: change it with /config')).toBe(true)
    await ui.unmount()
  })

  test(`T5c a locked row is read-only (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, {
      rows: rowsOf().map(row => (row.key === 'microverse.week_target' ? { ...row, isLocked: true } : row)),
    })

    expect(await has(ui, 'settings:input:week_target')).toBe(false)
    expect(await has(ui, 'settings:input:max_agents')).toBe(true)
    await ui.unmount()
  })

  test(`T6 98 for the scripts and 90 for the engine marks the line (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, {
      rows: rowsOf().map(row => (row.key === 'microverse.week_target' ? { ...row, value: 90 } : row)),
    })

    expect(await shows(ui, 'engine sees 90')).toBe(true)
    await ui.unmount()
  })

  test(`T7 a compact mismatch points to /microverse:init (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, { shape: { mismatch: true } })

    expect(await shows(ui, /run \/microverse:init/)).toBe(true)
    await ui.unmount()
  })

  test(`T9 a reserve that comes from weekday_reserve is compared with that row (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, { shape: { reserveSource: 'weekday_reserve' } })

    expect(await shows(ui, 'weekday_reserve (old name)')).toBe(true)
    expect(await shows(ui, /engine sees/)).toBe(false)
    await ui.unmount()
  })

  test(`T10 a local file that keeps another value is reported as overriding (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, {
      after: { target: 95, source: 'local', file: '/work/demo/.claude/settings.local.json' },
    })

    await ui.input({ key: 'settings:input:week_target', text: '95' })
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(await showsUnder(ui, 'week_target', 'written, but .claude/settings.local.json overrides it')).toBe(true)
    expect(await shows(ui, /saved/)).toBe(false)
    await ui.unmount()
  })

  test(`T10b a different value read back from the user file is not saved (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface, { after: { target: 96 } })

    await ui.input({ key: 'settings:input:week_target', text: '95' })
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(await shows(ui, /saved/)).toBe(false)
    expect(await shows(ui, /overrides it/)).toBe(true)
    await ui.unmount()
  })

  test(`T11 the Input text "95" reaches config.set as the number 95 (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface)

    await ui.input({ key: 'settings:input:max_agents', text: '4' })
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(seen.sets).toEqual([{ key: 'microverse.max_agents', value: 4 }])
    expect(typeof must(seen.sets[0]).value).toBe('number')
    await ui.unmount()
  })

  test(`T12 a choice is picked, then applied as its text (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface)

    await ui.select({ key: 'settings:select:quota_mode', value: 'off' })
    await settle()
    expect(seen.sets).toEqual([])
    await ui.press({ key: 'settings:apply' })
    await settle()
    expect(seen.sets).toEqual([{ key: 'microverse.quota_mode', value: 'off' }])
    await ui.unmount()
  })

  test(`T13 a whole-number field refuses 2.5 (${surface})`, async ($, on) => {
    const { ui, seen } = await opened($, on, surface)

    await ui.input({ key: 'settings:input:max_agents', text: '2.5' })
    await settle()
    expect(await shows(ui, /not a whole number/)).toBe(true)
    expect(seen.sets).toEqual([])
    await ui.unmount()
  })
}

type Node = { type?: unknown; props?: Record<string, unknown>; children?: unknown }

const keysOf = (node: Node, found: string[] = []): string[] => {
  if (typeof node.props?.key === 'string') {
    found.push(node.props.key)
  }
  for (const child of [node.children, node.props?.children].flat(Infinity)) {
    if (typeof child === 'object' && child !== null) {
      keysOf(child as Node, found)
    }
  }

  return found
}

test('T8 without an Input (mobile) the numbers are read-only and the choices stay', () => {
  const ui = withLook({ Box: 'Box', Text: 'Text', Button: 'Button', Select: 'Select' } as never, lookFor('mobile', null))
  const tree = renderSettings({
    ui,
    columns: 40,
    actions: {} as never,
    board: {
      settings: { config: config() as never },
      engineRows: rowsOf() as never,
    } as never,
  }) as Node
  const keys = keysOf(tree)

  expect(keys).toContain('settings:select:quota_mode')
  expect(keys).toContain('settings:select:board_autoopen')
  expect(keys.filter(key => key.startsWith('settings:input:'))).toEqual([])
})

for (const surface of SURFACES) {
  test(`T14 an option has a title in plain words, its name beneath (${surface})`, async ($, on) => {
    const { ui } = await opened($, on, surface)

    expect(await shows(ui, 'Weekly target')).toBe(true)
    expect(await shows(ui, 'week_target · share of the week to have used at its reset')).toBe(true)
    await ui.unmount()
  })
}

for (const surface of SURFACES) {
  test(`T8 with quoca the quota group is read-only and names where to change it (${surface})`, async ($, on) => {
    const rows = rowsOf().map(row => (row.key === 'microverse.week_target' ? { ...row, value: 70 } : row))
    const { ui, seen } = await opened($, on, surface, { shape: { quoca: true }, rows })

    expect(await shows(ui, 'change it in the plugin settings of quoca')).toBe(true)
    expect(await shows(ui, 'moves to the quota plugin later')).toBe(false)
    expect(await shows(ui, 'change it with /config')).toBe(false)
    expect(await shows(ui, /engine sees/)).toBe(false)
    expect(await has(ui, 'settings:input:week_target')).toBe(false)
    expect(await has(ui, 'settings:select:quota_mode')).toBe(false)
    expect(await has(ui, 'settings:input:max_agents')).toBe(false)
    // The other groups are microverse's still.
    expect(await has(ui, 'settings:input:compact_window')).toBe(true)
    expect(await has(ui, 'settings:select:board_autoopen')).toBe(true)
    expect(seen.sets).toEqual([])
    await ui.unmount()
  })
}

test('T7 the Board marks the flags it takes from the options', async ($, on) => {
  const { ui, seen } = await opened($, on, 'desktop')

  const quota = seen.runs.filter(run => run.script === 'orch-quota')
  expect(quota.length > 0).toBe(true)
  expect(quota.every(run => run.marked)).toBe(true)
  expect(seen.runs.find(run => run.script === 'orch-status')?.marked).toBe(true)
  // Only the runs given the options' flags.
  expect(seen.runs.find(run => run.script === 'orch-config')?.marked).toBe(false)
  await ui.unmount()
})
