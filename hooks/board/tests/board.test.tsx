import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { AgentInfo, CommandRunInput, EngineInterface, RenderSurface, UiPane } from 'claude-code'

import { fillText } from '../index'
import { autoOpenOf } from '../sensors'
import { must, partial, wait } from './fakes'

type Kit =Parameters<TestBody>

const PANE = {
  plugin: 'microverse',
  component: 'Pane',
  requestId: 'microverse-board',
  props: {
    title: 'Board',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const
const ROOT = '/work/demo'
const START = 1_767_000_000_000

const WORKTREES = [
  `worktree ${ROOT}`,
  'HEAD 1111111aaaa',
  'branch refs/heads/main',
  '',
].join('\n')

const run = (stdout: string, exitCode = 0) => ({
  value: {
    exitCode,
    stdout,
    stderr: '',
    isStdoutTruncated: false,
    isStderrTruncated: false,
  },
})

// What the fake of `process.run` may answer.
type Answer = ReturnType<typeof run> | { deny: string }

const agentRun = (model: string, cost: number) => ({
  agentId: `${model}-${cost}`,
  type: 'demo:worker',
  model,
  description: 'task',
  started: START,
  ended: START,
  requests: 1,
  tokens: { input: 1, write5m: 0, write1h: 0, read: 0, output: 1 },
  cost,
  advisor: { calls: 0, cost: 0 },
  finished: true,
})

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

// A `orch-status --json` answer (schema v1) for the demo project.
const status = (more: number) =>
  JSON.stringify({
    v: 1,
    project: ROOT,
    base: { name: 'main', tip: '1111111' },
    lastReport: null,
    state: { exists: true, sections: [] },
    worktrees: [],
    free: [],
    report: null,
    agents: {
      since: START,
      runs: [agentRun('claude-opus-4', 3), agentRun('claude-sonnet-5', 1)],
      total: { cost: 4, advisor: { calls: 0, cost: 0 } },
    },
    quota: {
      v: 1,
      mode: 'metered',
      project: ROOT,
      counters: { five: null, week: null },
      event: null,
      nextEvent: null,
      limits: { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 },
      period: { name: 'whole window', start: START - 120 * 3_600_000, end: START + 48 * 3_600_000, target: 98 },
      periods: [{ name: 'whole window', start: START - 120 * 3_600_000, end: START + 48 * 3_600_000, target: 98 }],
      pace: { expected: 40, actual: 35, delta: -5, left: 63 },
      running: { total: 1, others: 0, conversations: 0, points: 2 },
      agentCost: { points: 2, runs: null, cell: null, source: 'default' },
      priority: null,
      maxAgents: 8,
      optionSources: OPTION_SOURCES,
      advice: { level: 'launch', text: 'Launch', more },
      warnings: [],
      history: [],
    },
    context: {
      session: 's1',
      model: 'm',
      tokens: 85_000,
      threshold: 150_000,
      percent: 57,
      verdict: 'Fine',
    },
  })

const done = (agentId?: string) => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
  ...(agentId === undefined ? {} : { agentId }),
})

type World = {
  // argv of every `orch-status` run, in order.
  heavy: string[][]
  // argv of every `orch-quota` run of the Board itself.
  quota: string[][]
  opens: number
  commands: number
  every: number
  gitRuns: number
  // How often the profile was looked for: once by each tick of the light timer.
  looks: number
  // Text of every `$.ui.log`.
  logs: string[]
}

