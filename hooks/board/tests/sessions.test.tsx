import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

// The missions the other sessions advance, and the sign this one leaves them.

type Kit = Parameters<TestBody>

const pane = (surface: 'terminal' | 'desktop', bodyColumns: number) =>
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

const SURFACES = ['terminal', 'desktop'] as const
const ROOT = '/work/demo'
const START = 1_767_000_000_000
const MINUTE = 60_000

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

type Tree = { dir: string; branch: string | null; isMerged?: boolean }

const at = (dir: string) => `${ROOT}/.claude/worktrees/${dir}`

type Scene = {
  rows: string[]
  trees: Tree[]
  questions?: string[]
  notes?: Record<string, string>
  // The store the sessions share.
  signs?: Record<string, unknown>
  isStoreBroken?: boolean
  isPaneClosed?: boolean
  agents?: { id: string; type: string; description: string }[]
  // Where the main worktree and the others are listed by git.
  main?: string
}

// What the session says, changed while a test runs. No folder: `cwd()` fails.
type Session = { folder: string | undefined; status: 'running' | 'idle' }

// What the store was asked, and what the test makes happen meanwhile.
type Spy = {
  store: Map<string, unknown>
  sets: string[]
  deletes: string[]
  agents: { id: string; type: string; description: string }[]
  id: string
  setDelay: number
  onWorktrees?: () => void
}

const porcelain = (main: string, trees: Tree[]) =>
  [
    `worktree ${main}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`,
    ...trees.map(
      tree =>
        `worktree ${main}/.claude/worktrees/${tree.dir}\nHEAD 2222222bbbb\n${
          tree.branch === null ? 'detached' : `branch refs/heads/${tree.branch}`
        }\n`,
    ),
  ].join('\n')

const status = (scene: Scene) =>
  JSON.stringify({
    v: 1,
    project: ROOT,
    base: { name: 'main', tip: '1111111' },
    lastReport: null,
    state: { exists: true, sections: [] },
    worktrees: scene.trees
      .filter(tree => tree.branch !== null)
      .map(tree => ({
        branch: tree.branch,
        path: at(tree.dir),
        rel: `.claude/worktrees/${tree.dir}`,
        merged: tree.isMerged === true,
        last: null,
        dirty: false,
      })),
    free: [],
    report: null,
    agents: { since: START, runs: [], total: { cost: 0, advisor: { calls: 0, cost: 0 } } },
    quota: { error: 'none' },
    context: { error: 'none' },
  })

const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

const world = (on: Kit[1], scene: Scene, session: Session, spy: Spy) => {
  const files: Record<string, string> = {
    [`${ROOT}/CLAUDE.local.md`]: [
      '| Id | Branche | État |',
      '|---|---|---|',
      ...scene.rows,
      '',
      '## Questions',
      '',
      ...(scene.questions ?? []),
    ].join('\n'),
    ...Object.fromEntries(
      Object.entries(scene.notes ?? {}).map(([name, text]) => [`${ROOT}/notes/${name}`, text]),
    ),
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.SessionStart', () => ({}) as never)
  on('session.root', () => ({ value: ROOT }))
  on('session.cwd', () => {
    if (session.folder === undefined) {
      return { deny: 'no folder' }
    }

    return { value: session.folder }
  })
  on('session.info', () => ({ value: { state: { status: session.status } } }) as never)
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({
    value: e.path.endsWith('profile.json') || norm(e.path) in files,
  }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: (files[norm(e.path)] ?? '').length, mtimeMs: 7, isLink: false },
  }))
  on('fs.list', (_, e) => ({
    value: Object.entries(files)
      .filter(([path]) => path.startsWith(`${norm(e.path)}/`))
      .map(([path, text]) => ({
        name: path.slice(norm(e.path).length + 1),
        kind: 'file' as const,
        size: text.length,
        mtimeMs: 7,
        isLink: false,
      })),
  }))
  on('fs.read', (_, e) => ({ value: files[norm(e.path)] ?? '' }))
  on('session.id', () => ({ value: spy.id }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('store.get', (_, e) => ({ value: spy.store.get(e.key) }))
  on('store.keys', () => {
    if (scene.isStoreBroken === true) {
      return { deny: 'locked' }
    }

    return { value: [...spy.store.keys()] }
  })
  on('store.set', async (_, e) => {
    spy.sets.push(e.key)
    if (scene.isStoreBroken === true) {
      return { deny: 'locked' }
    }
    if (spy.setDelay > 0) {
      await new Promise(resolve => setTimeout(resolve, spy.setDelay))
    }
    spy.store.set(e.key, e.value)

    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    spy.deletes.push(e.key)
    spy.store.delete(e.key)

    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: scene.isPaneClosed === true ? [] : [{ id: 'microverse-board' }] }) as never)
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.scroll', () => ({ value: undefined }) as never)
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({
    value: spy.agents.map(agent => ({ ...agent, status: 'running' })),
  }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git' && e.argv[1] === 'worktree') {
      spy.onWorktrees?.()
      return run(porcelain(scene.main ?? ROOT, scene.trees))
    }
    // Every cited hash is already in main.
    if (e.argv[1] === 'merge-base') {
      return run('')
    }
    if (e.argv[1] === 'show') {
      return run(`${START / 1000 - 3600}\n`)
    }
    if (e.argv[0] === 'git') {
      return run('', 1)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }

    return run(status(scene))
  })

  return mock.clock(on, { now: START })
}

