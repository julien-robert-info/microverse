import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { EngineInterface, PromptSubmitInput } from 'claude-code'

import { lookFor, lookOf, withLook } from '../kit'
import {
  counterText,
  fillAnswer,
  freeText,
  openQuestionId,
  parseBlocks,
  parseStateQuestions,
  renderQuestionDetail,
  renderQuestions,
  sizeOfSvg,
} from '../questions'
import { type Mounted, must, partial, wait } from './fakes'

type Kit = Parameters<TestBody>

const pane = (surface: 'terminal' | 'desktop' | 'mobile', bodyColumns: number, offset = 0) =>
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
      scroll: { offset, bodyRows: 30 },
      view: {},
    },
  }) as const

const SURFACES = ['terminal', 'desktop'] as const
const WIDE = 140
const ROOT = '/work/demo'
const START = 1_767_000_000_000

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

const status = () =>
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
  })

type Fill = { text: string; mode: string | undefined }
type Sent = { text: string; asUser?: boolean; consent?: string; origin?: unknown; turnId?: string }

// The engine resolves a path against the host (a drive letter and backslashes
// on Windows): files are keyed by their POSIX spelling.
const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')

// A field of a stored value that a hook only knows as `unknown`.
const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined

// The world under the board: the files by POSIX path (mutable, a test changes
// the state file), the prompt box and what was written to it.
const world = (on: Kit[1], initial: Record<string, string>) => {
  const files: Record<string, string> = Object.fromEntries(
    Object.entries(initial).map(([name, text]) => [`${ROOT}/${name}`, text]),
  )
  const box = {
    draft: '',
    isBroken: false,
    fills: [] as Fill[],
    result: { isFilled: true } as { isFilled: boolean; refusal?: string },
    reads: 0,
    // A release that only fills, unless a test says otherwise; `null` cannot
    // be read.
    version: '2.1.306' as string | null,
    // Every message that reached the engine, and how it answers.
    sends: [] as Sent[],
    submit: undefined as ((e: Sent) => Promise<unknown> | unknown) | undefined,
    // What happens in the session while the box is read or written, once.
    onRead: undefined as (() => Promise<void>) | undefined,
    onFill: undefined as (() => Promise<void>) | undefined,
    status: 'busy' as 'busy' | 'idle',
    isPaneOpen: false,
  }

  on('session.version', () => {
    if (box.version === null) {
      throw new Error('no version')
    }

    return { value: { version: box.version } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.SessionStart', () => ({}) as never)
  on('session.root', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({ value: e.path.endsWith('profile.json') || norm(e.path) in files }))
  on('fs.stat', (_, e) => {
    if (box.isBroken && e.path.endsWith('CLAUDE.local.md')) {
      throw new Error('locked')
    }

    return { value: { kind: 'file', size: (files[norm(e.path)] ?? '').length, mtimeMs: 7, isLink: false } }
  })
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
  on('ui.panes', () => ({ value: box.isPaneOpen ? [{ id: 'microverse-board' }] : [] }) as never)
  on('ui.status', () => ({ value: undefined }))
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(e.text)

    return { value: undefined }
  })
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({ value: [] }))
  on('process.run', (_, e) =>
    e.argv[0] === 'git' && e.argv[1] === 'worktree'
      ? run(`worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`)
      : e.argv[1]?.endsWith('statusline.js') === true
        ? run('')
        : run(status()),
  )
  on('session.info', () => ({ value: { state: { status: box.status } } }) as never)
  on('prompt.read', async () => {
    box.reads += 1
    const meanwhile = box.onRead
    box.onRead = undefined
    await meanwhile?.()

    return { value: { text: box.draft, cursor: box.draft.length } }
  })
  on('prompt.fill', async (_, e) => {
    const meanwhile = box.onFill
    box.onFill = undefined
    await meanwhile?.()
    box.fills.push({ text: e.text, mode: e.mode })
    if (box.result.isFilled) {
      box.draft = e.text
    }

    return { text: e.text, cursor: e.text.length, ...box.result } as never
  })
  // The box is emptied by the send, after the hooks ran.
  on('prompt.submit', (_, e) => {
    const sent = e as unknown as Sent
    box.sends.push(sent)
    if (box.submit !== undefined) {
      return box.submit(sent) as never
    }
    box.draft = ''

    return e
  })
  const clock = mock.clock(on, { now: START })

  return { files, box, clock, logs }
}

const settle = () => wait(30)

const start = async ($: Kit[0], on: Kit[1], initial: Record<string, string>) => {
  const seen = world(on, initial)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await settle()

  return seen
}

const shows = async (ui: Mounted, text: RegExp) =>
  (await ui.find({ type: 'Text', text })) !== undefined

// The list shows the options of one question: the one `key` is about is opened
// first, when another is.
const focusFor = async (ui: Mounted, key: string) => {
  const id = /^(?:answer:(Q\d+):[a-z]|open:question:(Q\d+))$/.exec(key)
  const focus = `focus:${id?.[1] ?? id?.[2]}`
  if (id !== null && (await ui.find({ key: focus })) !== undefined) {
    await ui.press({ key: focus })
    await settle()
  }
}

const has = async (ui: Mounted, key: string) => {
  await focusFor(ui, key)

  return (await ui.find({ key })) !== undefined
}

const press = async (ui: Mounted, key: string) => {
  await focusFor(ui, key)
  await ui.press({ key })
  await settle()
}

// The detail of a question is opened from the one of its mission.
const openDetailOf = async (ui: Mounted, mission: string, id: string) => {
  for (const key of [`open:${mission}`, `mission:answer:${id}`]) {
    await ui.press({ key })
    await settle()
  }
}

const MISSIONS = ['| Id | Branch | State |', '| --- | --- | --- |', ...['E9', 'E10', 'E11', 'E12'].map(id => `| ${id} | — | open |`), '', ''].join('\n')

// Where a question's answer stands, as its card says it; absent when not sent.
const stateShown = async (ui: Mounted, id: string) => (await ui.find({ key: `state:${id}` }))?.text

const STATE = (...bullets: string[]) =>
  ['# État', '', '## Questions à Alex', '', ...bullets, '', '## Suite', '', '- Q99 hors section', ''].join('\n')

const BLOCK = (id: string, lines: string[] = []) =>
  [
    '# E9',
    '',
    `### ${id}. Which format?`,
    '',
    'First paragraph of context.',
    '',
    'Second paragraph.',
    '',
    '- **a.** Fixed : one rule for every question',
    '- **b.** Free : each rick writes its own',
    '- **c.** None : keep today',
    '',
    ...lines,
    '',
    '## Next section',
  ].join('\n')

const RECOMMENDED = ['**Recommandation : a.** Simplest.', '', '**Attend :** the report of M14.']

const M10 = STATE(
  '- Répondues le 2026-10-28 : Q34 d, Q35 oui',
  '- En attente : rien',
  '- Push mobile : à tester sur le téléphone',
  '- Q37 (notes/E9.md) : choisir le format',
)