// The world under the board: a project with a profile, a `git`, a roster and
// a rate-limit reading. `heavy` answers `orch-status`.
const world = (
  on: Kit[1],
  options: {
    // A `{ value }` object lets a test make the profile appear or vanish.
    profile?: boolean | { value: boolean }
    surfaces?: readonly RenderSurface[]
    heavy?: (argv: readonly string[]) => Answer | Promise<Answer>
    // Answers the Board's own `orch-quota` run.
    quota?: (argv: readonly string[]) => Answer | Promise<Answer>
    clock?: boolean
    // While `armed`, every `clock.now` waits for `gate`, in call order.
    holdNow?: { gate: Promise<void>; armed: { value: boolean } }
    // What `$.session.root()` answers, and what `git worktree list` prints.
    root?: string
    git?: () => ReturnType<typeof run>
    // The pane is listed as open, so the 30 s light timer reads.
    paneOpen?: boolean
    // Content of CLAUDE.local.md.
    state?: string
    // What `$.session.id()` answers (a function may throw), and the registry.
    sessionId?: () => string
    roster?: () => AgentInfo[]
  } = {},
) => {
  const seen: World = { heavy: [], quota: [], opens: 0, commands: 0, every: 0, gitRuns: 0, looks: 0, logs: [] }
  const {
    profile = true,
    surfaces = ['desktop'],
    heavy = () => run(status(2)),
    quota = () => run(JSON.stringify(JSON.parse(status(2)).quota)),
    root = ROOT,
    git = () => run(WORKTREES),
    paneOpen = false,
    state = '',
  } = options

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: root }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('fs.exists', (_, e) => {
    seen.looks += e.path.endsWith('profile.json') ? 1 : 0

    return {
      value:
        (typeof profile === 'boolean' ? profile : profile.value) || !e.path.endsWith('profile.json'),
    }
  })
  on('fs.read', () => ({ value: state }))
  on('fs.stat', () => ({ value: { mtimeMs: 1, size: state.length } }) as never)
  on('command.register', () => {
    seen.commands += 1

    return { value: { command: 'board' } }
  })
  on('ui.open', () => {
    seen.opens += 1

    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({
    value: paneOpen ? [partial<UiPane>({ id: 'microverse-board', title: 'Board' })] : [],
  }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', (_, e) => {
    seen.logs.push(e.text)

    return { value: undefined }
  })
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') {
      seen.gitRuns += 1

      return git()
    }
    // The quota recorder's write is covered by quota.test.tsx.
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }
    if (e.argv[1]?.endsWith('orch-quota') === true) {
      seen.quota.push([...e.argv])

      return quota(e.argv)
    }
    seen.heavy.push([...e.argv])

    return heavy(e.argv)
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, percent: 42 },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 78, resetsAt: '2026-01-01T22:40:00Z' },
        { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-01-04T09:00:00Z' },
      ],
    },
  }))
  on('session.id', () => ({ value: (options.sessionId ?? (() => 'sess-1'))() }))
  on('agent.list', () => ({
    value: (
      options.roster ??
      (() => [
        partial<AgentInfo>({ id: 'a1', type: 'demo:worker', description: 'task', status: 'running' }),
        partial<AgentInfo>({ id: 'a2', type: 'demo:worker', description: 'old', status: 'completed' }),
      ])
    )(),
  }))
  if (options.clock === false) {
    on('clock.now', () => {
      const hold = options.holdNow
      if (hold?.armed.value === true) {
        return hold.gate.then(() => ({ value: START }))
      }

      return { value: START }
    })
    on('clock.every', () => {
      seen.every += 1

      return { value: undefined }
    })

    return { seen, clock: undefined }
  }

  return { seen, clock: mock.clock(on, { now: START }) }
}

test('the Cockpit and the Quota tab share the pace, the context and the agents, the Missions tab the series cost', async ($, on) => {
  world(on)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await wait(20)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Text', text: /^demo · / })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^78 %$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^5 h$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Other agents$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /57 %/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /65k left before auto-compaction/ })).toBeDefined()

    await ui.press({ key: 'tab:usage' })
    expect(await ui.find({ type: 'Text', text: /Room for 2 more agents/ })).toBeDefined()
    // The host's reading is newer than the pace's: both tabs show it.
    expect(await ui.find({ type: 'Text', text: /41 % used, (40 % expected|expected 40 %)/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /\$4\.00 · 2 runs/ })).toBeUndefined()
    await ui.press({ key: 'tab:missions' })
    expect(await ui.find({ type: 'Text', text: /\$4\.00 · 2 runs/ })).toBeDefined()
    await ui.press({ key: 'tab:cockpit' })
    await ui.unmount()
  }
})

