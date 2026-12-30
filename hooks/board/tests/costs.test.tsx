import { expect, test } from 'claude-code/testing'

import type { CostRun } from '../../../types/board'
import { centsOf, spendWords, splitCosts, type CostInput, type CostSplit } from '../costs'
import { linkAgent, type LinkRow } from '../link'

const row = (id: string, branch: string | null = null, isRange = false): LinkRow => ({ id, branch, isRange })

const run = (agentId: string, description: string, cost: number | null = 1): CostRun => ({
  agentId,
  type: 'general-purpose',
  model: 'claude-test',
  description,
  started: 1000,
  ended: 61_000,
  requests: 1,
  tokens: { input: 0, write5m: 0, write1h: 0, read: 0, output: 0 },
  cost,
  advisor: { calls: 0, cost: 0 },
  finished: true,
})

const split = (runs: CostRun[], more: Partial<CostInput> = {}, total?: number) =>
  splitCosts({
    live: [],
    reading: {
      since: 0,
      runs,
      total: total ?? runs.reduce((sum, one) => sum + (one.cost ?? 0), 0),
      briefs: {},
    },
    rows: [row('E33'), row('E34')],
    stems: [],
    trees: [],
    briefs: {},
    ...more,
  })

const cents = (costs: CostSplit, id: string) => costs.byMission.get(id)?.cents ?? 0
const sumOf = (costs: CostSplit) =>
  [...costs.byMission.values()].reduce((sum, spend) => sum + spend.cents, 0) +
  costs.loose.cents +
  costs.olderCents

test('attributed and not attributed add up to the total in cents, past 200 runs', async () => {
  const runs = Array.from({ length: 301 }, (_, at) =>
    run(`a${at}`, at % 3 === 0 ? 'E33 work' : at % 3 === 1 ? 'E34a work' : 'other work', 0.07),
  )
  const costs = split(runs, {}, 21.07)

  expect(costs.byMission.get('E33')?.runs.length).toBe(101)
  expect(cents(costs, 'E33')).toBe(707)
  expect(cents(costs, 'E34')).toBe(700)
  expect(costs.loose.cents).toBe(700)
  expect(costs.olderCents).toBe(0)
  expect(costs.totalCents).toBe(2107)
  expect(sumOf(costs)).toBe(costs.totalCents)
})

test('what the total has beyond the listed runs is kept as older runs', async () => {
  const costs = split([run('a1', 'E33 work', 0.1), run('a2', 'other', 0.2)], {}, 1.04)

  expect(costs.olderCents).toBe(74)
  expect(costs.totalCents).toBe(104)
  expect(sumOf(costs)).toBe(104)
})

test('the same agent in both sources counts once, the live run winning a tie', async () => {
  const costs = split([run('a1', 'E33 work', 2), run('a2', 'E34 work', 3)], {
    live: [run('a1', 'E34 work', 2.5), run('a3', 'E33 work', 4)],
  })

  expect(cents(costs, 'E33')).toBe(400)
  expect(cents(costs, 'E34')).toBe(550)
  expect(costs.byMission.get('E34')?.runs.map(one => one.agentId)).toEqual(['a1', 'a2'])
  expect(costs.olderCents).toBe(0)
  expect(costs.totalCents).toBe(950)
})

test('two sub-missions of one mission give it the run, two missions give it to none', async () => {
  const costs = split([
    run('a1', 'E33m-M12a and E33m-M13', 1),
    run('a2', 'E33a then E34b', 2),
    run('a3', 'E3 board', 4),
  ])

  expect(cents(costs, 'E33')).toBe(100)
  expect(cents(costs, 'E34')).toBe(0)
  expect(costs.loose.runs.map(one => one.agentId)).toEqual(['a2', 'a3'])

  const rows = [row('E33'), row('E34')]
  const linked = (description: string) => linkAgent({ agentId: 'x', description }, rows, [])
  expect(linked('E33a and E33f2')).toBe('E33')
  expect(linked('E33a then E34b')).toBeNull()
})

test('an Id only a grouped row covers goes to its own history mission', async () => {
  const rows = [row('E1-E43, E37', null, true), row('E33')]

  expect([...split([run('a1', 'E37 work')], { rows, stems: ['E37'] }).byMission.keys()]).toEqual(['E37'])
  expect([...split([run('a1', 'E37b work')], { rows, stems: ['E37'] }).byMission.keys()]).toEqual(['E37'])
  expect(split([run('a1', 'E37 work')], { rows }).loose.runs.length).toBe(1)
})

