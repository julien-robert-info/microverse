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
  // What `git log` without `--merges` answers.
  commits?: string[]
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
  // A missing file or folder fails, as on disk.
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

      if (scene.isLogBroken) {
        return run('', 128)
      }

      return run(((e.argv.includes('--merges') ? scene.log : scene.commits) ?? []).join('\n'))
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'merge-base') {
      return run('', (scene.ancestors ?? []).includes(must(e.argv[3])) ? 0 : 1)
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

const settle = () => wait(30)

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

const mixedNote = (name: string) => must(MIXED.notes[name]) 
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

test('U7b without a state table nor notes, a project says it records no mission', async ($, on) => {
  await start($, on, { state: '# State\n', notes: {} })
  const ui = await board($)

  expect(await shows(ui, /^No mission recorded here\.$/)).toBe(true)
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
      log: [logLine('2222222', 12, 'merge: the work')],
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
    expect(await shows(ui, /^2222222 · Jan 12 · the work · E2a$/)).toBe(true)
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
    const seen = await start($, on, { ...MIXED, notes: { 'E1.md': mixedNote('E1.md') } })
    const ui = await board($)
    await press(ui, `tab:${tab}`)
    const before = await screen(ui)

    for (const name of ['E2.md', 'E3.md', 'E4.md', 'E5.md']) {
      seen.files[`${ROOT}/notes/${name}`] = mixedNote(name)
    }
    await press(ui, 'tab:missions')
    expect(await opens(ui)).toContain('E2')
    await press(ui, `tab:${tab}`)
    expect(await screen(ui)).toBe(before)
    await ui.unmount()
  })
}

const ANSWERS = 'answered-questions.md'
const RESULT: Scene = {
  state: TABLE('| E1 | `feat/one` | mergé (`6666666`) |', '| E7 | `feat/seven` | en cours |'),
  notes: {
    'E1.md': '# E1 first\n\nMerged: 2222222, 2026-01-02 (E1a)\nMerged: 9999999, 2026-01-01\n',
    'E7.md': '# E7 seventh\n\nNothing yet.\n',
  },
  log: [logLine('6666666', 16, 'merge: the whole'), logLine('2222222', 12, 'merge: a part')],
  ancestors: ['6666666'],
}

const textsOf = async (ui: Mounted) =>
  (await ui.findAll({ type: 'Text' })).map(one => one.text)

for (const surface of SURFACES) {
  test(`R2 a mission of the table lists its merges, latest first (${surface})`, async ($, on) => {
    await start($, on, RESULT)
    const ui = await board($, surface)
    await press(ui, 'open:E1')

    const lines = (await textsOf(ui)).filter(text => /^[0-9a-f]{7} · /.test(text))
    expect(lines).toEqual([
      '6666666 · Jan 16 · the whole',
      '2222222 · Jan 12 · a part · E1a',
      '9999999 · Jan 1 · not among the merges read',
    ])
    expect(await shows(ui, /^Result$/)).toBe(true)
    expect(await shows(ui, /^No result recorded$/)).toBe(false)
    await ui.unmount()
  })
}

test('R2 No result recorded once notes and git are read and nothing is attributed', async ($, on) => {
  await start($, on, RESULT)
  const ui = await board($)
  await press(ui, 'open:E7')

  expect(await shows(ui, /^No result recorded$/)).toBe(true)
  await ui.unmount()
})

test('R2 a failed git read never says that nothing was delivered', async ($, on) => {
  await start($, on, { ...RESULT, isLogBroken: true })
  const ui = await board($)
  await press(ui, 'open:E7')

  expect(await shows(ui, /^Merges could not be read$/)).toBe(true)
  expect(await shows(ui, /^No result recorded$/)).toBe(false)
  await ui.unmount()
})

test('R2 while notes are still to read the result is not decided', async ($, on) => {
  const notes = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`E${index + 10}.md`, '# n\n']))
  await start($, on, { state: TABLE('| E10 | `feat/x` | en cours |'), notes })
  const ui = await board($)
  await press(ui, 'open:E10')

  expect(await shows(ui, /^Reading notes…$/)).toBe(true)
  expect(await shows(ui, /^No result recorded$/)).toBe(false)
  await ui.unmount()
})

