// What the agents cost, mission by mission: no engine call and no `.tsx` import.
// Sums are in whole cents, so the parts always add up to the total.
import type { CostReading, CostRun } from '../../types/board'

import { missionOfBranch, missionOfToken, type LinkAgent, type LinkRow, type LinkTree } from './link'
import { MODEL_KEYS, modelOf, type ModelKey } from './models'

export type CostInput = {
  // The runs the status script listed for the report or for the last days.
  live: CostRun[]
  reading: CostReading
  // The rows of the mission table.
  rows: LinkRow[]
  // The missions the history knows, by the name of their notes file.
  stems: string[]
  trees: LinkTree[]
  // By agent Id.
  briefs: Record<string, string>
}

export type Spend = {
  cents: number
  // The same cents by model family: they add up to `cents`.
  models: Record<ModelKey, number>
  runs: CostRun[]
  // Milliseconds of agent time.
  time: number
  // Runs whose model has no price: they add nothing to `cents`.
  unpriced: number
}

export type CostSplit = {
  since: number
  byMission: Map<string, Spend>
  // The listed runs that no mission gets.
  loose: Spend
  // What the script totalled beyond the runs it listed.
  olderCents: number
  // History missions whose runs go to a table mission that has some.
  countedIn: Map<string, string>
  totalCents: number
}

type Missions = {
  table: LinkRow[]
  tableIds: Set<string>
  historyIds: Set<string>
}

const missionsOf = (rows: LinkRow[], stems: string[]): Missions => {
  const known = new Set(stems)
  // A row named as a notes file is that mission's, even when its hyphen makes
  // the table's parser read it as a range.
  const table = rows.filter(row => !row.isRange || known.has(row.id)).map(row => ({ ...row, isRange: false }))
  const tableIds = new Set(table.map(row => row.id))

  return { table, tableIds, historyIds: new Set(stems.filter(stem => !tableIds.has(stem))) }
}

const partsIn = (word: string, ids: Set<string>) =>
  word.split('-').filter(Boolean).flatMap(part => missionOfToken(part, ids) ?? [])

// The hyphenated Id a word is a sub-lot of: `E50-M2a` gives `E50-M2`.
const hyphenStemOf = (word: string, ids: Set<string>): string | null => {
  const at = word.lastIndexOf('-') + 1
  const head = word.slice(0, at)
  const lasts = new Set([...ids].filter(id => id.startsWith(head)).map(id => id.slice(at)))
  const last = at === 0 ? null : missionOfToken(word.slice(at), lasts)

  return last === null ? null : `${head}${last}`
}

// A hyphenated word such as `E33m-M13` is looked up in the table first, part by
// part: the history mission of that very name comes after its table mission.
const missionsOfWord = (word: string, { tableIds, historyIds }: Missions): string[] => {
  if (tableIds.has(word)) {
    return [word]
  }
  const inTable = partsIn(word, tableIds)
  if (inTable.length > 0) {
    return inTable
  }
  if (historyIds.has(word)) {
    return [word]
  }
  const stem = hyphenStemOf(word, historyIds)

  return stem === null ? partsIn(word, historyIds) : [stem]
}

const attribute = (agent: LinkAgent, missions: Missions, trees: LinkTree[]): string | null => {
  const fromBranch = missionOfBranch(agent, missions.table, trees)
  if (fromBranch !== null) {
    return fromBranch
  }
  const named = new Set(
    agent.description.split(/[^A-Za-z0-9-]+/).flatMap(word => missionsOfWord(word, missions)),
  )

  return named.size === 1 ? ([...named][0] ?? null) : null
}

export const centsOf = (dollars: number) => Math.round(dollars * 100)

// The cents of one run; none without a price.
const priceOf = (run: CostRun) => (typeof run.cost === 'number' && Number.isFinite(run.cost) ? centsOf(run.cost) : null)

const noModels = (): Spend['models'] => ({ Opus: 0, Sonnet: 0, Haiku: 0, Other: 0 })

const noSpend = (): Spend => ({ cents: 0, models: noModels(), runs: [], time: 0, unpriced: 0 })

const add = (spend: Spend, run: CostRun) => {
  spend.runs.push(run)
  // A run whose times are garbled adds no time, never NaN.
  spend.time += Math.max(0, run.ended - run.started) || 0
  const cents = priceOf(run)
  if (cents === null) {
    spend.unpriced += 1
  } else {
    spend.cents += cents
    spend.models[modelOf(run.model)] += cents
  }
}

export const spendOf = (runs: CostRun[]): Spend => {
  const spend = noSpend()
  for (const run of runs) {
    add(spend, run)
  }

  return spend
}

export const splitCosts = ({ live, reading, rows, stems, trees, briefs }: CostInput): CostSplit => {
  // Each agent counts once. A list that starts at a date holds only the end of
  // a run that straddles it, so the copy with the most requests is kept, the
  // live one on a tie. A live run older than the period read is not part of it.
  const runs = new Map(reading.runs.map(run => [run.agentId, run]))
  for (const run of live) {
    const read = runs.get(run.agentId)
    if (run.ended >= reading.since && !(read !== undefined && read.requests > run.requests)) {
      runs.set(run.agentId, run)
    }
  }
  const missions = missionsOf(rows, stems)
  const byMission = new Map<string, Spend>()
  const loose = noSpend()
  let totalCents = 0
  for (const run of runs.values()) {
    const mission = attribute(
      { agentId: run.agentId, description: run.description, briefBranch: briefs[run.agentId] },
      missions,
      trees,
    )
    let spend = loose
    if (mission !== null) {
      spend = byMission.get(mission) ?? noSpend()
      byMission.set(mission, spend)
    }
    add(spend, run)
    totalCents += priceOf(run) ?? 0
  }
  const listed = reading.runs.reduce((sum, run) => sum + (priceOf(run) ?? 0), 0)
  const olderCents = Math.max(0, centsOf(reading.total) - listed)
  const countedIn = new Map<string, string>()
  for (const stem of missions.historyIds) {
    const [parent, ...others] = new Set(partsIn(stem, missions.tableIds))
    if (parent !== undefined && others.length === 0 && byMission.has(parent)) {
      countedIn.set(stem, parent)
    }
  }

  return { since: reading.since, byMission, loose, olderCents, countedIn, totalCents: totalCents + olderCents }
}

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`

export const runsWord = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`

export const joinSpend = (spends: Spend[]): Spend => ({
  cents: spends.reduce((sum, one) => sum + one.cents, 0),
  models: spends.reduce((sum, one) => {
    for (const key of MODEL_KEYS) {
      sum[key] += one.models[key]
    }

    return sum
  }, noModels()),
  runs: spends.flatMap(one => one.runs),
  time: spends.reduce((sum, one) => sum + one.time, 0),
  unpriced: spends.reduce((sum, one) => sum + one.unpriced, 0),
})

// Null when no run of the set has a price: there is no amount to show, not $0.
// `olderCents` is an amount known without its runs.
export const amountWords = ({ cents, runs, unpriced }: Spend, olderCents = 0) =>
  olderCents === 0 && unpriced > 0 && unpriced === runs.length ? null : money(cents + olderCents)

// The amount of a set of runs: a run without a price is said, never counted as
// free.
export const spendWords = (spend: Spend, olderCents = 0) => {
  const missing = spend.unpriced === 0 ? null : `${runsWord(spend.unpriced)} without a price`

  return [amountWords(spend, olderCents), missing].filter(part => part !== null).join(' · ')
}