for (const surface of SURFACES) {
  test(`T1 the M10 state file gives one pending question and reads the answers (${surface})`, async ($, on) => {
    await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await shows(ui, /^1 question for you$/)).toBe(true)
    expect(await has(ui, 'open:question:Q37')).toBe(true)
    expect(await shows(ui, /rien|Push mobile|Q99/)).toBe(false)
    expect(await shows(ui, /^▸ Answered \(2\)$/)).toBe(true)
    await press(ui, 'fold:answered')
    expect(await shows(ui, /^Q35 oui · 2026-10-28$/)).toBe(true)
    expect(await shows(ui, /^Q34 d · 2026-10-28$/)).toBe(true)
    await ui.unmount()
  })

  test(`T2 a D-1 block gives options a, b, c, the recommended one and what it waits on (${surface})`, async ($, on) => {
    await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    // The whole tile is the button.
    expect((await ui.find({ key: 'answer:Q37:a' }))?.text).toContain('Fixed')
    expect((await ui.find({ key: 'answer:Q37:b' }))?.text).toContain('Free')
    expect(await shows(ui, /^Fixed$/)).toBe(true)
    expect(await has(ui, 'answer:Q37:c')).toBe(true)
    await press(ui, 'open:question:Q37')
    expect(await shows(ui, /^Recommended$/)).toBe(true)
    expect(await shows(ui, /^Fixed$/)).toBe(true)
    expect(await shows(ui, /^Free$/)).toBe(true)
    expect(await shows(ui, /^one rule for every question$/)).toBe(true)
    expect(await shows(ui, /^Waits on: the report of M14\.$/)).toBe(true)
    expect(await shows(ui, /^Mission E9$/)).toBe(true)
    expect(await shows(ui, /^• notes\/E9\.md$/)).toBe(true)
    // The rest unfolds in the card, without what it already says.
    expect(await shows(ui, /^Why it is asked$/)).toBe(false)
    expect(await ui.findAll({ type: 'Text', text: /^First paragraph of context\.$/ })).toHaveLength(1)
    expect(await ui.findAll({ type: 'Text', text: /^Second paragraph\.$/ })).toHaveLength(1)
    await press(ui, 'open:question:Q37')
    expect(await shows(ui, /^Second paragraph\.$/)).toBe(false)
    expect(await shows(ui, /^First paragraph of context\.$/)).toBe(true)
    await ui.unmount()
  })

  test(`T3 a block without a recommendation marks no option (${surface})`, async ($, on) => {
    await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37') })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect((await ui.find({ key: 'answer:Q37:a' }))?.text).toContain('Fixed')
    await press(ui, 'open:question:Q37')
    expect(await shows(ui, /^recommended$/i)).toBe(false)
    expect(await shows(ui, /^Waits on/)).toBe(false)
    await ui.unmount()
  })

  test(`T4 without a block the bullet stays and only a free answer is offered (${surface})`, async ($, on) => {
    await start($, on, { 'CLAUDE.local.md': STATE('- Q37 (notes/E9.md) : choisir le format') })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await has(ui, 'answer:Q37:a')).toBe(false)
    await press(ui, 'open:question:Q37')
    expect(await shows(ui, /^No block found for this question/)).toBe(true)
    expect(await shows(ui, /^choisir le format$/)).toBe(true)
    expect(await has(ui, 'free:Q37')).toBe(true)
    await ui.unmount()
  })

  test(`T4b a bullet with no file finds its block in the notes at detail open only (${surface})`, async ($, on) => {
    await start($, on, {
      'CLAUDE.local.md': STATE('- Q37 : choisir le format'),
      'notes/E9.md': BLOCK('Q37', RECOMMENDED),
    })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await has(ui, 'answer:Q37:a')).toBe(false)
    await press(ui, 'open:question:Q37')
    expect(await shows(ui, /^Recommended$/)).toBe(true)
    expect(await has(ui, 'answer:Q37:a')).toBe(true)
    await ui.unmount()
  })

  test(`T5 a pick then the fill write exactly "Q37 a", the pick alone writes nothing (${surface})`, async ($, on) => {
    const { box } = await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await has(ui, 'send:answers')).toBe(false)
    await press(ui, 'answer:Q37:a')
    expect(box.fills).toEqual([])
    expect((await ui.find({ key: 'send:answers' }))?.text).toBe('Send 1 answer')
    await press(ui, 'send:answers')
    expect(box.fills).toEqual([{ text: 'Q37 a', mode: 'replace' }])
    expect(await shows(ui, /^1 answer waits in your input box: press Enter there to send it.$/)).toBe(true)
    expect(await has(ui, 'send:answers')).toBe(false)
    expect(await has(ui, 'answer:Q37:a')).toBe(true)
    await ui.unmount()
  })

  test(`T6 a free answer is cleaned of control characters and cut at 500 (${surface})`, async ($, on) => {
    const { box } = await start($, on, { 'CLAUDE.local.md': STATE('- Q37 : choisir le format') })
    const ui = await $.ui.mount(pane(surface, WIDE))

    await press(ui, 'open:question:Q37')
    await ui.input({ key: 'free:Q37', text: `oui\u0007 mais\nplus tard​${'x'.repeat(600)}` })
    await settle()
    expect(box.fills).toEqual([])
    await press(ui, 'send:answers')
    expect(box.fills).toHaveLength(1)
    const text = must(box.fills[0]).text
    expect(text.startsWith('Q37 oui mais plus tard')).toBe(true)
    expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
    expect(text.length).toBe(500)
    await ui.unmount()
  })

  test(`T7 two questions from two files each get their own options (${surface})`, async ($, on) => {
    await start($, on, {
      'CLAUDE.local.md': STATE('- Q37 (notes/E9.md) : un', '- Q38 (notes/E10.md) : deux'),
      'notes/E9.md': BLOCK('Q37', RECOMMENDED),
      'notes/E10.md': [
        '### Q38. Other one?',
        '',
        '- **a.** Yes : go',
        '- **b.** No : stop',
        '',
        '**Recommendation: b.**',
      ].join('\n'),
    })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await shows(ui, /^2 questions for you$/)).toBe(true)
    expect((await ui.find({ key: 'answer:Q37:a' }))?.text).toContain('Fixed')
    await press(ui, 'focus:Q38')
    expect((await ui.find({ key: 'answer:Q38:b' }))?.text).toContain('No')
    expect(await has(ui, 'answer:Q38:c')).toBe(false)
    expect(await has(ui, 'answer:Q37:c')).toBe(true)
    await ui.unmount()
  })

  test(`T8 a block titled Q37 is not taken for Q38, nor a Q3 block for Q37 (${surface})`, async ($, on) => {
    await start($, on, {
      'CLAUDE.local.md': STATE('- Q38 (notes/E9.md) : deux', '- Q37 (notes/E10.md) : un'),
      'notes/E9.md': BLOCK('Q37'),
      'notes/E10.md': BLOCK('Q3'),
    })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await has(ui, 'answer:Q38:a')).toBe(false)
    expect(await has(ui, 'answer:Q37:a')).toBe(false)
    await press(ui, 'open:question:Q38')
    // The scan finds a Q37 block, which is not Q38's.
    expect(await has(ui, 'answer:Q38:a:detail')).toBe(false)
    expect(await shows(ui, /^No block found/)).toBe(true)
    await ui.unmount()
  })

  test(`M10a T4 an immediate double press fills once (${surface})`, async ($, on) => {
    const { box } = await start($, on, TWO)
    const ui = await $.ui.mount(pane(surface, WIDE))

    await press(ui, 'answer:Q96:c')
    await press(ui, 'answer:Q97:a')
    await Promise.all([ui.press({ key: 'send:answers' }), ui.press({ key: 'send:answers' })])
    await settle()
    expect(box.fills).toEqual([{ text: 'Q96 c, Q97 a', mode: 'replace' }])
    await ui.unmount()
  })

  test(`A2 a refused fill is said in the panel and does not mark the question as sent (${surface})`, async ($, on) => {
    const { box } = await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    // The kit's site strips a cause a mocked hook writes (only the engine's own
    // refusals carry one), so the cause reaching the panel here is "unknown".
    box.result = { isFilled: false, refusal: 'dialog' }
    await press(ui, 'answer:Q37:a')
    await press(ui, 'send:answers')
    expect(await shows(ui, /did not take the text/)).toBe(true)
    expect(await has(ui, 'send:answers')).toBe(true)
    expect(await shows(ui, /answer waits in your input box/)).toBe(false)
    box.result = { isFilled: true }
    await press(ui, 'send:answers')
    expect(box.fills.map(one => one.text)).toEqual(['Q37 a', 'Q37 a'])
    expect(await shows(ui, /^1 answer waits in your input box/)).toBe(true)
    await ui.unmount()
  })

  test(`T2 a fill the app did not answer says to check the box (${surface})`, async ($, on) => {
    // The kit strips the cause a mocked hook writes, so the stored "unknown" is
    // read back as the cause only the engine itself can give.
    on('state.get', { key: 'answer' }, async (_, e, next) => {
      const held = await next(e)
      const refusal = fieldOf(fieldOf(held.value?.value, 'value'), 'refusal')
      if (typeof refusal === 'object' && fieldOf(refusal, 'cause') === 'unknown') {
        Object.assign(refusal ?? {}, { cause: 'unanswered' })
      }

      return held
    })
    const { box } = await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    box.result = { isFilled: false, refusal: 'unanswered' }
    await press(ui, 'answer:Q37:a')
    await press(ui, 'send:answers')

    expect(await shows(ui, /^The app did not answer: check your input box before sending again\.$/)).toBe(true)
    await ui.unmount()
  })

  test(`A3 a draft in the input box is never overwritten (${surface})`, async ($, on) => {
    const { box } = await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    box.draft = 'half typed'
    await press(ui, 'answer:Q37:a')
    await press(ui, 'send:answers')
    expect(box.fills).toEqual([])
    expect(await shows(ui, /holds a draft/)).toBe(true)
    box.draft = ''
    await press(ui, 'send:answers')
    expect(box.fills).toEqual([{ text: 'Q37 a', mode: 'replace' }])
    await ui.unmount()
  })

  test(`A4 an answer with nothing printable writes nothing (${surface})`, async ($, on) => {
    const { box } = await start($, on, { 'CLAUDE.local.md': STATE('- Q37 : choisir le format') })
    const ui = await $.ui.mount(pane(surface, WIDE))

    await press(ui, 'open:question:Q37')
    await ui.input({ key: 'free:Q37', text: '\u0007​ \n' })
    await settle()
    expect(box.fills).toEqual([])
    expect(await has(ui, 'send:answers')).toBe(false)
    await ui.unmount()
  })

}

test('the state file bullets: several questions in one bullet, a word as an answer', () => {
  const read = parseStateQuestions(
    STATE('- Q40 et Q41 (notes/E9.md) : deux à la fois', '- Q41 oui', '- Répondu : Q40 non, Q42 b'),
  )

  expect(read.pending.map(one => one.id)).toEqual(['Q41'])
  expect(read.answered.map(one => `${one.id}=${one.answer}`)).toEqual(['Q40=non', 'Q42=b'])
})

test('a file named by a bullet must be a plain name under notes/', () => {
  const read = parseStateQuestions(STATE('- Q40 (notes/../secret.md) : x', '- Q41 (/etc/passwd) : y'))

  expect(read.pending.map(one => one.file)).toEqual([null, null])
})

test('the block parser anchors the number and reads both languages', () => {
  const blocks = parseBlocks(
    [
      '### Q3. Short',
      '',
      '- **a.** One : first',
      '',
      '### Q37. Long',
      '',
      '- **a.** Two : second',
      '',
      '**Recommendation: z.**',
      '',
      '**Waits:** nothing',
    ].join('\n'),
  )

  expect(blocks.map(one => one.id)).toEqual(['Q3', 'Q37'])
  expect(must(blocks[1]).options).toEqual([{ letter: 'a', title: 'Two', effect: 'second' }])
  // A recommended letter that names no option marks nothing.
  expect(must(blocks[1]).recommended).toBeNull()
  expect(must(blocks[1]).waits).toBe('nothing')
})

test('freeText builds one line of at most 500 characters from an Id and clean text', () => {
  expect(freeText('Q37', 'a\r\nb')).toBe('Q37 a b')
  expect(freeText('Q37', '\u0007')).toBeNull()
  expect(freeText('37; rm', 'x')).toBeNull()
  expect(Array.from(freeText('Q37', 'é'.repeat(900)) ?? '')).toHaveLength(500)
})

// ---- Several answers in one message ----------------------------------------

const TWO = {
  'CLAUDE.local.md': MISSIONS + STATE('- Q96 (notes/E9.md) : un', '- Q97 (notes/E10.md) : deux'),
  'notes/E9.md': BLOCK('Q96', RECOMMENDED),
  'notes/E10.md': ['### Q97. Other one?', '', '- **a.** Yes : go', '- **b.** No : stop', '', '**Recommendation: b.**'].join(
    '\n',
  ),
}

const answer = async (ui: Mounted, id: string, letter: string) => {
  await press(ui, `answer:${id}:${letter}`)
  await press(ui, 'send:answers')
}

const texts = (box: { fills: Fill[] }) => box.fills.map(one => one.text)

test('B1 two answers fill one text, in replace mode', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await answer(ui, 'Q97', 'b')
  expect(box.fills).toEqual([
    { text: 'Q96 a', mode: 'replace' },
    { text: 'Q96 a, Q97 b', mode: 'replace' },
  ])
  expect(await shows(ui, /^2 answers wait in your input box: press Enter there to send them\.$/)).toBe(true)
  await ui.unmount()
})

test('B2 a change of mind replaces the answer and keeps the order', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await answer(ui, 'Q96', 'c')
  expect(texts(box)).toEqual(['Q96 a', 'Q96 c'])
  await answer(ui, 'Q97', 'a')
  await answer(ui, 'Q96', 'b')
  expect(texts(box).slice(2)).toEqual(['Q96 c, Q97 a', 'Q96 b, Q97 a'])
  await ui.unmount()
})

test('B3 a typed box is refused and nothing moves', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  box.draft = 'Q96 a, and a few words'
  await answer(ui, 'Q97', 'b')
  expect(texts(box)).toEqual(['Q96 a'])
  expect(await shows(ui, /holds a draft/)).toBe(true)
  expect(await shows(ui, /^1 answer waits/)).toBe(true)
  // The refused pick is kept.
  expect((await ui.find({ key: 'send:answers' }))?.text).toBe('Send 1 answer')
  await ui.unmount()
})

test('B4 the box read back with a line end or a space is still ours', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  box.draft = 'Q96 a \r\n'
  await answer(ui, 'Q97', 'b')
  expect(texts(box)).toEqual(['Q96 a', 'Q96 a, Q97 b'])
  await ui.unmount()
})

test('B5 sending both tokens marks both as sent and clears the list', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await answer(ui, 'Q97', 'b')
  await $.prompt.submit(partial<PromptSubmitInput>({ text: 'Q96 a, Q97 b' }))
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  expect(await stateShown(ui, 'Q97')).toBe('Waiting for the current turn')
  expect(await shows(ui, /answers? waits?/)).toBe(false)
  await ui.unmount()
  expect(box.fills).toHaveLength(2)
})

test('B6 sending one token only leaves the other answerable once the box is empty', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await answer(ui, 'Q97', 'b')
  await $.prompt.submit(partial<PromptSubmitInput>({ text: 'Q96 a' }))
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  expect(await has(ui, 'answer:Q97:b')).toBe(true)
  await answer(ui, 'Q97', 'a')
  expect(texts(box).at(-1)).toBe('Q97 a')
  await ui.unmount()
})

test('B7 a box emptied by hand marks nothing and the next answer starts clean', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  box.draft = ''
  await answer(ui, 'Q97', 'b')
  expect(texts(box)).toEqual(['Q96 a', 'Q97 b'])
  expect(await has(ui, 'state:Q96')).toBe(false)
  await ui.unmount()
})

test('B8 a free answer with a comma and a Q id inside is one token on its own line', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await focusFor(ui, 'answer:Q97:a')
  await ui.input({ key: 'free:Q97', text: 'no, see Q96 b' })
  await settle()
  await press(ui, 'send:answers')
  // The box may hand its line ends back as CRLF: still ours.
  box.draft = 'Q96 a\r\nQ97 no, see Q96 b'
  await answer(ui, 'Q96', 'c')
  expect(texts(box)).toEqual(['Q96 a', 'Q96 a\nQ97 no, see Q96 b', 'Q96 c\nQ97 no, see Q96 b'])
  await ui.unmount()
})

test('B9 a stored value of the first shape (no list, no filled) works', async () => {
  const seen: string[] = []
  const $ = {
    prompt: {
      read: async () => ({ text: '' }),
      fill: async (one: { text: string }) => (seen.push(one.text), { isFilled: true }),
    },
  }
  const out = await fillAnswer($ as never, {}, [
    { question: 'Q96', token: 'Q96 a' },
  ])

  expect(out).toEqual({ refusal: null, answers: [{ question: 'Q96', token: 'Q96 a' }], filled: 'Q96 a' })
  expect(seen).toEqual(['Q96 a'])
})