const QUESTIONS: Scene = {
  state: [
    TABLE('| E2 | `feat/two` | en cours |'),
    '',
    '## Questions',
    '',
    '- Q10 (notes/E2.md) : still open',
    '- Answered: Q11 (notes/E2.md)',
    '',
  ].join('\n'),
  notes: {
    'E2.md': [
      '# E2 second',
      '',
      '### Q4. Which way?',
      '### Q5. Second one?',
      '### Q6. Third one?',
      '### Q10. Pending one?',
      '### Q11. Lost one?',
      '',
    ].join('\n'),
    [ANSWERS]: [
      '- Q3 (notes/E2.md) : a (2026-01-05)',
      '- Q4 (2026-01-05): someone picks b',
      '- Q5 a, Q6 b (2026-01-05, someone) : both at once',
      '- Q7 (notes/E2.md, 2026-01-06):c, unlike Q9',
      '  carried on',
      '- Q8 (notes/E2c.md) : of another file',
      '',
    ].join('\n'),
  },
  log: [],
}

test('R3 the questions of a mission and what was answered, as written', async ($, on) => {
  await start($, on, QUESTIONS)
  const ui = await board($)
  await press(ui, 'open:E2')

  const texts = await textsOf(ui)
  const from = texts.indexOf('Questions and answers')
  expect(from).toBeGreaterThan(-1)
  expect(texts.slice(from + 1, from + 13)).toEqual([
    'Q3',
    'a (2026-01-05)',
    'Q4 Which way?',
    'someone picks b',
    'Q5 Second one?',
    'Answer not recorded',
    'Q6 Third one?',
    'Answer not recorded',
    'Q7',
    'c, unlike Q9\ncarried on',
    'Q11 Lost one?',
    'Answer not recorded',
  ])
  // Q10 is only where it is answered; no other file's question is shown.
  expect(texts.filter(text => /^Q(8|9|10)( |$)/.test(text))).toEqual(['Q10'])
  await ui.unmount()
})

test('R3 a line citing the mission notes wins over one of the same number elsewhere', async ($, on) => {
  await start($, on, {
    ...QUESTIONS,
    notes: {
      ...QUESTIONS.notes,
      [ANSWERS]: '- Q4 (notes/E9.md) : of the other\n- Q4 (notes/E2.md) : of this one\n',
    },
  })
  const ui = await board($)
  await press(ui, 'open:E2')

  expect(await shows(ui, /^of this one$/)).toBe(true)
  expect(await shows(ui, /^of the other$/)).toBe(false)
  await ui.unmount()
})

test('R2 a mission opens with no notes folder', async ($, on) => {
  await start($, on, { state: TABLE('| E7 | `feat/seven` | en cours |'), notes: {}, log: [] })
  const ui = await board($)
  await press(ui, 'open:E7')

  expect(await shows(ui, /^No result recorded$/)).toBe(true)
  expect(await shows(ui, /Questions and answers|could not be read|^Reading notes…$/)).toBe(false)
  await ui.unmount()
})

test('R3 no answers file and no block draws no section and no error', async ($, on) => {
  await start($, on, RESULT)
  const ui = await board($)
  await press(ui, 'open:E1')

  expect(await shows(ui, /^Result$/)).toBe(true)
  expect(await shows(ui, /Questions and answers|answered questions/)).toBe(false)
  await ui.unmount()
})

test('R3 an answers file over the read limit is said, not taken as no answer', async ($, on) => {
  const seen = await start($, on, {
    ...QUESTIONS,
    notes: { ...QUESTIONS.notes, [ANSWERS]: `- Q4 : b\n${'x'.repeat(4 * 1024 * 1024)}` },
  })
  const ui = await board($)
  await press(ui, 'open:E2')

  expect(seen.reads).not.toContain(ANSWERS)
  expect(await shows(ui, /^The answered questions could not be read$/)).toBe(true)
  expect(await shows(ui, /^Answer not recorded$/)).toBe(false)
  await ui.unmount()
})

