import { expect, test } from 'claude-code/testing'

import { missionOf } from '../brief'
import { linkAgent, type LinkRow } from '../link'

const row = (id: string): LinkRow => ({ id, branch: null, isRange: false })
const link = (description: string, rows: LinkRow[]) =>
  linkAgent({ agentId: 'x1', description }, rows, [])

test('J6 a sub-mission token, with or without a number, gives its mission', async () => {
  const rows = [row('E33'), row('E34')]

  expect(link('E33f2 board answers batch', rows)).toBe('E33')
  expect(link('E33j passe de fidélité', rows)).toBe('E33')
  expect(link('E33a board foundation', rows)).toBe('E33')
})

test('J6b an exact row wins over the stem, a shorter id is not a prefix', async () => {
  expect(link('E33f2 board', [row('E33'), row('E33f2')])).toBe('E33f2')
  expect(link('E3 board', [row('E33')])).toBeNull()
  expect(link('E3a board', [row('E33')])).toBeNull()
  expect(link('E33 board', [row('E33')])).toBe('E33')
})

test('J6c a branch is compared without its case, its first row holds it, a range never does', async () => {
  const on = (id: string, branch: string, isRange = false): LinkRow => ({ id, branch, isRange })
  const rows = [on('E1-E9', 'feat/a', true), on('E10', 'Feat/A'), on('E11', 'feat/a')]
  const agent = { agentId: 'a1', description: 'E11 work' }

  expect(linkAgent({ ...agent, briefBranch: 'feat/A' }, rows, [])).toBe('E10')
  expect(linkAgent(agent, rows, [{ branch: 'FEAT/a', path: 'C:\\w\\agent-a1' }])).toBe('E10')
  expect(linkAgent({ ...agent, briefBranch: 'feat/z' }, rows, [])).toBe('E11')
  expect(linkAgent({ ...agent, description: 'E1-E9' }, rows, [])).toBe(null)
})

test('T8 repeated suffixes come off one at a time, down to the base', async () => {
  const id = 'E49c11b board'

  expect(link(id, [row('E49')])).toBe('E49')
  expect(link(id, [row('E49'), row('E49c')])).toBe('E49c')
  expect(link(id, [row('E49c'), row('E49c11b')])).toBe('E49c11b')
  expect(link('E3a board', [row('E33')])).toBeNull()
  expect(missionOf(id)).toBe('E49c11b')
})
