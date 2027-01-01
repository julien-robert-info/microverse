import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { CommandRunInput } from 'claude-code'

import type { PastWeeks } from '../../../types/board'
import { heldAfter, pastAnswerOf, renderPastWeeks } from '../past-weeks'
import { readPastWeeks } from '../sensors'
import { all, boardOf, byKey, fake, texts, DAY, MINUTE, NOW, ROOT, SURFACES, type Node } from './scene'
import { must, partial } from './fakes'

type Kit = Parameters<TestBody>

// Local noon: the date drawn does not depend on the zone of the machine.
const dayOf = (month: number, day: number) => new Date(2026, month, day, 12).getTime()

const week = (start: number, used: number[], more: Record<string, unknown> = {}) => ({
  start,
  end: start + 7 * DAY,
  segments: used.map(one => ({ used: one, from: start, to: start + DAY })),
  promotions: [],
  fiveHour: { windows: 9, full: 0 },
  current: false,
  ...more,
})

const report = (weeks: unknown[], more: Record<string, unknown> = {}) => ({
  v: 1,
  limits: { target: 91 },
  settings: { secretSetting: 'do not show' },
  warnings: [],
  weeks,
  ...more,
})

const heldOf = (...answers: unknown[]) =>
  answers.reduce<PastWeeks | null>(
    (held, answer, index) => heldAfter(held, ROOT, pastAnswerOf(answer), NOW + index * MINUTE),
    null,
  )

const drawn = (
  pastWeeks: PastWeeks | null,
  surface: (typeof SURFACES)[number] = 'desktop',
  columns = 100,
  at = NOW,
  toggled: string[] = [],
  toggle: (key: string) => void = () => {},
) => {
  const board = boardOf({ at })

  return renderPastWeeks({
    ui: fake(surface),
    board: { ...board, view: { ...board.view, toggled }, pastWeeks },
    columns,
    actions: { toggle } as never,
  }) as Node
}

const INSTALL = [
  'In the app: Plugins, Add marketplace, julien-robert-info/quoca, then Add plugin.',
  'In a terminal: /plugin install quoca --marketplace julien-robert-info/quoca',
]
const MESSAGES = {
  'not installed': [
    'Past weeks come from quoca, a free plugin that keeps a year of quota readings.',
    ...INSTALL,
  ],
  'not started': [
    'quoca is installed but has not started yet: reload the plugins or open a new conversation.',
  ],
  disabled: ['quoca is disabled: turn it on in Plugins to see past weeks here.'],
  broken: ['quoca is enabled but its files are missing: install it again.', ...INSTALL],
}
const linksOf = (tree: Node) =>
  all(tree)
    .filter(one => one.type === 'Link')
    .map(one => [one.props?.href, [one.children, one.props?.children].flat(Infinity).filter(Boolean).join('')])

const said = (tree: Node) => texts(tree).filter(one => one !== 'Past weeks')
const rowsOf = (tree: Node) => {
  const rows: Node[] = []
  for (let index = 0; byKey(tree, `week:${index}`) !== undefined; index += 1) {
    rows.push(byKey(tree, `week:${index}`) as Node)
  }

  return rows
}
// The date, then the figure.
const lines = (tree: Node) => rowsOf(tree).map(row => texts(row).join(' | '))
const alts = (row: Node) => all(row).filter(one => one.type === 'Svg').map(one => String(one.props?.alt))
const fillOf = (row: Node) => String(all(row).find(one => one.type === 'Svg')?.props?.source)

test('each state of the card without rows has its sentence', () => {
  const states: [unknown, string][] = [
    [{ v: 1, error: 'no reading' }, 'No weekly reading yet.'],
    [{ v: 2, weeks: [] }, 'This quoca version is not supported by the Board.'],
    [{ weeks: [] }, 'This quoca version is not supported by the Board.'],
    [{ v: 1, failed: 'Error: boom' }, 'quoca is too old or failed: Error: boom'],
    [{ v: 1 }, 'quoca is too old or failed: its answer has no weeks'],
    [{ v: 1, failed: 'timeout' }, 'quoca did not answer.'],
  ]

  expect(said(drawn(null))).toEqual(['Reading past weeks…'])
  for (const [answer, sentence] of states) {
    expect(said(drawn(heldOf(answer)))).toEqual([sentence])
  }
  expect(said(drawn(heldOf(report([week(dayOf(11, 14), [50], { current: true })]))))).toEqual(['No past week yet.'])
})