test('R6 the answers are read when a detail opens, again only once the file moved', async ($, on) => {
  const seen = await start($, on, QUESTIONS)
  const ui = await board($)
  const count = () => seen.reads.filter(name => name === ANSWERS).length
  expect(count()).toBe(0)

  await press(ui, 'open:E2')
  expect(count()).toBe(1)
  await press(ui, 'open:E2')
  await seen.clock.advance(60_000)
  await settle()
  expect(count()).toBe(1)

  seen.files[`${ROOT}/notes/${ANSWERS}`] = '- Q4 : changed\n'
  await press(ui, 'open:E2')
  expect(count()).toBe(2)
  expect(await shows(ui, /^changed$/)).toBe(true)
  await ui.unmount()
})

test('R6 a detail opened from the Cockpit reads the history once, and says so meanwhile', async ($, on) => {
  const seen = await start($, on, {
    ...RESULT,
    state: TABLE('| E7 | `feat/seven` | en cours |'),
    notes: { 'E7.md': '# E7 seventh\n\nMerged: 2222222, 2026-01-02\n', 'E8.md': '# E8\n', [ANSWERS]: '- Q4 (notes/E7.md) : b\n' },
  })
  const ui = await $.ui.mount(pane('desktop', 160))
  const release = seen.hold()
  const pressed = ui.press({ key: 'open:E7' })
  await settle()
  expect(await shows(ui, /^Reading notes…$/)).toBe(true)
  expect(await shows(ui, /^No result recorded$/)).toBe(false)
  release()
  await pressed
  await settle()

  expect(await shows(ui, /^2222222 · Jan 12 · a part$/)).toBe(true)
  expect(await shows(ui, /^Q4$/)).toBe(true)
  expect(await shows(ui, /^Reading notes…$/)).toBe(false)
  const passes = seen.logs.length
  await seen.clock.advance(120_000)
  await settle()
  expect(seen.logs.length).toBe(passes)
  await ui.unmount()
})

const SEARCH: Scene = {
  state: TABLE('| E33 | `feat/thirty` | en cours |', '| E6 | `feat/six` | mergé (`6666666`) |'),
  notes: {
    'E33.md': '# E33 the table one\n\nMerged: 3333333, 2026-01-03 (E33f)\n',
    'E6.md': '# E6 merged row\n',
    'E40.md': '# E40 Éléments détaillés\n\nMerged: 4444444, 2026-01-04 (E40b)\n',
    'E41.md': '# E41 half elements\n\nMerged: 1111111, 2026-01-01\n\n- [ ] left\n',
    'E42.md': '# E42 silent\n',
    ...Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [
        `E${index + 50}.md`,
        `# E${index + 50} filler\n\nMerged: aaaa${index + 100}, 2026-02-${String(index + 1).padStart(2, '0')}\n`,
      ]),
    ),
  },
  log: [logLine('6666666', 6, 'merge: six')],
  ancestors: ['6666666'],
}

const type = async (ui: Mounted, text: string) => {
  await ui.input({ key: 'mission:search', text, kind: 'change' })
  await settle()
}

for (const surface of SURFACES) {
  test(`R4 search by Id, sub-mission Id and title, whatever the group, fold or page (${surface})`, async ($, on) => {
    const seen = await start($, on, SEARCH)
    const ui = await board($, surface)
    // Beyond the first page and inside folded groups.
    expect(await opens(ui)).not.toContain('E40')
    expect(await opens(ui)).not.toContain('E42')
    const read = [seen.reads.length, seen.logs.length]

    await type(ui, 'E33f')
    expect(await opens(ui)).toEqual(['E33'])
    await type(ui, 'e40B')
    expect(await opens(ui)).toEqual(['E40'])
    await type(ui, 'ELEMENTS')
    expect(await opens(ui)).toEqual(['E40', 'E41'])
    expect(await labelOf(ui, 'E40')).toContain(' · Merged · ')
    expect(await labelOf(ui, 'E41')).toContain(' · Still open · ')
    await type(ui, 'silent')
    expect(await opens(ui)).toEqual(['E42'])
    expect(await labelOf(ui, 'E42')).toContain(' · No result recorded · ')
    await type(ui, 'merged ROW')
    expect(await opens(ui)).toEqual(['E6'])
    expect(await shows(ui, /^Matches$/)).toBe(true)
    expect([seen.reads.length, seen.logs.length]).toEqual(read)

    // More matches than a page holds: all are drawn.
    await type(ui, 'e')
    expect(await opens(ui)).toHaveLength(25)

    await type(ui, 'nothing like it')
    expect(await opens(ui)).toEqual([])
    expect(await shows(ui, /^No mission matches "nothing like it"\.$/)).toBe(true)

    await press(ui, 'mission:search:clear')
    expect(await shows(ui, /^Matches$/)).toBe(false)
    expect(await opens(ui)).toContain('E33')
    expect(await keys(ui)).not.toContain('mission:search:clear')
    await ui.unmount()
  })
}