// The argv orch-status got on the first heavy read of a session.
const heavyArgv = async (
  $: Kit[0],
  on: Kit[1],
  options: Parameters<typeof world>[1],
) => {
  const { seen } = world(on, options)

  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await wait(20)

  return must(seen.heavy[0])
}

test('E33l-B-T8 readHeavy passes the session id and the running count, meeseeks and finished left out', async ($, on) => {
  const argv = await heavyArgv($, on, {
    sessionId: () => 'sess-9',
    roster: () => [
      partial<AgentInfo>({ id: 'a1', type: 'demo:worker', description: 'task', status: 'running' }),
      partial<AgentInfo>({ id: 'a2', type: 'demo:worker', description: 'old', status: 'completed' }),
      partial<AgentInfo>({ id: 'a3', type: 'microverse:meeseeks', description: 'look', status: 'running' }),
    ],
  })

  expect(argv.slice(-4)).toEqual(['--live-session', 'sess-9', '--live-count', '1'])
})

test('E33l-B-T9 a registry that throws leaves the options out and the read is made', async ($, on) => {
  const argv = await heavyArgv($, on, {
    roster: () => {
      throw new Error('registry down')
    },
  })

  expect(argv).toBeDefined()
  expect(argv.join(' ')).not.toContain('--live')
})

for (const id of ['../x', 'a b', '']) {
  test(`E33l-B-T10 the session id "${id}" is not a folder name: no live options`, async ($, on) => {
    const argv = await heavyArgv($, on, { sessionId: () => id })

    expect(argv).toBeDefined()
    expect(argv.join(' ')).not.toContain('--live')
  })
}

