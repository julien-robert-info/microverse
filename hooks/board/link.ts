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

// The mission a text names: a token that is its Id, or that Id with a
// sub-mission suffix (`E33a` and `E33f2` give `E33`).
export const rowOfText = (text: string, rows: LinkRow[]): string | null => {
  const { ids } = indexOf(rows)
  for (const token of text.split(/[^A-Za-z0-9]+/).filter(Boolean)) {
    if (ids.has(token)) {
      return token
    }
    // A sub-mission suffix is a letter and an optional number (`E33f2`); an
    // exact row, tried above, always wins over the stem.
    const stem = token.replace(/[a-z]\d*$/, '')
    if (ids.has(stem)) {
      return stem
    }
  }

  return null
}

// In this order: the brief's branch, the branch of the agent's worktree, a
// token of the description that is a mission Id (`E33a` and `E33f2` give `E33`). A range
// such as `E1-E29` is never a target. Null when nothing matches.
export const linkAgent = (agent: LinkAgent, rows: LinkRow[], trees: LinkTree[]): string | null => {
  const { branches } = indexOf(rows)
  const byBranch = (branch: string | undefined) =>
    branch === undefined || branch === '' ? null : (branches.get(branch.toLowerCase()) ?? null)

  const fromBrief = byBranch(agent.briefBranch)
  if (fromBrief !== null) {
    return fromBrief
  }
  const fromTree = byBranch(treeOf(agent.agentId, trees)?.branch)
  if (fromTree !== null) {
    return fromTree
  }

  return rowOfText(agent.description, rows)
}