test('T2 the cause "unanswered" of the engine is kept by the fill', async () => {
  const $ = partial<EngineInterface>({
    prompt: partial<EngineInterface['prompt']>({
      read: async () => ({ text: '', cursor: 0 }),
      fill: async () => ({ isFilled: false, refusal: 'unanswered', text: '', cursor: 0 }),
    }),
  })

  const out = await fillAnswer($, {}, [{ question: 'Q96', token: 'Q96 a' }])

  expect(out).toEqual({ refusal: 'unanswered', answers: [], filled: null })
})

// ---- Figures in a question block (E54 B2) ----------------------------------

const FENCE = '```'
const withFigure = (...body: string[]) =>
  ['### Q50. Which layout?', '', 'Intro.', '', ...body, '', '- **a.** Left : one', '- **b.** Right : two', '', '**Recommendation: b.** why', '', '**Waits:** the brief'].join('\n')
const SVG_OK = '<svg viewBox="0 0 600 40" width="600"><title>Two boxes <b>and</b> an arrow</title><rect width="10" height="10"/></svg>'
const blockOf = (text: string) => must(parseBlocks(text)[0])

test('F1 a fenced text block is kept line for line, the context does not hold it', () => {
  const block = blockOf(withFigure(`${FENCE}text`, '  A --> B', '', 'C   D', FENCE, 'After.'))

  expect(block.figures).toEqual([
    { kind: 'text', lang: 'text', source: '  A --> B\n\nC   D', alt: 'Figure of Q50', at: 1 },
  ])
  expect(block.context).toBe('Intro.\n\nAfter.')
})

test('F2 an option-shaped line in a fenced block is not an option, the real ones are all read', () => {
  const block = blockOf(withFigure(`${FENCE}text`, '- **c.** fake : not an option', '**Waits:** fake', FENCE))

  expect(block.options.map(one => one.letter)).toEqual(['a', 'b'])
  expect(block.recommended).toBe('b')
  expect(block.waits).toBe('the brief')
  expect(must(block.figures[0]).source).toContain('- **c.** fake')
})

test('F3 a heading inside a fenced block neither cuts the question nor starts one', () => {
  const blocks = parseBlocks(
    [withFigure(`${FENCE}text`, '# comment', '### Q99. fake', FENCE), '', '### Q51. Next', '', '- **a.** x : y'].join('\n'),
  )

  expect(blocks.map(one => one.id)).toEqual(['Q50', 'Q51'])
  expect(must(blocks[0]).options.map(one => one.letter)).toEqual(['a', 'b'])
  expect(must(blocks[0]).waits).toBe('the brief')
  expect(must(must(blocks[0]).figures[0]).source).toBe('# comment\n### Q99. fake')
})

test('F4 a longer fence holds shorter ones; the close needs as many backticks', () => {
  const block = blockOf(withFigure('````markdown', FENCE, 'inner', FENCE, '````', 'After.'))

  expect(must(block.figures[0])).toMatchObject({ lang: 'markdown', source: `${FENCE}\ninner\n${FENCE}` })
  expect(block.context).toBe('Intro.\n\nAfter.')
})

test('F5 a fence never closed reads as today: glued paragraphs, no figure', () => {
  const block = blockOf(['### Q50. Open', '', `${FENCE}text`, 'A --> B', 'C', '', '- **a.** x : y'].join('\n'))

  expect(block.figures).toEqual([])
  expect(block.context).toBe(`${FENCE}text A --> B C`)
  expect(block.options).toEqual([{ letter: 'a', title: 'x', effect: 'y' }])
})

test('F6 a Markdown table is a text figure, lines kept, placed between its paragraphs', () => {
  const block = blockOf(
    ['### Q50. T', '', 'One.', '', 'Two.', '| h1 | h2 |', '|----|----|', '| x  | y  |', '', 'Three.', '', '- **a.** x : y'].join('\n'),
  )

  expect(block.figures).toEqual([
    { kind: 'text', lang: '', source: '| h1 | h2 |\n|----|----|\n| x  | y  |', alt: 'Figure of Q50', at: 2 },
  ])
  expect(block.context).toBe('One.\n\nTwo.\n\nThree.')
})

test('F7 a block without figure keeps its context, options, recommendation and wait', () => {
  const block = blockOf(
    ['### Q60. Plain', '', 'Line one', 'line two.', '', 'Para.', '', '- **a.** A : first', '  more', '- **b.** B : second', '', '**Recommendation: a.** r', '', '**Waits:** w'].join('\n'),
  )

  expect(block).toEqual({
    id: 'Q60',
    title: 'Plain',
    context: 'Line one line two.\n\nPara.',
    figures: [],
    options: [
      { letter: 'a', title: 'A', effect: 'first more' },
      { letter: 'b', title: 'B', effect: 'second' },
    ],
    recommended: 'a',
    reason: 'r',
    waits: 'w',
  })
})

test('F8 the alt comes from the first title of an svg, tags removed', () => {
  const block = blockOf(withFigure(`${FENCE}svg`, SVG_OK, FENCE, `${FENCE}svg`, '<svg></svg>', FENCE))

  expect(block.figures.map(one => [one.kind, one.alt])).toEqual([
    ['svg', 'Two boxes and an arrow'],
    ['svg', 'Figure of Q50'],
  ])
})

for (const surface of SURFACES) {
  const figureBlock = (...figures: Record<string, unknown>[]) => ({ block: { figures } })
  const svgFigure = (source: string, at = 1) => ({ kind: 'svg', lang: 'svg', source, alt: 'A curve', at })
  const textFigure = (lang: string, at = 1) => ({ kind: 'text', lang, source: 'A --> B\nC', alt: 'Figure of Q37', at })
  const SVG_UI = { Svg: 'Svg' }
  const names = (tree: Node) => collect(tree, node => node.type === 'Text').map(one => textOf(one.node))

  test(`F9 a valid svg goes to Svg with its alt, between the right paragraphs (${surface})`, () => {
    const tree = direct(surface, renderQuestionDetail, 40, undefined, { components: SVG_UI, ...figureBlock(svgFigure(SVG_OK)) })
    const svg = collect(tree, node => node.type === 'Svg')

    expect(svg).toHaveLength(1)
    expect(must(svg[0]).node.props).toMatchObject({ source: SVG_OK, alt: 'A curve' })
    const order = collect(tree, node => node.type === 'Svg' || (node.type === 'Text' && /paragraph\.$/.test(textOf(node)))).map(
      one => (one.node.type === 'Svg' ? 'svg' : textOf(one.node)),
    )

    expect(order).toEqual(['First paragraph.', 'svg', 'Second paragraph.'])
  })

  test(`F10 without Svg in the host the fallback line shows and the rest of the detail stays (${surface})`, () => {
    const tree = direct(surface, renderQuestionDetail, 40, undefined, figureBlock(svgFigure(SVG_OK)))

    expect(collect(tree, node => node.type === 'Svg')).toHaveLength(0)
    expect(names(tree)).toContain('Figure: A curve (not shown here)')
    expect(names(tree)).toEqual(expect.arrayContaining(['First paragraph.', 'Second paragraph.', 'Fixed', 'Free']))
    expect(collect(tree, node => node.type === 'Button' && node.props?.key === 'answer:Q37:a:detail')).toHaveLength(1)
  })

  test(`F11 an unsafe or oversized svg is refused before Svg is called (${surface})`, () => {
    const body = '<rect width="1"/></svg>'
    const refused = [
      `<svg>${'x'.repeat(131_072)}</svg>`,
      `<svg><script>1</script>${body}`,
      `<svg><SCRIPT>1</SCRIPT>${body}`,
      `<svg><foreignObject/>${body}`,
      `<svg><FOREIGNOBJECT/>${body}`,
      `<svg><a href="x">${body}`,
      `<svg><a HREF = 'x'>${body}`,
      `<svg><use xlink:href="#a"/>${body}`,
      `<svg><use XLINK:HREF=#a />${body}`,
      `<svg><image x="Data:image/png;base64,AA"/>${body}`,
      '<p>not an svg</p>',
    ]
    for (const source of refused) {
      const tree = direct(surface, renderQuestionDetail, 40, undefined, { components: SVG_UI, ...figureBlock(svgFigure(source)) })

      expect(collect(tree, node => node.type === 'Svg'), source.slice(0, 30)).toHaveLength(0)
      expect(names(tree)).toContain('Figure: A curve (not shown here)')
    }
    // Exactly at the limit, and led by blanks, it passes.
    const edge = `  <svg>${'x'.repeat(131_072 - 7 - 6)}</svg>`
    const tree = direct(surface, renderQuestionDetail, 40, undefined, { components: SVG_UI, ...figureBlock(svgFigure(edge)) })

    expect(collect(tree, node => node.type === 'Svg')).toHaveLength(1)
  })

  test(`F12 a text figure is a Code when the host has one, a Text per line otherwise, mermaid included (${surface})`, () => {
    for (const lang of ['text', 'mermaid', '']) {
      const withCode = direct(surface, renderQuestionDetail, 40, undefined, { components: { Code: 'Code' }, ...figureBlock(textFigure(lang)) })
      const code = collect(withCode, node => node.type === 'Code')

      expect(code).toHaveLength(1)
      expect(must(code[0]).node.props?.source).toBe('A --> B\nC')

      const plain = direct(surface, renderQuestionDetail, 40, undefined, figureBlock(textFigure(lang)))

      expect(collect(plain, node => node.type === 'Code')).toHaveLength(0)
      expect(names(plain)).toEqual(expect.arrayContaining(['A --> B', 'C']))
      expect(firstOf(plain, node => node.type === 'Text' && textOf(node) === 'C').node.props?.wrap).toBe('truncate')
    }
  })

  test(`F13 a cache entry without figures renders as before (${surface})`, () => {
    const tree = direct(surface, renderQuestionDetail, 40, undefined, { block: { figures: undefined } })

    expect(names(tree)).toEqual(expect.arrayContaining(['First paragraph.', 'Second paragraph.']))
  })
}

test('B10 prompt.submit never blocks: odd events pass, meta and commands are ignored', async ($, on) => {
  await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await $.prompt.submit({ text: 'Q96 a', isMeta: true } as never)
  await $.prompt.submit({ text: 'Q96 a', command: 'board' } as never)
  await $.prompt.submit(partial<PromptSubmitInput>({ text: '' }))
  await settle()
  expect(await has(ui, 'state:Q96')).toBe(false)
  expect(await shows(ui, /^1 answer waits/)).toBe(true)
  await ui.unmount()
})

test('B11 the counter says one answer or N answers', async () => {

  expect(counterText(1)).toBe('1 answer waits in your input box: press Enter there to send it.')
  expect(counterText(3)).toBe('3 answers wait in your input box: press Enter there to send them.')
})

test('B12 the recommended picks fill at once and respect a draft', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  box.draft = 'typing'
  await press(ui, 'choose:recommended')
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([])
  box.draft = ''
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([{ text: 'Q96 a, Q97 b', mode: 'replace' }])
  await ui.unmount()
})

// ---- Picks, then one button (E33m-M10a) ------------------------------------

const other = (id: string, recommended: string | null) =>
  [
    `### ${id}. Other one?`,
    '',
    '- **a.** Yes : go',
    '- **b.** No : stop',
    ...(recommended === null ? [] : ['', `**Recommendation: ${recommended}.**`]),
  ].join('\n')

const FOUR = {
  'CLAUDE.local.md': MISSIONS + STATE(
    '- Q96 (notes/E9.md) : un',
    '- Q97 (notes/E10.md) : deux',
    '- Q98 (notes/E11.md) : trois',
    '- Q99 (notes/E12.md) : quatre',
  ),
  'notes/E9.md': BLOCK('Q96', RECOMMENDED),
  'notes/E10.md': other('Q97', 'b'),
  'notes/E11.md': other('Q98', 'a'),
  'notes/E12.md': other('Q99', 'b'),
}

const free = async (ui: Mounted, id: string, text: string) => {
  await focusFor(ui, `answer:${id}:a`)
  const inDetail = `free:${id}:detail`
  await ui.input({ key: (await has(ui, inDetail)) ? inDetail : `free:${id}`, text })
  await settle()
}

