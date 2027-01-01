import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { renderCockpit } from '../cockpit'
import { lookFor, withLook } from '../kit'
import { failQuota, offerQuota, shownQuota } from '../quota'
import { readQuotaAlone } from '../sensors'
import { renderQuotaTab } from '../quota-tab'

type Kit = Parameters<TestBody>

const PANE = {
  plugin: 'microverse',
  component: 'Pane',
  requestId: 'microverse-board',
  surface: 'desktop',
  props: {
    title: 'Board',
    isFocused: false,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const ROOT = '/work/demo'
const START = 1_767_000_000_000
const HOUR = 3_600_000
const MINUTE = 60_000

const run = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

type Figures = { five: number; week: number; observedAt?: number; fiveResetsAt?: number }

// A quota as `orch-status` passes it on: no `v`.
const quotaOf = ({
  five,
  week,
  observedAt = START,
  fiveResetsAt = START + 2 * HOUR,
}: Figures) => {
  const window = { name: 'whole window', start: START - 120 * HOUR, end: START + 48 * HOUR, target: 98 }

  return {
    mode: 'metered' as const,
    project: ROOT,
    counters: {
      five: { used: five, resetsAt: fiveResetsAt, observedAt, source: 'statusline' },
      week: { used: week, resetsAt: START + 48 * HOUR, observedAt, source: 'statusline' },
    },
    limits: { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 },
    event: null,
    nextEvent: null,
    period: window,
    periods: [window],
    pace: { expected: 40, actual: 35, delta: -5, left: 63 },
    running: { total: 3, others: 0, conversations: 0, points: 2 },
    agentCost: { points: 2, runs: null, cell: null, source: 'default' },
    priority: null,
    maxAgents: 8,
    optionSources: {},
    advice: { level: 'launch', text: 'Launch', more: 2 },
    warnings: [],
    history: [],
  }
}

// What `orch-quota --json` prints.
const printed = (figures: Figures) => run(JSON.stringify({ v: 1, ...quotaOf(figures) }))

const refused = (message: string) => run(JSON.stringify({ v: 1, error: message }), 1)

const statusOf = (quota: unknown) => ({
  v: 1,
  project: ROOT,
  base: { name: 'main', tip: '1111111' },
  lastReport: null,
  state: { exists: true, sections: [] },
  worktrees: [],
  free: [],
  report: null,
  agents: null,
  quota,
  context: {
    session: 's1',
    model: 'm',
    tokens: 85_000,
    threshold: 150_000,
    percent: 57,
    verdict: 'Fine',
  },
})

const answered = (quota: unknown) => run(JSON.stringify(statusOf(quota)))

const gate = () => {
  let release: (value: unknown) => void = () => {}
  const held = new Promise<unknown>(resolve => {
    release = resolve
  })

  return { held, release }
}

const done = () => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

// No live rate limit: every figure on screen comes from a quota reading. Each
// run of a script takes the next of its answers, then repeats the last.
const world = (on: Kit[1], answers: { quota: unknown[]; heavy: unknown[] }) => {
  const seen = { quota: 0, heavy: 0 }
  const next = (kind: 'quota' | 'heavy') => {
    const list = answers[kind]
    seen[kind] += 1

    return list[Math.min(seen[kind], list.length) - 1]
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
    if (e.argv[0] === 'git') {
      return run(`worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }

    if (e.argv[1]?.endsWith('orch-board-quota') === true) {
      return run(JSON.stringify({ v: 1, missing: 'not installed' }))
    }

    return next(e.argv[1]?.endsWith('orch-quota') === true ? 'quota' : 'heavy') as never
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 42 }, rateLimits: [] },
  }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('agent.list', () => ({ value: [] }))

  return { seen, clock: mock.clock(on, { now: START }) }
}

type Node = { key?: unknown; props?: Record<string, unknown>; children?: unknown }

const texts = (node: unknown): string[] => {
  if (typeof node === 'string') {
    return [node]
  }
  if (Array.isArray(node)) {
    return node.flatMap(texts)
  }
  if (typeof node !== 'object' || node === null) {
    return []
  }
  const one = node as Node

  return texts(one.children ?? one.props?.children)
}

// What the pane shows now: the texts of the Cockpit's two quota tiles, its
// failure lines and its context, and what the Quota tab says of the agents.
const shownBy = async ($: Kit[0]) => {
  const ui = await $.ui.mount(PANE)
  const five = texts(await ui.find({ key: 'tile:five' }))
  const week = texts(await ui.find({ key: 'tile:week' }))
  const has = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
  const statusFailed = await has(/! orch-status: .*timed out/)
  const quotaFailed = await has(/! orch-quota: Counters not found/)
  const context = await has(/65k left before auto-compaction/)
  await ui.press({ key: 'tab:usage' })
  const result = {
    five,
    week,
    context,
    statusFailed,
    quotaFailed,
    running: await has(/3 running on the account/),
  }
  await ui.press({ key: 'tab:cockpit' })
  await ui.unmount()

  return result
}

const start = async ($: Kit[0], clock: { settle: () => Promise<unknown> }) => {
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await clock.settle()
}

// A later read, past the 120 s throttle of both scripts.
const later = async (
  $: Kit[0],
  clock: { settle: () => Promise<unknown>; advance: (ms: number) => Promise<unknown> },
) => {
  await clock.advance(130_000)
  await $.turn.complete(done())
  await clock.settle()
}

test('the first display says Loading until a quota answers', async ($, on) => {
  const quota = gate()
  const heavy = gate()
  const { clock } = world(on, { quota: [quota.held], heavy: [heavy.held] })
  await start($, clock)

  const waiting = await shownBy($)
  expect(waiting.five).toContain('Loading…')
  expect(waiting.week).toContain('Loading…')
  expect(waiting.five).not.toContain('No reading')

  quota.release(printed({ five: 61, week: 33 }))
  await clock.settle()

  const read = await shownBy($)
  expect(read.five).toContain('61 %')
  expect(read.week).toContain('33 %')
  expect(read.five).not.toContain('Loading…')
  expect(read.running).toBe(true)
})

test('an orch-status that times out neither delays nor erases the quota', async ($, on) => {
  const heavy = gate()
  const { clock } = world(on, {
    quota: [printed({ five: 61, week: 33 })],
    heavy: [heavy.held],
  })
  await start($, clock)

  const pending = await shownBy($)
  expect(pending.five).toContain('61 %')
  expect(pending.week).toContain('33 %')

  heavy.release({ deny: 'timed out' })
  await clock.settle()

  const failed = await shownBy($)
  expect(failed.statusFailed).toBe(true)
  expect(failed.five).toContain('61 %')
  expect(failed.week).toContain('33 %')
})

test('a quota that cannot be read says why and the rest is shown', async ($, on) => {
  const { clock } = world(on, {
    quota: [refused('Counters not found')],
    heavy: [answered({ error: 'Counters not found' })],
  })
  await start($, clock)

  const shown = await shownBy($)
  expect(shown.context).toBe(true)
  expect(shown.quotaFailed).toBe(true)
  expect(shown.five).toContain('Read failed, orch-quota: Counters not found')
  expect(shown.week.join(' ')).toMatch(/Read failed/)
  expect(shown.five).not.toContain('No reading')
})

test('a failed quota read keeps the last value and says its age', async ($, on) => {
  // Five minutes old: under the age that is said of any reading.
  const { clock } = world(on, {
    quota: [
      printed({ five: 61, week: 33, observedAt: START - 5 * MINUTE }),
      refused('Counters not found'),
    ],
    heavy: [answered({ error: 'no quota' })],
  })
  await start($, clock)
  expect((await shownBy($)).five.join(' ')).not.toMatch(/reading/)

  await later($, clock)

  const kept = await shownBy($)
  expect(kept.quotaFailed).toBe(true)
  expect(kept.five).toContain('61 %')
  expect(kept.five.join(' ')).toMatch(/reading \d+ min old/)
  expect(kept.week).toContain('33 %')
})

test('a slow orch-status answer does not overwrite a newer quota', async ($, on) => {
  const heavy = gate()
  const { seen, clock } = world(on, {
    quota: [printed({ five: 61, week: 33 }), printed({ five: 45, week: 21 })],
    heavy: [heavy.held],
  })
  await start($, clock)
  await later($, clock)
  expect(seen).toEqual({ quota: 2, heavy: 1 })
  // It finishes after the newer read started: its start is what counts.
  await clock.advance(10_000)

  heavy.release(answered(quotaOf({ five: 12, week: 7 })))
  await clock.settle()

  const shown = await shownBy($)
  expect(shown.context).toBe(true)
  expect(shown.five).toContain('45 %')
  expect(shown.week).toContain('21 %')
})

test('a slow quota read does not overwrite a newer orch-status answer', async ($, on) => {
  const quota = gate()
  const { seen, clock } = world(on, {
    quota: [quota.held],
    heavy: [
      answered(quotaOf({ five: 12, week: 7 })),
      answered(quotaOf({ five: 20, week: 9 })),
    ],
  })
  await start($, clock)
  // Until the quota's own read answers, the one of orch-status stands in.
  expect((await shownBy($)).five).toContain('12 %')
  await later($, clock)
  expect(seen).toEqual({ quota: 1, heavy: 2 })

  quota.release(printed({ five: 61, week: 33 }))
  await clock.settle()

  expect((await shownBy($)).five).toContain('20 %')
})

test('a quota read that failed before a newer orch-status answer says nothing', async ($, on) => {
  const quota = gate()
  const { clock } = world(on, {
    quota: [quota.held],
    heavy: [answered({ error: 'no quota' }), answered(quotaOf({ five: 20, week: 9 }))],
  })
  await start($, clock)
  await later($, clock)

  quota.release(refused('Counters not found'))
  await clock.settle()

  const shown = await shownBy($)
  expect(shown.five).toContain('20 %')
  expect(shown.quotaFailed).toBe(false)
})

for (const first of ['orch-status', 'orch-quota']) {
  test(`of two runs started together the quota's own wins (${first} answers first)`, async ($, on) => {
    const quota = gate()
    const heavy = gate()
    const { clock } = world(on, { quota: [quota.held], heavy: [heavy.held] })
    await start($, clock)
    const answers = [
      () => heavy.release(answered(quotaOf({ five: 12, week: 7 }))),
      () => quota.release(printed({ five: 61, week: 33 })),
    ]

    for (const answer of first === 'orch-status' ? answers : [...answers].reverse()) {
      answer()
      await clock.settle()
    }

    expect((await shownBy($)).five).toContain('61 %')
  })
}

test('Refresh reads the quota again inside the 120 s', async ($, on) => {
  const { seen, clock } = world(on, {
    quota: [printed({ five: 61, week: 33 }), printed({ five: 64, week: 34 })],
    heavy: [answered(quotaOf({ five: 61, week: 33 }))],
  })
  await start($, clock)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'refresh' })
  await clock.settle()
  await ui.unmount()

  expect(seen.quota).toBe(2)
  expect((await shownBy($)).five).toContain('64 %')
})

test('each script runs at most once per 120 s', async ($, on) => {
  const { seen, clock } = world(on, {
    quota: [printed({ five: 61, week: 33 })],
    heavy: [answered(quotaOf({ five: 61, week: 33 }))],
  })
  await start($, clock)
  await clock.advance(30_000)
  await $.turn.complete(done())
  await clock.settle()

  expect(seen).toEqual({ quota: 1, heavy: 1 })
})

// `readQuotaAlone` with only the calls it makes.
const sensed = async (out: () => unknown, argvs: string[][] = []) =>
  readQuotaAlone(
    {
      plugin: { root: '/plugin' },
      process: {
        run: async (argv: string[]) => {
          argvs.push(argv)

          return (out() as { value: unknown }).value
        },
      },
      session: { id: async () => 'sess-1' },
      agent: { list: async () => [] },
    } as never,
    ROOT,
    { week_target: '95' },
  )

test('the quota read alone has the shape of the one in orch-status', async () => {
  const argvs: string[][] = []
  const figures = { five: 61, week: 33 }

  expect(await sensed(() => printed(figures), argvs)).toEqual({ value: quotaOf(figures) })
  expect(argvs).toEqual([
    [
      'node',
      '/plugin/bin/orch-quota',
      '--json',
      '--no-write',
      '--target',
      '95',
      '--live-session',
      'sess-1',
      '--live-count',
      '0',
    ],
  ])
})

test('an answer that is not a quota is a failed read', async () => {
  const failures: [() => unknown, string][] = [
    [() => refused('Counters not found'), 'orch-quota: Counters not found'],
    [() => run('oops'), 'orch-quota: unreadable output'],
    [() => run('null'), 'orch-quota: unreadable output'],
    // An `orch-status` answer also has `v: 1`.
    [() => answered(quotaOf({ five: 1, week: 2 })), 'orch-quota: unreadable output'],
    [() => run(printed({ five: 1, week: 2 }).value.stdout, 2), 'orch-quota: exit 2'],
    [
      () => {
        throw new Error('timed out')
      },
      'orch-quota: Error: timed out',
    ],
  ]

  for (const [out, failure] of failures) {
    expect(await sensed(out)).toEqual({ failure })
  }
})

const sensedAt = <T,>(value: T) => ({ value, at: START })

// A tab drawn from a hand-built state.
const drawn = (
  board: { heavy: unknown; quota?: unknown; at?: number },
  render: typeof renderCockpit = renderCockpit,
) => {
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

  return render({
    ui: ui as never,
    columns: 100,
    look: lookFor('desktop', 'dark'),
    actions: {} as never,
    board: {
      light: {
        project: ROOT,
        root: ROOT,
        at: board.at ?? START,
        worktrees: null,
        agents: sensedAt([]),
        usage: sensedAt({ rateLimits: [] }),
        state: sensedAt({ exists: true, pending: [], isAudioOn: false }),
        failures: [],
      },
      heavy: board.heavy as never,
      ...(board.quota === undefined ? {} : { quota: board.quota as never }),
      view: { tab: 'cockpit', detail: null, toggled: [] },
      checks: {},
      answer: {},
      activity: {},
    },
  })
}

const tile = (tree: unknown, key: string): string[] => {
  const find = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(find).find(found => found !== undefined)
    }
    if (typeof node !== 'object' || node === null) {
      return undefined
    }
    const one = node as Node

    return one.key === `tile:${key}` || one.props?.key === `tile:${key}`
      ? one
      : find(one.children ?? one.props?.children)
  }

  return texts(find(tree))
}

