import { expect, test } from 'claude-code/testing'

import type { HistoryMerge, HistoryRow } from '../../../types/board'
import { factsOf, mergesById, parseMerges, placeHistory } from '../history'
import { must } from './fakes'

const full = (short: string) => short.padEnd(40, '0')
const merge = (short: string, day: number, subject = `merge: ${short}`): HistoryMerge => ({
  hash: full(short),
  at: Date.UTC(2026, 0, day),
  subject,
})
const row = (id: string, isMerged: boolean, ...hashes: string[]): HistoryRow => ({
  id,
  isRange: false,
  isMerged,
  hashes,
})

const facts = (texts: Record<string, string>) =>
  Object.fromEntries(
    Object.entries(texts).map(([id, text], index) => [`${id}.md`, factsOf(id, text, 's', 1_000 + index)]),
  )

const place = (
  texts: Record<string, string>,
  merges: HistoryMerge[] | null,
  rows: HistoryRow[] = [],
  isComplete = true,
  isJudged = true,
) => placeHistory({ notes: facts(texts), merges, rows, isComplete, isJudged })

const ids = (entries: { id: string }[]) => entries.map(entry => entry.id)
const proofs = (places: ReturnType<typeof place>, id: string) =>
  places.finished.find(entry => entry.id === id)?.merges ?? []

test('H1 the git log is read line by line, and a line of another shape voids it', () => {
  const at = 1_767_000_000
  expect(parseMerges(`${full('abc1234')}\t${at}\tmerge: a\ttab\n`)).toEqual([
    { hash: full('abc1234'), at: at * 1000, subject: 'merge: a tab' },
  ])
  expect(parseMerges('')).toEqual([])
  expect(parseMerges(`${full('abc1234')}\t${at}\tfine\nfatal: broken\n`)).toBe(null)
})

test('H2 a Merged: line proves a merge, with a dash, bold or text before its day', () => {
  const places = place(
    {
      E1: 'Merged: 1111111, 2026-01-02 (E1a)\n',
      E2: '- **Merged:** `2222222` (elsewhere), 2026-01-03\n',
      E3: '  * **Merged**: 3333333 2026-01-04\n',
      E4: 'Merged: 4444444\nMerged: 4444444, 2026-13-40\nThe work was Merged: 4444444, 2026-01-05\n',
      E5: '```\nMerged: 5555555, 2026-01-06\n```\n',
    },
    [merge('1111111', 11), merge('2222222', 12), merge('3333333', 13), merge('4444444', 14), merge('5555555', 15)],
  )
  expect(ids(places.finished)).toEqual(['E3', 'E2', 'E1'])
  // Git's day, not the line's; the sub-mission the line names.
  expect(proofs(places, 'E1')).toEqual([
    { hash: full('1111111'), at: Date.UTC(2026, 0, 11), sub: 'E1a', isKnown: true },
  ])
  expect(ids(places.none).sort()).toEqual(['E4', 'E5'])
  expect(places.others.map(one => one.hash)).toEqual([full('4444444'), full('5555555')])
})

test('H3 every merge of a file is kept and the latest dates the mission', () => {
  const places = place(
    { E1: 'Merged: 2222222, 2026-02-01 (E1b)\nMerged: 1111111, 2026-02-02 (E1a)\nMerged: 1111111, 2026-02-02\n' },
    [merge('1111111', 11), merge('2222222', 22)],
  )
  expect(proofs(places, 'E1').map(one => one.sub)).toEqual(['E1b', 'E1a'])
  expect(must(places.finished[0]).at).toBe(Date.UTC(2026, 0, 22))
})

test('H4 a Merged: hash git does not know is kept, marked, and dated by its line', () => {
  const texts = { E1: 'Merged: 9999999 (another repository), 2026-03-01\n' }
  expect(proofs(place(texts, [merge('1111111', 1)]), 'E1')).toEqual([
    { hash: '9999999', at: Date.UTC(2026, 2, 1), sub: null, isKnown: false },
  ])
  // Git not read: nothing says the hash is unknown, and the proof still shows.
  expect(must(proofs(place(texts, null, [], false), 'E1')[0]).isKnown).toBe(null)
})