for (const surface of SURFACES) {
  // On Desktop the pane opens at start and reads orch-status once; a terminal
  // session reads it at the first main turn.
  const base = surface === 'desktop' ? 1 : 0

  test(`with no profile only /board is registered (${surface})`, async ($, on) => {
    const { seen } = world(on, { profile: false, clock: false, surfaces: [surface] })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await $.turn.complete(done())
    await wait(20)

    expect(seen.commands).toBe(1)
    expect(seen.gitRuns).toBe(0)
    expect(seen.heavy).toHaveLength(0)
    expect(seen.quota).toHaveLength(0)
    expect(seen.every).toBe(0)
    expect(seen.opens).toBe(0)
  })

  test(`/board with no profile says what to do and opens nothing (${surface})`, async ($, on) => {
    const { seen } = world(on, { profile: false, clock: false, surfaces: [surface] })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    const answer = await $.command.run(partial<CommandRunInput>({ command: 'board' }))
    await wait(20)

    expect(JSON.stringify(answer)).toContain('No orchestration profile')
    expect(JSON.stringify(answer)).toContain('/microverse:init')
    expect(seen.opens).toBe(0)
    expect(seen.commands).toBe(1)
  })

  test(`a profile that appears later starts the timer, not a second command (${surface})`, async ($, on) => {
    const profile = { value: false }
    const { seen } = world(on, { profile, clock: false, surfaces: [surface] })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await $.turn.complete(done())
    await wait(20)
    expect(seen.every).toBe(0)
    expect(seen.commands).toBe(1)

    profile.value = true
    await $.turn.complete(done())
    await wait(20)
    expect(seen.commands).toBe(1)
    expect(seen.every).toBeGreaterThanOrEqual(1)

    await $.turn.complete(done())
    await wait(20)
    expect(seen.commands).toBe(1)
  })

  test(`the command is registered once whatever the clock does (${surface})`, async ($, on) => {
    const { seen, clock } = world(on, { surfaces: [surface] })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await clock?.settle()
    await clock?.advance(30_000)
    await clock?.advance(30_000)
    await clock?.settle()

    expect(seen.commands).toBe(1)
  })

  test(`board_autoopen always opens the pane and reads the light sensors (${surface})`, { options: { board_autoopen: 'always' } }, async ($, on) => {
    const { seen } = world(on, { surfaces: [surface], clock: false })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await wait(20)

    expect(seen.opens).toBe(1)
    expect(seen.gitRuns).toBe(1)
  })

  test(`board_autoopen off opens nothing but /board stays (${surface})`, { options: { board_autoopen: 'off' } }, async ($, on) => {
    const { seen } = world(on, { surfaces: [surface], clock: false })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await wait(20)

    expect(seen.opens).toBe(0)
    expect(seen.gitRuns).toBe(0)
    expect(seen.commands).toBe(1)
  })

  test(`board_autoopen always opens nothing with no profile (${surface})`, { options: { board_autoopen: 'always' } }, async ($, on) => {
    const { seen } = world(on, { profile: false, surfaces: [surface], clock: false })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await wait(20)

    expect(seen.opens).toBe(0)
  })

  test(`/board opens the pane even with board_autoopen off (${surface})`, { options: { board_autoopen: 'off' } }, async ($, on) => {
    const { seen } = world(on, { surfaces: [surface], clock: false })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    const answer = await $.command.run(partial<CommandRunInput>({ command: 'board' }))
    await wait(20)

    expect(JSON.stringify(answer)).toContain('Board opened.')
    expect(seen.opens).toBe(1)
  })

  test(`board_autoopen default and desktop open only on Desktop (${surface})`, async ($, on) => {
    const { seen } = world(on, { surfaces: [surface], clock: false })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await wait(20)

    expect(seen.opens).toBe(surface === 'desktop' ? 1 : 0)
  })

  test(
    `board_autoopen desktop opens only on Desktop (${surface})`,
    { options: { board_autoopen: 'desktop' } },
    async ($, on) => {
      const { seen } = world(on, { surfaces: [surface], clock: false })

      await $.session.start({ cwd: ROOT, surface, isInteractive: true })
      await wait(20)

      expect(seen.opens).toBe(surface === 'desktop' ? 1 : 0)
    },
  )

  test(`a subagent turn does not launch orch-status (${surface})`, async ($, on) => {
    const { seen, clock } = world(on, { surfaces: [surface] })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await clock?.settle()
    await clock?.advance(130_000)
    await $.turn.complete(done('a1'))
    await clock?.settle()

    expect(seen.heavy).toHaveLength(base)

    await $.turn.complete(done())
    await clock?.settle()

    expect(seen.heavy).toHaveLength(base + 1)
  })

  test(`orch-status runs at most once per 120 s and never twice at once (${surface})`, async ($, on) => {
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    let first = true
    const { seen, clock } = world(on, {
      surfaces: [surface],
      heavy: () => {
        if (!first) {
          return run(status(1))
        }
        first = false

        return gate.then(() => run(status(1)))
      },
    })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await $.turn.complete(done())
    await clock?.settle()
    // The first run is still waiting on its gate.
    expect(seen.heavy).toHaveLength(1)

    await clock?.advance(130_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(seen.heavy).toHaveLength(1)

    release()
    await clock?.settle()
    await $.turn.complete(done())
    await clock?.settle()
    // The first run started 130 s ago: this one is due.
    expect(seen.heavy).toHaveLength(2)

    await clock?.advance(30_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(seen.heavy).toHaveLength(2)
  })

  test(`a failing orch-status keeps the previous data and adds one line (${surface})`, async ($, on) => {
    // Each unreadable answer follows a denial, so a line that is not replaced
    // shows.
    const answers = [
      () => run(status(2)),
      () => ({ deny: 'node not found' }),
      () => run('oops'),
      () => ({ deny: 'node not found' }),
      () => run('{"v":2}'),
    ]
    const { clock } = world(on, { surfaces: [surface], heavy: () => must(answers.shift())() })

    await $.session.start({ cwd: ROOT, surface, isInteractive: true })
    await $.turn.complete(done())
    await clock?.settle()

    const seen = async () => {
      const ui = await $.ui.mount({ ...PANE, surface })
      const lines = {
        denied: /! orch-status: .*node not found/,
        unreadable: /! orch-status: unreadable output/,
      }
      const found = {
        denied: (await ui.find({ type: 'Text', text: lines.denied })) !== undefined,
        unreadable: (await ui.find({ type: 'Text', text: lines.unreadable })) !== undefined,
        data: (await ui.find({ type: 'Text', text: /65k left before auto-compaction/ })) !== undefined,
      }
      await ui.unmount()

      return found
    }

    expect(await seen()).toEqual({ data: true, denied: false, unreadable: false })

    await clock?.advance(130_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(await seen()).toEqual({ data: true, denied: true, unreadable: false })

    // Not JSON at all.
    await clock?.advance(130_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(await seen()).toEqual({ data: true, denied: false, unreadable: true })

    await clock?.advance(130_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(await seen()).toEqual({ data: true, denied: true, unreadable: false })

    // Valid JSON of another version.
    await clock?.advance(130_000)
    await $.turn.complete(done())
    await clock?.settle()
    expect(await seen()).toEqual({ data: true, denied: false, unreadable: true })
  })
}

// A session polling with its pane open, whose profile then goes away and is
// noticed by `/board`. `perTick` is what one period of one timer looks up.
const losingTheProfile = async ($: Kit[0], on: Kit[1]) => {
  const profile = { value: true }
  const { seen, clock } = world(on, { profile, paneOpen: true })
  const ticking = must(clock)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await wait(20)
  const looksOfPeriod = async () => {
    const before = seen.looks
    await ticking.advance(30_000)
    await wait(20)

    return seen.looks - before
  }
  const perTick = await looksOfPeriod()
  expect(perTick).toBeGreaterThan(0)

  profile.value = false
  await $.command.run(partial<CommandRunInput>({ command: 'board' }))
  await wait(20)

  return { seen, profile, perTick, looksOfPeriod }
}

const broken = (logs: string[]) => logs.filter(line => line.includes('is not a function'))

test('T1 a profile that goes away stops the timer for good', async ($, on) => {
  const { seen, looksOfPeriod } = await losingTheProfile($, on)

  expect(await looksOfPeriod()).toBe(0)
  expect(await looksOfPeriod()).toBe(0)
  expect(broken(seen.logs)).toEqual([])
})

test('T1b the profile back, the end of a turn starts the polling again, on one timer', async ($, on) => {
  const { seen, profile, perTick, looksOfPeriod } = await losingTheProfile($, on)
  expect(await looksOfPeriod()).toBe(0)

  profile.value = true
  await $.turn.complete(done())
  await wait(20)
  await $.turn.complete(done())
  await wait(20)

  expect(await looksOfPeriod()).toBe(perTick)
  expect(await looksOfPeriod()).toBe(perTick)
  expect(broken(seen.logs)).toEqual([])
})

test('a Refresh pressed while a turn waits for the clock starts no second orch-status', async ($, on) => {
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const armed = { value: false }
  const { seen } = world(on, {
    surfaces: ['terminal'],
    clock: false,
    holdNow: { gate, armed },
  })

  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // The clock stays closed: the turn waits on it first, then the forced Refresh
  // arrives, and both resume in that order.
  armed.value = true
  await $.turn.complete(done())
  await wait(20)
  // The press returns once its action does, which waits for the clock too.
  const pressed = ui.press({ key: 'refresh' })
  await wait(20)
  release()
  await pressed
  await wait(20)
  await ui.unmount()

  expect(seen.heavy).toHaveLength(1)
})

test('the light sensors read at start only where the pane opens', async ($, on) => {
  const terminal = world(on, { surfaces: ['terminal'], clock: false })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await wait(20)

  expect(terminal.seen.gitRuns).toBe(0)
})

test('the light sensors read at start on Desktop', async ($, on) => {
  const desktop = world(on, { surfaces: ['desktop'], clock: false })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await wait(20)

  expect(desktop.seen.gitRuns).toBe(1)
})

test('the width is logged when it changes, not at every redraw', async ($, on) => {
  const { seen } = world(on)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })

  const logged = () => seen.logs.filter(text => text.startsWith('board: bodyColumns'))
  for (const columns of [60, 60, 60]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: columns } })
    await ui.unmount()
  }
  expect(logged()).toEqual(['board: bodyColumns 60'])

  const wide = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 140 } })
  await wide.unmount()
  expect(logged()).toEqual(['board: bodyColumns 60', 'board: bodyColumns 140'])
})

