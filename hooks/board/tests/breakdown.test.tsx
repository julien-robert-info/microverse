import { expect, test } from 'claude-code/testing'

import type { BoardData } from '../../../types/board'
import { laneOf, productivityOf, renderBreakdown, spendRows } from '../breakdown'
import { lookFor } from '../kit'
import { breakdownOf } from '../missions'
import { must } from './fakes'
import {
  COLUMNS,
  DAY,
  HOUR,
  MINUTE,
  NOW,
  SURFACES,
  all,
  boardOf,
  byKey,
  fake,
  keyOf,
  kids,
  texts,
  type Node,
  type RunShape,
  type Scene,
} from './scene'

type Run = Omit<RunShape, 'cost'> & { cost: number | null }
type Priced = Omit<Scene, 'runs'> & { runs?: Run[] }

// `scene.tsx` types a run's cost as a number, the product has `null` too: the
// board is built with 0, which its total counts the same, then `null` is put back.
const sceneBoard = ({ runs, ...scene }: Priced): BoardData => {
  if (runs === undefined) {
    return boardOf(scene)
  }
  const board = boardOf({ ...scene, runs: runs.map(one => ({ ...one, cost: one.cost ?? 0 })) })
  const built = must(board.heavy?.status?.value.agents).runs
  runs.forEach((one, at) => {
    must(built[at]).cost = one.cost
  })

  return board
}

const openBoard = (scene: Priced = {}): BoardData => {
  const board = sceneBoard(scene)

  return { ...board, view: { ...board.view, toggled: ['costs:where', 'costs:lanes'] } }
}

const drawBoard = (
  surface: (typeof SURFACES)[number],
  board: BoardData,
  columns = COLUMNS,
  isUnread = false,
) =>
  ({
    type: 'Box',
    children: renderBreakdown(
      { ui: fake(surface), board, columns, actions: {} as never, look: lookFor(surface, 'dark') } as never,
      isUnread,
    ),
  }) as Node

const draw = (surface: (typeof SURFACES)[number], scene: Priced = {}, columns = COLUMNS) =>
  drawBoard(surface, openBoard(scene), columns)

const rowsOf = (board: BoardData) => spendRows(board, breakdownOf(board)!)
const productivity = (scene: Priced) => productivityOf(openBoard(scene), breakdownOf(openBoard(scene))!)

// The listed runs, and a total that goes beyond them when `total` says so.
const withTotal = (board: BoardData, total: number): BoardData => {
  const status = board.heavy!.status!.value as { agents: { total: { cost: number } } }
  status.agents.total.cost = total

  return board
}