test('each missing answer says what to do, at 48, 77, 120 and 160 columns', () => {
  for (const [why, sentences] of Object.entries(MESSAGES)) {
    for (const columns of [48, 77, 120, 160]) {
      for (const surface of SURFACES) {
        const tree = drawn(heldOf({ v: 1, missing: why }), surface, columns)

        expect(said(tree)).toEqual(sentences)
        expect(linksOf(tree)).toEqual(
          why === 'not installed'
            ? [['https://github.com/julien-robert-info/quoca', 'quoca on GitHub']]
            : [],
        )
        // Every sentence wraps in the card: none holds a width of its own.
        for (const one of all(tree).filter(node => node.type === 'Text' && said(node).some(text => sentences.includes(text)))) {
          expect(one.props?.wrap).toBe('wrap')
        }
      }
    }
  }
})

test('rows held stay with the message of a missing answer', () => {
  const good = report([week(dayOf(11, 14), [55])])
  for (const [why, sentences] of Object.entries(MESSAGES)) {
    const tree = drawn(heldOf(good, { v: 1, missing: why }), 'desktop', 100, NOW + 7 * MINUTE)

    expect(said(tree)).toEqual(['Dec 14', '55 %', 'Not updated: these figures are 7 min old.', ...sentences])
    expect(linksOf(tree).length).toBe(why === 'not installed' ? 1 : 0)
  }
})

const manyWeeks = (count: number) =>
  report(Array.from({ length: count }, (_, index) => week(dayOf(0, 5) + index * 7 * DAY, [index + 1])))

test('twelve rows are shown, then all of them on the button, then twelve again', () => {
  const held = heldOf(manyWeeks(30))
  let toggled: string[] = []
  const toggle = (key: string) => {
    toggled = toggled.includes(key) ? toggled.filter(one => one !== key) : [...toggled, key]
  }
  for (const surface of SURFACES) {
    const draw = () => drawn(held, surface, 100, NOW, toggled, toggle)
    const button = (tree: Node) => byKey(tree, 'weeks:more') as Node
    const press = (tree: Node) => (button(tree) as Node & { onPress: () => void }).onPress()

    const first = draw()
    expect(rowsOf(first).length).toBe(12)
    expect(button(first).props?.label).toBe('Show 18 more')
    press(first)
    expect(toggled).toEqual(['weeks:more'])

    const opened = draw()
    expect(rowsOf(opened).length).toBe(30)
    expect(lines(opened).at(-1)).toBe('Jan 5 | 1 %')
    expect(button(opened).props?.label).toBe('Show fewer')
    press(opened)

    expect(rowsOf(draw()).length).toBe(12)
    expect(button(draw()).props?.label).toBe('Show 18 more')
  }
  expect(byKey(drawn(heldOf(manyWeeks(12))), 'weeks:more')).toBeUndefined()
  expect(byKey(drawn(heldOf(manyWeeks(13))), 'weeks:more')).toBeDefined()
})

test('rows are the past weeks, newest first, 52 held', () => {
  const held = heldOf(manyWeeks(53))

  expect(held?.good?.rows.length).toBe(52)
  expect(held?.good?.rows.at(-1)?.used).toEqual([2])
})

test('the weeks of an answer are sorted, without the current one', () => {
  const weeks = Array.from({ length: 13 }, (_, index) => week(dayOf(0, 5) + index * 7 * DAY, [index + 1]))
  const current = week(dayOf(0, 5) + 20 * 7 * DAY, [77], { current: true })
  const got = lines(drawn(heldOf(report([current, ...weeks]))))

  expect(got.length).toBe(12)
  expect(got[0]).toBe('Mar 30 | 13 %')
  expect(got[11]).toBe('Jan 12 | 2 %')
})

test('a week never read has no gauge, and a zero is a real 0 %', () => {
  const tree = drawn(heldOf(report([week(dayOf(11, 14), []), week(dayOf(11, 7), [0])])))
  const [unread, zero] = rowsOf(tree)

  expect(lines(tree)).toEqual(['Dec 14 | no reading', 'Dec 7 | 0 %'])
  expect(alts(must(unread))).toEqual([])
  expect(alts(must(zero))).toEqual(['0 %'])
})

test('several segments keep each figure and the gauge shows the highest', () => {
  const tree = drawn(heldOf(report([week(dayOf(11, 14), [85, 97]), week(dayOf(11, 7), [97, 85])])))

  expect(lines(tree)).toEqual([
    'Dec 14 | 85 %, then 97 % after a reset',
    'Dec 7 | 97 %, then 85 % after a reset',
  ])
  expect(rowsOf(tree).map(alts)).toEqual([['97 %'], ['97 %']])
})

