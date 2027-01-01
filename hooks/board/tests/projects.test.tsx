import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { EngineInterface, PromptFillInput, UiPane } from 'claude-code'

import type { HubProject } from '../../../types/board'
import { fillInbox } from '../index'
import { activityOf, byRank } from '../projects'
import { type Mounted, must, partial, wait } from './fakes'

type Kit = Parameters<TestBody>

const HUB = '/work/hub'
const START = 1_767_000_000_000
const MINUTE = 60_000

const pane = (surface: 'terminal' | 'desktop') =>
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

const run = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const done = () => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

type Project = {
  name: string
  rank: number
  paused: boolean
  trust: string
  lastActivity: number | null
  agents: number
  questions: string
  answers: string[]
}

const PROJECTS = (): Project[] => [
  {
    name: 'atelier',
    rank: 1,
    paused: false,
    trust: 'approved',
    lastActivity: START - 2 * MINUTE,
    agents: 2,
    questions: '- Q7 (notes/E1.md) : choose the grid',
    answers: [],
  },
  {
    name: 'kumite',
    rank: 2,
    paused: false,
    trust: 'approved',
    lastActivity: START - 95 * MINUTE,
    agents: 0,
    questions: ['- Q3 (notes/E2.md) : pick a format', '- Répondu : Q2 b'].join('\n'),
    answers: [],
  },
  {
    name: 'orchard',
    rank: 1,
    paused: true,
    trust: 'unapproved',
    lastActivity: null,
    agents: 0,
    questions: '- Q9 (notes/E3.md) : must not be read',
    answers: [],
  },
]

const BLOCK = [
  '### Q3. Which format?',
  '',
  'Context paragraph.',
  '',
  '- **a.** Fixed : one rule',
  '- **b.** Free : each its own',
  '',
  '**Recommandation : a.** Simplest.',
  '',
  '## Next',
].join('\n')

type Seen = {
  // argv and cwd of every process but git, in order.
  runs: { argv: string[]; cwd: string | undefined }[]
  fills: string[]
  submits: number
  git: number
  commands: number
}

// The world under the hub's Board: a marker (or a profile), `orch-hub` and
// `orch-inbox` answering from a mutable list of projects.
const world = (
  on: Kit[1],
  options: {
    profile?: boolean
    marker?: boolean
    projects?: Project[]
    status?: () => string | undefined
    // A write command that exits 1 with this text.
    refuse?: string
  } = {},
) => {
  const { profile = false, marker = true, projects = PROJECTS() } = options
  const seen: Seen = { runs: [], fills: [], submits: 0, git: 0, commands: 0 }
  const box = { draft: '' }
  const payload = () => ({
    v: 1,
    hub: HUB,
    projects: projects.map(one => ({
      name: one.name,
      root: `/work/${one.name}`,
      rank: one.rank,
      paused: one.paused,
      session: null,
      trust: one.trust,
      lastActivity: one.lastActivity,
      agents: one.agents,
      state:
        one.trust === 'approved'
          ? { exists: true, missions: '', questions: one.questions, lastReport: null }
          : null,
      inbox: { pending: one.answers.length, answers: one.answers },
    })),
    inbox: { pending: { hub: 0 } },
    warnings: [],
  })

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: HUB }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({
    value: e.path.endsWith('profile.json') ? profile : e.path.endsWith('hub.json') ? marker : true,
  }))
  on('fs.read', (_, e) => ({ value: e.path.endsWith('hub.json') ? '{"v":1}' : '' }))
  on('command.register', () => {
    seen.commands += 1

    return { value: { command: 'board' } }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [partial<UiPane>({ id: 'microverse-board', title: 'Board' })] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    if (argv[0] === 'git') {
      seen.git += 1

      return run('')
    }
    seen.runs.push({ argv, cwd: e.init?.cwd })
    const script = (argv[1] ?? '').replace(/\\/g, '/')
    const [command, name, third] = argv.slice(2)
    if (script.endsWith('bin/orch-hub')) {
      const one = projects.find(item => item.name === name)
      if (command === 'status') {
        return run(options.status?.() ?? JSON.stringify(payload()))
      }
      if (command !== 'status' && command !== 'question' && options.refuse !== undefined) {
        return run(options.refuse, 1)
      }
      if (command === 'rank' && one !== undefined) {
        one.rank = Number(third)
      }
      if ((command === 'pause' || command === 'resume') && one !== undefined) {
        one.paused = command === 'pause'
      }
      if (command === 'question') {
        return run(JSON.stringify({ v: 1, block: BLOCK }))
      }

      return run('{}')
    }
    if (script.endsWith('bin/orch-inbox') && command === 'add') {
      const target = argv[argv.indexOf('--target') + 1]
      const question = argv[argv.indexOf('--question') + 1]
      projects.find(item => `/work/${item.name}` === target)?.answers.push(must(question))

      return run('{}')
    }

    return run('')
  })
  on('prompt.read', () => ({ value: { text: box.draft, cursor: box.draft.length } }))
  on('prompt.fill', (_, e) => {
    seen.fills.push(e.text)
    box.draft = e.text

    return { text: e.text, cursor: e.text.length, isFilled: true } as never
  })
  on('prompt.submit', (_, e) => {
    seen.submits += 1

    return e
  })
  const clock = mock.clock(on, { now: START })

  return { seen, clock, projects }
}