test('H5 a merged row claims its merges, an unmerged one claims none', () => {
  const merges = [merge('1111111', 1), merge('2222222', 2), merge('3333333', 3)]
  const places = place({}, merges, [
    row('E1', true, '1111111'),
    row('E2', false, '2222222'),
    { ...row('E3-E5', true, '3333333'), isRange: true },
  ])
  expect(places.others.map(one => one.hash)).toEqual([full('2222222')])
})

test('H6 an older note links a merge it names in a sentence', () => {
  const places = place(
    {
      E1: '- Fusionné et poussé : `1111111` (commit `8888888`)\n',
      E2: 'Mergé le 2026-01-23 (`2222222`)\n',
      E3: 'It was merged by hand as `3333333`.\n',
    },
    [merge('1111111', 1), merge('2222222', 2), merge('3333333', 3)],
  )
  expect(ids(places.finished)).toEqual(['E3', 'E2', 'E1'])
  expect(places.others).toEqual([])
})

test('H7 an older sentence is refused when it proves nothing', () => {
  const merges = [merge('1111111', 1), merge('2222222', 2), merge('3333333', 3), merge('4444444', 4), merge('5555555', 5)]
  const places = place(
    {
      // Two claimants.
      E1: 'Mergé (`1111111`)\n',
      E2: 'Merged: 1111111, 2026-01-02\n',
      // A mission of another family on the line.
      E3: 'E9b mergé (`2222222`)\n',
      E9: 'Nothing.\n',
      // A hash git does not know.
      E4: 'Mergé (`7777777`)\n',
      // Under seven characters.
      E5: 'Mergé (`333333`)\n',
      // A file with a `Merged:` line is not read for sentences.
      E6: 'Merged: 4444444, 2026-01-04\nMergé (`5555555`)\n',
    },
    merges,
  )
  expect(ids(places.finished).sort()).toEqual(['E2', 'E6'])
  expect(proofs(places, 'E6').length).toBe(1)
  expect(ids(places.none).sort()).toEqual(['E1', 'E3', 'E4', 'E5', 'E9'])
  expect(places.others.map(one => one.hash)).toEqual([full('2222222'), full('3333333'), full('5555555')])
})

test('H8 a merge a row claims is not linked to another note', () => {
  const places = place(
    { E1: 'Mergé (`1111111`)\n', E7: 'Mergé (`2222222`)\n' },
    [merge('1111111', 1), merge('2222222', 2)],
    [row('E2', true, '1111111'), row('E7', true, '2222222')],
  )
  // E7 has its row: the history draws nothing for it.
  expect(ids(places.finished)).toEqual([])
  expect(ids(places.none)).toEqual(['E1'])
})

test('H9 an open box keeps a note open, a doubtful one does not', () => {
  const places = place(
    {
      E1: 'Merged: 1111111, 2026-01-01\n- [ ] still to do\n',
      E2: 'Merged: 2222222, 2026-01-01\n- [?] to confirm\n- [x] done\n```\n- [ ] sample\n```\n',
      E3: '- [ ] never merged\n',
    },
    [merge('1111111', 1), merge('2222222', 2)],
  )
  expect(ids(places.finished)).toEqual(['E2'])
  expect(ids(places.open).sort()).toEqual(['E1', 'E3'])
})

test('H10 the family of an unmerged row keeps an unproved note open, not a proved one', () => {
  const rows = [row('E3', false), row('E5', true), row('E33', false)]
  const places = place(
    { E3m: 'Notes.\n', E5m: 'Notes.\n', E33m: 'Merged: 1111111, 2026-01-01\n' },
    [merge('1111111', 1)],
    rows,
  )
  expect(ids(places.open)).toEqual(['E3m'])
  expect(ids(places.none)).toEqual(['E5m'])
  expect(ids(places.finished)).toEqual(['E33m'])
})

test('H11 a note with a row of its own has no entry, its hyphen included', () => {
  const texts = { E1: 'Notes.\n', 'E2m-M12': '- [ ] open\n' }
  const rows = [row('E1', false), { ...row('E2m-M12', false), isRange: true }]
  expect(place(texts, [], rows)).toEqual({ finished: [], open: [], none: [], others: [] })
})