test('R4 the search is not stored with the preferences', async ($, on) => {
  const stored: string[] = []
  on('store.set', (_, e, next) => {
    stored.push(JSON.stringify(e))

    return next(e)
  })
  await start($, on, SEARCH)
  const ui = await board($)
  await type(ui, 'findme')

  expect(stored.filter(entry => entry.includes('findme'))).toEqual([])
  await ui.unmount()
})

const many = (count: number, prefix: string, subject: string) =>
  Array.from({ length: count }, (_, index) =>
    logLine(`${prefix}${String(index).padStart(6, '0')}`, 28 - index, `${subject} ${index}`),
  )

for (const surface of SURFACES) {
  test(`R5 a project with no mission shows its last 20 merges (${surface})`, async ($, on) => {
    // No state file and no notes folder.
    const seen = await start($, on, { notes: {}, log: many(21, 'a', 'merge: change'), commits: many(2, 'b', 'commit') })
    const ui = await board($, surface)

    expect(await shows(ui, /^No mission recorded here\.$/)).toBe(true)
    expect(await shows(ui, /^Recent merges$/)).toBe(true)
    expect(await shows(ui, /^change 0$/)).toBe(true)
    expect(await shows(ui, /^change 19$/)).toBe(true)
    expect(await shows(ui, /^change 20$/)).toBe(false)
    expect(await shows(ui, /^Jan 28$/)).toBe(true)
    expect(await shows(ui, /No mission table|Other merges|commit \d/)).toBe(false)
    expect(seen.logs.filter(line => !line.includes('--merges'))).toEqual([])
    await ui.unmount()
  })
}

test('R5 with zero merges the last commits are listed instead', async ($, on) => {
  const seen = await start($, on, { notes: {}, log: [], commits: many(2, 'b', 'commit') })
  const ui = await board($)

  expect(await shows(ui, /^No mission recorded here\.$/)).toBe(true)
  expect(await shows(ui, /^Recent commits$/)).toBe(true)
  expect(await shows(ui, /^commit 1$/)).toBe(true)
  expect(await shows(ui, /^Recent merges$/)).toBe(false)
  expect(seen.logs.some(line => line.includes('-n 20') && !line.includes('--merges'))).toBe(true)
  await ui.unmount()
})

test('R5 a failed git read is said and never falls back to commits', async ($, on) => {
  const seen = await start($, on, { notes: {}, isLogBroken: true, commits: many(2, 'b', 'commit') })
  const ui = await board($)

  expect(await shows(ui, /^No mission recorded here\.$/)).toBe(true)
  expect(await shows(ui, /^Merges could not be read$/)).toBe(true)
  expect(await shows(ui, /^Recent (merges|commits)$/)).toBe(false)
  expect(seen.logs.filter(line => !line.includes('--merges'))).toEqual([])
  await ui.unmount()
})

test('R5 while notes are still to read nothing is concluded', async ($, on) => {
  const notes = Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`E${index + 10}.md`, '# n\n']))
  const seen = await start($, on, { notes, log: [], commits: many(2, 'b', 'commit') })
  const ui = await board($)

  expect(await shows(ui, /^Reading notes…$/)).toBe(true)
  expect(await shows(ui, /No mission recorded here|Recent commits/)).toBe(false)
  expect(seen.logs.filter(line => !line.includes('--merges'))).toEqual([])
  await ui.unmount()
})

test('R5 a state file that could not be read is not a project without missions', async ($, on) => {
  await start($, on, { state: 'x'.repeat(4 * 1024 * 1024 + 1), notes: {}, log: many(2, 'a', 'merge: change') })
  const ui = await board($)

  expect(await shows(ui, /No mission recorded here|Recent merges/)).toBe(false)
  await ui.unmount()
})