const label = async (ui: Mounted) => (await ui.find({ key: 'send:answers' }))?.text

for (const surface of SURFACES) {
  test(`M10a T1 picks are removed and replaced, then filled at once in the order picked (${surface})`, async ($, on) => {
    const { box } = await start($, on, FOUR)
    const ui = await $.ui.mount(pane(surface, WIDE))

    await press(ui, 'answer:Q96:a')
    await press(ui, 'answer:Q97:b')
    await free(ui, 'Q98', 'plus tard')
    await press(ui, 'focus:Q98')
    expect(await shows(ui, /^● plus tard$/)).toBe(true)
    await press(ui, 'answer:Q99:a')
    expect(await label(ui)).toBe('Send 4 answers')
    // The same option again removes the pick, another one replaces it.
    await press(ui, 'answer:Q99:a')
    await press(ui, 'answer:Q97:a')
    expect(await label(ui)).toBe('Send 3 answers')
    expect(box.fills).toEqual([])
    await press(ui, 'send:answers')
    expect(box.fills).toEqual([{ text: 'Q96 a\nQ97 a\nQ98 plus tard', mode: 'replace' }])
    expect(await label(ui)).toBeUndefined()
    await ui.unmount()
  })
}

test('M10a T1 words and an option replace each other, and Remove drops the words', async ($, on) => {
  const { box } = await start($, on, FOUR)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await press(ui, 'answer:Q97:b')
  await free(ui, 'Q97', 'ni l’un ni l’autre')
  expect(await label(ui)).toBe('Send 1 answer')
  // The words took the place of the option: its tile is no longer chosen.
  expect(await has(ui, 'answer:Q97:b')).toBe(true)
  expect(await shows(ui, /^Chosen$/)).toBe(false)
  await press(ui, 'answer:Q97:a')
  expect(await shows(ui, /^● ni/)).toBe(false)
  await free(ui, 'Q98', 'à voir')
  expect(await label(ui)).toBe('Send 2 answers')
  await press(ui, 'focus:Q98')
  await press(ui, 'remove:Q98')
  expect(await shows(ui, /^● à voir$/)).toBe(false)
  await press(ui, 'send:answers')
  expect(texts(box)).toEqual(['Q97 a'])
  await ui.unmount()
})

test('M10a T2 Choose all recommended leaves a pick made and a question already sent alone', async ($, on) => {
  const { box } = await start($, on, FOUR)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q98', 'b')
  await $.prompt.submit(partial<PromptSubmitInput>({ text: 'Q98 b' }))
  await settle()
  await press(ui, 'answer:Q96:c')
  await press(ui, 'choose:recommended')
  expect(await label(ui)).toBe('Send 3 answers')
  expect(texts(box)).toEqual(['Q98 b'])
  await press(ui, 'send:answers')
  expect(texts(box).at(-1)).toBe('Q96 c, Q97 b, Q99 b')
  // What waits in the box is answered too: nothing is left to recommend.
  expect(await has(ui, 'choose:recommended')).toBe(false)
  await ui.unmount()
})

const WITHOUT_B = ['### Q97. Other one?', '', '- **a.** Yes : go'].join('\n')

test('M10a T3 an option gone from the notes is left out and said, the others go', async ($, on) => {
  const { box, files } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await press(ui, 'answer:Q96:c')
  await press(ui, 'answer:Q97:b')
  files[`${ROOT}/notes/E10.md`] = WITHOUT_B
  await press(ui, 'send:answers')
  expect(texts(box)).toEqual(['Q96 c'])
  expect(await shows(ui, /^Q97 changed: choose again$/)).toBe(true)
  expect(await label(ui)).toBeUndefined()
  // A new pick ends the warning.
  await press(ui, 'answer:Q97:a')
  expect(await shows(ui, /changed: choose again/)).toBe(false)
  await ui.unmount()
})

test('M10a T3 nothing left fills nothing, whether the option or the question is gone', async ($, on) => {
  const { box, files } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await press(ui, 'answer:Q97:b')
  files[`${ROOT}/notes/E10.md`] = WITHOUT_B
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([])
  expect(await shows(ui, /^Q97 changed: choose again$/)).toBe(true)
  expect(await label(ui)).toBeUndefined()

  await press(ui, 'answer:Q96:a')
  files[`${ROOT}/CLAUDE.local.md`] = STATE('- Q97 (notes/E10.md) : deux')
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([])
  expect(await shows(ui, /^Q96 changed: choose again$/)).toBe(true)
  await ui.unmount()
})

test('M10a T3 a draft keeps the good picks while the stale one is said', async ($, on) => {
  const { box, files } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await press(ui, 'answer:Q96:b')
  await press(ui, 'answer:Q97:b')
  files[`${ROOT}/notes/E10.md`] = WITHOUT_B
  box.draft = 'half typed'
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([])
  expect(await shows(ui, /holds a draft/)).toBe(true)
  expect(await shows(ui, /^Q97 changed: choose again$/)).toBe(true)
  expect(await label(ui)).toBe('Send 1 answer')
  await ui.unmount()
})

test('M10a T3 an answer waiting in the box that no longer applies is not written again', async ($, on) => {
  const { box, files } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q97', 'b')
  files[`${ROOT}/notes/E10.md`] = WITHOUT_B
  await answer(ui, 'Q96', 'a')
  expect(texts(box)).toEqual(['Q97 b', 'Q96 a'])
  expect(await shows(ui, /^Q97 changed: choose again$/)).toBe(true)
  await ui.unmount()
})

test('a one-letter free answer waiting in the box is not taken for an option', async ($, on) => {
  const { box } = await start($, on, { ...TWO, 'notes/E9.md': '# E9' })
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await free(ui, 'Q96', 'y')
  await press(ui, 'send:answers')
  await answer(ui, 'Q97', 'a')
  expect(texts(box)).toEqual(['Q96 y', 'Q96 y, Q97 a'])
  expect(await shows(ui, /changed: choose again/)).toBe(false)
  await ui.unmount()
})

test('a state file that cannot be read again fills nothing and keeps the picks', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await press(ui, 'answer:Q96:a')
  box.isBroken = true
  await press(ui, 'send:answers')
  expect(box.fills).toEqual([])
  expect(await shows(ui, /could not be read again/)).toBe(true)
  expect(await label(ui)).toBe('Send 1 answer')
  box.isBroken = false
  await press(ui, 'send:answers')
  expect(texts(box)).toEqual(['Q96 a'])
  await ui.unmount()
})

test('sending a question drops the pick made for it meanwhile', async ($, on) => {
  await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await answer(ui, 'Q96', 'a')
  await press(ui, 'answer:Q96:b')
  await $.prompt.submit(partial<PromptSubmitInput>({ text: 'Q96 a' }))
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  expect(await label(ui)).toBeUndefined()
  await ui.unmount()
})

test('on a narrow pane a pick made in the list is filled from another question’s detail', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', 50))

  await press(ui, 'answer:Q96:a')
  await openDetailOf(ui, 'E10', 'Q97')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)
  await press(ui, 'answer:Q97:a:detail')
  expect((await ui.find({ key: 'send:answers:detail' }))?.text).toBe('Send 2 answers')
  await press(ui, 'send:answers:detail')
  expect(texts(box)).toEqual(['Q96 a, Q97 a'])
  await ui.unmount()
})

for (const surface of ['terminal', 'desktop', 'vscode'] as const) {
  test(`M10a T12 the drawer open at 160 mounts with picks, words and both buttons (${surface})`, async ($, on) => {
    await start($, on, TWO)
    const ui = await $.ui.mount({ ...pane('desktop', 160), surface })

    await press(ui, 'answer:Q96:a')
    await free(ui, 'Q97', 'plus tard')
    await openDetailOf(ui, 'E10', 'Q97')
    await press(ui, 'focus:Q97')
    for (const key of ['send:answers', 'send:answers:detail', 'remove:Q97', 'remove:Q97:detail']) {
      expect(await has(ui, key)).toBe(true)
    }
    await ui.unmount()
  })
}

const PICKED = {
  picks: [
    { question: 'Q37', token: 'Q37 a', option: 'a' },
    { question: 'Q38', token: 'Q38 plus tard' },
  ],
  dropped: ['Q39'],
  sent: [],
}

test('M10a T12 the list and the detail drawn together share no key, with or without Input', () => {
  for (const components of [{}, { Input: undefined }] as Record<string, never>[]) {
    const keys = [renderQuestions, renderQuestionDetail].flatMap(render =>
      collect(
        direct('desktop', render, 160, PICKED, { components, question: 'Q38' }),
        node => node.type === 'Button' || node.type === 'Input',
      ).map(one => String(one.node.props?.key)),
    )

    expect(keys).toEqual(expect.arrayContaining(['send:answers', 'send:answers:detail', 'remove:Q38']))
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
    expect(keys.includes('free:Q38')).toBe(!('Input' in components))
    expect(keys.includes('free:Q37:detail')).toBe(!('Input' in components))
  }
})

test('T12 sends waiting on a tap draw with no key twice, list and detail, with or without Input', () => {
  const line = (id: string, question: string, stage: 'unconfirmed' | 'sent') => ({
    id,
    kind: 'answers',
    text: `${question} a`,
    answers: [{ question, token: `${question} a`, option: 'a' }],
    at: 1,
    stage,
  })
  const outbox = { items: [line('l1', 'Q37', 'unconfirmed'), line('l2', 'Q38', 'sent')] }
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const components of [{}, { Input: undefined }] as Record<string, never>[]) {
      const keys = [renderQuestions, renderQuestionDetail].flatMap(render =>
        collect(
          direct(surface, render, 160, { sent: [] }, { components, outbox }),
          node => node.type === 'Button' || node.type === 'Input',
        ).map(one => String(one.node.props?.key)),
      )

      expect(keys).toEqual(
        expect.arrayContaining(['putinbox:l1', 'dismiss:l1', 'dismiss:l2', 'putinbox:l1:detail', 'dismiss:l1:detail']),
      )
      expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
    }
  }
})

test('M10a T13 a value of the answer-1 shape, without picks, draws as no pick', () => {
  // The answer-1 and answer-2 shapes; the board carries no outbox at all.
  const filled = [{ question: 'Q12', option: 'b', token: 'Q12 b' }]
  const old = [
    { pending: { question: 'Q37', option: 'a' }, sent: [] },
    { pending: null, sent: [] },
    { picks: [], sent: ['Q12@s'], answers: filled, filled: 'Q12 b', refusal: null },
  ]
  for (const answered of old) {
    for (const render of [renderQuestions, renderQuestionDetail]) {
      const tree = direct('desktop', render, 40, answered)
      const buttons = collect(tree, node => node.type === 'Button').map(one => String(one.node.props?.key))

      expect(buttons.some(key => key.startsWith('answer:Q37:a'))).toBe(true)
      expect(buttons.some(key => key.startsWith('send:') || key.startsWith('remove:'))).toBe(false)
      expect(collect(tree, node => node.type === 'Text' && textOf(node).startsWith('●'))).toEqual([])
    }
  }
})

// ---- Style of the section and of the detail --------------------------------

type Node = { type?: unknown; key?: unknown; props?: Record<string, unknown>; children?: unknown }

const kids = (node: Node): Node[] =>
  [node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)

const textOf = (node: Node) =>
  [node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is string => typeof one === 'string')
    .join('')

const walk = (node: Node, visit: (node: Node, parent: Node | null) => void, parent: Node | null = null) => {
  visit(node, parent)
  for (const child of kids(node)) {
    walk(child, visit, node)
  }
}

const collect = (tree: Node, test: (node: Node) => boolean) => {
  const found: { node: Node; parent: Node | null }[] = []
  walk(tree, (node, parent) => {
    if (test(node)) {
      found.push({ node, parent })
    }
  })

  return found
}

const firstOf = (tree: Node, test: (node: Node) => boolean) => must(collect(tree, test)[0])

const EFFECT = 'e'.repeat(200)