for (const surface of SURFACES) {
  test(`T1 the table sums cost per model, orders by cost, unattributed last (${surface})`, async () => {
    const rows = rowsOf(openBoard())
    const rowAt = (at: number) => must(rows[at])

    expect(rows.map(one => one.key)).toEqual(['mission:E2', 'mission:E1', 'mission:E3', 'unattributed'])
    expect(rows.map(one => one.total)).toEqual([600, 500, 50, 50])
    expect(rowAt(1).spend.models).toEqual({ Opus: 400, Sonnet: 100, Haiku: 0, Other: 0 })
    expect(rowAt(3).spend.models).toMatchObject({ Opus: 30, Haiku: 20 })
    // 800 read of 1,000 input tokens; the output is counted in the tokens only.
    expect(rowAt(1).cache).toBe(80)
    expect(rowAt(1).tokens).toBe(1200)
    expect(rowAt(0).cache).toBe(25)

    const tree = draw(surface)
    const own = (key: string) => texts(byKey(tree, `costs:row:${key}`)!)
    expect(own('mission:E1')).toEqual(expect.arrayContaining(['$4.00', '$1.00', '$5.00', '1k', '80 %']))
    expect(own('mission:E2')).toEqual(expect.arrayContaining(['$6.00', '25 %']))
    expect(own('unattributed')).toEqual(expect.arrayContaining(['Not attributed', '$0.50', '2 runs']))
    const order = all(tree)
      .map(keyOf)
      .filter(key => key.startsWith('costs:row:'))
    expect(order).toEqual([
      'costs:row:mission:E2',
      'costs:row:mission:E1',
      'costs:row:mission:E3',
      'costs:row:unattributed',
    ])
    // The runs of the rest are listed by the total line, not here.
    expect(texts(tree).join(' ')).not.toContain('misc one')
    // Two finished missions (merged, to merge): (5 + 6) / 2.
    expect(texts(byKey(tree, 'costs:tile:finished')!)).toContain('2')
    expect(texts(byKey(tree, 'costs:tile:per-mission')!)).toContain('$5.50')
    expect(texts(byKey(tree, 'costs:tile:time')!)).toContain('6 runs')
  })

  test(`T2 no finished mission gives a dash, not a division (${surface})`, async () => {
    const tree = draw(surface, {
      isFinishing: false,
      runs: [{ id: 'c1', model: 'claude-haiku-4', description: 'E3 task', cost: 0.5 }],
    })

    expect(texts(byKey(tree, 'costs:tile:finished')!)).toContain('0')
    expect(texts(byKey(tree, 'costs:tile:per-mission')!)).toContain('–')
    // No cache token at all.
    expect(texts(byKey(tree, 'costs:tile:cache')!)).toContain('–')
    expect(texts(tree).join(' ')).not.toMatch(/NaN|Infinity/)
  })

  test(`T3 an empty quota history leaves the breakdown whole (${surface})`, async () => {
    const tree = draw(surface, { history: [] })

    expect(byKey(tree, 'costs:row:mission:E2')).toBeDefined()
    expect(texts(byKey(tree, 'costs:tile:time')!)).toContain('6 runs')
  })

  test(`E33k-T5 finished missions with no listed run give a dash (${surface})`, async () => {
    // E1 (merged) and E2 (to merge) are finished; the only run is E3's.
    const scene = { runs: [{ id: 'c1', model: 'claude-haiku-4', description: 'E3 task', cost: 0.5 }] }

    expect(productivity(scene)).toMatchObject({ finished: 2, perMission: null })
    const tile = texts(byKey(draw(surface, scene), 'costs:tile:per-mission')!)
    expect(tile).toContain('–')
    expect(tile.join(' ')).not.toContain('$')
  })

  test(`E33k-T6 only finished missions with a costed run make the average (${surface})`, async () => {
    const scene = {
      runs: [
        { id: 'b1', model: 'claude-sonnet-4', description: 'E2 task', cost: 6 },
        { id: 'a2', model: 'claude-opus-4', description: 'E1 review', cost: 0 },
      ],
    }

    // E1 and E2 are finished; E1 has no costed run.
    expect(productivity(scene)).toMatchObject({ finished: 2, perMission: 600 })
    expect(texts(byKey(draw(surface, scene), 'costs:tile:per-mission')!)).toContain('$6.00')
  })

  test(`T5 a run still going reaches now in the lanes (${surface})`, async () => {
    const tree = draw(surface, {
      runs: [
        { id: 'g1', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 30 * MINUTE, ended: NOW - 10 * MINUTE, finished: false },
        { id: 'g2', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 60 * MINUTE, ended: NOW - 40 * MINUTE },
      ],
    })
    const track = byKey(tree, 'lane:track:g1')!
    const widths = (key: string) => kids(byKey(tree, key)!).map(one => one.props?.width as number)
    const total = track.props?.width as number
    const end = (key: string) => widths(key).reduce((sum, one) => sum + one, 0)

    expect(end('lane:track:g1')).toBe(total)
    // Started 30 minutes ago: it begins two thirds of the way along the 90 minutes.
    expect(Math.abs((byKey(tree, 'lane:gap:g1')?.props?.width as number) - total * (60 / 90))).toBeLessThanOrEqual(1)
    // A finished run stops where it ended: 40 minutes ago.
    expect(end('lane:track:g2')).toBeLessThan(total)
    expect(laneOf({ started: NOW - 30 * MINUTE, ended: NOW - 10 * MINUTE }, true, NOW, 90)).toEqual({
      offset: 60,
      length: 30,
    })
    expect(laneOf({ started: NOW + MINUTE, ended: NOW + 2 * MINUTE }, true, NOW, 90)).toBeNull()
  })

  test(`T6 a run older than 90 minutes is not in the lanes but is in the table (${surface})`, async () => {
    const tree = draw(surface, {
      runs: [
        { id: 'o1', model: 'claude-opus-4', description: 'E2 task', cost: 2.5, started: NOW - 3 * HOUR, ended: NOW - 2 * HOUR },
        { id: 'n1', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 20 * MINUTE, ended: NOW - 5 * MINUTE },
      ],
    })

    expect(byKey(tree, 'lane:o1')).toBeUndefined()
    expect(byKey(tree, 'lane:n1')).toBeDefined()
    expect(texts(byKey(tree, 'costs:row:mission:E2')!)).toContain('$3.50')
    expect(texts(byKey(tree, 'costs:tile:time')!)).toContain('2 runs')
  })

  test(`model parts plus older runs equal the total in cents, an unpriced run said (${surface})`, async () => {
    const board = withTotal(
      openBoard({
        runs: [
          { id: 'a1', model: 'claude-opus-4', description: 'E1 task', cost: 0.333 },
          { id: 'a2', model: 'claude-sonnet-4', description: 'E1 review', cost: 0.111 },
          { id: 'b1', model: 'mystery-1', description: 'E2 task', cost: 0.075 },
          { id: 'b2', model: 'mystery-2', description: 'E2 review', cost: null },
          { id: 'x1', model: 'claude-haiku-4', description: 'misc', cost: 0.0149 },
        ],
      }),
      2,
    )
    const split = breakdownOf(board)!
    const rows = rowsOf(board)
    const parts = rows.map(row => Object.values(row.spend.models).reduce((sum, one) => sum + one, row.olderCents))

    expect(parts).toEqual(rows.map(row => row.total))
    expect(rows.reduce((sum, row) => sum + row.total, 0)).toBe(split.totalCents)
    expect(split.totalCents).toBe(200)

    const tree = drawBoard(surface, board, 120)
    const own = (key: string) => texts(byKey(tree, `costs:row:${key}`)!).join(' ')
    expect(own('mission:E2')).toContain('1 run without a price')
    expect(own('mission:E2')).not.toContain('$0.00')
    // The older runs have no model: a part of their own, and no run listed for them.
    expect(own('unattributed')).toContain('older runs $1.47, no model')
    const bar = texts(byKey(tree, 'costs:models')!).join(' ')
    for (const part of ['Opus $0.33', 'Sonnet $0.11', 'Haiku $0.01', 'Other $0.08', 'Older runs $1.47']) {
      expect(bar).toContain(part)
    }
    expect(bar).toContain('1 run without a price, not in the bar')
    expect(texts(tree).join(' ')).toContain('$2.00 · 1 run without a price · 5 runs and older runs')
  })

  test(`a mission with no priced run shows no amount (${surface})`, async () => {
    const tree = draw(surface, { runs: [{ id: 'b1', model: 'mystery', description: 'E2 task', cost: null }] }, 120)
    const own = texts(byKey(tree, 'costs:row:mission:E2')!)

    expect(own).toContain('no price')
    expect(own.join(' ')).not.toContain('$')
  })

  test(`no key is drawn twice with both folds open, and narrow rows stack (${surface})`, async () => {
    const runs = [
      { id: 'b1', model: 'claude-sonnet-4', description: 'E2 task', cost: 1, started: NOW - 20 * MINUTE },
      { id: 'x1', model: 'mystery', description: 'misc', cost: 1, started: NOW - 20 * MINUTE },
    ]
    for (const columns of [48, 77, 120, 160]) {
      const tree = draw(surface, { runs }, columns)
      const keys = all(tree)
        .filter(one => one.type === 'Button')
        .map(keyOf)

      expect(keys).toEqual([...new Set(keys)])
      expect(all(tree).filter(one => keyOf(one) === 'costs:row:mission:E2')).toHaveLength(1)
      expect(texts(tree).includes('Tokens')).toBe(columns >= 120)
    }
  })

  test(`closed folds draw their title only (${surface})`, async () => {
    const scene = {
      runs: [{ id: 'b1', model: 'claude-opus-4', description: 'E2 task', cost: 1, started: NOW - 20 * MINUTE, ended: NOW - 5 * MINUTE }],
    }
    const drawn = (board: BoardData) => all(drawBoard(surface, board)).map(keyOf)
    const inside = /^(costs:(table|models|facts|row:)|lane:)/

    expect(drawn(openBoard(scene)).filter(key => inside.test(key)).length).toBeGreaterThan(0)
    const closed = drawn(boardOf(scene))
    expect(closed).toEqual(expect.arrayContaining(['costs:fold:where', 'costs:fold:lanes']))
    expect(closed.filter(key => inside.test(key))).toEqual([])
  })

  test(`the rows say their state once git is read, not before (${surface})`, async () => {
    const read = drawBoard(surface, openBoard(), 120)
    expect(texts(byKey(read, 'costs:row:mission:E1')!)).toContain('Merged')
    expect(texts(byKey(read, 'costs:row:mission:E2')!)).toContain('To merge')

    const unread = drawBoard(surface, openBoard(), 120, true)
    expect(texts(unread).join(' ')).not.toMatch(/To merge|Merged/)
    expect(texts(byKey(unread, 'costs:tile:finished')!)).toContain('–')
  })

  test(`at 48 and 77 columns the long texts wrap or are cut (${surface})`, async () => {
    const runs = [
      { id: 'b1', model: 'claude-opus-4', description: 'E2 task', cost: 0.5 },
      { id: 'b2', model: 'mystery', description: 'E2 review', cost: null },
      { id: 'x1', model: 'claude-haiku-4', description: 'misc', cost: 0.1 },
    ]
    for (const columns of [48, 77]) {
      const tree = drawBoard(surface, withTotal(openBoard({ runs }), 2), columns)
      const wrapOf = (words: string) =>
        all(tree)
          .filter(one => one.type === 'Text' && texts(one).join('').includes(words))
          .map(one => one.props?.wrap)

      expect(wrapOf('$2.00 · ')).toEqual(['wrap'])
      expect(wrapOf('older runs $1.40, no model')).toEqual(['wrap'])
      expect(wrapOf('Older runs $1.40 (')).toEqual(['truncate'])
    }
  })
}

