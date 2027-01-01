// The sign a working session leaves in `$.store`, which the Boards of the other
// sessions read. Every key starts with `talk:`: nothing else is touched.

import type { EngineInterface } from 'claude-code'

import type { LightWorktree, MissionRow, TalkSign } from '../../types/board'
import { folderName, linkAgent, ownTreeOf, type LinkTree } from './link'
import type { Talking } from './missions'
import { runningAgents } from './observe'

type Engine = EngineInterface

const PREFIX = 'talk:'
const FRESH_MS = 90_000
const KEEP_MS = 3_600_000

// The sign this session has in the store.
export type Held = { key: string; since: number }

// Writes the sign of a session at work, or erases the one it wrote. A session
// that wrote none never takes the store's lock to erase. Returns what it holds
// now; throws with nothing changed.
export async function writeSign(
  $: Engine,
  held: Held | null,
  { isTurn, isEnding }: { isTurn: boolean; isEnding: boolean },
): Promise<Held | null> {
  let agents: number | null = 0
  if (!isEnding) {
    try {
      agents = (await runningAgents($)).length
    } catch {
      agents = null
    }
  }
  if (isEnding || (!isTurn && agents === 0)) {
    if (held !== null) {
      await $.store.delete(held.key)
    }

    return null
  }
  // Agents that cannot be listed say neither way: the sign ages out.
  if (!isTurn && agents === null) {
    return held
  }
  const key = `${PREFIX}${await $.session.id()}`
  const at = await $.clock.now()
  let folder = ''
  try {
    folder = await $.session.cwd()
  } catch {
    // Not said: the sign is in no worktree.
  }
  const since = held?.key === key ? held.since : at
  const sign: TalkSign = { v: 1, root: await $.session.root(), folder, isTurn, agents, since, at }
  await $.store.set(key, sign)

  return { key, since }
}

const isSign = (value: unknown): value is TalkSign => {
  const sign = value as Partial<TalkSign> | null | undefined

  return (
    sign?.v === 1 &&
    typeof sign.root === 'string' &&
    typeof sign.folder === 'string' &&
    typeof sign.isTurn === 'boolean' &&
    typeof sign.since === 'number' &&
    typeof sign.at === 'number'
  )
}

export type Stored = { key: string; value: unknown }

// The keys of the other sessions. None when the store, or this session's own
// id, cannot be read: its own sign would pass for another's.
export async function readSigns($: Engine): Promise<Stored[]> {
  try {
    const own = `${PREFIX}${await $.session.id()}`
    const keys = (await $.store.keys()).filter(key => key.startsWith(PREFIX) && key !== own)

    return await Promise.all(keys.map(async key => ({ key, value: await $.store.get(key) })))
  } catch {
    return []
  }
}

// The signs that still count at `now`. Those over an hour old are erased,
// without the reading waiting for the lock.
export function freshSigns($: Engine, stored: Stored[], now: number): TalkSign[] {
  for (const { key, value } of stored) {
    const at = (value as { at?: unknown } | null | undefined)?.at
    if (typeof at === 'number' && now - at > KEEP_MS) {
      void $.store.delete(key).catch(() => {})
    }
  }

  return stored
    .map(one => one.value)
    .filter(isSign)
    .filter(sign => now - sign.at >= 0 && now - sign.at <= FRESH_MS)
}

const spelled = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

const isWithin = (path: string, folder: string) =>
  `${spelled(path)}/`.startsWith(`${spelled(folder)}/`)

// The row of another project's work: the only one whose folders hold `root`,
// or the only one of them that cites it as a session's folder.
const rowOfFolder = (root: string, rows: MissionRow[]): string | null => {
  const citing = rows
    .filter(row => !row.isRange)
    .map(row => ({
      id: row.id,
      folders: (row.folders ?? []).filter(folder => isWithin(root, folder.path)),
    }))
    .filter(one => one.folders.length > 0)
  const found =
    citing.length > 1 ? citing.filter(one => one.folders.some(folder => folder.isSession)) : citing

  return found.length === 1 ? (found[0]?.id ?? null) : null
}

export type Placed = { work: Talking; mission: string | null }

// Where the work of each other session shows. In this repository, as the
// conversation's does; elsewhere, only on a mission that cites its folder.
export const placeSigns = (
  signs: TalkSign[],
  project: string,
  worktrees: LightWorktree[],
  rows: MissionRow[],
  trees: LinkTree[],
): Placed[] =>
  signs.flatMap((sign): Placed[] => {
    const work = { label: `session ${folderName(sign.root)}`, since: sign.since, isSession: true }
    if (!isWithin(sign.root, project)) {
      const mission = rowOfFolder(sign.root, rows)

      return mission === null ? [] : [{ work: { ...work, branch: null }, mission }]
    }
    const tree = sign.isTurn ? ownTreeOf(sign.folder, worktrees) : null
    if (tree === null) {
      return []
    }
    const mission = linkAgent(
      { agentId: '', description: folderName(tree.path), briefBranch: tree.branch },
      rows,
      trees,
    )

    return [{ work: { ...work, branch: tree.branch }, mission }]
  })
