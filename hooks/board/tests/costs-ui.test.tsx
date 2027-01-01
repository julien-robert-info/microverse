import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { type Mounted, must, wait } from './fakes'

type Kit = Parameters<TestBody>
type Surface = 'terminal' | 'desktop'

const pane = (surface: Surface, bodyColumns: number) =>
  ({
    plugin: 'microverse',
    component: 'Pane',
    requestId: 'microverse-board',
    surface,
    props: {
      title: 'Board',
      isFocused: false,
      bodyColumns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  }) as const

const ROOT = '/work/demo'
const OTHER = '/work/other'
const START = 1_767_000_000_000
const SINCE = START - 30 * 24 * 60 * 60_000

const hash = (short: string) => short.padEnd(40, '0')

const agentRun = (agentId: string, description: string, cost: number | null, minutes = 10) => ({
  agentId,
  type: 'microverse:morty',
  model: 'sonnet',
  description,
  started: START - 3_600_000,
  ended: START - 3_600_000 + minutes * 60_000,
  cost,
})

type Listed = { runs: ReturnType<typeof agentRun>[]; total: number }

const listed = (runs: Listed['runs'], extra = 0): Listed => ({
  runs,
  total: runs.reduce((sum, run) => sum + (run.cost ?? 0), extra),
})

const RUNS = [
  agentRun('a1', 'E1 build', 1.5),
  agentRun('a2', 'E2 proved review', 2, 5),
  agentRun('a3', 'tidy the tests', 0.25),
]

const output = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

type Scene = {
  // What orch-usage answers; a string is the error it prints.
  costs: Listed | string
  // The runs the status script lists.
  live?: ReturnType<typeof agentRun>[]
  isStatusBroken?: boolean
  isCut?: boolean
  // What `agent.list` answers.
  roster?: { id: string; type: string; description: string; status: string }[]
}

const world = (on: Kit[1], scene: Scene) => {
  const files: Record<string, string> = {
    [`${ROOT}/CLAUDE.local.md`]: [
      '| Id | Branche | État |',
      '|---|---|---|',
      '| E1 | `feat/one` | en cours |',
      '| E6 | `feat/six` | mergé (`6666666`) |',
      '| E8-E9 | | en cours |',
    ].join('\n'),
    [`${ROOT}/notes/E2.md`]: '# E2 proved\n\nMerged: 2222222, 2026-01-02\n',
  }
  const seen = {
    files,
    costs: scene.costs,
    root: ROOT,
    // The orch-usage calls, as argument lists.
    calls: [] as string[][],
    // The time each of them is given.
    timeouts: [] as (number | undefined)[],
    logs: [] as string[],
    gate: Promise.resolve() as Promise<unknown>,
    hold() {
      let release = () => {}
      seen.gate = new Promise<void>(resolve => (release = resolve))

      return () => release()
    },
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: seen.root }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({
    value:
      e.path.endsWith('profile.json') ||
      norm(e.path) in files ||
      Object.keys(files).some(path => path.startsWith(`${norm(e.path)}/`)),
  }))
  const under = (path: string) =>
    Object.entries(files).filter(([name]) => name.startsWith(`${norm(path)}/`))
  on('fs.stat', (_, e) => {
    const text = files[norm(e.path)]
    if (text === undefined && under(e.path).length === 0) {
      throw new Error('ENOENT')
    }

    return {
      value: {
        kind: text === undefined ? 'dir' : 'file',
        size: text?.length ?? 0,
        mtimeMs: 7,
        isLink: false,
      },
    }
  })
  on('fs.list', (_, e) => {
    if (under(e.path).length === 0) {
      throw new Error('ENOENT')
    }

    return {
      value: under(e.path).map(([path, text]) => ({
        name: path.slice(norm(e.path).length + 1),
        kind: 'file' as const,
        size: text.length,
        mtimeMs: 7,
        isLink: false,
      })),
    }
  })
  on('fs.read', (_, e) => ({ value: files[norm(e.path)] ?? '' }))
  on('store.get', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'microverse-board' }] as never }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', (_, e) => {
    seen.logs.push(e.text)

    return { value: undefined }
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({ value: (scene.roster ?? []) as never }))
  on('process.run', async (_, e) => {
    if (e.argv[1]?.endsWith('orch-usage') === true && e.argv.includes('--agents')) {
      seen.calls.push([...e.argv])
      seen.timeouts.push((e as { init?: { timeoutMs?: number } }).init?.timeoutMs)
      await seen.gate
      if (scene.isCut === true) {
        return { value: { ...output('{"v":1,"runs":[').value, isStdoutTruncated: true } }
      }

      return typeof seen.costs === 'string'
        ? output(JSON.stringify({ error: seen.costs }), 1)
        : output(
            JSON.stringify({
              v: 1,
              since: SINCE,
              runs: seen.costs.runs,
              total: { cost: seen.costs.total, advisor: { calls: 0, cost: 0 } },
            }),
          )
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'worktree') {
      return output(`worktree ${seen.root}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'log') {
      return output(
        e.argv.includes('--merges')
          ? [`${hash('6666666')}\t${SINCE / 1000}\tmerge: six`, `${hash('2222222')}\t${SINCE / 1000}\tmerge: two`].join('\n')
          : '',
      )
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'merge-base') {
      return output('', e.argv[3] === '6666666' ? 0 : 1)
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'show') {
      return output(`${SINCE / 1000}\n`)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return output('')
    }

    if (scene.isStatusBroken === true) {
      return output('', 1)
    }

    return output(
      JSON.stringify({
        v: 1,
        project: seen.root,
        base: { name: 'main', tip: '1111111' },
        lastReport: null,
        state: { exists: true, sections: [] },
        worktrees: [],
        free: [],
        report: null,
        agents: { since: SINCE, runs: scene.live ?? [], total: { cost: 0, advisor: { calls: 0, cost: 0 } } },
        quota: { error: 'none' },
        context: { error: 'none' },
      }),
    )
  })
  const clock = mock.clock(on, { now: START })

  return Object.assign(seen, { clock })
}

const settle = () => wait(30)

const open = async ($: Kit[0], on: Kit[1], scene: Scene, surface: Surface = 'desktop', columns = 160) => {
  const seen = world(on, scene)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()
  const ui = await $.ui.mount(pane(surface, columns))
  await ui.press({ key: 'tab:missions' })
  await settle()
  const press = async (key: string) => {
    await ui.press({ key })
    await seen.clock.settle()
    await settle()
  }

  return { seen, ui, press }
}

const textsOf = async (ui: Mounted) => (await ui.findAll({ type: 'Text' })).map(one => one.text)
const shows = async (ui: Mounted, text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
const has = async (ui: Mounted, key: string) => (await ui.find({ key })) !== undefined
const labelOf = async (ui: Mounted, key: string) => String((await ui.find({ key }))?.props?.label ?? '')

for (const surface of ['terminal', 'desktop'] as const) {
  for (const columns of [48, 160]) {
    test(`C1 loading shows the cost of each row and the total, with its rest (${surface} ${columns})`, async ($, on) => {
      const { seen, ui, press } = await open($, on, { costs: listed(RUNS, 0.75) }, surface, columns)

      // Not loaded: today's rows, the button, and nothing read.
      expect(await has(ui, 'costs:load')).toBe(true)
      expect(await shows(ui, /Cost not recorded|Total \$/)).toBe(false)
      await seen.clock.advance(120_000)
      await settle()
      expect(seen.calls).toEqual([])

      await press('costs:load')
      expect(seen.calls).toHaveLength(1)
      const argv = must(seen.calls[0])
      expect(argv[argv.indexOf('--since') + 1]).toBe(new Date(SINCE + 120_000).toISOString())
      expect(argv[argv.indexOf('--limit') + 1]).toBe('5000')

      expect(await has(ui, 'costs:load')).toBe(false)
      expect(await labelOf(ui, 'open:E1')).toContain(' · $1.50')
      expect(await labelOf(ui, 'open:E2')).toContain(' · $2.00')
      expect(await labelOf(ui, 'open:E6')).toContain(' · Cost not recorded')
      // A grouped row is no mission: it says nothing of costs.
      expect(await labelOf(ui, 'open:E8-E9')).not.toMatch(/Cost|\$/)
      expect(await labelOf(ui, 'costs:loose')).toBe(
        'Total $4.50 · attributed $3.50 · Not attributed $1.00, 1 run and older runs',
      )
      expect(await shows(ui, /^Agent runs since Nov 29, not the conversation\.$/)).toBe(true)
      expect(await shows(ui, /not attributed to a mission/)).toBe(false)

      await press('costs:loose')
      expect(await textsOf(ui)).toContain('tidy the tests · sonnet · $0.25')
      expect(await textsOf(ui)).toContain('older runs · $0.75')
      await ui.unmount()
    })
  }
}

test('C1 costs can be loaded while git is unread', async ($, on) => {
  const { ui, press } = await open($, on, { costs: listed(RUNS), isStatusBroken: true })
  await press('costs:load')

  expect(await labelOf(ui, 'costs:loose')).toContain('Total $3.75')
  await ui.unmount()
})

test('C2 while a reading runs no other one starts', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
  const release = seen.hold()

  await ui.press({ key: 'costs:load' })
  await settle()
  expect(await shows(ui, /^Reading costs…$/)).toBe(true)
  expect(await has(ui, 'costs:load')).toBe(false)
  expect(await shows(ui, /Cost not recorded/)).toBe(false)

  await ui.press({ key: 'open:E6' })
  await settle()
  expect(await shows(ui, /^Reading costs…$/)).toBe(true)
  expect(seen.calls).toHaveLength(1)

  release()
  await seen.clock.settle()
  await settle()
  expect(await shows(ui, /^Reading costs…$/)).toBe(false)
  expect(await shows(ui, /Cost not recorded/)).toBe(true)
  expect(seen.calls).toHaveLength(1)
  await press('tab:cockpit')
  await ui.unmount()
})

test('C3 Refresh reads the costs again only once they were loaded', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
  await press('tab:cockpit')
  await press('refresh')
  expect(seen.calls).toEqual([])

  await press('tab:missions')
  await press('costs:load')
  await press('tab:cockpit')
  seen.costs = listed([agentRun('a1', 'E1 build', 3)])
  await press('refresh')
  expect(seen.calls).toHaveLength(2)
  await press('tab:missions')
  expect(await labelOf(ui, 'open:E1')).toContain(' · $3.00')

  // Neither a timer nor a redraw reads them.
  await seen.clock.advance(300_000)
  await settle()
  await press('tab:cockpit')
  await press('tab:missions')
  expect(seen.calls).toHaveLength(2)
  await ui.unmount()
})

for (const [id, detail] of [
  ['E2', /· \$2\.00 · 5 min of agent time · 1 run since Nov 29$/],
  ['E6', /· Cost not recorded$/],
] as const) {
  test(`C4 opening the finished mission ${id} reads the costs when none were`, async ($, on) => {
    const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
    await press(`open:${id}`)

    expect(seen.calls).toHaveLength(1)
    expect(await shows(ui, detail)).toBe(true)
    await ui.unmount()
  })
}

test('C4 opening an unfinished mission reads nothing', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
  await press('open:E1')

  expect(seen.calls).toEqual([])
  expect(await shows(ui, /Cost not recorded|Reading costs/)).toBe(false)
  await ui.unmount()
})

test('C5 a first reading that fails says why, records no cost and can be retried', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: 'no transcript folder' })
  await press('costs:load')

  expect(await shows(ui, /^Costs not read: no transcript folder$/)).toBe(true)
  expect(await shows(ui, /Cost not recorded|Total \$|Reading costs/)).toBe(false)
  expect(await has(ui, 'costs:load')).toBe(false)

  seen.costs = listed(RUNS)
  await press('costs:retry')
  expect(await shows(ui, /Costs not read/)).toBe(false)
  expect(await labelOf(ui, 'open:E1')).toContain(' · $1.50')
  await ui.unmount()
})

test('C5 a failed reading after a good one keeps the figures beside the reason', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
  await press('costs:load')
  seen.costs = 'boom'
  await press('tab:cockpit')
  await press('refresh')
  await press('tab:missions')

  expect(await shows(ui, /^Costs not read: boom$/)).toBe(true)
  expect(await has(ui, 'costs:retry')).toBe(true)
  expect(await labelOf(ui, 'open:E1')).toContain(' · $1.50')
  expect(await labelOf(ui, 'costs:loose')).toContain('Total $3.75')
  await ui.unmount()
})

test('C6 a reading that ends after the root changed is stored for neither', async ($, on) => {
  const { seen, ui } = await open($, on, { costs: listed(RUNS) })
  const release = seen.hold()
  await ui.press({ key: 'costs:load' })
  await settle()

  seen.root = OTHER
  release()
  await seen.clock.settle()
  await settle()
  seen.root = ROOT
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  await settle()

  expect(await has(ui, 'costs:load')).toBe(true)
  expect(await shows(ui, /Total \$|Cost not recorded/)).toBe(false)
  await ui.unmount()
})

test('C7 history that arrives after the costs takes its runs', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed([agentRun('a4', 'E3 build', 4)]) })
  await press('costs:load')
  expect(await labelOf(ui, 'costs:loose')).toContain('attributed $0.00 · Not attributed $4.00, 1 run')

  seen.files[`${ROOT}/notes/E3.md`] = '# E3 late\n\nMerged: 2222222, 2026-01-02\n'
  await seen.clock.advance(60_000)
  await settle()
  expect(await labelOf(ui, 'open:E3')).toContain(' · $4.00')
  expect(await shows(ui, /^Total \$4\.00 · attributed \$4\.00 · Not attributed \$0\.00, 0 runs$/)).toBe(true)
  expect(seen.calls).toHaveLength(1)
  await ui.unmount()
})

test('C8 a run without a price is said, never drawn as free', async ($, on) => {
  const unpriced = agentRun('a1', 'E1 build', null)
  const { ui, press } = await open($, on, { costs: listed([unpriced]), live: [unpriced] })
  await press('open:E1')
  await press('mission:tab:runs:E1')
  expect(await textsOf(ui)).toContain('no price')

  await press('tab:missions')
  await press('costs:load')
  expect(await labelOf(ui, 'open:E1')).toContain(' · 1 run without a price')
  expect(await labelOf(ui, 'open:E1')).not.toContain('$')
  expect(await shows(ui, /^Total 1 run without a price · Not attributed \$0\.00, 0 runs$/)).toBe(true)
  await ui.unmount()
})

type Node = { props?: Record<string, unknown>; children?: unknown }

const kids = (node: Node): Node[] =>
  [node.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)

const wordsIn = (node: Node): string =>
  [node.children]
    .flat(Infinity)
    .map(one => (typeof one === 'string' ? one : typeof one === 'object' && one !== null ? wordsIn(one as Node) : ''))
    .join('')

const kid = (node: Node, index: number) => must(kids(node)[index])
const rowOf = async (ui: Mounted, key: string) => kid((await ui.find({ key })) as Node, 0)

test('under 72 columns the facts of a mission under way sit under its heading', async ($, on) => {
  const { ui, press } = await open($, on, { costs: listed(RUNS) }, 'desktop', 48)
  await press('costs:load')

  const row = await rowOf(ui, 'open:E1')
  expect(kids(row)).toHaveLength(2)
  const [column, pill] = [kid(row, 0), kid(row, 1)]
  const facts = kids(column).at(-1) as Node
  expect(wordsIn(facts)).toContain('$1.50')
  expect(facts.props?.wrap).toBe('truncate')
  expect(wordsIn(kid(column, 1))).toBe('feat/one')
  expect(wordsIn(pill)).not.toContain('$')
  await ui.unmount()
})

test('from 72 columns the facts stay at the right and leave the title its place', async ($, on) => {
  const { ui, press } = await open($, on, { costs: listed(RUNS) }, 'desktop', 120)
  await press('costs:load')

  const row = await rowOf(ui, 'open:E1')
  expect(kids(row)).toHaveLength(3)
  const [column, facts, pill] = [kid(row, 0), kid(row, 1), kid(row, 2)]
  expect(wordsIn(column)).not.toContain('$')
  expect(column.props?.minWidth).toBe(wordsIn(kid(column, 0)).length)
  expect(wordsIn(facts)).toContain('$1.50')
  expect(facts.props).toMatchObject({ flexShrink: 1, minWidth: 0 })
  expect(kid(facts, 0).props?.wrap).toBe('truncate')
  expect(pill.props?.flexShrink).toBe(0)
  await ui.unmount()
})

test('the total line says once how many runs have no price', async ($, on) => {
  const runs = [
    agentRun('a1', 'E1 build', null),
    agentRun('a2', 'E2 proved review', 2),
    agentRun('a3', 'tidy the tests', null),
    agentRun('a4', 'sweep the floor', 0.5),
  ]
  const { ui, press } = await open($, on, { costs: listed(runs) })
  await press('costs:load')

  const line = (await textsOf(ui)).find(text => /^(▸ )?Total /.test(text)) ?? ''
  expect(line.match(/without a price/g)).toHaveLength(1)
  expect(line).toContain('Total $2.50 · 2 runs without a price · attributed $2.00 · Not attributed $0.50, 2 runs')
  await press('costs:loose')
  expect(await shows(ui, /^tidy the tests · sonnet · no price$/)).toBe(true)
  await ui.unmount()
})

test('a part with no priced run shows no amount on the total line', async ($, on) => {
  const runs = [agentRun('a1', 'E1 build', null), agentRun('a3', 'tidy the tests', null)]
  const { ui, press } = await open($, on, { costs: listed(runs) })
  await press('costs:load')

  expect(await shows(ui, /^(▸ )?Total 2 runs without a price · Not attributed, 1 run$/)).toBe(true)
  await ui.unmount()
})

test('C9 a run both listed live and read counts once, the live one', async ($, on) => {
  const { ui, press } = await open($, on, {
    costs: listed([agentRun('a1', 'E1 build', 2)]),
    live: [agentRun('a1', 'E1 build', 3)],
  })
  await press('costs:load')

  expect(await labelOf(ui, 'open:E1')).toContain(' · $3.00')
  expect(await shows(ui, /^Total \$3\.00 · attributed \$3\.00 · /)).toBe(true)
  await ui.unmount()
})

test('a sub-mission counted in its table mission says so, in the list and its detail', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS) })
  for (const id of ['E1a', 'E6a']) {
    seen.files[`${ROOT}/notes/${id}.md`] = `# ${id} part\n\nMerged: 2222222, 2026-01-02\n`
  }
  await seen.clock.advance(60_000)
  await settle()
  await press('costs:load')

  expect(await labelOf(ui, 'open:E1a')).toContain(' · Cost counted in E1')
  // E6 got no run: nothing to point to.
  expect(await labelOf(ui, 'open:E6a')).toContain(' · Cost not recorded')

  await press('open:E1a')
  expect(await shows(ui, /· Cost counted in E1$/)).toBe(true)
  await ui.unmount()
})

test('the list and the detail side by side each have their own Retry', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: 'boom' }, 'desktop', 200)
  await press('costs:load')
  await press('open:E1')
  expect((await textsOf(ui)).filter(text => text === 'Costs not read: boom')).toHaveLength(2)

  await press('costs:retry')
  await press('costs:retry:detail')
  expect(seen.calls).toHaveLength(3)
  await ui.unmount()
})