test('a promotion and the full 5 h windows are named at the end of the row', () => {
  const tree = drawn(
    heldOf(
      report([
        week(dayOf(11, 14), [40], { promotions: [{ id: 'a', factor: 2 }], fiveHour: { windows: 9, full: 4 } }),
        week(dayOf(11, 7), [41], { fiveHour: { windows: 9, full: 1 } }),
        week(dayOf(10, 30), [42]),
      ]),
    ),
  )

  expect(lines(tree)).toEqual([
    'Dec 14 | 40 %, quota ×2, 4 full 5 h windows',
    'Dec 7 | 41 %, 1 full 5 h window',
    'Nov 30 | 42 %',
  ])
})

test('the gauge is an error at the target and a success below it', () => {
  const weeks = [week(dayOf(11, 14), [91]), week(dayOf(11, 7), [90])]
  const tones = rowsOf(drawn(heldOf(report(weeks)))).map(fillOf)
  const raised = rowsOf(drawn(heldOf(report(weeks, { limits: { target: 95 } })))).map(fillOf)
  const unknown = rowsOf(drawn(heldOf(report(weeks, { limits: {} })))).map(fillOf)
  const colour = (source: string | undefined) => must(source).match(/fill="(#[0-9a-fA-F]+)"/g)?.join()

  expect(colour(tones[0])).not.toBe(colour(tones[1]))
  expect(colour(raised[0])).toBe(colour(tones[1]))
  expect(colour(unknown[0])).not.toBe(colour(tones[0]))
  expect(colour(unknown[0])).not.toBe(colour(tones[1]))
})

test('a malformed week is skipped and the warnings follow the rows', () => {
  const tree = drawn(
    heldOf(
      report(
        [
          null,
          { start: 'monday', segments: [] },
          { start: dayOf(11, 21) },
          week(dayOf(11, 28), [10], { segments: [{ used: 10 }, { used: 'ten' }] }),
          week(dayOf(11, 14), [55]),
        ],
        { warnings: ['one setting is ignored', 7] },
      ),
    ),
  )

  expect(lines(tree)).toEqual(['Dec 14 | 55 %'])
  expect(said(tree)).toEqual(['Dec 14', '55 %', 'one setting is ignored'])
})

test('a failure after a good answer keeps the rows and gives their age', () => {
  const good = report([week(dayOf(11, 14), [55])])
  for (const failure of [{ v: 1, failed: 'timeout' }, { v: 1, error: 'x' }, { v: 3 }]) {
    const tree = drawn(heldOf(good, failure), 'desktop', 100, NOW + 7 * MINUTE)

    expect(said(tree)).toEqual(['Dec 14', '55 %', 'Not updated: these figures are 7 min old.'])
  }
  // The next good answer drops the caption.
  expect(said(drawn(heldOf(good, { v: 1, failed: 'x' }, good)))).toEqual(['Dec 14', '55 %'])
})

test('an answer with fewer weeks does not take rows away', () => {
  const [last, before] = [week(NOW - 15 * DAY, [55]), week(NOW - 22 * DAY, [60])]
  const held = heldOf(report([last, before]), report([last]))

  expect(held?.good?.rows.map(one => one.used)).toEqual([[55], [60]])
  expect(held?.problem).toEqual({ kind: 'failed', reason: 'fewer weeks than before' })
})

test('a week quoca let expire does not freeze the card', () => {
  const recent = week(NOW - 15 * DAY, [55])
  const held = heldOf(report([recent, week(NOW - 52 * 7 * DAY, [60])]), report([recent]))

  expect(held?.good?.rows.map(one => one.used)).toEqual([[55]])
  expect(held?.problem).toBeNull()
})