test('H12 nothing is decided before every file and git are read', () => {
  const texts = { E1: 'Mergé (`1111111`)\n', E2: 'Notes.\n', E3: '- [ ] open\n' }
  const early = place(texts, [merge('1111111', 1), merge('2222222', 2)], [], false)
  expect(early).toEqual({ finished: [], open: early.open, none: [], others: [] })
  expect(ids(early.open)).toEqual(['E3'])
  // The rows not judged: neither the family's notes nor the unclaimed merges.
  const unjudged = place(texts, [merge('2222222', 2)], [row('E2m', false), row('E9', false)], true, false)
  expect(ids(unjudged.none)).toEqual(['E1'])
  expect(ids(unjudged.open)).toEqual(['E3'])
  expect(unjudged.others).toEqual([])
})

test('H13 each group is ordered by its date', () => {
  const places = place(
    { E1: 'a\n', E2: 'b\n', E3: '- [ ] c\n', E4: '- [ ] d\n' },
    [],
  )
  expect(ids(places.none)).toEqual(['E2', 'E1'])
  expect(ids(places.open)).toEqual(['E4', 'E3'])
})

test('H14 a sentence links nothing until git has judged the rows', () => {
  const texts = { E1: 'fusionné en `1111111`.\n' }
  const merges = [merge('1111111', 11)]
  const rows = [row('E2', false, '1111111')]
  expect(ids(place(texts, merges, rows, true, false).finished)).toEqual([])
  expect(place(texts, merges, rows, true, false).others).toEqual([])
  // Judged merged, the row claims the hash; unmerged, it claims nothing.
  expect(ids(place(texts, merges, [row('E2', true, '1111111')]).finished)).toEqual([])
  expect(ids(place(texts, merges, rows).finished)).toEqual(['E1'])
})

test('H15 a sentence naming a sister that has its own notes proves nothing here', () => {
  const places = place({ E1a: 'E1b mergé (`1111111`)\n', E1b: 'Notes.\n' }, [merge('1111111', 1)])
  expect(ids(places.finished)).toEqual([])
  expect(places.others.map(one => one.hash)).toEqual([full('1111111')])
})

test('H16 a merge whose subject names a sister that has its own notes is not linked', () => {
  const places = place(
    { E2a: 'Mergé (`2222222`)\n', E2b: 'Notes.\n' },
    [merge('2222222', 2, 'merge: a batch (E2b)')],
  )
  expect(ids(places.finished)).toEqual([])
  expect(places.others.map(one => one.hash)).toEqual([full('2222222')])
})

test('H17 a sentence naming the mission too, or a child without notes, is kept', () => {
  const places = place(
    {
      E3a: 'E3a et E3b mergés (`3333333`)\n',
      E3b: 'Notes.\n',
      E4: 'E4c mergé (`4444444`)\n',
    },
    [merge('3333333', 3, 'merge: two batches (E3a, E3b)'), merge('4444444', 4, 'merge: a child (E4c)')],
  )
  expect(ids(places.finished)).toEqual(['E4', 'E3a'])
  expect(proofs(places, 'E3a').map(one => one.hash)).toEqual([full('3333333')])
  expect(proofs(places, 'E4').map(one => [one.hash, one.sub])).toEqual([[full('4444444'), 'E4c']])
})

test('H18 a sentence naming a sister without notes proves nothing here', () => {
  const places = place({ E5a: 'E5b mergé (`1111111`)\n' }, [merge('1111111', 1)])
  expect(ids(places.finished)).toEqual([])
  expect(places.others.map(one => one.hash)).toEqual([full('1111111')])
})

test('H19 a merge whose subject names a sister without notes is not linked', () => {
  const places = place({ E6a: 'Mergé (`2222222`)\n' }, [merge('2222222', 2, 'merge: a batch (E6b)')])
  expect(ids(places.finished)).toEqual([])
  expect(places.others.map(one => one.hash)).toEqual([full('2222222')])
})