test('the pane opens by itself only on Desktop', async ($, on) => {
  const terminal = world(on, { surfaces: ['terminal'], clock: false })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await wait(20)

  expect(terminal.seen.opens).toBe(0)
  expect(terminal.seen.commands).toBe(1)
})

test('the pane opens by itself with desktop in the surfaces', async ($, on) => {
  const desktop = world(on, { surfaces: ['terminal', 'desktop'], clock: false })
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await wait(20)

  expect(desktop.seen.opens).toBe(1)
})

// The host already drops a value outside the selector's list; the reader
// still copes with whatever reaches it.
test('board_autoopen is read in lower case, trimmed, and defaults to desktop', () => {
  expect(autoOpenOf({ board_autoopen: 'Always ' })).toBe('always')
  expect(autoOpenOf({ board_autoopen: ' OFF' })).toBe('off')
  for (const value of ['', 'maybe', '${user_config.board_autoopen}', 3, ['always']]) {
    expect(autoOpenOf({ board_autoopen: value })).toBe('desktop')
  }
  expect(autoOpenOf({})).toBe('desktop')
})

for (const value of ['', 'maybe', '${user_config.board_autoopen}', 3] as const) {
  for (const surface of SURFACES) {
    test(
      `board_autoopen ${JSON.stringify(value)} reads desktop (${surface})`,
      { options: { board_autoopen: value } },
      async ($, on) => {
        const { seen } = world(on, { surfaces: [surface], clock: false })

        await $.session.start({ cwd: ROOT, surface, isInteractive: true })
        await wait(20)

        expect(seen.opens).toBe(surface === 'desktop' ? 1 : 0)
      },
    )
  }
}