const direct = (
  surface: 'terminal' | 'desktop' | 'vscode' | 'mobile',
  render: typeof renderQuestions,
  columns = 40,
  answered: Record<string, unknown> = { sent: [] },
  extra: {
    components?: Record<string, string>
    block?: Record<string, unknown>
    outbox?: unknown
    question?: string | null
    ids?: string[]
  } = {},
) => {
  const ui = withLook(
    { Box: 'Box', Text: 'Text', Button: 'Button', Input: 'Input', ...extra.components } as never,
    lookFor(surface, surface === 'desktop' ? 'dark' : null),
  )
  const block = {
    id: 'Q37',
    title: 'Which format?',
    context: 'First paragraph.\n\nSecond paragraph.',
    figures: [],
    ...extra.block,
    options: [
      { letter: 'a', title: 'Fixed', effect: EFFECT },
      { letter: 'b', title: 'Free', effect: 'short' },
    ],
    recommended: 'a',
    waits: 'the report',
  }

  return render({
    ui,
    columns,
    actions: { toggle: () => undefined, openQuestion: () => undefined, showContext: () => undefined, chooseAnswer: () => undefined } as never,
    board: {
      light: {
        questions: {
          stateStamp: 's',
          pending: [
            { id: 'Q37', file: 'notes/E9.md', title: 'Which format?' },
            { id: 'Q38', file: 'notes/E9.md', title: 'Other?' },
          ].filter(one => extra.ids?.includes(one.id) ?? true),
          answered: [{ id: 'Q1', answer: 'a', date: null }],
          files: { 'E9.md': { stamp: 'x', blocks: [block, { ...block, id: 'Q38' }] } },
          isScanned: false,
        },
      },
      view: { tab: 'cockpit', detail: { kind: 'question', id: 'Q37' }, toggled: [], question: extra.question },
      answer: answered,
      outbox: extra.outbox,
    },
  } as never) as Node
}

for (const surface of ['vscode', 'mobile'] as const) {
  test(`E33k-T1 an option row is a letter-only action beside a wrapping title (${surface})`, () => {
    const picked = { picks: [{ question: 'Q37', token: 'Q37 a', option: 'a' }], sent: [] }
    const tree = direct(surface, renderQuestions, 40, picked, { question: 'Q37' })
    const buttons = collect(tree, node => node.type === 'Button' && String(node.props?.key).startsWith('answer:'))
    const label = (key: string) => buttons.find(one => one.node.props?.key === key)?.node.props?.label
    const suffix = lookOf(withLook({ Box: 'Box', Text: 'Text', Button: 'Button' } as never, lookFor(surface, null))).hasVariant
      ? ''
      : ' (recommended)'

    // Marked and recommended: both decorate the short label only.
    expect(label('answer:Q37:a')).toBe(`● a${suffix}`)
    expect(label('answer:Q37:b')).toBe('b')
    expect(buttons.map(one => String(one.node.props?.label)).join('|')).not.toMatch(/Fixed|Free/)
    for (const [letter, title] of [['a', 'Fixed'], ['b', 'Free']]) {
      const button = buttons.find(one => one.node.props?.key === `answer:Q37:${letter}`)!
      const row = firstOf(tree, node => node.props?.key === `option:${letter}`).node
      const text = must(kids(row)[1])

      expect(row.props?.flexDirection).toBe('row')
      expect(button.parent?.props?.flexShrink).toBe(0)
      const drawn = firstOf(text, node => node.type === 'Text' && textOf(node) === title)

      expect(drawn.node.props?.wrap).toBe('wrap')
      expect(drawn.parent?.props).toMatchObject({ flexShrink: 1, minWidth: 0 })
      expect(text.props).toMatchObject({ flexGrow: 1, flexShrink: 1, minWidth: 0 })
    }
  })

  test(`E33k-T2 the question row button holds only the id, the title wraps beside it (${surface})`, () => {
    const tree = direct(surface, renderQuestions, 40)
    const open = firstOf(tree, node => node.type === 'Button' && node.props?.key === 'focus:Q38').node
    const title = firstOf(tree, node => node.type === 'Text' && textOf(node) === 'Other?')

    expect(collect(open, node => node.type === 'Text').map(one => textOf(one.node))).toEqual(['Q38'])
    expect(title.node.props?.wrap).toBe('wrap')
    expect(title.parent?.props).toMatchObject({ flexShrink: 1, minWidth: 0 })
    const growing = collect(
      tree,
      node =>
        node.props?.flexGrow === 1 &&
        node.props?.flexShrink === 1 &&
        node.props?.minWidth === 0 &&
        kids(node).some(child => child === title.parent),
    )

    expect(growing).toHaveLength(1)
  })
}

test('S1 the recommended option is a primary action where only the letter is pressed (mobile)', () => {
  for (const render of [renderQuestions, renderQuestionDetail]) {
    const tree = direct('mobile', render)
    const suffix = render === renderQuestionDetail ? ':detail' : ''
    const variant = (key: string) =>
      firstOf(tree, node => node.type === 'Button' && node.props?.key === key).node.props?.variant

    expect(variant(`answer:Q37:a${suffix}`)).toBe('primary')
    expect(variant(`answer:Q37:b${suffix}`)).toBe('secondary')
  }
})

for (const surface of SURFACES) {
  test(`S1 the recommended tile says so, the others not (${surface})`, () => {
    for (const render of [renderQuestions, renderQuestionDetail]) {
      const tree = direct(surface, render)
      const suffix = render === renderQuestionDetail ? ':detail' : ''
      const words = (key: string) =>
        collect(
          firstOf(tree, node => node.type === 'Button' && node.props?.key === key).node,
          node => node.type === 'Text',
        ).map(one => textOf(one.node))

      expect(words(`answer:Q37:a${suffix}`)).toContain('Recommended')
      expect(words(`answer:Q37:b${suffix}`)).not.toContain('Recommended')
    }
  })

  test(`S2 no coloured Text sits inside a Text in the section nor the detail (${surface})`, () => {
    const found: string[] = []
    for (const render of [renderQuestions, renderQuestionDetail]) {
      const tree = direct(surface, render)
      // Every ancestor counts, not only the parent.
      const visit = (node: Node, inText: boolean) => {
        if (node.type === 'Text' && inText && node.props?.color !== undefined) {
          found.push(`${String(node.props.color)}:${textOf(node)}`)
        }
        kids(node).forEach(child => visit(child, inText || node.type === 'Text'))
      }
      visit(tree, false)
      expect(collect(tree, node => node.type === 'Text' && node.props?.color !== undefined).length).toBeGreaterThan(0)
    }

    expect(found).toEqual([])
  })

  test(`S3 at 40 columns an effect of 200 characters wraps in a box that can shrink (${surface})`, () => {
    const tree = direct(surface, renderQuestionDetail, 40)
    const effect = firstOf(tree, node => node.type === 'Text' && textOf(node) === EFFECT)

    expect(effect.node.props?.wrap).toBe('wrap')
    expect(effect.parent?.props?.flexShrink).toBe(1)
    expect(effect.parent?.props?.minWidth).toBe(0)
    // The title of a question in the section wraps too.
    const title = collect(
      direct(surface, renderQuestions, 40),
      node => node.type === 'Text' && textOf(node) === 'Which format?',
    )

    expect(must(title[0]).node.props?.wrap).toBe('wrap')
  })

  test(`E33k-T3 the detail pill does not stretch (${surface})`, () => {
    const outbox = {
      items: [{ id: 'l1', kind: 'answers', text: 'Q37 a', answers: [{ question: 'Q37', token: 'Q37 a', option: 'a' }], at: 1, stage: 'unconfirmed' }],
    }
    const tree = direct(surface, renderQuestionDetail, 40, { sent: [] }, { outbox })
    const pillBox = (root: Node) =>
      collect(
        root,
        node => node.props?.alignSelf === 'flex-start' && collect(node, one => one.type === 'Text' && textOf(one) === 'Unconfirmed').length > 0,
      )

    expect(pillBox(tree)).not.toHaveLength(0)
  })

  test(`S4 the keys of the section and of the detail (${surface})`, async ($, on) => {
    await start($, on, TWO)
    const ui = await $.ui.mount(pane(surface, WIDE))

    for (const key of ['open:question:Q96', 'answer:Q96:a', 'answer:Q96:c', 'answer:Q97:b', 'choose:recommended']) {
      expect(await has(ui, key)).toBe(true)
    }
    // Nothing more is known of Q97 than what its card shows.
    expect(await has(ui, 'open:question:Q97')).toBe(false)
    expect(await has(ui, 'free:Q97')).toBe(true)
    await openDetailOf(ui, 'E9', 'Q96')
    expect(await has(ui, 'answer:Q96:b:detail')).toBe(true)
    expect((await ui.find({ key: 'choose:recommended' }))?.text).toBe('Choose all recommended')
    await ui.unmount()
  })

  test(`S5 the answered questions fold under fold:answered (${surface})`, async ($, on) => {
    await start($, on, { 'CLAUDE.local.md': M10, 'notes/E9.md': BLOCK('Q37', RECOMMENDED) })
    const ui = await $.ui.mount(pane(surface, WIDE))

    expect(await has(ui, 'fold:answered')).toBe(true)
    await ui.unmount()
  })
}


// ---- Sending from the Board (E33m-M10b) ------------------------------------

const RECENT = '2.1.354'

const recent = async ($: Kit[0], on: Kit[1], initial: Record<string, string> = TWO) => {
  const seen = await start($, on, initial)
  seen.box.version = RECENT
  const ui = await $.ui.mount(pane('desktop', WIDE))

  return { ...seen, ui }
}

const pickAndSend = async (ui: Mounted, id = 'Q96', letter = 'a') => {
  await press(ui, `answer:${id}:${letter}`)
  await press(ui, 'send:answers')
}

// A call that answers only when the test says.
const held = (box: { submit: ((e: Sent) => unknown) | undefined }) => {
  const call = { resolve: () => {}, reject: () => {} }
  box.submit = e =>
    new Promise((resolve, reject) => {
      call.resolve = () => resolve(e)
      call.reject = () => reject(new Error('gone'))
    })

  return call
}

const turn = async ($: Kit[0], turnId: string, text: string, extra: object = {}) => {
  await $.turn.start({ turnId, text, ...extra } as never)
  await settle()
}

const end = async ($: Kit[0], turnId: string) => {
  await $.turn.complete({ ...done(), turnId })
  await settle()
}

const buttonKey = async (ui: Mounted, text: string) =>
  String((await ui.find({ type: 'Button', text }))?.key)

test('T3 an option gone before a direct send is left out; with nothing left there is no call', async ($, on) => {
  const { ui, box, files } = await recent($, on)

  await press(ui, 'answer:Q96:c')
  await press(ui, 'answer:Q97:b')
  files[`${ROOT}/notes/E10.md`] = WITHOUT_B
  await press(ui, 'send:answers')
  expect(box.sends.map(one => one.text)).toEqual(['Q96 c'])
  expect(await shows(ui, /^Q97 changed: choose again$/)).toBe(true)

  await press(ui, 'answer:Q97:a')
  files[`${ROOT}/CLAUDE.local.md`] = STATE('- Q96 (notes/E9.md) : un')
  await press(ui, 'send:answers')
  expect(box.sends).toHaveLength(1)
  expect(box.fills).toEqual([])
  await ui.unmount()
})

test('T4 a double press sends once, as the user', async ($, on) => {
  const { ui, box } = await recent($, on)
  held(box)

  await press(ui, 'answer:Q96:a')
  await press(ui, 'answer:Q97:b')
  await Promise.all([ui.press({ key: 'send:answers' }), ui.press({ key: 'send:answers' })])
  await settle()
  expect(box.sends.map(one => one.text)).toEqual(['Q96 a, Q97 b'])
  expect(must(box.sends[0]).origin).toMatchObject({ kind: 'plugin', asUser: true })
  expect(box.fills).toEqual([])
  await ui.unmount()
})

const VERSIONS: [string | null, boolean][] = [
  ['2.1.306', false],
  ['2.1.353', false],
  ['2.1.354', true],
  ['2.2.0', true],
  ['2.1.354-dev', true],
  ['', false],
  [null, false],
]