test('a state stored before the quota was held apart still shows it', async () => {
  const heavy = {
    project: ROOT,
    status: sensedAt(statusOf(quotaOf({ five: 12, week: 7 }))),
    failure: null,
  }

  for (const quota of [undefined, null]) {
    const tree = drawn({ heavy, quota })

    expect(tile(tree, 'five')).toContain('12 %')
    expect(tile(tree, 'week')).toContain('7 %')
  }
})

test('the Usage tab shows the quota read alone, not the one of orch-status', async () => {
  const heavy = {
    project: ROOT,
    status: sensedAt(statusOf(quotaOf({ five: 12, week: 7 }))),
    failure: null,
  }
  const reading = { value: quotaOf({ five: 61, week: 33 }), startedAt: START, at: START, isDirect: true }

  const five = tile(drawn({ heavy, quota: { project: ROOT, reading, failure: null } }, renderQuotaTab), 'five')

  expect(five).toContain('61 %')
  expect(five).not.toContain('12 %')
})

test('a kept counter whose window has reset is not shown', async () => {
  const reading = {
    value: quotaOf({ five: 61, week: 33, fiveResetsAt: START + MINUTE }),
    startedAt: START,
    at: START,
    isDirect: true,
  }
  const failure = { line: 'orch-quota: Counters not found', startedAt: START + HOUR }
  const tree = drawn({
    heavy: null,
    quota: { project: ROOT, reading, failure },
    at: START + HOUR,
  })

  expect(tile(tree, 'five')).toContain('Read failed, orch-quota: Counters not found')
  expect(tile(tree, 'five')).not.toContain('61 %')
  expect(tile(tree, 'week')).toContain('33 %')
})

test('a quota of another folder is not kept', async () => {
  const reading = { value: quotaOf({ five: 61, week: 33 }), startedAt: START, at: START, isDirect: true }
  const held = { project: ROOT, reading, failure: null }
  const moved = failQuota(held as never, '/work/other', 'orch-quota: exit 2', START + 1)

  expect(moved.reading).toBeNull()
  // An older run of the new folder is still the newest one there.
  const offered = offerQuota(held as never, '/work/other', { ...reading, startedAt: START - 1 } as never)
  expect(offered.reading?.startedAt).toBe(START - 1)
  expect(shownQuota({ heavy: null, quota: moved } as never).value).toBeUndefined()
})
