import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Kit = Parameters<TestBody>
type Mounted = Awaited<ReturnType<Kit[0]['ui']['mount']>>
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

const SURFACES = ['terminal', 'desktop'] as const
const ROOT = '/work/demo'
const START = 1_767_000_000_000

const full = (short: string) => short.padEnd(40, '0')
// `%H %ct %s`, one merge per line; the day is one of January 2026.
const logLine = (short: string, day: number, subject = `merge: ${short}`) =>
  `${full(short)}\t${Date.UTC(2026, 0, day) / 1000}\t${subject}`

type Scene = {
  // CLAUDE.local.md; absent, there is no state file.
  state?: string
  // notes/<name>
  notes: Record<string, string>
  log?: string[]
  isLogBroken?: boolean
  isStatusBroken?: boolean
  // Hashes that are ancestors of the base.
  ancestors?: string[]
}

const run = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

// The world under the board. `reads` lists the notes files read; `files` can be
// changed under the board's feet, and `hold` keeps the next reads waiting.
const world = (on: Kit[1], scene: Scene) => {
  const reads: string[] = []
  const logs: string[] = []
  const files: Record<string, string> = {
    ...(scene.state === undefined ? {} : { [`${ROOT}/CLAUDE.local.md`]: scene.state }),
    ...Object.fromEntries(
      Object.entries(scene.notes).map(([name, text]) => [`${ROOT}/notes/${name}`, text]),
    ),
  }
  const gate: { open: Promise<unknown> } = { open: Promise.resolve() }
  const hold = () => {
    let release = () => {}
    gate.open = new Promise<void>(resolve => (release = resolve))

    return () => release()
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({
    value:
      e.path.endsWith('profile.json') ||
      norm(e.path) in files ||
      Object.keys(files).some(path => path.startsWith(`${norm(e.path)}/`)),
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
  on('fs.read', async (_, e) => {
    if (norm(e.path).startsWith(`${ROOT}/notes/`)) {
      reads.push(norm(e.path).slice(`${ROOT}/notes/`.length))
      await gate.open
    }

    return { value: files[norm(e.path)] ?? '' }
  })
  on('store.get', () => ({ value: undefined }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'microverse-board' }] as never }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git' && e.argv[1] === 'worktree') {
      return run(`worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'log') {
      logs.push(e.argv.join(' '))

      return scene.isLogBroken ? run('', 128) : run((scene.log ?? []).join('\n'))
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'merge-base') {
      return run('', (scene.ancestors ?? []).includes(e.argv[3]) ? 0 : 1)
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'show') {
      return run(`${Date.UTC(2026, 0, 20) / 1000}\n`)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }
    if (scene.isStatusBroken) {
      return run('', 1)
    }

    return run(
      JSON.stringify({
        v: 1,
        project: ROOT,
        base: { name: 'main', tip: '1111111' },
        lastReport: null,
        state: { exists: true, sections: [] },
        worktrees: [],
        free: [],
        report: null,
        agents: { since: START, runs: [], total: { cost: 0, advisor: { calls: 0, cost: 0 } } },
        quota: { error: 'none' },
        context: { error: 'none' },
      }),
    )
  })
  const clock = mock.clock(on, { now: START })

  return { reads, logs, files, hold, clock }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 30))

const start = async ($: Kit[0], on: Kit[1], scene: Scene) => {
  const seen = world(on, scene)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()

  return seen
}

const board = async ($: Kit[0], surface: Surface = 'desktop', columns = 160) => {
  const ui = await $.ui.mount(pane(surface, columns))
  await ui.press({ key: 'tab:missions' })
  await settle()

  return ui
}

const press = async (ui: Mounted, key: string) => {
  await ui.press({ key })
  await settle()
}

const shows = async (ui: Mounted, text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

const keys = async (ui: Mounted) =>
  (await ui.findAll({ type: 'Button' })).map(one => String(one.props?.key ?? ''))

const opens = async (ui: Mounted) =>
  (await keys(ui)).filter(key => key.startsWith('open:')).map(key => key.slice('open:'.length))

const labelOf = async (ui: Mounted, id: string) =>
  String((await ui.find({ key: `open:${id}` }))?.props?.label ?? '')

const TABLE = (...rows: string[]) => ['| Id | Branche | État |', '|---|---|---|', ...rows].join('\n')

const MIXED: Scene = {
  state: TABLE('| E1 | `feat/one` | en cours |', '| E6 | `feat/six` | mergé (`6666666`) |', '| E7 | `feat/seven` | en cours |'),
  notes: {
    'E1.md': '# E1 first\n\nThe one in the table.\n',
    'E2.md': '# E2 proved\n\nWhat was done.\n\nMerged: 2222222, 2026-01-02 (E2a)\n',
    'E3.md': '# E3 half\n\nMerged: 3333333, 2026-01-03\n\n- [ ] one thing left\n',
    'E4.md': '# E4 doubtful\n\nMerged: 4444444, 2026-01-04\n\n- [?] maybe\n',
    'E5.md': '# E5 silent\n\nSome notes.\n',
    'E6.md': '# E6 merged row\n\n- [ ] an open box\n',
    'E7-bis.review-1.md': '# review\n',
  },
  log: [
    logLine('8888888', 18, 'merge: something alone'),
    logLine('6666666', 16),
    logLine('4444444', 14),
    logLine('3333333', 13),
    logLine('2222222', 12),
  ],
  ancestors: ['6666666'],
}

for (const surface of SURFACES) {
  test(`U1 each group in its order, one line per mission, folded but Finished (${surface})`, async ($, on) => {
    await start($, on, MIXED)
    const ui = await board($, surface)

    // In progress, then Finished latest first; a merged row keeps its open box.
    expect(await opens(ui)).toEqual(['E1', 'E7', 'E6', 'E4', 'E2'])
    const folds = (await keys(ui)).filter(key => key.startsWith('fold:history:'))
    expect(folds).toEqual(['fold:history:open', 'fold:history:none', 'fold:history:others'])
    expect(await shows(ui, /something alone/)).toBe(false)

    await press(ui, 'fold:history:open')
    await press(ui, 'fold:history:none')
    await press(ui, 'fold:history:others')
    expect(await opens(ui)).toEqual(['E1', 'E7', 'E6', 'E4', 'E2', 'E3', 'E5'])
    expect(await labelOf(ui, 'E2')).toBe('E2 proved · Merged · Jan 12 · E2a')
    expect(await labelOf(ui, 'E3')).toBe('E3 half · Jan 13')
    expect(await labelOf(ui, 'E5')).toBe('E5 silent · notes changed Jan 1')
    expect(await shows(ui, /^something alone$/)).toBe(true)
    expect(await shows(ui, /^Reading notes…$/)).toBe(false)
    await ui.unmount()
  })
}

test('U2 a Merged: line of a hash git does not know says so', async ($, on) => {
  await start($, on, { notes: { 'E2.md': '# E2\n\nMerged: 9999999, 2026-02-03\n' }, log: [logLine('2222222', 12)] })
  const ui = await board($)

  expect(await labelOf(ui, 'E2')).toBe('E2 · Merged · Feb 3 · not among the merges read')
  await ui.unmount()
})

test('U3 the caps of the merges and of the notes are said', async ($, on) => {
  const notes = Object.fromEntries(Array.from({ length: 201 }, (_, index) => [`E${index + 100}.md`, '# n\n']))
  const log = Array.from({ length: 501 }, (_, index) => logLine(`a${String(index).padStart(6, '0')}`, 3))
  await start($, on, { notes, log })
  const ui = await board($)

  expect(await shows(ui, /^Only the 500 latest merges are read$/)).toBe(true)
  expect(await shows(ui, /^Only the 200 notes changed last are read$/)).toBe(true)
  await ui.unmount()
})

test('U3b a notes file over the read limit is said, and still listed', async ($, on) => {
  const seen = await start($, on, {
    notes: { 'E2.md': '# E2\n', 'E3.md': `# E3\n${'x'.repeat(4 * 1024 * 1024)}` },
  })
  const ui = await board($)

  expect(seen.reads).toEqual(['E2.md'])
  expect(await shows(ui, /^Too large to read: 1 notes file$/)).toBe(true)
  await press(ui, 'fold:history:none')
  expect(await labelOf(ui, 'E3')).toBe('E3 · notes changed Jan 1 · notes could not be read')
  await ui.unmount()
})