const settle = () => new Promise(resolve => setTimeout(resolve, 30))

const OTHER = 'D:\\work\\other'
const KEY = 'talk:sess-2'
const OWN = 'talk:sess-1'

const sign = (over: Record<string, unknown> = {}) => ({
  v: 1,
  root: OTHER,
  folder: OTHER,
  isTurn: true,
  agents: 0,
  since: START - 3 * MINUTE,
  at: START,
  ...over,
})

// A sign of a session in another worktree of this repository.
const here = (over: Record<string, unknown> = {}) =>
  sign({ root: ROOT, folder: at('E7-fix'), ...over })

const begin = async ($: Kit[0], on: Kit[1], scene: Scene) => {
  const session: Session = { folder: ROOT, status: 'running' }
  const spy: Spy = {
    store: new Map(Object.entries(scene.signs ?? {})),
    sets: [],
    deletes: [],
    agents: scene.agents ?? [],
    id: 'sess-1',
    setDelay: 0,
  }
  const clock = world(on, scene, session, spy)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await settle()
  const wait = async (ms: number) => {
    await clock.advance(ms)
    await settle()
  }
  const turn = async (turnId = 't2') => {
    await $.turn.start({ turnId, text: 'go on' } as never)
    await settle()
  }
  const end = async (turnId = 't2') => {
    session.status = 'idle'
    await $.turn.complete({ ...done(), turnId })
    await settle()
  }

  return { session, spy, clock, wait, turn, end }
}

type Mounted = Awaited<ReturnType<Kit[0]['ui']['mount']>>

const shows = async (ui: Mounted, text: RegExp) =>
  (await ui.find({ type: 'Text', text })) !== undefined

const open = async ($: Kit[0], surface: (typeof SURFACES)[number], tab: 'cockpit' | 'missions') => {
  const ui = await $.ui.mount(pane(surface, 140))
  await ui.press({ key: `tab:${tab}` })
  await settle()

  return ui
}

const lineOf = async (ui: Mounted, id: string) =>
  String((await ui.find({ key: `open:${id}` }))?.props?.label ?? '')

const failureOf = async (ui: Mounted) =>
  (await ui.find({ type: 'Text', text: /^! (?!orch-quota)/ }))?.text

const E7 = '| E7 | — | to do |'
const FIX: Tree = { dir: 'E7-fix', branch: 'fix/speed' }
const E9 = '| E9 | — | in D:/work/other (session of the app) |'
const AGENT = { id: 'm1', type: 'microverse:morty', description: 'E7 build' }