for (const [version, isDirect] of VERSIONS) {
  test(`T5 version ${JSON.stringify(version)} ${isDirect ? 'sends' : 'fills the input box'}`, async ($, on) => {
    const { ui, box } = await recent($, on)
    box.version = version

    await press(ui, 'answer:Q96:a')
    expect(await shows(ui, /^Goes to this conversation$/)).toBe(true)
    await press(ui, 'send:answers')
    expect(box.sends.map(one => one.text)).toEqual(isDirect ? ['Q96 a'] : [])
    expect(texts(box)).toEqual(isDirect ? [] : ['Q96 a'])
    await ui.unmount()
  })
}

test('T6 a dropped send goes to the input box and says why', async ($, on) => {
  const { ui, box } = await recent($, on)
  box.submit = () => ({ drop: 'busy' })

  await pickAndSend(ui)
  expect(box.sends).toHaveLength(1)
  expect(box.fills).toEqual([{ text: 'Q96 a', mode: 'replace' }])
  expect(await shows(ui, /^The send was dropped: busy$/)).toBe(true)
  expect(await stateShown(ui, 'Q96')).toBeUndefined()
  await ui.unmount()
})

test('T6 a dropped send leaves a draft alone and gives the picks back', async ($, on) => {
  const { ui, box } = await recent($, on)
  box.submit = () => ({ drop: 'busy' })
  box.draft = 'half typed'

  await pickAndSend(ui)
  expect(box.fills).toEqual([])
  expect(box.draft).toBe('half typed')
  expect(await shows(ui, /holds a draft/)).toBe(true)
  expect(await shows(ui, /^The send was dropped: busy$/)).toBe(true)
  expect(await label(ui)).toBe('Send 1 answer')
  await ui.unmount()
})

test('T6 a rejected call fills nothing and sends nothing again, until the user says so', async ($, on) => {
  const { ui, box, clock } = await recent($, on)
  box.submit = () => {
    throw new Error('gone')
  }

  await pickAndSend(ui)
  await clock.advance(120_000)
  await settle()
  expect(box.sends).toHaveLength(1)
  expect(box.fills).toEqual([])
  expect(await stateShown(ui, 'Q96')).toBe('Not confirmed')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)

  await press(ui, await buttonKey(ui, 'Put it in the input box'))
  expect(box.sends).toHaveLength(1)
  expect(texts(box)).toEqual(['Q96 a'])
  expect(await stateShown(ui, 'Q96')).toBeUndefined()
  await ui.unmount()
})

test('T6 a rejection heard after the turn started keeps the answer sent', async ($, on) => {
  const { ui, box } = await recent($, on)
  const call = held(box)

  await pickAndSend(ui)
  await turn($, 'b', 'Q96 a')
  call.reject()
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  await ui.unmount()
})

test('T7 a draft does not stop a direct send, which neither reads nor fills the box', async ($, on) => {
  const { ui, box } = await recent($, on)
  box.draft = 'half typed'

  await pickAndSend(ui)
  expect(box.sends.map(one => one.text)).toEqual(['Q96 a'])
  expect(box.fills).toEqual([])
  expect(box.reads).toBe(0)
  await ui.unmount()
})

test('T8 sent while another turn runs: that turn says nothing, ours makes it sent then read', async ($, on) => {
  const { ui, box } = await recent($, on)
  const call = held(box)
  await turn($, 'a', 'something else')

  await pickAndSend(ui)
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)
  await end($, 'a')
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await turn($, 'b', 'Q96 a')
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  await end($, 'b')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  call.resolve()
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('T9 a subagent turn with our text is ignored, and Q9 does not count for Q97', async ($, on) => {
  const { ui, box } = await recent($, on)
  held(box)

  await pickAndSend(ui, 'Q97', 'a')
  await turn($, 's', 'Q97 a', { agentId: 'sub' })
  expect(await stateShown(ui, 'Q97')).toBe('Waiting for the current turn')
  await turn($, 'm', 'Q9 a, then Q97 again')
  expect(await stateShown(ui, 'Q97')).toBe('Waiting for the current turn')
  await ui.unmount()
})

test('T10 queued at a session start is unconfirmed, and our turn still makes it sent', async ($, on) => {
  const { ui, box } = await recent($, on)
  held(box)

  await pickAndSend(ui)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Not confirmed')
  await turn($, 'b', 'Q96 a')
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  await ui.unmount()
})

test('T10 queued is unconfirmed after a minute without a turn, not while one runs', async ($, on) => {
  const { ui, box, clock } = await recent($, on)
  held(box)
  await turn($, 'a', 'something long')

  await pickAndSend(ui)
  await clock.advance(120_000)
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await end($, 'a')
  await clock.advance(30_000)
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await clock.advance(40_000)
  await settle()
  expect(await stateShown(ui, 'Q96')).toBe('Not confirmed')
  await ui.unmount()
})

test('T11 a changed state file reopens nothing before the answer is read', async ($, on) => {
  const { ui, files, clock } = await recent($, on)

  await pickAndSend(ui)
  files[`${ROOT}/CLAUDE.local.md`] = `${TWO['CLAUDE.local.md']}\nMore.\n`
  await clock.advance(1_000)
  await press(ui, 'refresh')
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)
  await ui.unmount()
})

test('T11 read, then still pending at a later reading: the options return', async ($, on) => {
  const { ui, clock } = await recent($, on)

  await pickAndSend(ui)
  await turn($, 'b', 'Q96 a')
  await end($, 'b')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)
  await clock.advance(1_000)
  await press(ui, 'refresh')
  expect(await stateShown(ui, 'Q96')).toBe('Read, still open')
  expect(await has(ui, 'answer:Q96:a')).toBe(true)
  await ui.unmount()
})

test('T11 a question that left the pending list is done', async ($, on) => {
  const { ui, files } = await recent($, on)

  await pickAndSend(ui)
  files[`${ROOT}/CLAUDE.local.md`] = STATE('- Q97 (notes/E10.md) : deux', '- Répondues le 2026-10-28 : Q96 a')
  await press(ui, 'refresh')
  await press(ui, 'fold:answered')
  expect(await shows(ui, /^Q96 a · 2026-10-28 · Done$/)).toBe(true)
  await ui.unmount()
})

// The box filled during turn x, then sent from it by the person.
const sentFromBox = async ($: Kit[0], on: Kit[1], extra: object = {}) => {
  const seen = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))
  await turn($, 'x', 'something long')

  await pickAndSend(ui)
  await $.prompt.submit({ text: 'Q96 a', turnId: 'x', ...extra } as never)
  await settle()

  return { ...seen, ui }
}

// Turn y carries the message: a reading during it gives no option back.
const readByTurnY = async ($: Kit[0], ui: Mounted, clock: { advance: (ms: number) => Promise<unknown> }) => {
  await turn($, 'y', 'Q96 a')
  await clock.advance(1_000)
  await press(ui, 'refresh')
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  expect(await has(ui, 'answer:Q96:a')).toBe(false)
  await end($, 'y')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
}