test('U4 a failed git read is said, and the history stays', async ($, on) => {
  await start($, on, { notes: { 'E2.md': '# E2\n\nMerged: 2222222, 2026-01-02\n' }, isLogBroken: true })
  const ui = await board($)

  expect(await shows(ui, /^Merges could not be read$/)).toBe(true)
  expect(await labelOf(ui, 'E2')).toBe('E2 · Merged · Jan 2')
  await ui.unmount()
})

test('U5 nothing is read on another tab, and an unchanged file is not read twice', async ($, on) => {
  const seen = await start($, on, { notes: { 'E2.md': '# E2\n' } })
  const ui = await $.ui.mount(pane('desktop', 160))
  await press(ui, 'tab:usage')
  await seen.clock.advance(120_000)
  await settle()
  expect(seen.reads).toEqual([])
  expect(seen.logs).toEqual([])

  await press(ui, 'tab:missions')
  expect(seen.reads).toEqual(['E2.md'])
  const passes = seen.logs.length
  await press(ui, 'tab:cockpit')
  await press(ui, 'tab:missions')
  await seen.clock.advance(30_000)
  await settle()
  expect(seen.logs.length).toBeGreaterThan(passes)
  expect(seen.reads).toEqual(['E2.md'])
  await ui.unmount()
})