test('the history missions come after the table, and add to what it knows', async () => {
  const runs = [run('a1', 'E50-M2 work'), run('a2', 'E33m-M13 work'), run('a3', 'E33 after E50')]
  const before = split(runs)
  const after = split(runs, { stems: ['E50', 'E33m-M13'] })

  expect(before.loose.runs.map(one => one.agentId)).toEqual(['a1'])
  expect([...after.byMission.keys()].sort()).toEqual(['E33', 'E50'])
  expect(after.byMission.get('E33')?.runs.map(one => one.agentId)).toEqual(['a2'])
  // Named together, the table mission and the history one are two.
  expect(after.loose.runs.map(one => one.agentId)).toEqual(['a3'])
})

test('a row named as a notes file is a mission of the table', async () => {
  const rows = [row('E49c-a', 'feat/x', true)]
  const costs = split([run('a1', 'E49c-a review'), run('a2', 'review')], {
    rows,
    stems: ['E49c-a'],
    briefs: { a2: 'feat/x' },
  })

  expect(costs.byMission.get('E49c-a')?.runs.length).toBe(2)
})

test('the branch of the brief, then of the worktree, come before the description', async () => {
  const rows = [row('E33', 'feat/a'), row('E34', 'feat/b')]
  const costs = split([run('a1', 'E34 work', 1), run('a2', 'E34 work', 2), run('a3', 'E34 work', 4)], {
    rows,
    briefs: { a1: 'feat/a' },
    trees: [{ branch: 'feat/a', path: '/w/agent-a2' }],
  })

  expect(cents(costs, 'E33')).toBe(300)
  expect(cents(costs, 'E34')).toBe(400)
})

test('a run without a price is said and never counted as free', async () => {
  const costs = split([run('a1', 'E33 work', null), run('a2', 'E33 work', 1.5), run('a3', 'E34 work', null)])
  const mixed = costs.byMission.get('E33')
  const bare = costs.byMission.get('E34')

  expect(mixed === undefined ? '' : spendWords(mixed)).toBe('$1.50 · 1 run without a price')
  expect(bare === undefined ? '' : spendWords(bare)).toBe('1 run without a price')
  expect(costs.totalCents).toBe(150)
  expect(mixed?.time).toBe(120_000)
  expect(centsOf(0.1 + 0.2)).toBe(30)
})

const ids = (costs: CostSplit, id: string) => costs.byMission.get(id)?.runs.map(one => one.agentId)

test('the same agent listed in part keeps the run with the most requests', async () => {
  const whole = { ...run('a1', 'E33 work', 5), requests: 40 }
  const tail = { ...run('a1', 'E33 work', 1), requests: 8 }
  const newer = { ...run('a2', 'E34 work', 3), requests: 12 }
  const older = { ...run('a2', 'E34 work', 2), requests: 9 }
  const costs = split([whole, older], { live: [tail, newer] })

  expect(cents(costs, 'E33')).toBe(500)
  expect(cents(costs, 'E34')).toBe(300)
  expect(costs.totalCents).toBe(800)
  expect(sumOf(costs)).toBe(800)
})

test('a sub-lot of a hyphenated history mission goes to it, the table first', async () => {
  const runs = [run('a1', 'E33m-M13a build'), run('a2', 'E50-M2a work'), run('a3', 'E50-M21 work')]
  const stems = ['E33', 'E33m', 'E33m-M13', 'E50-M2']
  const gone = split(runs, { rows: [row('E34')], stems })
  const listed = split(runs, { rows: [row('E33')], stems })

  expect(ids(gone, 'E33m-M13')).toEqual(['a1'])
  expect(ids(gone, 'E50-M2')).toEqual(['a2'])
  expect(gone.loose.runs.map(one => one.agentId)).toEqual(['a3'])
  expect(ids(listed, 'E33')).toEqual(['a1'])
})

test('a history mission says which table mission takes its runs, once that one has some', async () => {
  const stems = ['E33j', 'E33m-M13', 'E34a', 'E60']
  const costs = split([run('a1', 'E33j build')], { stems })

  expect([...costs.countedIn]).toEqual([
    ['E33j', 'E33'],
    ['E33m-M13', 'E33'],
  ])
})

test('a live run ended before the period read is left out of the split and the total', async () => {
  const at = (agentId: string, ended: number) => ({ ...run(agentId, 'E33 work', 3), started: ended - 1000, ended })
  const costs = split([], {
    reading: { since: 10_000, runs: [], total: 0, briefs: {} },
    live: [at('a1', 9_999), at('a2', 10_000)],
  })

  expect(ids(costs, 'E33')).toEqual(['a2'])
  expect(costs.totalCents).toBe(300)
})
