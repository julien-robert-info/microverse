// What the agents cost, mission by mission: no engine call and no `.tsx` import.
// Sums are in whole cents, so the parts always add up to the total.
import type { CostReading, CostRun } from '../../types/board'

import { missionOfBranch, missionOfToken, type LinkAgent, type LinkRow, type LinkTree } from './link'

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

// A hyphenated word such as `E33m-M13` is looked up in the table first, part by
// part: the history mission of that very name comes after its table mission.
const missionsOfWord = (word: string, { tableIds, historyIds }: Missions): string[] => {
  if (tableIds.has(word)) {
    return [word]
  }
  const parts = word.split('-').filter(Boolean)
  const within = (ids: Set<string>) => parts.flatMap(part => missionOfToken(part, ids) ?? [])
  const inTable = within(tableIds)
  if (inTable.length > 0) {
    return inTable
  }

  return historyIds.has(word) ? [word] : within(historyIds)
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

const noSpend = (): Spend => ({ cents: 0, runs: [], time: 0, unpriced: 0 })

const add = (spend: Spend, run: CostRun) => {
  spend.runs.push(run)
  spend.time += run.ended - run.started
  if (run.cost === null) {
    spend.unpriced += 1
  } else {
    spend.cents += centsOf(run.cost)
  }
}

export const splitCosts = ({ live, reading, rows, stems, trees, briefs }: CostInput): CostSplit => {
  // By agent Id, the live run over the one read: each run counts once.
  const runs = new Map([...reading.runs, ...live].map(run => [run.agentId, run]))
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
    totalCents += run.cost === null ? 0 : centsOf(run.cost)
  }
  const listed = reading.runs.reduce((sum, run) => sum + (run.cost === null ? 0 : centsOf(run.cost)), 0)
  const olderCents = Math.max(0, centsOf(reading.total) - listed)

  return { since: reading.since, byMission, loose, olderCents, totalCents: totalCents + olderCents }
}

export const money = (cents: number) => `$${(cents / 100).toFixed(2)}`

export const runsWord = (count: number) => `${count} ${count === 1 ? 'run' : 'runs'}`

export const joinSpend = (spends: Spend[]): Spend => ({
  cents: spends.reduce((sum, one) => sum + one.cents, 0),
  runs: spends.flatMap(one => one.runs),
  time: spends.reduce((sum, one) => sum + one.time, 0),
  unpriced: spends.reduce((sum, one) => sum + one.unpriced, 0),
})

// The amount of a set of runs: a run without a price is said, never counted as
// free. `olderCents` is an amount known without its runs.
export const spendWords = ({ cents, runs, unpriced }: Spend, olderCents = 0) => {
  const missing = unpriced === 0 ? null : `${runsWord(unpriced)} without a price`
  const amount = olderCents === 0 && unpriced > 0 && unpriced === runs.length ? null : money(cents + olderCents)

  return [amount, missing].filter(part => part !== null).join(' · ')
}