test('U6 more than 25 files take two passes, and the screen says so meanwhile', async ($, on) => {
  const notes = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`E${index + 10}.md`, '# n\n']))
  const seen = await start($, on, { notes })
  const ui = await board($)

  expect(seen.reads).toHaveLength(25)
  expect(await shows(ui, /^Reading notes…$/)).toBe(true)
  expect(await shows(ui, /^No result recorded/)).toBe(false)

  await seen.clock.advance(30_000)
  await settle()
  expect(seen.reads).toHaveLength(30)
  expect(new Set(seen.reads).size).toBe(30)
  expect(await shows(ui, /^Reading notes…$/)).toBe(false)
  expect((await ui.find({ key: 'fold:history:none' })) !== undefined).toBe(true)
  await ui.unmount()
})

test('U7 without a state table the notes are listed; the message is for none', async ($, on) => {
  await start($, on, { state: '# State\n', notes: { 'E2.md': '# E2\n\nMerged: 2222222, 2026-01-02\n' } })
  const ui = await board($)

  expect(await opens(ui)).toEqual(['E2'])
  expect(await shows(ui, /^No mission table in the state file\.$/)).toBe(false)
  await ui.unmount()
})

test('U7b without a state table nor notes, the message stays', async ($, on) => {
  await start($, on, { state: '# State\n', notes: {} })
  const ui = await board($)

  expect(await shows(ui, /^No mission table in the state file\.$/)).toBe(true)
  await ui.unmount()
})

test('U8 while git is unread the rows wait and a Merged: line still shows', async ($, on) => {
  await start($, on, {
    state: TABLE('| E1 | `feat/one` | en cours |'),
    notes: {
      'E2.md': '# E2\n\nMerged: 2222222, 2026-01-02\n',
      'E3.md': '# E3\n\nfusionné en `3333333`.\n',
    },
    log: [logLine('3333333', 13)],
    isStatusBroken: true,
  })
  const ui = await board($)

  expect(await shows(ui, /^The missions could not be read\./)).toBe(true)
  expect(await opens(ui)).toEqual(['E2'])
  expect(await shows(ui, /^No result recorded/)).toBe(false)
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`U9 a mission outside the table opens on its notes, merges and reviews (${surface})`, async ($, on) => {
    const seen = await start($, on, {
      state: TABLE('| E1 | `feat/one` | en cours |'),
      notes: {
        'E2.md': '# E2 proved\n\nWhat was done.\n\n## Decisions\n\n- keep it\n\nMerged: 2222222, 2026-01-02 (E2a)\n',
        'E2.review-1.md': '# review\n\n## Risks\n\n- a risk\n',
      },
      log: [logLine('2222222', 12)],
    })
    const ui = await board($, surface)
    const release = seen.hold()

    // The press returns once the text is read: not awaited while it waits.
    const pressed = ui.press({ key: 'open:E2' })
    await settle()
    expect(await shows(ui, /^Reading notes…$/)).toBe(true)
    release()
    await pressed
    await settle()

    expect(await shows(ui, /^Reading notes…$/)).toBe(false)
    expect(await shows(ui, /^E2 proved$/)).toBe(true)
    expect(await shows(ui, /^What was done\.$/)).toBe(true)
    expect(await shows(ui, /^Merged · Jan 12 · E2a$/)).toBe(true)
    expect(await shows(ui, /^2222222 · Jan 12 · E2a$/)).toBe(true)
    expect(await shows(ui, /not in the state file/)).toBe(false)
    expect((await keys(ui)).filter(key => key.startsWith('mission:tab:runs'))).toEqual([])
    await press(ui, 'mission:tab:notes:E2')
    expect(await shows(ui, /keep it/)).toBe(true)
    await press(ui, 'mission:tab:review:E2')
    expect(await shows(ui, /a risk/)).toBe(true)
    await ui.unmount()
  })
}

test('U10 a notes file gone before its mission is opened is said', async ($, on) => {
  const seen = await start($, on, { notes: { 'E2.md': '# E2\n\nMerged: 2222222, 2026-01-02\n' } })
  const ui = await board($)
  delete seen.files[`${ROOT}/notes/E2.md`]

  await press(ui, 'open:E2')
  expect(await shows(ui, /^The notes file is gone or could not be read\.$/)).toBe(true)
  await ui.unmount()
})

// Every text on screen, in order.
const screen = async (ui: Mounted) =>
  JSON.stringify([await ui.findAll({ type: 'Text' }), await ui.findAll({ type: 'Button' })])

for (const tab of ['cockpit', 'usage'] as const) {
  test(`U11 the ${tab} draws the same with or without notes that have no row`, async ($, on) => {
    const seen = await start($, on, { ...MIXED, notes: { 'E1.md': MIXED.notes['E1.md'] } })
    const ui = await board($)
    await press(ui, `tab:${tab}`)
    const before = await screen(ui)

    for (const name of ['E2.md', 'E3.md', 'E4.md', 'E5.md']) {
      seen.files[`${ROOT}/notes/${name}`] = MIXED.notes[name]
    }
    await press(ui, 'tab:missions')
    expect(await opens(ui)).toContain('E2')
    await press(ui, `tab:${tab}`)
    expect(await screen(ui)).toBe(before)
    await ui.unmount()
  })
}