for (const surface of SURFACES) {
  test(
    `options become flags only when set (${surface})`,
    {
      options: {
        week_target: 95,
        end_reserve: '',
        end_reserve_days: 3,
        weekday_reserve: 20,
        five_hour_limit: 85,
        quota_file: '',
        quota_mode: 'off',
      },
    },
    async ($, on) => {
      const { seen, clock } = world(on, { surfaces: [surface] })

      await $.session.start({ cwd: ROOT, surface, isInteractive: true })
      await $.turn.complete(done())
      await clock?.settle()

      // The live-session options come last (E33l-B-T8 covers them).
      expect(seen.heavy[0]?.slice(2, -4)).toEqual([
        '--json',
        '--target',
        '95',
        '--reserve-days',
        '3',
        '--weekday-reserve',
        '20',
        '--five-hour',
        '85',
        '--mode',
        'off',
      ])
    },
  )

  test(
    `a reserve of 0 is passed as --reserve 0 (${surface})`,
    {
      options: {
        week_target: '',
        end_reserve: 0,
        end_reserve_days: '',
        weekday_reserve: '',
        five_hour_limit: '',
        quota_file: '',
        quota_mode: '',
      },
    },
    async ($, on) => {
      const { seen, clock } = world(on, { surfaces: [surface] })

      await $.session.start({ cwd: ROOT, surface, isInteractive: true })
      await $.turn.complete(done())
      await clock?.settle()

      expect(seen.heavy[0]?.slice(2, -4)).toEqual(['--json', '--reserve', '0'])
    },
  )

  test(
    `an empty option is not passed (${surface})`,
    {
      options: {
        week_target: '',
        end_reserve: '',
        end_reserve_days: '',
        weekday_reserve: '',
        five_hour_limit: '',
        quota_file: '',
        quota_mode: '',
      },
    },
    async ($, on) => {
      const { seen, clock } = world(on, { surfaces: [surface] })

      await $.session.start({ cwd: ROOT, surface, isInteractive: true })
      await $.turn.complete(done())
      await clock?.settle()

      expect(seen.heavy[0]?.slice(2, -4)).toEqual(['--json'])
    },
  )
}