test('loaded costs change neither the Runs tab nor the state of a mission', async ($, on) => {
  const { ui, press } = await open($, on, { costs: listed(RUNS) })
  await press('open:E1')
  await press('mission:tab:runs:E1')
  const row = await labelOf(ui, 'open:E1')
  const tab = await labelOf(ui, 'mission:tab:runs:E1')
  await press('costs:load')

  expect(await labelOf(ui, 'open:E1')).toBe(`${row} · $1.50`)
  expect(await labelOf(ui, 'mission:tab:runs:E1')).toBe(tab)
  expect(await shows(ui, /morty /)).toBe(false)
  await ui.unmount()
})

test('a reading given 20 s whose output is cut says so', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS), isCut: true })
  await press('costs:load')

  expect(seen.timeouts).toEqual([20_000])
  expect(await shows(ui, /^Costs not read: output cut: too long to read$/)).toBe(true)
  expect(await shows(ui, /Total \$|Cost not recorded/)).toBe(false)
  await ui.unmount()
})

const WHERE = /^\$[\d.]+ .* · .*(since|last 7 days)/
const noteOf = async (ui: Mounted) => (await textsOf(ui)).filter(text => WHERE.test(text))

test('the two folds are closed under the total line, and hidden while searching', async ($, on) => {
  const live = [agentRun('a1', 'E1 build', 1)]
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS), live })

  // Who runs when is there without the costs loaded, and reads nothing.
  expect(await has(ui, 'costs:fold:lanes')).toBe(true)
  expect(await has(ui, 'lane:a1')).toBe(false)
  await press('costs:fold:lanes')
  expect(await has(ui, 'lane:a1')).toBe(true)
  expect(seen.calls).toEqual([])

  expect(await has(ui, 'costs:fold:where')).toBe(true)
  expect(await has(ui, 'costs:open:E1')).toBe(false)
  const words = (await textsOf(ui)).join('\n')
  expect(words.indexOf('the last 90 minutes')).toBeLessThan(words.indexOf('feat/one'))

  await ui.input({ key: 'mission:search', text: 'E1', kind: 'change' })
  await settle()
  expect(await has(ui, 'costs:fold:where')).toBe(false)
  expect(await has(ui, 'costs:fold:lanes')).toBe(false)
  await ui.unmount()
})