for (const surface of SURFACES) {
  test(`T1 a session in a cited folder builds the mission (${surface})`, async ($, on) => {
    await begin($, on, { rows: [E7, E9], trees: [], signs: { [KEY]: sign() } })
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E9')).toMatch(/· Building · session other 3 min/)
    expect(await lineOf(ui, 'E7')).not.toMatch(/session other/)
    await ui.press({ key: 'tab:cockpit' })
    await settle()
    expect(await shows(ui, /^1 session at work$/)).toBe(true)
    expect(await shows(ui, /Conversation at work|^Other work$/)).toBe(false)
    await ui.press({ key: 'tab:missions' })
    await settle()
    await ui.press({ key: 'open:E9' })
    await settle()
    expect(await shows(ui, /^session other$/)).toBe(true)
    expect(await shows(ui, /^3 min$/)).toBe(true)
    await ui.unmount()
  })

  for (const [name, value] of [
    ['91 s old', sign({ at: START - 91_000 })],
    ['from the future', sign({ at: START + 1000 })],
    ['of another version', sign({ v: 2 })],
    ['without a time', sign({ since: undefined })],
    ['that is not a sign', 'busy'],
  ] as const) {
    test(`T2 a sign ${name} shows nothing (${surface})`, async ($, on) => {
      await begin($, on, { rows: [E9], trees: [], signs: { [KEY]: value } })
      const ui = await open($, surface, 'cockpit')

      expect(await shows(ui, /session other/)).toBe(false)
      expect(await shows(ui, /^No agent at work$/)).toBe(true)
      expect(await failureOf(ui)).toBeUndefined()
      await ui.unmount()
    })
  }

  test(`T2b a sign of exactly 90 s still counts (${surface})`, async ($, on) => {
    await begin($, on, { rows: [E9], trees: [], signs: { [KEY]: sign({ at: START - 90_000 }) } })
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E9')).toMatch(/session other/)
    await ui.unmount()
  })

  for (const [name, rows] of [
    ['two rows cite it plainly', ['| E8 | — | see D:/work/other |', '| E9 | — | `D:/work/other` |']],
    ['two rows name it as a session folder', ['| E8 | — | D:/work/other (session) |', E9]],
    ['no row cites it', ['| E8 | — | see D:/work/else |', '| E9 | — | notes |']],
    ['a row cites a longer or shorter name', ['| E9 | — | D:/work/oth D:/work/other-green |']],
    ['a row cites a folder inside it', ['| E9 | — | `D:/work/other/src` |']],
    ['a row cites a URL, a command and a drive', ['| E9 | — | https://example.test/work/other file:///D:/work /board D:/ / |']],
    ['only a range cites it', ['| E1-E5 | — | D:/work/other |']],
  ] as const) {
    test(`T3 ${name}: nothing is linked (${surface})`, async ($, on) => {
      await begin($, on, { rows: [...rows], trees: [], signs: { [KEY]: sign() } })
      const ui = await open($, surface, 'cockpit')

      expect(await shows(ui, /session other|^Other work$/)).toBe(false)
      expect(await shows(ui, /^No agent at work$/)).toBe(true)
      await ui.unmount()
    })
  }

  test(`T3b a mission merged already is building while the sign is there (${surface})`, async ($, on) => {
    const rows = ['| E49 | — | `abc1234` in D:/work, (session) |']
    const { spy, wait } = await begin($, on, { rows, trees: [], signs: { [KEY]: sign() } })
    const ui = await open($, surface, 'missions')
    await wait(0)
    expect(await lineOf(ui, 'E49')).toMatch(/· Building · session other/)

    spy.store.delete(KEY)
    await wait(MINUTE / 2)
    expect(await lineOf(ui, 'E49')).not.toMatch(/Building|session/)
    await ui.press({ key: 'open:E49' })
    await settle()
    expect(await shows(ui, /Merged/)).toBe(true)
    await ui.unmount()
  })

  test(`T3c of two rows, the one naming a session folder wins (${surface})`, async ($, on) => {
    const rows = ['| E8 | — | see D:/work/other |', '| E9 | — | `D:\\work\\other` (session of the app) |']
    await begin($, on, { rows, trees: [], signs: { [KEY]: sign() } })
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E9')).toMatch(/session other/)
    expect(await lineOf(ui, 'E8')).not.toMatch(/session other/)
    await ui.unmount()
  })

  test(`T4 a session of this repository builds by its worktree (${surface})`, async ($, on) => {
    const rows = [E7, `| E8 | — | ${ROOT} (session) |`]
    const { spy, wait } = await begin($, on, { rows, trees: [FIX], signs: { [KEY]: here() } })
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E7')).toMatch(/· Building · session demo 3 min/)
    expect(await lineOf(ui, 'E8')).not.toMatch(/session demo/)

    spy.store.set(KEY, here({ isTurn: false, agents: 1, at: START + MINUTE / 2 }))
    await wait(MINUTE / 2)
    expect(await lineOf(ui, 'E7')).not.toMatch(/session demo/)
    expect(await lineOf(ui, 'E8')).not.toMatch(/session demo/)
    await ui.unmount()
  })

  test(`T5 the sign of this session is not another session (${surface})`, async ($, on) => {
    const { session, turn } = await begin($, on, { rows: [E7], trees: [FIX], signs: { [OWN]: here() } })
    session.folder = at('E7-fix')
    await turn()
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E7')).toMatch(/conversation 0 min/)
    expect(await lineOf(ui, 'E7')).not.toMatch(/session demo/)
    await ui.unmount()
  })
}