test('the rows fit 48, 77, 120 and 160 columns', () => {
  const weeks = [week(dayOf(11, 14), [97, 85], { promotions: [{ id: 'a', factor: 2 }], fiveHour: { windows: 9, full: 4 } })]
  for (const columns of [48, 77, 120, 160]) {
    for (const surface of SURFACES) {
      const row = must(rowsOf(drawn(heldOf(report(weeks)), surface, columns))[0])
      const boxes = ([row.children, row.props?.children].flat(Infinity) as Node[]).filter(Boolean)
      const fixed = boxes.reduce((sum, box) => sum + Number(box.props?.width ?? 0), 0)

      // Borders, padding, two gaps and room for a figure that wraps.
      expect(fixed + 2 + 6).toBeLessThanOrEqual(columns - 2 - 12)
      for (const svg of all(row).filter(one => one.type === 'Svg')) {
        expect(Number(svg.props?.width)).toBeLessThanOrEqual(Number(must(boxes[1]).props?.width) * 8)
      }
      // The figure takes what is left and wraps there.
      expect(must(boxes[2]).props?.flexGrow).toBe(1)
      expect(must(boxes[2]).props?.minWidth).toBe(0)
    }
  }
})

test('a run that fails on the Board side reads as a failed answer', async () => {
  const calls: unknown[] = []
  const engine = (run: () => Promise<{ stdout: string }>) =>
    ({
      plugin: { root: '/plugin' },
      process: {
        run: (argv: string[], options: { timeoutMs: number }) => {
          calls.push([argv.slice(1), options.timeoutMs])

          return run()
        },
      },
    }) as never
  const throwing = (message: string) => engine(() => Promise.reject(new Error(message)))

  expect(await readPastWeeks(throwing('process.run timed out'), ROOT)).toEqual({ v: 1, failed: 'timeout' })
  expect(await readPastWeeks(throwing('spawn ENOENT'), ROOT)).toEqual({ v: 1, failed: 'Error: spawn ENOENT' })
  expect(await readPastWeeks(engine(async () => ({ stdout: 'Welcome' })), ROOT)).toEqual({
    v: 1,
    failed: 'unreadable output',
  })
  expect(calls[0]).toEqual([['/plugin/bin/orch-board-quota', '--json'], 10_000])
})

// The wiring: when quoca is asked.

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

const out = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// Each run of `orch-board-quota` takes the next answer, then repeats the last.
const world = (on: Kit[1], answers: unknown[]) => {
  const seen: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.root', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', () => ({ value: '' }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'microverse-board' }] as never }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    if (!e.argv[1]?.endsWith('orch-board-quota')) {
      return out('')
    }
    seen.push(e.argv)
    const answer = answers[Math.min(seen.length, answers.length) - 1]

    return out(typeof answer === 'string' ? answer : JSON.stringify(answer))
  })

  return seen
}

const GOOD = report([week(dayOf(11, 14), [55])])

const started = async ($: Kit[0]) => {
  await $.session.start({ sessionId: 's1', cwd: ROOT, surfaces: ['desktop'], source: 'startup' } as never)
}

test('quoca is asked for the Quota tab only, when its answer is old and on Refresh', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, [GOOD])
  await started($)
  const screen = await $.ui.mount(PANE)

  await $.command.run(partial<CommandRunInput>({ command: 'board' }))
  await clock.settle()
  await screen.press({ key: 'refresh' })
  await screen.press({ key: 'tab:missions' })
  await clock.settle()
  expect(seen.length).toBe(0)

  await screen.press({ key: 'tab:usage' })
  await clock.settle()
  expect(seen.length).toBe(1)
  expect(must(seen[0]).at(-1)).toBe('--json')

  // Neither the light rhythm nor a return to the tab, before two minutes.
  await clock.advance(MINUTE)
  await screen.press({ key: 'tab:cockpit' })
  await screen.press({ key: 'tab:usage' })
  await clock.settle()
  expect(seen.length).toBe(1)

  await clock.advance(2 * MINUTE)
  await clock.settle()
  expect(seen.length).toBe(1)
  await screen.press({ key: 'tab:usage' })
  await clock.settle()
  expect(seen.length).toBe(2)

  await screen.press({ key: 'refresh' })
  await clock.settle()
  expect(seen.length).toBe(3)
})

test('the pane opening on the Quota tab reads quoca and draws its weeks', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const seen = world(on, [GOOD, 'not json'])
  await started($)
  const screen = await $.ui.mount(PANE)
  await screen.press({ key: 'tab:usage' })
  await clock.settle()
  expect(await screen.find({ type: 'Text', text: /55 %/ })).toBeDefined()

  await clock.advance(3 * MINUTE)
  await $.command.run(partial<CommandRunInput>({ command: 'board' }))
  await clock.settle()
  expect(seen.length).toBe(2)
  expect(await screen.find({ type: 'Text', text: /55 %/ })).toBeDefined()
  expect(await screen.find({ type: 'Text', text: /Not updated/ })).toBeDefined()
})