test('a session root spelled with backslashes keeps the light reading between runs', async ($, on) => {
  // Git prints forward slashes, the session root may not.
  const { clock } = world(on, {
    root: 'D:\\work\\demo',
    git: () => run(['worktree D:/work/demo', 'HEAD 1111111aaaa', 'branch refs/heads/main', ''].join('\n')),
    paneOpen: true,
  })

  await $.session.start({ cwd: 'D:\\work\\demo', surface: 'desktop', isInteractive: true })
  await clock?.settle()
  await clock?.advance(300_000)
  await clock?.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // The agent was first seen at the start: five minutes, not zero.
  expect(await ui.find({ type: 'Text', text: /worker.* · 5 min/ })).toBeDefined()
  await ui.unmount()
})

const QUESTIONS = (...bullets: string[]) =>
  ['# State', '', '## Questions', '', '- Q41 which one?', ...bullets, '', '## Next', ''].join('\n')

const ANSWERS: [string, boolean][] = [
  ['', true],
  ['- Répondu le 2026-11-02 : Q41 a', false],
  ['- Répondue : Q41 a', false],
  ['- Répondues : Q41 a', false],
  ['- Répondus : Q41 a', false],
  ['- Answered: Q41 a', false],
  ['- Répondre à Q41 plus tard', true],
]

for (const [bullet, isPending] of ANSWERS) {
  test(`question Q41 with the bullet "${bullet}" is ${isPending ? 'waiting' : 'settled'}`, async ($, on) => {
    world(on, { state: QUESTIONS(...(bullet === '' ? [] : [bullet])) })
    await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })

    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const found = (await ui.find({ type: 'Text', text: /^1 question for you$/ })) !== undefined
    await ui.unmount()

    expect(found).toBe(isPending)
  })
}

test('the body is one column below 110 and two above', async ($, on) => {
  world(on)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const wide = await $.ui.mount({
      ...PANE,
      surface,
      props: { ...PANE.props, bodyColumns: 140 },
    })
    expect(await wide.find({ key: 'layout:wide' })).toBeDefined()
    expect(await wide.find({ key: 'layout:narrow' })).toBeUndefined()
    await wide.unmount()

    const narrow = await $.ui.mount({
      ...PANE,
      surface,
      props: { ...PANE.props, bodyColumns: 60 },
    })
    expect(await narrow.find({ key: 'layout:narrow' })).toBeDefined()
    expect(await narrow.find({ key: 'layout:wide' })).toBeUndefined()
    await narrow.unmount()
  }
})

test('T2 a button message the app did not answer says to check the box', async () => {
  // A fake engine: the kit strips the cause a mocked `prompt.fill` hook writes.
  const toasts: unknown[] = []
  const $ = partial<EngineInterface>({
    prompt: partial<EngineInterface['prompt']>({
      read: async () => ({ text: '', cursor: 0 }),
      fill: async () => ({ isFilled: false, refusal: 'unanswered', text: '', cursor: 0 }),
    }),
    ui: partial<EngineInterface['ui']>({
      toast: message => {
        toasts.push(message)
      },
    }),
  })

  await fillText($, 'a synthetic message')

  expect(toasts).toEqual(['The app did not answer: check your input box before sending again.'])
})
