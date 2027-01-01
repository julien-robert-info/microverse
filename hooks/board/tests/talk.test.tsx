import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'
import { type Mounted, partial, wait } from './fakes'

// The mission the conversation itself advances in a worktree.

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
  agents?: { id: string; type: string; description: string }[]
  // Where the main worktree and the others are listed by git.
  main?: string
}

// What the session says, changed while a test runs. No folder: `cwd()` fails.
type Session = { folder: string | undefined; status: 'running' | 'idle' }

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

const world = (on: Kit[1], scene: Scene, session: Session) => {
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
  on('store.get', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'microverse-board' }] }) as never)
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.scroll', () => ({ value: undefined }) as never)
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({
    value: (scene.agents ?? []).map(agent => partial<AgentInfo>({ ...agent, status: 'running' })),
  }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git' && e.argv[1] === 'worktree') {
      return run(porcelain(scene.main ?? ROOT, scene.trees))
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

const settle = () => wait(30)

// A Board open on a session whose turn is running, read once since it started.
const start = async ($: Kit[0], on: Kit[1], scene: Scene, folder: string | undefined) => {
  const session: Session = { folder, status: 'running' }
  const clock = world(on, scene, session)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await settle()
  await $.turn.start({ turnId: 't2', text: 'go on' } as never)
  await settle()

  // The start of the turn has read the folder; each timer reads it again.
  const wait = async (ms: number) => {
    await clock.advance(ms)
    await settle()
  }

  return { session, wait }
}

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

const detailOf = async (ui: Mounted, id: string) => {
  await ui.press({ key: `open:${id}` })
  await settle()
}

const E7 = '| E7 | — | to do |'
const FIX: Tree = { dir: 'E7-fix', branch: 'fix/speed', isMerged: true }

for (const surface of SURFACES) {
  test(`T1 a worktree named after a mission shows the conversation building it (${surface})`, async ($, on) => {
    // A branch without a commit counts as merged for git.
    await start($, on, { rows: [E7], trees: [FIX] }, at('E7-fix'))
    const ui = await open($, surface, 'missions')

    const line = await lineOf(ui, 'E7')
    expect(line).toMatch(/· Building · conversation 0 min/)
    expect(await shows(ui, /^fix\/speed$/)).toBe(true)
    await ui.press({ key: 'tab:cockpit' })
    await settle()
    expect(await shows(ui, /Building, conversation 0 min/)).toBe(true)
    expect(await shows(ui, /^Conversation at work$/)).toBe(true)
    expect(await shows(ui, /^Other work$/)).toBe(false)

    await ui.press({ key: 'tab:missions' })
    await settle()
    await detailOf(ui, 'E7')
    expect(await shows(ui, /^Conversation$/)).toBe(true)
    expect(await shows(ui, /^fix\/speed · 0 min$/)).toBe(true)
    expect(await ui.find({ type: 'Button', text: /Conversation/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`T2 the branch of the mission links a worktree of any name (${surface})`, async ($, on) => {
    const trees = [{ dir: 'scratch', branch: 'feat/e7' }]
    await start($, on, { rows: ['| E7 | `feat/e7` | to do |'], trees }, at('scratch'))
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E7')).toMatch(/· Building · conversation 0 min/)
    await ui.unmount()
  })

  test(`T3 the end of the turn puts the mission back without a new reading (${surface})`, async ($, on) => {
    const trees = [{ dir: 'E7-fix', branch: 'fix/speed' }]
    await start($, on, { rows: [E7], trees }, at('E7-fix'))
    const ui = await open($, surface, 'missions')
    expect(await lineOf(ui, 'E7')).toMatch(/· Building · conversation/)

    await $.turn.complete({ ...done(), turnId: 't2' })
    await settle()
    const line = await lineOf(ui, 'E7')
    expect(line).toMatch(/· To merge/)
    expect(line).not.toMatch(/conversation/)
    expect(await shows(ui, /^fix\/speed$/)).toBe(true)
    await ui.unmount()
  })

  for (const [name, folder, trees] of [
    ['the main folder', ROOT, [FIX]],
    ['a worktree of an agent', at('agent-x1'), [{ dir: 'agent-x1', branch: 'feat/e7' }]],
    ['a detached worktree', at('E7-fix'), [{ dir: 'E7-fix', branch: null }]],
    ['a folder that is not said', undefined, [FIX]],
    ['a folder that only starts like a worktree', `${at('E7-fix')}-green`, [FIX]],
  ] as const) {
    test(`T4 ${name} lights nothing and adds no failure (${surface})`, async ($, on) => {
      await start($, on, { rows: ['| E7 | `feat/e7` | to do |'], trees: [...trees] }, folder)
      const ui = await open($, surface, 'cockpit')

      expect((await ui.find({ type: 'Text', text: /conversation|Conversation|Other work/ }))?.text).toBeUndefined()
      expect(await shows(ui, /^No agent at work$/)).toBe(true)
      // The quota script of this world says nothing: the one failure line due.
      expect((await ui.find({ type: 'Text', text: /^! (?!orch-quota)/ }))?.text).toBeUndefined()
      await ui.press({ key: 'tab:missions' })
      await settle()
      expect(await lineOf(ui, 'E7')).not.toMatch(/Building|conversation/)
      await ui.unmount()
    })
  }

  test(`T4 a folder that stops being said puts the mark out (${surface})`, async ($, on) => {
    const { session, wait } = await start($, on, { rows: [E7], trees: [FIX] }, at('E7-fix'))
    const ui = await open($, surface, 'missions')
    expect(await lineOf(ui, 'E7')).toMatch(/conversation/)

    session.folder = undefined
    await wait(MINUTE / 2)
    expect(await lineOf(ui, 'E7')).not.toMatch(/conversation/)
    await ui.unmount()
  })

  for (const [dir, id, other] of [
    ['E7-fix', 'E7', 'E8'],
    ['E7-fix-two', 'E8', 'E7'],
  ] as const) {
    test(`T5 a folder spelled by Windows is in its own worktree, ${dir} (${surface})`, async ($, on) => {
      const scene = {
        rows: ['| E7 | — | to do |', '| E8 | `feat/two` | to do |'],
        trees: [FIX, { dir: 'E7-fix-two', branch: 'feat/two' }],
        main: 'd:/work/demo',
      }
      await start($, on, scene, `D:\\work\\demo\\.claude\\worktrees\\${dir}\\src`)
      const ui = await open($, surface, 'missions')

      expect(await lineOf(ui, id)).toMatch(/conversation 0 min/)
      expect(await lineOf(ui, other)).not.toMatch(/conversation/)
      await ui.unmount()
    })
  }

  test(`T5b the time counts from the first reading of the worktree in the turn (${surface})`, async ($, on) => {
    const { session, wait } = await start($, on, { rows: [E7], trees: [FIX] }, at('E7-fix'))
    const ui = await open($, surface, 'missions')

    session.folder = `${at('E7-fix')}/src`
    await wait(MINUTE)
    expect(await lineOf(ui, 'E7')).toMatch(/conversation 1 min/)
    session.folder = ROOT
    await wait(MINUTE)
    expect(await lineOf(ui, 'E7')).not.toMatch(/conversation/)
    session.folder = at('E7-fix')
    await wait(MINUTE)
    expect(await lineOf(ui, 'E7')).toMatch(/conversation 3 min/)

    // Another turn starts from zero.
    await $.turn.start({ turnId: 't3', text: 'again' } as never)
    await settle()
    expect(await lineOf(ui, 'E7')).toMatch(/conversation 0 min/)
    await ui.unmount()
  })

  test(`T6 a morty and the conversation are both at work on a mission (${surface})`, async ($, on) => {
    const agents = [{ id: 'm1', type: 'microverse:morty', description: 'E7 build' }]
    const { session, wait } = await start($, on, { rows: [E7], trees: [FIX], agents }, ROOT)
    await wait(8 * MINUTE)
    session.folder = at('E7-fix')
    await wait(MINUTE / 2)
    await wait(4 * MINUTE)
    const ui = await open($, surface, 'cockpit')

    expect(await shows(ui, /Building, 13 min · conversation 4 min/)).toBe(true)
    expect(await shows(ui, /^1 agent, conversation at work$/)).toBe(true)
    await ui.press({ key: 'tab:missions' })
    await settle()
    expect(await lineOf(ui, 'E7')).toMatch(/morty 13 min · conversation 4 min/)
    await detailOf(ui, 'E7')
    expect(await ui.find({ key: 'agent:open:m1' })).toBeDefined()
    expect(await shows(ui, /^fix\/speed · 4 min$/)).toBe(true)
    expect(await ui.find({ type: 'Button', text: /Conversation/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`T6 a council does not hide the conversation at work (${surface})`, async ($, on) => {
    const agents = [{ id: 'c1', type: 'microverse:council', description: 'E7 review' }]
    await start($, on, { rows: [E7], trees: [FIX], agents }, at('E7-fix'))
    const ui = await open($, surface, 'missions')

    expect(await lineOf(ui, 'E7')).toMatch(/· Building · council \d+ min · conversation 0 min/)
    await detailOf(ui, 'E7')
    expect(await ui.find({ key: 'agent:open:c1' })).toBeDefined()
    expect(await shows(ui, /^Conversation$/)).toBe(true)
    await ui.unmount()
  })

  test(`T7 work on no mission is listed with the other work (${surface})`, async ($, on) => {
    const trees = [{ dir: 'scratch', branch: 'try/idea', isMerged: true }]
    await start($, on, { rows: [E7], trees }, at('scratch'))
    const ui = await open($, surface, 'cockpit')

    expect(await shows(ui, /^Other work$/)).toBe(true)
    expect(await shows(ui, /^try\/idea · 0 min$/)).toBe(true)
    expect(await shows(ui, /^Conversation at work$/)).toBe(true)
    expect(await ui.find({ type: 'Button', text: /Conversation/ })).toBeUndefined()
    await ui.press({ key: 'tab:missions' })
    await settle()
    expect(await lineOf(ui, 'E7')).not.toMatch(/conversation/)
    await ui.unmount()
  })

  test(`T9 a pending question comes first, with the time at work (${surface})`, async ($, on) => {
    const scene = {
      rows: [E7],
      trees: [FIX],
      questions: ['- Q12 (notes/E7.md) : Which border?'],
      notes: { 'E7.md': '# E7 Speed\n\n### Q12. Which border?\n\n- **a.** Thin : one\n' },
    }
    const { wait } = await start($, on, scene, at('E7-fix'))
    await wait(2 * MINUTE)
    const ui = await open($, surface, 'cockpit')

    expect(await shows(ui, /Waits for you, conversation 2 min · Q12/)).toBe(true)
    await ui.unmount()
  })

  test(`T10 a turn whose end was not heard leaves no mark once the session is idle (${surface})`, async ($, on) => {
    const { session, wait } = await start($, on, { rows: [E7], trees: [FIX] }, at('E7-fix'))
    const ui = await open($, surface, 'missions')
    expect(await lineOf(ui, 'E7')).toMatch(/conversation/)

    session.status = 'idle'
    await wait(MINUTE / 2)
    expect(await lineOf(ui, 'E7')).not.toMatch(/conversation/)
    await ui.unmount()
  })

  test(`T11 a session that starts again during a turn drops the mark (${surface})`, async ($, on) => {
    await start($, on, { rows: [E7], trees: [FIX] }, at('E7-fix'))
    const ui = await open($, surface, 'missions')
    await $.classic.SessionStart({ source: 'compact' } as never)
    await settle()
    expect(await lineOf(ui, 'E7')).toMatch(/conversation/)

    await $.classic.SessionStart({ source: 'clear' } as never)
    await settle()
    expect(await lineOf(ui, 'E7')).not.toMatch(/conversation/)
    await ui.unmount()
  })
}
