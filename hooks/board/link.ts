// Rule E-2: which mission an agent works on. Exported for the Agents screen
// and the brief summary, which need the same answer.

export type LinkRow = { id: string; branch: string | null; isRange: boolean }

export type LinkAgent = {
  agentId: string
  description: string
  // The branch of the brief the store holds for this agent, when there is one.
  briefBranch?: string
}

export type LinkTree = { branch: string; path: string }

const spelled = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')

export const folderName = (path: string) => spelled(path).split('/').pop() ?? ''

type Tree = LinkTree & { isMain: boolean }

// A worktree the conversation made for its own work: not the main one, not one
// without a branch, not an agent's.
export const isOwnTree = (tree: Tree) =>
  !tree.isMain && tree.branch !== '(detached)' && !folderName(tree.path).startsWith('agent-')

// The own worktree `folder` is in, or null. The longest path is chosen before
// the kind is checked: the main worktree contains all the others.
export const ownTreeOf = <T extends Tree>(folder: string, trees: T[]): T | null => {
  const at = `${spelled(folder).toLowerCase()}/`
  const tree = trees
    .filter(one => at.startsWith(`${spelled(one.path).toLowerCase()}/`))
    .sort((one, other) => spelled(other.path).length - spelled(one.path).length)[0]

  return tree !== undefined && isOwnTree(tree) ? tree : null
}

// A worktree made for an agent sits at `.claude/worktrees/agent-<agentId>`.
const treeOf = (agentId: string, trees: LinkTree[]) =>
  trees.find(tree => tree.path.replace(/\\/g, '/').replace(/\/+$/, '').endsWith(`/agent-${agentId}`))

type Index = { ids: Set<string>; branches: Map<string, string> }

const indexes = new WeakMap<LinkRow[], Index>()

// A list of rows is searched once per agent and run of every draw.
const indexOf = (rows: LinkRow[]): Index => {
  const known = indexes.get(rows)
  if (known !== undefined) {
    return known
  }
  const index: Index = { ids: new Set(), branches: new Map() }
  for (const row of rows) {
    if (row.isRange) {
      continue
    }
    index.ids.add(row.id)
    const branch = row.branch?.toLowerCase()
    // The first row of a branch holds it.
    if (branch !== undefined && !index.branches.has(branch)) {
      index.branches.set(branch, row.id)
    }
  }
  indexes.set(rows, index)

  return index
}

// A sub-mission Id: a base such as `E49`, then suffixes of a letter and an
// optional number, which may repeat (`E49c11b`).
const SUB_ID = /^[A-Z]+\d+(?:[a-z]\d*)+$/

// The mission a token names: its Id, or that Id with sub-mission suffixes
// (`E33a`, `E33f2` and `E33a1b` give `E33`).
export const missionOfToken = (token: string, ids: Set<string>): string | null => {
  if (ids.has(token)) {
    return token
  }
  // One number or letter at a time: the longest known stem wins, and the
  // digits of the base are never cut.
  let stem = token
  while (SUB_ID.test(stem)) {
    stem = stem.replace(/(?<=[a-z])\d+$|[a-z]$/, '')
    if (ids.has(stem)) {
      return stem
    }
  }

  return null
}

const tokensOf = (text: string) => text.split(/[^A-Za-z0-9]+/).filter(Boolean)

// The first mission a text names.
export const rowOfText = (text: string, rows: LinkRow[]): string | null => {
  const { ids } = indexOf(rows)
  for (const token of tokensOf(text)) {
    const mission = missionOfToken(token, ids)
    if (mission !== null) {
      return mission
    }
  }

  return null
}

// The mission of the brief's branch, else of the branch of the agent's worktree.
export const missionOfBranch = (agent: LinkAgent, rows: LinkRow[], trees: LinkTree[]): string | null => {
  const { branches } = indexOf(rows)
  const byBranch = (branch: string | undefined) =>
    branch === undefined || branch === '' ? null : (branches.get(branch.toLowerCase()) ?? null)

  return byBranch(agent.briefBranch) ?? byBranch(treeOf(agent.agentId, trees)?.branch)
}

// The branches first (see `missionOfBranch`), then the mission the description
// names: none when it names two different ones. A range such as `E1-E29` is
// never a target. Null when nothing matches.
export const linkAgent = (agent: LinkAgent, rows: LinkRow[], trees: LinkTree[]): string | null => {
  const fromBranch = missionOfBranch(agent, rows, trees)
  if (fromBranch !== null) {
    return fromBranch
  }
  const { ids } = indexOf(rows)
  const named = new Set(tokensOf(agent.description).flatMap(token => missionOfToken(token, ids) ?? []))

  return named.size === 1 ? ([...named][0] ?? null) : null
}