const settle = () => wait(30)

const start = async ($: Kit[0], on: Kit[1], options?: Parameters<typeof world>[1]) => {
  const kit = world(on, options)
  await $.session.start({ cwd: HUB, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await settle()

  return kit
}

const shows = async (ui: Mounted, text: RegExp) =>
  (await ui.find({ type: 'Text', text })) !== undefined

const has = async (ui: Mounted, key: string) => (await ui.find({ key })) !== undefined

const press = async (ui: Mounted, key: string) => {
  await ui.press({ key })
  await settle()
}

const hubArgs = (seen: Seen) =>
  seen.runs.filter(one => one.argv[1]?.replace(/\\/g, '/').endsWith('bin/orch-hub')).map(one => one.argv.slice(2))

test('T1 the hub marker without a profile is the hub: one status, no git, no orch-status', async ($, on) => {
  const { seen } = await start($, on)

  expect(seen.git).toBe(0)
  expect(seen.runs.filter(one => one.argv[1]?.endsWith('orch-status'))).toHaveLength(0)
  expect(hubArgs(seen)).toEqual([['status', '--json']])
  // No `optionArgs` or `liveArgs`: they belong to orch-status.
  const first = must(seen.runs[0])
  expect(first.argv).toHaveLength(4)
  expect(first.cwd).toBe(HUB)
})

test('T1 neither a marker nor a profile starts nothing but /board', async ($, on) => {
  const { seen } = await start($, on, { marker: false })

  expect(seen.commands).toBe(1)
  expect(seen.runs).toHaveLength(0)
  expect(seen.git).toBe(0)
})

test('T1 a profile wins over the marker: the project mode runs, orch-hub does not', async ($, on) => {
  const { seen } = await start($, on, { profile: true, marker: true })

  expect(hubArgs(seen)).toHaveLength(0)
  expect(seen.runs.some(one => one.argv.some(arg => arg.endsWith('orch-status')))).toBe(true)
})

test('T2 three projects sorted by rank, the unapproved one shown without its questions', async ($, on) => {
  await start($, on)
  const ui = await $.ui.mount(pane('desktop'))

  for (const name of ['atelier', 'orchard', 'kumite']) {
    expect(await shows(ui, new RegExp(`^${name}$`))).toBe(true)
  }
  expect(await shows(ui, /^1\.$/)).toBe(true)
  expect(await shows(ui, /^2\.$/)).toBe(true)
  expect(await shows(ui, /active · 2 agents/)).toBe(true)
  expect(await shows(ui, /au repos depuis 1 h · 0 agent/)).toBe(true)
  expect(await shows(ui, /aucune conversation · 0 agent/)).toBe(true)
  expect(await shows(ui, /profil non approuvé \(unapproved\)/)).toBe(true)
  expect(await has(ui, 'open:question:atelier:Q7')).toBe(true)
  expect(await has(ui, 'open:question:kumite:Q3')).toBe(true)
  expect(await has(ui, 'open:question:orchard:Q9')).toBe(false)
  // Rank 1 has no up button; the paused one offers to resume.
  expect(await has(ui, 'rank:up:atelier')).toBe(false)
  expect(await has(ui, 'rank:up:kumite')).toBe(true)
  expect((await ui.find({ key: 'pause:orchard' }))?.text).toBe('Reprendre')
  await ui.unmount()
})

test('T2 ranks 1, 1, 2 sort with the registry order breaking the tie', () => {
  const one = (name: string, rank: number) => ({ name, rank }) as HubProject

  expect(byRank([one('kumite', 2), one('orchard', 1), one('atelier', 1)]).map(item => item.name)).toEqual([
    'orchard',
    'atelier',
    'kumite',
  ])
})

test('T2 the activity text reads the clock', () => {
  expect(activityOf(null, START)).toBe('aucune conversation')
  expect(activityOf(START - 9 * MINUTE, START)).toBe('active')
  expect(activityOf(START - 10 * MINUTE, START)).toBe('au repos depuis 10 min')
  expect(activityOf(START - 130 * MINUTE, START)).toBe('au repos depuis 2 h')
})

test('T3 the rank button runs exactly orch-hub rank kumite 1 --via board from the hub folder', async ($, on) => {
  const { seen } = await start($, on)
  const ui = await $.ui.mount(pane('desktop'))
  const before = seen.runs.length

  await press(ui, 'rank:up:kumite')

  const write = must(seen.runs[before])
  expect(must(write.argv[1]).replace(/\\/g, '/').endsWith('bin/orch-hub')).toBe(true)
  expect(write.argv.slice(2)).toEqual(['rank', 'kumite', '1', '--via', 'board'])
  expect(write.cwd).toBe(HUB)
  // The list is read again after the write: kumite is now first-ranked.
  expect(hubArgs(seen).slice(-1)).toEqual([['status', '--json']])
  await ui.unmount()
})

test('T3 pause then resume run orch-hub pause and resume with --via board', async ($, on) => {
  const { seen } = await start($, on)
  const ui = await $.ui.mount(pane('desktop'))

  await press(ui, 'pause:atelier')
  expect((await ui.find({ key: 'pause:atelier' }))?.text).toBe('Reprendre')
  await press(ui, 'pause:atelier')

  expect(hubArgs(seen).filter(args => args[0] !== 'status')).toEqual([
    ['pause', 'atelier', '--via', 'board'],
    ['resume', 'atelier', '--via', 'board'],
  ])
  await ui.unmount()
})

test('T4 an answer runs orch-inbox add, then the question is marked waiting and cannot be answered twice', async ($, on) => {
  const { seen } = await start($, on)
  const ui = await $.ui.mount(pane('desktop'))

  await press(ui, 'open:question:kumite:Q3')
  expect(await shows(ui, /kumite · Q3 Which format\?/)).toBe(true)
  expect(await shows(ui, /Pourquoi cette question/)).toBe(true)
  expect(await shows(ui, /^recommandée$/)).toBe(true)
  expect(hubArgs(seen).some(args => args[0] === 'question')).toBe(true)
  expect(await shows(ui, /en attente d'application/)).toBe(false)
  const before = seen.runs.length

  await press(ui, 'answer:kumite:Q3:a')

  const write = must(seen.runs[before])
  expect(must(write.argv[1]).replace(/\\/g, '/').endsWith('bin/orch-inbox')).toBe(true)
  expect(write.argv.slice(2)).toEqual([
    'add',
    '--kind',
    'answer',
    '--via',
    'board',
    '--author',
    'user',
    '--target',
    '/work/kumite',
    '--question',
    'Q3',
    '--value=a',
  ])
  expect(write.cwd).toBe(HUB)
  expect(await shows(ui, /en attente d'application/)).toBe(true)
  expect(await has(ui, 'answer:kumite:Q3:a')).toBe(false)
  await press(ui, 'detail:back')
  expect(await shows(ui, /1 question dont 1 en attente d'application/)).toBe(true)
  await ui.unmount()
})

test('a refused write shows why and announces nothing', async ($, on) => {
  const { seen, clock } = await start($, on, { refuse: 'rank refused' })
  const ui = await $.ui.mount(pane('desktop'))

  await press(ui, 'rank:up:kumite')
  await clock.advance(2_000)
  await settle()

  expect(await shows(ui, /rank refused/)).toBe(true)
  expect(seen.fills).toHaveLength(0)
  await ui.unmount()
})

test('an unreadable status keeps the last list and shows the reason', async ($, on) => {
  let bad = false
  const { clock } = await start($, on, { status: () => (bad ? 'not json' : undefined) })
  const ui = await $.ui.mount(pane('desktop'))
  expect(await has(ui, 'rank:up:kumite')).toBe(true)

  bad = true
  await press(ui, 'refresh')
  void clock

  expect(await has(ui, 'rank:up:kumite')).toBe(true)
  expect(await shows(ui, /orch-hub: unreadable output/)).toBe(true)
  await ui.unmount()
})

test('T6 two close writes make one fill, never a submit', async ($, on) => {
  const { seen, clock } = await start($, on)
  const ui = await $.ui.mount(pane('desktop'))

  await press(ui, 'rank:up:kumite')
  await press(ui, 'pause:atelier')
  expect(seen.fills).toHaveLength(0)
  await clock.advance(2_000)
  await settle()

  expect(seen.fills).toEqual(['Boîte de réception : 2 événement(s) pour kumite, atelier'])
  expect(seen.submits).toBe(0)
  // A third write later replaces the line with the running count.
  await press(ui, 'pause:atelier')
  await clock.advance(2_000)
  await settle()
  expect(seen.fills.at(-1)).toBe('Boîte de réception : 3 événement(s) pour kumite, atelier')
  expect(seen.submits).toBe(0)
  await ui.unmount()
})

test('T2 a fill the app did not answer is said in French, without the code', async () => {
  // A fake engine: the kit strips the cause a mocked `prompt.fill` hook writes.
  const written: unknown[] = []
  const $ = partial<EngineInterface>({
    prompt: partial<EngineInterface['prompt']>({
      read: async () => ({ text: '', cursor: 0 }),
      fill: async () => ({ isFilled: false, refusal: 'unanswered', text: '', cursor: 0 }),
    }),
    state: partial<EngineInterface['state']>({
      get: async () => ({ value: undefined, version: 0 }),
      set: async (...args: unknown[]) => {
        written.push(args)

        return { isSet: true, version: 1 }
      },
    }),
  })
  type Run = Parameters<typeof fillInbox>[1]

  await fillInbox($, partial<Run>({ batch: partial<Run['batch']>({ count: 1, names: ['kumite'] }), filled: '' }))

  const said = JSON.stringify(written)
  expect(said).toContain("L'application n'a pas répondu : vérifiez votre zone de saisie")
  expect(said).not.toContain('unanswered')
})

test('T6 a draft in the prompt box is never overwritten', async ($, on) => {
  const { seen, clock } = await start($, on)
  const ui = await $.ui.mount(pane('desktop'))
  await $.prompt.fill(partial<PromptFillInput>({ text: 'my draft', mode: 'replace' }))
  seen.fills.length = 0

  await press(ui, 'rank:up:kumite')
  await clock.advance(2_000)
  await settle()

  expect(seen.fills).toHaveLength(0)
  expect(await shows(ui, /brouillon/)).toBe(true)
  await ui.unmount()
})