test('T6 a turn publishes with the pane closed, and its end erases', async ($, on) => {
  const { spy, wait, turn, end } = await begin($, on, { rows: [E7], trees: [], isPaneClosed: true })
  await turn()
  expect(spy.store.get(OWN)).toEqual({
    v: 1, root: ROOT, folder: ROOT, isTurn: true, agents: 0, since: START, at: START,
  })

  await wait(MINUTE / 2)
  expect(spy.store.get(OWN)).toMatchObject({ since: START, at: START + MINUTE / 2 })

  await end()
  expect(spy.store.has(OWN)).toBe(false)
  expect(spy.deletes).toEqual([OWN])
})

test('T7 an agent still running keeps the sign, without a turn', async ($, on) => {
  const { spy, wait, turn, end } = await begin($, on, {
    rows: [E7], trees: [], isPaneClosed: true, agents: [AGENT],
  })
  await turn()
  await end()
  expect(spy.store.get(OWN)).toMatchObject({ isTurn: false, agents: 1 })

  spy.agents = []
  await wait(MINUTE / 2)
  expect(spy.store.has(OWN)).toBe(false)
})

test('T7b an idle session never touches the store', async ($, on) => {
  const { spy, session, wait } = await begin($, on, { rows: [E7], trees: [], isPaneClosed: true })
  session.status = 'idle'
  for (let pass = 0; pass < 3; pass++) {
    await wait(MINUTE / 2)
  }

  expect(spy.sets).toEqual([])
  expect(spy.deletes).toEqual([])
})

test('T7e a turn whose end was not heard leaves no sign once the session is idle', async ($, on) => {
  const { spy, session, turn, wait } = await begin($, on, { rows: [E7], trees: [], isPaneClosed: true })
  await turn()
  session.status = 'idle'
  await wait(MINUTE / 2)

  expect(spy.store.has(OWN)).toBe(false)
})

test('T7c a slow write does not land after the erase', async ($, on) => {
  const { spy, turn, end } = await begin($, on, { rows: [E7], trees: [], isPaneClosed: true })
  spy.setDelay = 100
  await turn()
  await end()
  await new Promise(resolve => setTimeout(resolve, 200))

  expect(spy.sets).toEqual([OWN])
  expect(spy.store.has(OWN)).toBe(false)
})

test('T7d the end of the session erases its sign, and a new id writes its own', async ($, on) => {
  const { spy, turn, wait } = await begin($, on, { rows: [E7], trees: [], isPaneClosed: true })
  await turn()
  await $.session.end({ reason: 'clear', sessionId: 'sess-1' } as never)
  expect(spy.store.has(OWN)).toBe(false)

  spy.id = 'sess-3'
  await wait(MINUTE)
  await turn('t3')
  expect([...spy.store.keys()]).toEqual(['talk:sess-3'])
  expect(spy.store.get('talk:sess-3')).toMatchObject({ since: START + MINUTE / 2 })
})

test('T8 a store that refuses shows no failure and the reading goes on', async ($, on) => {
  const { spy, turn, end } = await begin($, on, {
    rows: [E7], trees: [FIX], signs: { [KEY]: here() }, isStoreBroken: true,
  })
  await turn()
  const ui = await open($, 'desktop', 'missions')

  expect(spy.sets.length).toBeGreaterThan(0)
  expect(await lineOf(ui, 'E7')).toMatch(/E7/)
  expect(await lineOf(ui, 'E7')).not.toMatch(/session demo/)
  expect(await failureOf(ui)).toBeUndefined()
  await end()
  expect(await failureOf(ui)).toBeUndefined()
  await ui.unmount()
})

test('T9 a key older than one hour is erased, and only a talk key', async ($, on) => {
  const signs = {
    [KEY]: sign({ at: START - 61 * MINUTE }),
    'talk:sess-4': sign({ at: START - 59 * MINUTE }),
    'brief:a1': { at: 0 },
  }
  const { spy } = await begin($, on, { rows: [E9], trees: [], signs })
  const ui = await open($, 'desktop', 'missions')

  expect(spy.deletes).toEqual([KEY])
  expect([...spy.store.keys()]).toEqual(['talk:sess-4', 'brief:a1'])
  await ui.unmount()
})

test('T10 a sign written while the sensors run is not from the future', async ($, on) => {
  const { spy, clock, wait } = await begin($, on, { rows: [E9], trees: [], signs: { [KEY]: sign() } })
  const ui = await open($, 'desktop', 'missions')
  spy.onWorktrees = () => spy.store.set(KEY, sign({ at: clock.now() + 5000 }))
  await wait(MINUTE / 2)
  spy.onWorktrees = undefined

  expect(await lineOf(ui, 'E9')).toMatch(/session other/)
  await ui.unmount()
})