test('T14 a filled answer sent by the user during a turn is read at its end', async ($, on) => {
  const { ui, box } = await sentFromBox($, on)

  expect(box.fills).toHaveLength(1)
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  await end($, 'x')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('T14 a message held for the next turn waits for it', async ($, on) => {
  const { ui, clock } = await sentFromBox($, on, { wait: true })

  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await end($, 'x')
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await readByTurnY($, ui, clock)
  await ui.unmount()
})

test('T14 a message that misses the running turn is taken over by the next one', async ($, on) => {
  const { ui, clock } = await sentFromBox($, on)

  await end($, 'x')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await readByTurnY($, ui, clock)
  // Bound by its own turn from here on.
  await turn($, 'z', 'Q96 a')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('T14 a line bound by its own turn is never taken over', async ($, on) => {
  const { ui } = await recent($, on)

  await pickAndSend(ui)
  await turn($, 'b', 'Q96 a')
  await end($, 'b')
  await turn($, 'c', 'Q96 a')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('T14 a message of the user that a hook drops leaves nothing on its way', async ($, on) => {
  const { box } = await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await pickAndSend(ui)
  box.submit = () => ({ drop: 'refused' })
  await $.prompt.submit(partial<PromptSubmitInput>({ text: 'Q96 a' }))
  await settle()
  expect(await stateShown(ui, 'Q96')).toBeUndefined()
  await ui.unmount()
})

test('T15 a call ending with no turn heard shows Dismiss, which gives the options back', async ($, on) => {
  const { ui } = await recent($, on)

  await pickAndSend(ui)
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  await press(ui, await buttonKey(ui, 'Dismiss'))
  expect(await stateShown(ui, 'Q96')).toBeUndefined()
  expect(await has(ui, 'answer:Q96:a')).toBe(true)
  await ui.unmount()
})

test('T15 the call may end before the turn is heard: the answer is still read', async ($, on) => {
  const { ui } = await recent($, on)

  await pickAndSend(ui)
  await turn($, 'b', 'Q96 a')
  expect(await ui.find({ type: 'Button', text: 'Dismiss' })).toBeUndefined()
  await end($, 'b')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('T16 our own send heard by the hook adds no line and takes no other turn', async ($, on) => {
  const { ui, box } = await recent($, on)
  held(box)

  await pickAndSend(ui)
  box.submit = undefined
  await $.prompt.submit({ text: 'Q96 a', turnId: 'other', origin: { kind: 'plugin', name: 'microverse' } } as never)
  await settle()
  await end($, 'other')
  expect(await stateShown(ui, 'Q96')).toBe('Waiting for the current turn')
  await ui.unmount()
})

test('T16 a plugin message is not the user sending what waits in the box', async ($, on) => {
  await start($, on, TWO)
  const ui = await $.ui.mount(pane('desktop', WIDE))

  await pickAndSend(ui)
  await $.prompt.submit({ text: 'Q96 a', turnId: 'x', origin: { kind: 'plugin', name: 'other' } } as never)
  await settle()
  expect(await stateShown(ui, 'Q96')).toBeUndefined()
  expect(await shows(ui, /^1 answer waits/)).toBe(true)
  await ui.unmount()
})

// A direct send never answered, then a session start: unconfirmed.
const unconfirmed = async ($: Kit[0], on: Kit[1]) => {
  const seen = await recent($, on)
  held(seen.box)
  await pickAndSend(seen.ui)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await settle()
  expect(await stateShown(seen.ui, 'Q96')).toBe('Not confirmed')

  return seen
}

const OLDER = /holds an older answer to Q96: delete it before pressing Enter there/
const WAITS = /waits? in your input box/

test('D1 a turn starting while the box is read: nothing is filled', async ($, on) => {
  const { ui, box } = await unconfirmed($, on)
  box.onRead = () => turn($, 'b', 'Q96 a')

  await press(ui, await buttonKey(ui, 'Put it in the input box'))
  expect(box.fills).toEqual([])
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  expect(await shows(ui, WAITS)).toBe(false)
  await ui.unmount()
})

test('D1 a turn starting while the box is written: the line stays sent, the copy is named', async ($, on) => {
  const { ui, box } = await unconfirmed($, on)
  box.onFill = () => turn($, 'b', 'Q96 a')

  await press(ui, await buttonKey(ui, 'Put it in the input box'))
  expect(box.fills).toHaveLength(1)
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  expect(await shows(ui, WAITS)).toBe(false)
  expect(await shows(ui, OLDER)).toBe(true)
  await ui.unmount()
})

test('D1 a turn that carries the box after the fill takes its line', async ($, on) => {
  const { ui, box } = await unconfirmed($, on)

  await press(ui, await buttonKey(ui, 'Put it in the input box'))
  expect(await shows(ui, WAITS)).toBe(true)
  await turn($, 'b', 'Q96 a')
  expect(box.fills).toHaveLength(1)
  expect(await stateShown(ui, 'Q96')).toBe('Sent')
  expect(await shows(ui, WAITS)).toBe(false)
  expect(await shows(ui, OLDER)).toBe(true)
  await end($, 'b')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

test('D2 a direct send after a dropped one warns of the old answer in the box', async ($, on) => {
  const { ui, box } = await recent($, on)
  box.submit = () => ({ drop: 'busy' })
  await pickAndSend(ui)
  expect(box.draft).toBe('Q96 a')

  box.submit = undefined
  const reads = box.reads
  await pickAndSend(ui, 'Q96', 'b')
  expect(box.sends.map(one => one.text)).toEqual(['Q96 a', 'Q96 b'])
  expect(box.reads).toBe(reads)
  expect(box.fills).toHaveLength(1)
  expect(await shows(ui, WAITS)).toBe(false)
  expect(await shows(ui, OLDER)).toBe(true)
  await ui.unmount()
})

test('D2 the box keeps announcing its other answers until the person sends it', async ($, on) => {
  const { ui, box } = await recent($, on)
  box.submit = () => ({ drop: 'busy' })
  await press(ui, 'answer:Q96:a')
  await press(ui, 'answer:Q97:b')
  await press(ui, 'send:answers')

  box.submit = undefined
  await pickAndSend(ui, 'Q96', 'c')
  expect(await shows(ui, /^1 answer waits in your input box/)).toBe(true)
  expect(await shows(ui, OLDER)).toBe(true)
  await $.prompt.submit({ text: 'done', origin: { kind: 'task-notification' } } as never)
  await settle()
  expect(await shows(ui, OLDER)).toBe(true)
  await $.prompt.submit({ text: 'Q97 b' } as never)
  await settle()
  expect(await shows(ui, OLDER)).toBe(false)
  await ui.unmount()
})

// A send that waits behind turn a.
const queuedBehind = async ($: Kit[0], seen: Awaited<ReturnType<typeof recent>>) => {
  held(seen.box)
  await pickAndSend(seen.ui)
  await seen.clock.advance(120_000)
  await settle()
}

test('D4 a reload during a turn keeps the queued send waiting', async ($, on) => {
  const seen = await recent($, on)
  held(seen.box)
  await turn($, 'a', 'something long')

  await pickAndSend(seen.ui)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await settle()
  expect(await stateShown(seen.ui, 'Q96')).toBe('Waiting for the current turn')
  await seen.clock.advance(120_000)
  await settle()
  expect(await stateShown(seen.ui, 'Q96')).toBe('Waiting for the current turn')
  await seen.ui.unmount()
})

for (const [source, stage] of [
  ['resume', 'Not confirmed'],
  ['compact', 'Waiting for the current turn'],
] as const) {
  test(`D4 a session start from ${source} leaves a queued send ${stage}`, async ($, on) => {
    const seen = await recent($, on)
    await turn($, 'a', 'something long')
    await $.classic.SessionStart({ source } as never)

    await queuedBehind($, seen)
    expect(await stateShown(seen.ui, 'Q96')).toBe(stage)
    await seen.ui.unmount()
  })
}

test('D4 a turn whose end was not heard does not block once the session is idle', async ($, on) => {
  const seen = await recent($, on)
  await turn($, 'a', 'something long')
  seen.box.status = 'idle'

  await queuedBehind($, seen)
  expect(await stateShown(seen.ui, 'Q96')).toBe('Not confirmed')
  await seen.ui.unmount()
})

test('T12 a turn that starts while the session still says idle stays running', async ($, on) => {
  const seen = await recent($, on)
  seen.box.isPaneOpen = true
  seen.box.status = 'idle'
  await turn($, 'a', 'something long')
  seen.box.status = 'busy'

  await queuedBehind($, seen)
  expect(await stateShown(seen.ui, 'Q96')).toBe('Waiting for the current turn')
  await seen.ui.unmount()
})

test('D6 a reading that fails after the turn keeps the answer read', async ($, on) => {
  const { ui, box, clock } = await recent($, on)

  await pickAndSend(ui)
  await turn($, 'b', 'Q96 a')
  box.isBroken = true
  await end($, 'b')
  await clock.advance(1_000)
  await press(ui, 'refresh')
  expect(await stateShown(ui, 'Q96')).toBe('Read')
  await ui.unmount()
})

// ---- One open question (E33m-M19) ------------------------------------------

const ALL = ['terminal', 'desktop', 'vscode', 'mobile'] as const

// What is drawn right now: unlike `has`, opens no question first.
const drawn = async (ui: Mounted, key: string) => (await ui.find({ key })) !== undefined
const tap = async (ui: Mounted, key: string) => {
  await ui.press({ key })
  await settle()
}

// The questions whose options are drawn in the list.
const openIn = async (ui: Mounted) => {
  const open: string[] = []
  for (const id of ['Q96', 'Q97', 'Q98', 'Q99']) {
    if (await drawn(ui, `answer:${id}:a`)) {
      open.push(id)
    }
  }

  return open
}

test('T1 the open question is the stored one while pending, else the first without an answer', () => {
  const pending = ['Q1', 'Q2', 'Q3'].map(id => ({ id, file: null, title: id }))
  const pick = (question: string) => ({ question, token: `${question} a`, option: 'a' })
  const line = (question: string, stage: string, readAt?: number) =>
    ({ id: `l-${question}`, kind: 'answers', text: `${question} b`, answers: [{ question, token: `${question} b`, option: 'b' }], at: 1, stage, readAt }) as never
  const open = (stored: string | null | undefined, picks: string[] = [], items: never[] = []) =>
    openQuestionId(stored, pending, picks.map(pick), items, 10)

  expect(open(undefined)).toBe('Q1')
  expect(open('Q2')).toBe('Q2')
  expect(open('Q2', ['Q2'])).toBe('Q2')
  expect(open('Q9', ['Q1'])).toBe('Q2')
  expect(open(undefined, ['Q1'])).toBe('Q2')
  for (const stage of ['boxed', 'queued', 'sent', 'unconfirmed']) {
    expect(open(undefined, [], [line('Q1', stage)])).toBe('Q2')
  }
  expect(open(undefined, ['Q1', 'Q3'], [line('Q2', 'sent')])).toBeNull()
  expect(open('Q9', ['Q1', 'Q2', 'Q3'])).toBeNull()
  expect(open(null)).toBe('Q1')
  expect(open(null, ['Q1', 'Q2', 'Q3'])).toBeNull()
  // Read before this reading began: Q1 is open to an answer again.
  expect(open(undefined, [], [line('Q1', 'read', 5)])).toBe('Q1')
  expect(open('Q2', [], [line('Q1', 'read', 5)])).toBe('Q2')
})

for (const surface of ALL) {
  test(`T1 a stored view without the field opens the first question without an answer (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', WIDE), surface })

    expect(await openIn(ui)).toEqual(['Q96'])
    await ui.unmount()
  })

  test(`T2 an accepted answer opens the next question, then those left before it (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', WIDE), surface })

    await tap(ui, 'answer:Q96:a')
    expect(await openIn(ui)).toEqual(['Q97'])
    // Refused: nothing to keep, nothing moves.
    await ui.input({ key: 'free:Q97', text: '   ' })
    await settle()
    expect(await openIn(ui)).toEqual(['Q97'])
    await tap(ui, 'focus:Q99')
    await tap(ui, 'answer:Q99:a')
    expect(await openIn(ui)).toEqual(['Q97'])
    await tap(ui, 'answer:Q97:a')
    expect(await openIn(ui)).toEqual(['Q98'])
    // A change of answer replaces it.
    await tap(ui, 'focus:Q96')
    await tap(ui, 'answer:Q96:b')
    expect((await ui.find({ key: 'send:answers' }))?.text).toBe('Send 3 answers')
    expect(await shows(ui, /^b: /)).toBe(true)
    await tap(ui, 'answer:Q98:a')
    expect(await openIn(ui)).toEqual([])
    await ui.unmount()
  })

  test(`T2 the next one comes after the answered one, then from the start (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', WIDE), surface })

    await tap(ui, 'focus:Q97')
    await tap(ui, 'answer:Q97:a')
    expect(await openIn(ui)).toEqual(['Q98'])
    await tap(ui, 'focus:Q99')
    await tap(ui, 'answer:Q99:a')
    expect(await openIn(ui)).toEqual(['Q96'])
    await ui.unmount()
  })

  test(`T2 a question arriving after all are answered opens (${surface})`, async ($, on) => {
    const { files, clock } = await start($, on, {
      'CLAUDE.local.md': STATE('- Q96 (notes/E9.md) : un'),
      'notes/E9.md': BLOCK('Q96', RECOMMENDED),
    })
    const ui = await $.ui.mount({ ...pane('desktop', WIDE), surface })

    await tap(ui, 'answer:Q96:a')
    expect(await openIn(ui)).toEqual([])
    files[`${ROOT}/notes/E10.md`] = other('Q97', 'b')
    files[`${ROOT}/CLAUDE.local.md`] = STATE('- Q96 (notes/E9.md) : un', '- Q97 (notes/E10.md) : deux')
    await clock.advance(1_000)
    await tap(ui, 'refresh')
    expect(await openIn(ui)).toEqual(['Q97'])
    await ui.unmount()
  })

  test(`T2 removing an answer opens its question (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', 160), surface })

    await openDetailOf(ui, 'E9', 'Q96')
    await tap(ui, 'answer:Q96:a')
    expect(await openIn(ui)).toEqual(['Q97'])
    await tap(ui, 'answer:Q96:a:detail')
    expect(await openIn(ui)).toEqual(['Q96'])
    await ui.unmount()
  })

  test(`T3 one question shows its options, the others a row each with their state (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', WIDE), surface })

    await tap(ui, 'answer:Q96:b')
    expect(await openIn(ui)).toEqual(['Q97'])
    for (const id of ['Q96', 'Q98', 'Q99']) {
      expect(await drawn(ui, `focus:${id}`)).toBe(true)
      expect(await drawn(ui, `open:question:${id}`)).toBe(false)
    }
    expect(await drawn(ui, 'focus:Q97')).toBe(false)
    expect((await ui.findAll({ type: 'Text', text: /^Waiting for you$/ })).length).toBe(2)
    expect((await ui.findAll({ type: 'Text', text: /^b: Free$/ })).length).toBe(1)
    await ui.unmount()
  })

  test(`T7 an answer in the detail keeps it open and moves the list on only from the open question (${surface})`, async ($, on) => {
    await start($, on, FOUR)
    const ui = await $.ui.mount({ ...pane('desktop', 160), surface })

    await openDetailOf(ui, 'E9', 'Q96')
    await tap(ui, 'focus:Q98')
    await tap(ui, 'answer:Q96:a:detail')
    expect(await drawn(ui, 'answer:Q96:b:detail')).toBe(true)
    expect(await openIn(ui)).toEqual(['Q98'])
    await tap(ui, 'detail:close')
    await openDetailOf(ui, 'E11', 'Q98')
    await tap(ui, 'answer:Q98:a:detail')
    expect(await drawn(ui, 'answer:Q98:b:detail')).toBe(true)
    expect(await openIn(ui)).not.toContain('Q98')
    await ui.unmount()
  })
}

const buttonsOf = (tree: Node) => collect(tree, node => node.type === 'Button')
const within = (tree: Node, key: string) => {
  const found = collect(tree, node => node.props?.key === key)[0]

  return found === undefined ? [] : collect(found.node, node => node.type === 'Text').map(one => textOf(one.node))
}
const PICK_A = { picks: [{ question: 'Q37', token: 'Q37 a', option: 'a' }], sent: [] }

for (const surface of ALL) {
  test(`T4 a closed question keeps its stuck send and actions outside any button (${surface})`, () => {
    const outbox = {
      items: [{ id: 'l1', kind: 'answers', text: 'Q38 b', answers: [{ question: 'Q38', token: 'Q38 b', option: 'b' }], at: 1, stage: 'unconfirmed' }],
    }
    const tree = direct(surface, renderQuestions, 40, { sent: [] }, { outbox, question: 'Q37' })
    const keys = buttonsOf(tree).map(one => String(one.node.props?.key))

    expect(keys).toEqual(expect.arrayContaining(['focus:Q38', 'putinbox:l1', 'dismiss:l1']))
    expect(within(tree, 'line:l1')).toContain('Q38: Not confirmed')
    for (const render of [renderQuestions, renderQuestionDetail]) {
      for (const { node } of buttonsOf(direct(surface, render, 160, PICK_A, { outbox }))) {
        const inside = collect(node, one => one !== node && (one.type === 'Button' || one.type === 'Input'))

        expect(inside).toEqual([])
      }
    }
  })

  test(`T5 the whole tile is the button only where a card can be one (${surface})`, () => {
    const hasCard = surface === 'terminal' || surface === 'desktop'
    for (const render of [renderQuestions, renderQuestionDetail]) {
      const suffix = render === renderQuestionDetail ? ':detail' : ''
      const tree = direct(surface, render, 40, PICK_A, { question: 'Q37' })
      const button = buttonsOf(tree).find(one => one.node.props?.key === `answer:Q37:a${suffix}`)!.node
      const inside = collect(button, node => node.type === 'Text').map(one => textOf(one.node))

      expect(collect(button, node => node.type === 'Box').length > 0).toBe(hasCard)
      expect(button.props?.plain === true).toBe(hasCard)
      expect(inside.includes(EFFECT)).toBe(hasCard)
      expect(within(tree, `option:a${suffix}`)).toEqual(
        expect.arrayContaining(['Fixed', EFFECT, 'Chosen']),
      )
      expect(within(tree, `option:b${suffix}`)).not.toContain('Chosen')
      expect(collect(tree, node => node.type === 'Text' && textOf(node) === 'Recommended')).toHaveLength(1)
    }
    const row = buttonsOf(direct(surface, renderQuestions, 40)).find(one => one.node.props?.key === 'focus:Q38')!.node
    const inRow = collect(row, node => node.type === 'Text').map(one => textOf(one.node))

    expect(inRow).toEqual(hasCard ? ['Q38', 'Other?', 'Waiting for you'] : ['Q38'])
  })

  test(`T6 the list shows the first paragraph, the detail all of them with the figure in place (${surface})`, () => {
    const block = {
      context: 'Alpha.\n\nBravo.\n\nCharlie.',
      figures: [{ kind: 'text', lang: '', source: 'A --> B', alt: 'Figure of Q37', at: 1 }],
    }
    const words = (render: typeof renderQuestions) =>
      collect(direct(surface, render, 40, { sent: [] }, { block, ids: ['Q37'] }), node => node.type === 'Text')
        .map(one => textOf(one.node))
        .filter(text => /^(Alpha\.|Bravo\.|Charlie\.|A --> B)$/.test(text))

    expect(words(renderQuestions)).toEqual(['Alpha.'])
    expect(words(renderQuestionDetail)).toEqual(['Alpha.', 'A --> B', 'Bravo.', 'Charlie.'])
  })

  test(`T7 the list and the detail drawn at 160 columns share no key (${surface})`, () => {
    const keys = [renderQuestions, renderQuestionDetail].flatMap(render =>
      collect(direct(surface, render, 160, PICK_A, { question: 'Q37' }), node => node.props?.key !== undefined || node.key !== undefined)
        .map(one => String(one.node.props?.key ?? one.node.key)),
    )

    expect(keys).toEqual(expect.arrayContaining(['answer:Q37:a', 'answer:Q37:a:detail']))
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
  })

  test(`T8 the detail says why the recommendation is made, when the block does (${surface})`, () => {
    const reasonsOf = (block: Record<string, unknown>) => {
      const texts = collect(
        direct(surface, renderQuestionDetail, 40, { sent: [] }, { block }),
        node => node.type === 'Text',
      ).map(one => textOf(one.node))

      return { hasTitle: texts.includes('Why this recommendation'), texts }
    }
    const several = reasonsOf({ reason: 'It is short.\n\nIt is safe.' })

    expect(several.hasTitle).toBe(true)
    expect(several.texts).toEqual(expect.arrayContaining(['It is short.', 'It is safe.']))
    // A cache entry made before the field was kept.
    expect(reasonsOf({}).hasTitle).toBe(false)
  })

  test(`T9 one question has no progress line, none has the empty text, 40 columns wrap (${surface})`, () => {
    const long = 'x'.repeat(90)
    const one = direct(surface, renderQuestions, 40, { sent: [] }, { ids: ['Q37'], block: { title: long, context: long } })
    const two = direct(surface, renderQuestions, 40, PICK_A)
    const none = direct(surface, renderQuestions, 40, { sent: [] }, { ids: [] })
    const texts = (tree: Node) => collect(tree, node => node.type === 'Text').map(found => textOf(found.node))

    expect(texts(one).some(text => /answered$/.test(text))).toBe(false)
    expect(texts(two)).toContain('1 of 2 answered')
    expect(texts(none)).toContain('No question for you')
    for (const tree of [one, two]) {
      const clipped = collect(
        tree,
        node => node.type === 'Text' && textOf(node).length > 40 && !['wrap', 'truncate'].includes(String(node.props?.wrap)),
      )

      expect(clipped).toEqual([])
    }
  })
}

test('T8 the text after the recommended letter is kept up to the wait line', () => {
  const reasonOf = (...lines: string[]) =>
    must(parseBlocks(['### Q70. T', '', 'Context.', '', '- **a.** x : y', '', ...lines].join('\n'))[0])

  expect(reasonOf('**Recommendation: a.** It is short.').reason).toBe('It is short.')

  const several = reasonOf('**Recommendation: a.** One', 'and more.', '', 'Two.', '', '**Waits:** w', '', 'After.')

  expect(several.reason).toBe('One and more.\n\nTwo.')
  expect(several.context).toBe('Context.\n\nAfter.')
  expect(reasonOf('**Recommendation: a.**', '', 'Below.').reason).toBe('Below.')
  expect('reason' in reasonOf('**Recommendation: a.**')).toBe(false)
  expect('reason' in reasonOf()).toBe(false)
})

// ---- Gestures of the Cockpit -------------------------------------------------

test('G6 on a recent release a gesture is sent as a message', async ($, on) => {
  const { box, ui } = await recent($, on)
  await press(ui, 'gesture:report')

  expect(box.sends.map(one => one.text)).toEqual(['Write the series report now.'])
  expect(box.fills).toEqual([])
  await ui.unmount()
})

for (const version of ['2.1.306', null]) {
  test(`G7 when nothing can be sent a gesture fills the input box (${version})`, async ($, on) => {
    const { box } = await start($, on, TWO)
    box.version = version
    const ui = await $.ui.mount(pane('desktop', WIDE))
    await press(ui, 'gesture:report')

    expect(box.sends).toEqual([])
    expect(box.draft).toBe('Write the series report now.')
    await ui.unmount()
  })
}

test('G8 a draft in the input box is never overwritten by a gesture', async ($, on) => {
  const { box } = await start($, on, TWO)
  box.draft = 'half a sentence'
  const ui = await $.ui.mount(pane('desktop', WIDE))
  await press(ui, 'gesture:report')

  expect(box.draft).toBe('half a sentence')
  await ui.unmount()
})

// ---- What a press brings into view ------------------------------------------

test('what opens is scrolled to, and closing a detail goes back to what opened it', async ($, on) => {
  const { clock, logs } = await start($, on, FOUR)
  const ui = await $.ui.mount(pane('desktop', 160))
  const after = async (key: string) => {
    logs.length = 0
    await tap(ui, key)
    await clock.advance(100)
    await settle()

    // No surface scrolls under a test: the target is read in the refusal.
    return logs.flatMap(line => /scroll to (\S+) failed/.exec(line)?.[1] ?? [])
  }

  expect(await after('answer:Q96:a')).toEqual(['question:Q97'])
  expect(await after('open:E9')).toEqual(['detail'])
  expect(await after('focus:Q98')).toEqual([])
  expect(await after('detail:close')).toEqual(['open:E9'])
  expect(await after('tab:settings')).toEqual(['start'])
  await ui.unmount()
})

// ---- Drawing again ---------------------------------------------------------

// One read of `answer` for the versions, a second one only when the tree is
// drawn afresh: `reads` counts them.
const drawing = async ($: Kit[0], reads: { count: number }, surface: 'desktop' | 'terminal', columns: number) => {
  reads.count = 0
  const ui = await $.ui.mount(pane(surface, columns))
  // Each draw numbers its handlers anew, a kept tree included.
  const tree = JSON.stringify(await ui.drawn()).replace(/"handle":\d+/g, '')
  const isFresh = reads.count > 1
  await ui.unmount()

  return { isFresh, tree }
}

test('a draw with nothing new gives the last tree, and any change draws afresh', async ($, on) => {
  const reads = { count: 0 }
  on('state.get', { key: 'answer' }, ($, e, next) => {
    reads.count += 1
    return next(e)
  })
  await start($, on, FOUR)
  const drawnAfresh = (surface: 'desktop' | 'terminal', columns: number) => drawing($, reads, surface, columns)

  const first = await drawnAfresh('desktop', 160)
  const again = await drawnAfresh('desktop', 160)
  expect(first.isFresh).toBe(true)
  expect(again.isFresh).toBe(false)
  expect(again.tree).toBe(first.tree)
  expect((await drawnAfresh('desktop', 77)).isFresh).toBe(true)
  expect((await drawnAfresh('terminal', 77)).isFresh).toBe(true)
})

test('T3 a light reading of another time draws afresh, even at the same version', async ($, on) => {
  const reads = { count: 0 }
  on('state.get', { key: 'answer' }, ($, e, next) => {
    reads.count += 1
    return next(e)
  })
  // What another session with agreeing versions would hold.
  let later = 0
  on('state.get', { key: 'light' }, async (_, e, next) => {
    const held = await next(e)
    const light = fieldOf(held.value?.value, 'value')
    const at = fieldOf(light, 'at')
    if (typeof light === 'object' && typeof at === 'number') {
      Object.assign(light ?? {}, { at: at + later })
    }

    return held
  })
  await start($, on, FOUR)

  expect((await drawing($, reads, 'desktop', 160)).isFresh).toBe(true)
  expect((await drawing($, reads, 'desktop', 160)).isFresh).toBe(false)
  later = 1
  expect((await drawing($, reads, 'desktop', 160)).isFresh).toBe(true)
})

test('a press on a kept tree acts on the current values', async ($, on) => {
  await start($, on, FOUR)
  const first = await $.ui.mount(pane('desktop', 160))
  await first.unmount()
  const ui = await $.ui.mount(pane('desktop', 160))
  const kept = JSON.stringify(await ui.drawn())
  await tap(ui, 'focus:Q98')
  await settle()
  const unfolded = JSON.stringify(await ui.drawn())
  await tap(ui, 'answer:Q98:a')
  await settle()

  expect(unfolded === kept).toBe(false)
  expect(JSON.stringify(await ui.drawn()) === unfolded).toBe(false)
  await ui.unmount()
})

// ---- The person's scroll ---------------------------------------------------

test('a scrolled panel is shown at once, with the same drawing', async ($, on) => {
  await start($, on, FOUR)
  // Each display numbers its press handlers anew.
  const textOf = (tree: unknown) => JSON.stringify(tree).replace(/"handle":\d+/g, '')

  for (const surface of ['desktop', 'mobile', 'terminal'] as const) {
    const drawn: string[] = []
    // The clock moves only by hand: a panel that waited would never be shown.
    for (const offset of [0, 5, 9]) {
      const ui = await $.ui.mount(pane(surface, 160, offset))
      drawn.push(textOf(await ui.drawn()))
      await ui.unmount()
    }
    expect(drawn[1]).toBe(drawn[0])
    expect(drawn[2]).toBe(drawn[0])
  }
})

test('sizeOfSvg reads the size a figure gives itself', async () => {
  expect(sizeOfSvg('<svg width="320" height="90px" viewBox="0 0 10 10">')).toEqual({ width: 320, height: 90 })
  expect(sizeOfSvg('<svg viewBox="0 0 600 240">')).toEqual({ width: 600, height: 240 })
  expect(sizeOfSvg('<svg width="300" viewBox="0 0 600 240">')).toEqual({ width: 300, height: 120 })
  expect(sizeOfSvg('<svg height="120" viewBox="0 0 600 240">')).toEqual({ width: 300, height: 120 })
  expect(sizeOfSvg('<svg width="100%" stroke-width="2">')).toEqual({ width: 300, height: 150 })
})