for (const surface of SURFACES) {
  test(`a report that failed leaves the breakdown, dated by the runs read (${surface})`, async () => {
    const board = openBoard()
    const status = board.heavy!.status!.value as unknown as {
      report: unknown
      agents: { since: number }
    }
    status.report = { error: 'no such commit' }
    status.agents.since = Date.UTC(2026, 0, 5, 12)

    const written = texts(drawBoard(surface, board, 120)).join(' ')

    expect(written).toContain('since Jan 5')
    expect(written).not.toContain('last 7 days')
  })
}

// A merge per mission the history knows, at `at`; null states a merge of unknown
// date, which is in no merge read.
const historyWith = (missions: Record<string, number | null>) => {
  const entries = Object.entries(missions).map(([id, at], index) => ({ id, at, hash: `abc000${index}` }))

  return {
    root: 'demo',
    notes: Object.fromEntries(
      entries.map(({ id, at, hash }) => [
        `${id}.md`,
        {
          stamp: '1',
          changedAt: NOW,
          title: null,
          hasOpenBox: false,
          claims: [{ hash, at, sub: null }],
          mentions: [],
          isUnread: false,
        },
      ]),
    ),
    merges: entries.flatMap(({ at, hash }) => (at === null ? [] : [{ hash, at, subject: 'merge: work' }])),
    pending: 0,
    mergesFailed: false,
    listFailed: false,
    isNotesCapped: false,
    isMergesCapped: false,
    opened: null,
  }
}