test('the breakdown is the live split until the costs are loaded, then theirs alone', async ($, on) => {
  const { ui, press } = await open($, on, { costs: listed(RUNS), live: [agentRun('a9', 'E1 build', 1)] })
  await press('costs:fold:where')

  expect(await noteOf(ui)).toEqual(['$1.00 · 1 run · last 7 days'])
  expect(await labelOf(ui, 'open:E1')).toContain(' · $1.00')

  await press('costs:load')
  expect(await noteOf(ui)).toEqual(['$4.75 · 4 runs · since Nov 29'])
  expect(await labelOf(ui, 'costs:loose')).toContain('Total $4.75 · attributed $4.50 · Not attributed $0.25')
  expect(await labelOf(ui, 'open:E1')).toContain(' · $2.50')
  const rest = await ui.find({ key: 'costs:row:unattributed' })
  expect(wordsIn(rest as Node)).toContain('$0.25')
  await ui.unmount()
})

test('a mission is opened from the list and from the breakdown, each closed back to its row', async ($, on) => {
  const { seen, ui, press } = await open($, on, { costs: listed(RUNS), live: [agentRun('a1', 'E1 build', 1)] })
  await press('costs:fold:where')
  const after = async (key: string) => {
    seen.logs.length = 0
    await press(key)
    await seen.clock.advance(100)
    await settle()

    // No surface scrolls under a test: the target is read in the refusal.
    return seen.logs.flatMap(line => /scroll to (\S+) failed/.exec(line)?.[1] ?? [])
  }

  for (const key of ['open:E1', 'costs:open:E1']) {
    expect(await has(ui, key)).toBe(true)
    expect(await after(key)).toContain('detail')
    expect(await has(ui, 'detail:close')).toBe(true)
    expect(await after('detail:close')).toEqual([key])
    expect(await has(ui, 'detail:close')).toBe(false)
  }
  await ui.unmount()
})

test('the agent detail says a live run has no price', async ($, on) => {
  const { ui, press } = await open($, on, {
    costs: listed(RUNS),
    live: [{ ...agentRun('a1', 'tidy the tests', null), tokens: { input: 1, write5m: 0, write1h: 0, read: 0, output: 1 } } as never],
    roster: [{ id: 'a1', type: 'microverse:morty', description: 'tidy the tests', status: 'running' }],
  })
  await press('tab:cockpit')
  await press('agent:open:a1')

  expect(await textsOf(ui)).toContain('no price')
  await ui.unmount()
})