test('H20 the merge of a parent is not that of its child', () => {
  const places = place({ E7c: 'E7 mergé (`3333333`)\n' }, [merge('3333333', 3)])
  expect(ids(places.finished)).toEqual([])
})

test('H21 one more digit after a number makes another mission, not a child', () => {
  const places = place({ E3: 'E33 mergé (`4444444`)\n', E33a: 'Notes.\n' }, [merge('4444444', 4)])
  expect(ids(places.finished)).toEqual([])
})

test('H22 a child without notes is kept, after a hyphen or a letter', () => {
  const places = place(
    { E8l: 'E8l-A mergé (`5555555`)\n', E9j: 'E9j2 mergé (`6666666`)\n' },
    [merge('5555555', 5, 'merge: a part (E8l-A)'), merge('6666666', 6, 'merge: a part (E9j2)')],
  )
  expect(ids(places.finished)).toEqual(['E9j', 'E8l'])
  expect(proofs(places, 'E8l').map(one => one.sub)).toEqual(['E8l-A'])
  expect(proofs(places, 'E9j').map(one => one.sub)).toEqual(['E9j2'])
})

test('H23 a rule label beside a child does not cost the link', () => {
  const places = place(
    { E4k: 'E4k2 mergé (`7777777`), R17 et B5 appliquées.\n' },
    [merge('7777777', 7, 'merge: a part (E4k2)')],
  )
  expect(ids(places.finished)).toEqual(['E4k'])
})

const byId = (
  texts: Record<string, string>,
  merges: HistoryMerge[] | null,
  rows: HistoryRow[] = [],
  isComplete = true,
  isJudged = true,
) => mergesById({ notes: facts(texts), merges, rows, isComplete, isJudged })

const short = (entries: { hash: string; sub: string | null }[]) =>
  entries.map(one => [one.hash.slice(0, 7), one.sub])

test('H24 a mission of the table has its merges by its row, its Merged: lines and a sub-mission', () => {
  const merges = [
    merge('1111111', 1, 'merge: the base (E3)'),
    merge('2222222', 2),
    merge('3333333', 3, 'merge: a part (E3b)'),
    merge('4444444', 4, 'merge: another part (E3c)'),
    merge('5555555', 5),
  ]
  const of = byId(
    { E3: 'Merged: 2222222, 2026-01-02 (E3a)\n', E7: 'Mergé (`5555555`)\n' },
    merges,
    [row('E3', true, '1111111', '3333333', '4444444', '9999999'), row('E7', false)],
  )
  // The hash of the row that is no merge (a plain commit) is no result beside real ones.
  expect(short(of('E3'))).toEqual([
    ['4444444', 'E3c'],
    ['3333333', 'E3b'],
    ['2222222', 'E3a'],
    ['1111111', null],
  ])
  expect(short(of('E7'))).toEqual([['5555555', null]])
  expect(of('E8')).toEqual([])
})

test('H25 a merge about a sister is refused for a mission of the table too', () => {
  const merges = [merge('1111111', 1, 'merge: the other (E5b)'), merge('2222222', 2, 'merge: the other (E5b)')]
  const of = byId(
    { E5a: 'Mergé (`1111111`)\n', E5b: 'Nothing.\n' },
    merges,
    [row('E5a', true, '2222222')],
  )
  expect(of('E5a')).toEqual([])
})

test('H26 a row hash git does not know is kept when the row has no other merge', () => {
  const rows = [row('E3', true, '9999999'), row('E4', false, '1111111')]
  const of = byId({}, [merge('1111111', 1)], rows)
  expect(of('E3')).toEqual([{ hash: '9999999', at: null, sub: null, isKnown: false }])
  expect(of('E4')).toEqual([])
  expect(must(byId({}, null, rows, false)('E3')[0]).isKnown).toBe(null)
})

test('H27 a range row gives the merges it cites to the id it names', () => {
  const rows = [{ ...row('E3-E5', true, '1111111'), isRange: true }]
  const of = byId({ E5: 'Notes.\n' }, [merge('1111111', 1, 'merge: the last (E5)')], rows)
  expect(short(of('E3-E5'))).toEqual([['1111111', null]])
})