// A1 merged in the period, and the notes of `id` that could not be read.
const withUnreadNote = (id: string) => {
  const history = historyWith({ A1: RECENT })
  const unread = { stamp: '', changedAt: NOW, title: null, hasOpenBox: false, claims: [], mentions: [], isUnread: true }

  return { ...history, notes: { ...history.notes, [`${id}.md`]: unread } }
}

// The scene's board with a grouped row merged in the period, and its history.
const groupedBoard = (scene: Priced, history: unknown, range: string | null = 'A1-A5'): BoardData => {
  const board = openBoard(scene)
  if (range !== null) {
    const row = { id: range, isRange: true, branch: null, title: 'Grouped', hashes: ['h2'], sections: [] }
    board.light!.missions!.rows.push(row)
    board.heavy!.missions!.hashes.h2 = { ancestor: true, at: NOW - HOUR }
  }

  return { ...board, history: history as never }
}

const finishedOn = (board: BoardData) => productivityOf(board, breakdownOf(board)!)
const tileOf = (surface: (typeof SURFACES)[number], board: BoardData, key: string) =>
  texts(byKey(drawBoard(surface, board, 120), `costs:tile:${key}`)!)

const RECENT = NOW - DAY
const OLD = NOW - 30 * DAY

for (const surface of SURFACES) {
  test(`a grouped row gives way to the missions the history has of it (${surface})`, async () => {
    const board = groupedBoard({}, historyWith({ A1: RECENT, A2: RECENT, A3: OLD, A4: null }))

    // E1, E2, A1 and A2: A3 was merged before the period, A4 has no date.
    expect(finishedOn(board).finished).toBe(4)
    expect(tileOf(surface, board, 'finished')).toContain('4')
    // With none of them in the history, the row is one mission.
    expect(finishedOn(groupedBoard({}, historyWith({ B1: OLD }))).finished).toBe(3)
    // Numbers outside the span are not its missions.
    expect(finishedOn(groupedBoard({}, historyWith({ A10: RECENT }))).finished).toBe(4)
    expect(finishedOn(groupedBoard({}, historyWith({ A9b: RECENT }), 'A9a-A9c')).finished).toBe(3)
    expect(finishedOn(groupedBoard({}, historyWith({ A9d: RECENT }), 'A9a-A9c')).finished).toBe(4)
    expect(finishedOn(groupedBoard({}, historyWith({ A7: RECENT }), 'A6, A7')).finished).toBe(3)
  })

  test(`an Id in the table and in the history counts once (${surface})`, async () => {
    const board = groupedBoard({}, historyWith({ E1: RECENT, E2: RECENT }), null)
    board.light!.missions!.rows.push({ ...must(board.light!.missions!.rows[0]) })

    expect(finishedOn(board).finished).toBe(2)
    expect(tileOf(surface, board, 'finished')).toContain('2')
  })

  test(`a history not read gives a dash only when a grouped row could hide missions (${surface})`, async () => {
    const unread = [
      undefined,
      null,
      { ...historyWith({ A1: RECENT }), pending: 2 },
      { ...historyWith({ A1: RECENT }), listFailed: true },
      { ...historyWith({ A1: RECENT }), mergesFailed: true },
      { ...historyWith({ A1: RECENT }), merges: null },
      withUnreadNote('A2'),
    ]
    for (const history of unread) {
      const board = groupedBoard({}, history)

      expect(finishedOn(board)).toMatchObject({ finished: null, perMission: null })
      expect(tileOf(surface, board, 'finished')).toContain('–')
      expect(tileOf(surface, board, 'per-mission')).toContain('–')
    }
    expect(finishedOn(groupedBoard({}, undefined, null)).finished).toBe(2)
    // A file the row does not list hides none of its missions.
    // E1, E2 and A1.
    expect(finishedOn(groupedBoard({}, withUnreadNote('B2'))).finished).toBe(3)
  })

  test(`cost per mission is the mean over the finished missions with a price (${surface})`, async () => {
    const scene = {
      isFinishing: false,
      runs: [
        { id: 'a1', model: 'claude-opus-4', description: 'A1 task', cost: 10.75 },
        { id: 'a2', model: 'claude-opus-4', description: 'A2 task', cost: 3.5 },
        { id: 'a7', model: 'mystery', description: 'A2 review', cost: null },
        { id: 'a3', model: 'claude-opus-4', description: 'A3 task', cost: 20 },
        { id: 'a6', model: 'claude-opus-4', description: 'A6 task', cost: 6 },
      ],
    }
    const board = groupedBoard(scene, historyWith({ A1: RECENT, A2: RECENT, A3: OLD, A5: RECENT }))
    const own = { id: 'A6', isRange: false, branch: null, title: 'Own row', hashes: ['h3'], sections: [] }
    board.light!.missions!.rows.push(own)
    board.heavy!.missions!.hashes.h3 = { ancestor: true, at: NOW - HOUR }

    // A5 is finished with no run; A3 was merged before the period.
    expect(finishedOn(board)).toMatchObject({ finished: 4, perMission: 675, unpriced: 1 })
    expect(tileOf(surface, board, 'finished')).toContain('4')
    expect(tileOf(surface, board, 'per-mission')).toEqual(expect.arrayContaining(['$6.75', 'agents only, 1 unpriced']))
  })

  test(`a long title leaves the Id whole on a wide list (${surface})`, async () => {
    const tree = draw(surface, {}, 160)
    const holder = all(tree).find(one => one.type === 'Box' && kids(one).some(kid => keyOf(kid) === 'costs:open:E1'))

    expect(holder?.props?.flexShrink).toBe(0)
  })
}
