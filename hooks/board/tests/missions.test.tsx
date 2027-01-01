import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { AgentInfo } from 'claude-code'

import { stateOfMission } from '../mission-list'
import { titleOf } from '../missions'
import { parseRows, readMissions, summaryFor, summaryOf } from '../notes'
import { type Mounted, must, partial, wait } from './fakes'

type Kit = Parameters<TestBody>

const pane = (surface: 'terminal' | 'desktop', bodyColumns: number) =>
  ({
    plugin: 'microverse',
    component: 'Pane',
    requestId: 'microverse-board',
    surface,
    props: {
      title: 'Board',
      isFocused: false,
      bodyColumns,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  }) as const

const SURFACES = ['terminal', 'desktop'] as const
const WIDE = 140
const NARROW = 60
const ROOT = '/work/demo'
const START = 1_767_000_000_000
// Seconds, as `git show --format=%ct` prints them.
const DATES: Record<string, number> = {
  aaaaaaa: 1_766_000_000,
  bbbbbbb: 1_766_500_000,
  ccccccc: 1_766_900_000,
}

const run = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const done = () => ({
  answer: '',
  durationMs: 1,
  isAborted: false,
  turnId: 't1',
  reason: 'answer' as const,
})

type Tree = { branch: string; id: string; isMerged?: boolean }
type Roster = { id: string; type: string; description: string }
type Run = {
  agentId: string
  type: string
  model: string
  description: string
  started: number
  ended: number
  cost: number
}

type Scene = {
  // CLAUDE.local.md
  state: string
  // notes/<name>
  notes?: Record<string, string>
  // NOTES.local.md
  journal?: string
  // Worktrees of agents, at `.claude/worktrees/agent-<id>`.
  trees?: Tree[]
  free?: string[]
  agents?: Roster[]
  runs?: Run[]
  // Hashes that are ancestors of the base.
  ancestors?: string[]
  store?: Record<string, unknown>
  // Commits merged since the last report, oldest first.
  merged?: { sha: string; subject: string; at: number }[]
}

const porcelain = (trees: Tree[]) =>
  [
    `worktree ${ROOT}\nHEAD 1111111aaaa\nbranch refs/heads/main\n`,
    ...trees.map(
      tree =>
        `worktree ${ROOT}/.claude/worktrees/agent-${tree.id}\nHEAD 2222222bbbb\nbranch refs/heads/${tree.branch}\n`,
    ),
  ].join('\n')

const status = (scene: Scene) =>
  JSON.stringify({
    v: 1,
    project: ROOT,
    base: { name: 'main', tip: '1111111' },
    lastReport: null,
    state: { exists: true, sections: [] },
    worktrees: (scene.trees ?? []).map(tree => ({
      branch: tree.branch,
      path: `${ROOT}/.claude/worktrees/agent-${tree.id}`,
      rel: `.claude/worktrees/agent-${tree.id}`,
      merged: tree.isMerged === true,
      last: null,
      dirty: false,
    })),
    free: (scene.free ?? []).map(branch => ({ branch, sha: '3333333', subject: 'work' })),
    report:
      scene.merged === undefined
        ? null
        : {
            since: { sha: '0000000', at: START - 86_400_000 },
            base: 'main',
            merged: scene.merged,
            agents: { error: 'none' },
            quota: { error: 'none' },
            context: { error: 'none' },
          },
    agents: {
      since: START,
      runs: (scene.runs ?? []).map(one => ({
        ...one,
        requests: 1,
        tokens: { input: 1, write5m: 0, write1h: 0, read: 0, output: 1 },
        advisor: { calls: 0, cost: 0 },
        finished: true,
      })),
      total: { cost: 1, advisor: { calls: 0, cost: 0 } },
    },
    quota: { error: 'none' },
    context: { error: 'none' },
  })

type Reads = { journal: number; state: number; notes: string[] }

// The world under the board for a scene. `reads` counts what the light sensor
// reads, `ancestorCalls` the `merge-base` runs.
// The engine resolves a path against the host (a drive letter and backslashes
// on Windows): files are keyed by their POSIX spelling.
const norm = (path: string) => path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
const world = (on: Kit[1], scene: Scene) => {
  const reads: Reads = { journal: 0, state: 0, notes: [] }
  const ancestorCalls: string[] = []
  const files: Record<string, string> = {
    [`${ROOT}/CLAUDE.local.md`]: scene.state,
    ...(scene.journal === undefined ? {} : { [`${ROOT}/NOTES.local.md`]: scene.journal }),
    ...Object.fromEntries(
      Object.entries(scene.notes ?? {}).map(([name, text]) => [`${ROOT}/notes/${name}`, text]),
    ),
  }

  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('session.root', () => ({ value: ROOT }))
  on('session.surfaces', () => ({ value: ['desktop'] }))
  on('fs.exists', (_, e) => ({
    value: e.path.endsWith('profile.json') || norm(e.path) in files,
  }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: (files[norm(e.path)] ?? '').length, mtimeMs: 7, isLink: false },
  }))
  on('fs.list', (_, e) => ({
    value: Object.entries(files)
      .filter(([path]) => path.startsWith(`${norm(e.path)}/`))
      .map(([path, text]) => ({
        name: path.slice(norm(e.path).length + 1),
        kind: 'file' as const,
        size: text.length,
        mtimeMs: 7,
        isLink: false,
      })),
  }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('NOTES.local.md')) {
      reads.journal += 1
    } else if (e.path.endsWith('CLAUDE.local.md')) {
      reads.state += 1
    } else {
      reads.notes.push(e.path)
    }

    return { value: files[norm(e.path)] ?? '' }
  })
  on('store.get', (_, e) => ({ value: scene.store?.[e.key] }))
  on('command.register', () => ({ value: { command: 'board' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [] }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200_000, percent: 1 }, rateLimits: [] },
  }))
  on('agent.list', () => ({
    value: (scene.agents ?? []).map(agent => partial<AgentInfo>({ ...agent, status: 'running' })),
  }))
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git' && e.argv[1] === 'worktree') {
      return run(porcelain(scene.trees ?? []))
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'merge-base') {
      const commit = must(e.argv[3])
      ancestorCalls.push(commit)

      return run('', (scene.ancestors ?? []).includes(commit) ? 0 : 1)
    }
    if (e.argv[0] === 'git' && e.argv[1] === 'show') {
      return run(`${DATES[must(e.argv[4])] ?? 1}\n`)
    }
    if (e.argv[1]?.endsWith('statusline.js') === true) {
      return run('')
    }

    return run(status(scene))
  })
  const clock = mock.clock(on, { now: START })

  return { reads, ancestorCalls, clock }
}

const settle = () => wait(30)

const start = async ($: Kit[0], on: Kit[1], scene: Scene) => {
  const seen = world(on, scene)
  await $.session.start({ cwd: ROOT, surface: 'desktop', isInteractive: true })
  await $.turn.complete(done())
  await settle()

  return seen
}

const shows = async (ui: Mounted, text: RegExp) =>
  (await ui.find({ type: 'Text', text })) !== undefined

// The open tab is the only one whose name is not dimmed, on every surface.
const isTabOn = async (ui: Mounted, name: string) => {
  const text = await ui.find({ type: 'Text', text: new RegExp(`^(▸ )?${name}$`) })

  return text !== undefined && text.props.dimColor !== true
}

// The Missions tab, where every mission has its line.
const missions = async ($: Kit[0], surface: Parameters<typeof pane>[0], columns = WIDE) => {
  const ui = await $.ui.mount(pane(surface, columns))
  await ui.press({ key: 'tab:missions' })
  await settle()

  return ui
}

// A mission's line is one button; its label says the title, the state and the facts.
const lineOf = async (ui: Mounted, id: string) =>
  String((await ui.find({ key: `open:${id}` }))?.props?.label ?? '')

const TABLE = (...rows: string[]) => ['| Id | Branche | État |', '|---|---|---|', ...rows].join('\n')

// The four lines of a state file: two ranges, a deleted branch with its hash,
// a notes file in the branch cell.
const FOUR = TABLE(
  '| E1-E9 | séries du mois (NOTES § 3) | mergés ; release `aaaaaaa` |',
  '| E10-E11 | séries suivantes | mergés ; release `bbbbbbb` |',
  '| E12 | `feat/gone-branch` | mergé (`ccccccc`) : première mission |',
  '| E13 | `notes/E13.md` | conception faite |',
)

for (const surface of SURFACES) {
  test(`T1 ranges and a deleted branch are Merged, a notes file alone is Design (${surface})`, async ($, on) => {
    await start($, on, {
      state: FOUR,
      notes: { 'E13.md': '# E13\n\n## Mesures\n\nthree things.\n' },
      ancestors: ['aaaaaaa', 'bbbbbbb', 'ccccccc'],
    })
    const ui = await missions($, surface)

    for (const id of ['E1-E9', 'E10-E11', 'E12']) {
      expect(await lineOf(ui, id)).toMatch(/ · Merged/)
    }
    expect(await lineOf(ui, 'E13')).toMatch(/ · Design/)
    await ui.unmount()
  })

  test(`T2 a morty running in agent-<id> on a row's branch is Building and linked (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E7 | `feat/seven` | en cours |', '| E8 | `feat/eight` | en cours |'),
      trees: [{ branch: 'feat/seven', id: 'm1' }],
      agents: [{ id: 'm1', type: 'microverse:morty', description: 'implement the thing' }],
      runs: [
        {
          agentId: 'm1',
          type: 'microverse:morty',
          model: 'claude-sonnet-5',
          description: 'implement the thing',
          started: START - 600_000,
          ended: START,
          cost: 1.5,
        },
      ],
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E7')).toMatch(/ · Building/)
    expect(await lineOf(ui, 'E8')).not.toMatch(/ · Building/)
    await ui.press({ key: 'open:E7' })
    await settle()
    expect(await shows(ui, /\$1\.50/)).toBe(true)
    await ui.press({ key: 'mission:tab:runs:E7' })
    await settle()
    expect(await shows(ui, /morty · claude-sonnet-5 · 10 min/)).toBe(true)
    await ui.unmount()
  })

  test(`T3 a council whose description is "E7 review" gives Review (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E7 | `feat/seven` | rendu |'),
      trees: [{ branch: 'feat/seven', id: 'm1' }],
      agents: [{ id: 'c1', type: 'microverse:council', description: 'E7 review' }],
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E7')).toMatch(/ · In review/)
    await ui.unmount()
  })

  test(`T4 a worktree with no agent is To merge (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E7 | `feat/seven` | rendu |'),
      trees: [{ branch: 'feat/seven', id: 'm1' }],
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E7')).toMatch(/ · To merge/)
    expect(await ui.find({ type: 'Button', text: /^Merge|Launch|diff/i })).toBeUndefined()
    await ui.unmount()
  })

  test(`T4 a mission merged once goes on with the unmerged branch its line cites (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE(
        '| E7 | `feat/seven` | mergé (`aaaaaaa`) ; suite sur `feat/seven-next` |',
        '| E8 | `feat/eight` | mergé (`aaaaaaa`) ; voir `feat/nine` |',
        '| E9 | `feat/nine` | en cours |',
      ),
      trees: [
        { branch: 'feat/seven-next', id: 'm1' },
        { branch: 'feat/nine', id: 'm2' },
      ],
      ancestors: ['aaaaaaa'],
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E7')).toMatch(/ · To merge/)
    expect(await lineOf(ui, 'E8')).toMatch(/ · Merged/)
    expect(await lineOf(ui, 'E9')).toMatch(/ · To merge/)
    await ui.unmount()
  })

  test(`T5 a "Brouillon de brief" title and no branch gives Brief (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E9 | `notes/E9.md` | conçue |', '| E10 | `notes/E10.md` | conçue |'),
      notes: {
        'E9.md': '# E9\n\n## Brouillon de brief\n\n1. Branche.\n',
        'E10.md': '# E10\n\n## Mesures\n\nunits.\n',
      },
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E9')).toMatch(/ · Brief ready/)
    expect(await lineOf(ui, 'E10')).toMatch(/ · Design/)
    await ui.unmount()
  })
}

const CLASSES = [
  '# E14',
  '',
  '## Règles décidées',
  '',
  'Rule one holds.',
  '',
  '## Mesures',
  '',
  'Twelve units measured.',
  '',
  '## Zones à risque',
  '',
  'The parser is fragile.',
  '',
  '## À confirmer',
  '',
  'Which unit?',
  '',
  '## Carte',
  '',
  'A map of the code.',
  '',
].join('\n')

for (const surface of SURFACES) {
  test(`T6 headings are classed by type, an unknown heading is Other (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E14 | `notes/E14.md` | conçue |'),
      notes: { 'E14.md': CLASSES },
    })
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E14' })
    await settle()
    await ui.press({ key: 'mission:tab:notes:E14' })
    await settle()

    for (const line of [
      /Decided · 1/,
      /Measures · 1/,
      /Risks · 1/,
      /Open points · 1/,
      /Other · 1/,
    ]) {
      expect(await shows(ui, line)).toBe(true)
    }
    expect(await shows(ui, /Verified/)).toBe(false)
    expect(await shows(ui, /Twelve units measured\./)).toBe(true)
    await ui.unmount()
  })

  test(`T7 Raw shows the Markdown as written (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E14 | `notes/E14.md` | conçue |'),
      notes: { 'E14.md': CLASSES },
    })
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E14' })
    await settle()
    await ui.press({ key: 'mission:tab:notes:E14' })
    await settle()
    expect(await shows(ui, /^## Mesures$/)).toBe(false)

    await ui.press({ key: 'mission:raw' })
    await settle()
    expect(await shows(ui, /^## Mesures$/)).toBe(true)
    expect(await shows(ui, /Measures · 1/)).toBe(false)

    await ui.press({ key: 'mission:structured' })
    await settle()
    expect(await shows(ui, /Measures · 1/)).toBe(true)
    await ui.unmount()
  })

  test(`T8 a linked run is listed and an unattributed one is counted apart (${surface})`, async ($, on) => {
    const runOf = (agentId: string, description: string): Run => ({
      agentId,
      type: 'microverse:rick',
      model: 'claude-opus-4',
      description,
      started: START - 120_000,
      ended: START,
      cost: 2,
    })
    await start($, on, {
      state: TABLE('| E7 | `notes/E7.md` | conçue |'),
      notes: { 'E7.md': '# E7\n\n## Mesures\n\nunits.\n' },
      runs: [runOf('r1', 'E7 design'), runOf('r2', 'explore the cache')],
    })
    const ui = await missions($, surface)

    expect(await shows(ui, /1 run not attributed to a mission/)).toBe(true)
    await ui.press({ key: 'open:E7' })
    await settle()
    await ui.press({ key: 'mission:tab:runs:E7' })
    await settle()
    expect(await shows(ui, /rick · claude-opus-4 · 2 min/)).toBe(true)
    expect(await shows(ui, /^\$2\.00$/)).toBe(true)
    await ui.unmount()
  })

  test(`a range row is never the target of a link, even through its branch cell (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E1-E9 | `feat/shared` | mergés |', '| E10 | `feat/ten` | en cours |'),
      trees: [{ branch: 'feat/shared', id: 'm1' }],
      runs: [
        {
          agentId: 'm1',
          type: 'microverse:morty',
          model: 'claude-sonnet-5',
          description: 'E1-E9 cleanup',
          started: START - 60_000,
          ended: START,
          cost: 1,
        },
      ],
    })
    const ui = await missions($, surface)

    expect(await shows(ui, /1 run not attributed to a mission/)).toBe(true)
    await ui.unmount()
  })

  test(`T9 two missions, one linked by E33a in the description, one by its branch (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E33 | `feat/board` | en cours |', '| E34 | `feat/quota` | en cours |'),
      trees: [{ branch: 'feat/quota', id: 'm2' }],
      agents: [
        { id: 'm1', type: 'microverse:morty', description: 'E33a board foundation' },
        { id: 'm2', type: 'microverse:morty', description: 'quota work' },
      ],
    })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E33')).toMatch(/ · Building/)
    expect(await lineOf(ui, 'E34')).toMatch(/ · Building/)
    await ui.press({ key: 'open:E33' })
    await settle()
    await ui.press({ key: 'mission:tab:runs:E33' })
    await settle()
    // The drawer's line is the whole text; the cockpit's agent list appends a
    // duration to the same words.
    expect(await shows(ui, /^running · E33a board foundation$/)).toBe(true)
    expect(await shows(ui, /^running · quota work$/)).toBe(false)
    await ui.press({ key: 'open:E34' })
    await settle()
    await ui.press({ key: 'mission:tab:runs:E34' })
    await settle()
    expect(await shows(ui, /^running · quota work$/)).toBe(true)
    expect(await shows(ui, /^running · E33a board foundation$/)).toBe(false)
    await ui.unmount()
  })
}

test('a narrow pane lists the finished missions, the latest merge first', async ($, on) => {
  const dated = ['aaaaaaa', 'bbbbbbb', 'ccccccc', 'ddddddd']
  await start($, on, {
    state: TABLE(
      ...dated.map((hash, index) => `| E${20 + index} | \`feat/old-${index}\` | mergé (\`${hash}\`) |`),
      '| E30 | autre | rien |',
    ),
    ancestors: dated,
  })
  const ui = await missions($, 'terminal', NARROW)

  const order = (await ui.findAll({ type: 'Button' }))
    .map(one => String(one.props?.key ?? ''))
    .filter(key => key.startsWith('open:E2'))
  // DATES has no entry for the fourth hash: it sorts last.
  expect(order).toEqual(['open:E22', 'open:E21', 'open:E20', 'open:E23'])
  expect(await lineOf(ui, 'E30')).toMatch(/ · No step read/)
  await ui.unmount()
})

test('the finished missions come by pages of twenty', async ($, on) => {
  await start($, on, {
    state: TABLE(
      ...Array.from({ length: 23 }, (_, index) => `| E${20 + index} | \`feat/old-${index}\` | mergé (\`ccccccc\`) |`),
    ),
    ancestors: ['ccccccc'],
  })
  const ui = await missions($, 'desktop')
  const lines = async () =>
    (await ui.findAll({ type: 'Button' })).filter(one => String(one.props?.key ?? '').startsWith('open:E')).length

  expect(await lines()).toBe(20)
  await ui.press({ key: 'finished:more' })
  await settle()
  expect(await lines()).toBe(23)
  expect(await ui.find({ key: 'finished:more' })).toBeUndefined()
  await ui.unmount()
})

test('NOTES.local.md is read again only when its stamp changes, one merge-base per cited hash', async ($, on) => {
  const seen = await start($, on, {
    state: TABLE('| E40 | `notes/E40.md` | en cours (NOTES § 2) `aaaaaaa` |'),
    notes: { 'E40.md': '# E40\n\n## Mesures\n\nunits.\n' },
    journal: '## 1. Start\n\nfirst.\n\n## 2. Plan\n\nThe plan reads like this.\n',
    ancestors: [],
  })
  const ui = await missions($, 'desktop')
  expect(await shows(ui, /E40 · § 2 Plan/)).toBe(false)
  await ui.press({ key: 'fold:notes:E40' })
  await settle()
  expect(await shows(ui, /E40 · § 2 Plan/)).toBe(true)
  expect(await shows(ui, /The plan reads like this\./)).toBe(true)

  await ui.press({ key: 'refresh' })
  await settle()
  await ui.press({ key: 'refresh' })
  await settle()
  expect(seen.reads.journal).toBe(1)
  expect(seen.ancestorCalls.length).toBeGreaterThan(0)
  expect(seen.ancestorCalls.every(hash => hash === 'aaaaaaa')).toBe(true)
  await ui.unmount()
})

for (const surface of SURFACES) {
  test(`J3 the title is the H1 without its id; no file or no id keeps the state cell (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE(
        '| E33j | `notes/E33j.md` | conçue |',
        '| E34 | `notes/E34.md` | état trente-quatre |',
        '| E35 | `notes/E35.md` | état trente-cinq |',
        '| E36 | `feat/36` | état trente-six |',
      ),
      notes: {
        'E33j.md': '# E33j — passe de fidélité\n\n## Mesures\n\nunits.\n',
        'E34.md': '# Autre titre sans identifiant\n\n## Mesures\n\nunits.\n',
        'E35.md': '## Mesures\n\nno H1 at all.\n',
      },
      trees: [{ branch: 'feat/36', id: 'm36' }],
    })
    const ui = await missions($, surface, 120)

    const seen = {
      title: (await lineOf(ui, 'E33j')).startsWith('E33j passe de fidélité · '),
      lead: await shows(ui, /E33j —/),
      noId: (await lineOf(ui, 'E34')).startsWith('E34 état trente-quatre · '),
      noH1: (await lineOf(ui, 'E35')).startsWith('E35 état trente-cinq · '),
      noFile: (await lineOf(ui, 'E36')).startsWith('E36 état trente-six · '),
    }
    expect(seen).toEqual({ title: true, lead: false, noId: true, noH1: true, noFile: true })
    await ui.unmount()
  })

  test(`E33k-T7 a merged mission without a notes H1 shows no state sentence, the others keep it (${surface})`, async ($, on) => {
    const scene = {
      state: TABLE(
        '| E12 | `feat/gone-branch` | mergé (`ccccccc`) et poussé le jour J |',
        '| E7 | `feat/seven` | en cours de route |',
      ),
      ancestors: ['ccccccc'],
      trees: [{ branch: 'feat/seven', id: 'm1' }],
      agents: [{ id: 'm1', type: 'microverse:morty', description: 'implement the thing' }],
    }
    const bare = await start($, on, { ...scene, notes: {} })
    const ui = await missions($, surface, 120)

    expect(await shows(ui, /et poussé/)).toBe(false)
    expect(await lineOf(ui, 'E12')).toMatch(/^E12 · Merged/)
    expect(await lineOf(ui, 'E7')).toMatch(/^E7 en cours de route · Building/)
    expect(bare.reads.state).toBeGreaterThan(0)

    // The line stays short; the branch is in the mission's detail.
    await ui.press({ key: 'open:E12' })
    await settle()
    expect(await shows(ui, /feat\/gone-branch/)).toBe(true)
    await ui.unmount()
  })

  test(`E33k-T7b with a notes H1 a merged mission and one in progress both show it (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE('| E12 | `feat/gone-branch` | mergé (`ccccccc`) et poussé le jour J |', '| E7 | `feat/seven` | en cours de route |'),
      ancestors: ['ccccccc'],
      notes: { 'E12.md': '# E12 — titre fusionné\n', 'E7.md': '# E7 — titre en cours\n' },
      trees: [{ branch: 'feat/seven', id: 'm1' }],
      agents: [{ id: 'm1', type: 'microverse:morty', description: 'implement the thing' }],
    })
    const ui = await missions($, surface, 120)

    expect(await lineOf(ui, 'E12')).toMatch(/^E12 titre fusionné · Merged/)
    expect(await lineOf(ui, 'E7')).toMatch(/^E7 titre en cours · Building/)
    expect(await shows(ui, /et poussé|en cours de route/)).toBe(false)
    await ui.unmount()
  })

  test(`J7 Since the last report lists five merges, then the rest (${surface})`, async ($, on) => {
    const merged = Array.from({ length: 7 }, (_, index) => ({
      sha: `a00000${index + 1}`,
      subject: `change number ${index + 1}`,
      at: START - (7 - index) * 3_600_000,
    }))
    await start($, on, { state: TABLE('| E7 | `feat/seven` | rendu |'), merged })
    const ui = await missions($, surface, 120)

    expect(await shows(ui, /Since the last report/)).toBe(true)
    // The newest five; the two oldest fall into the count.
    for (const index of [3, 4, 5, 6, 7]) {
      expect(await shows(ui, new RegExp(`^a00000${index}$`))).toBe(true)
    }
    for (const index of [1, 2]) {
      expect(await shows(ui, new RegExp(`^a00000${index}$`))).toBe(false)
    }
    expect(await shows(ui, /^\+2 more$/)).toBe(true)
    await ui.unmount()
  })

  test(`J7b without a report nothing is listed (${surface})`, async ($, on) => {
    await start($, on, { state: TABLE('| E7 | `feat/seven` | rendu |') })
    const ui = await missions($, surface, 120)

    expect(await shows(ui, /Since the last report/)).toBe(false)
    await ui.unmount()
  })

  test(`J8 the keys stay, a note fold opens its sections (${surface})`, async ($, on) => {
    await start($, on, {
      state: TABLE(
        '| E40 | `notes/E40.md` | en cours (NOTES § 2) |',
        '| E12 | `feat/gone` | mergé (`ccccccc`) |',
        '| E30 | autre | rien |',
      ),
      notes: { 'E40.md': '# E40\n\n## Mesures\n\nunits.\n' },
      journal: '## 1. Start\n\nfirst.\n\n## 2. Plan\n\nThe plan reads like this.\n',
      ancestors: ['ccccccc'],
    })
    const wide = await missions($, surface, 120)
    expect(await wide.find({ key: 'open:E40' })).toBeDefined()
    expect(await wide.find({ key: 'open:E12' })).toBeDefined()
    expect(await wide.find({ key: 'open:E30' })).toBeDefined()
    expect(await wide.find({ key: 'fold:notes:E40' })).toBeDefined()
    expect(await shows(wide, /^The plan reads like this\.$/)).toBe(true)
    await wide.unmount()

    const narrow = await missions($, surface, 60)
    expect(await narrow.find({ key: 'open:E12' })).toBeDefined()
    expect(await narrow.find({ key: 'open:E30' })).toBeDefined()
    await narrow.press({ key: 'fold:notes:E40' })
    await settle()
    expect(await shows(narrow, /E40 · § 2 Plan/)).toBe(true)
    await narrow.unmount()
  })
}

// A mission with one run of each kind, a review file and a notes file.
const DETAIL_SCENE: Scene = {
  state: TABLE('| E50 | `feat/detail-style` | en cours |'),
  notes: {
    'E50.md':
      '# E50 — Restyle the detail of a mission so that nothing is cut off\n\n## Mesures\n\nTwelve units measured on the sample.\n',
    'E50.review-1.md': '# E50 review\n\n## Zones à risque\n\nThe parser is fragile.\n',
  },
  runs: [
    {
      agentId: 'r1',
      type: 'microverse:rick',
      model: 'claude-opus-4',
      description: 'E50 design',
      started: START - 3_600_000,
      ended: START - 3_000_000,
      cost: 1.25,
    },
    {
      agentId: 'm1',
      type: 'microverse:morty',
      model: 'claude-sonnet-5',
      description: 'E50 build',
      started: START - 2_700_000,
      ended: START - 1_800_000,
      cost: 2.5,
    },
    {
      agentId: 'c1',
      type: 'microverse:council',
      model: 'claude-opus-4',
      description: 'E50 review',
      started: START - 1_500_000,
      ended: START - 900_000,
      cost: 0.75,
    },
  ],
}

type Shown = { type?: string; props?: Record<string, unknown>; children?: unknown[] }

const rootOf = async (ui: Mounted) => (await ui.find({ type: 'Box' })) as Shown | undefined

const walk = (node: unknown, visit: (one: Shown) => void) => {
  if (typeof node !== 'object' || node === null) {
    return
  }
  visit(node as Shown)
  for (const child of (node as Shown).children ?? []) {
    walk(child, visit)
  }
}

const textOf = (node: Shown): string =>
  (node.children ?? []).map(child => (typeof child === 'string' ? child : textOf(child as Shown))).join('')

for (const surface of SURFACES) {
  test(`D1 the six steps share one wrapping row (${surface})`, async ($, on) => {
    await start($, on, DETAIL_SCENE)
    const ui = await missions($, surface, NARROW)
    await ui.press({ key: 'open:E50' })
    await settle()

    const rows: Shown[] = []
    walk(await rootOf(ui), one => {
      if (one.type === 'Box' && one.props?.flexWrap === 'wrap' && (one.children ?? []).length === 6) {
        rows.push(one)
      }
    })
    expect(rows.length).toBe(1)
    const labels = (must(rows[0]).children ?? []).map(child => textOf(child as Shown))
    expect(labels.map(one => one.replace(/^━/, '').trim().split(' ')[0])).toEqual([
      'Design',
      'Brief',
      'Build',
      'Review',
      'Ready',
      'Merged',
    ])
    // The dates are in the sentence under the row, only for the steps that have one.
    expect(await shows(ui, /Designed Dec \d+, coded Dec \d+, \d+ reviews?/)).toBe(true)
    await ui.unmount()
  })

  test(`D2 the cost is the sum of the runs, the minutes and the count follow (${surface})`, async ($, on) => {
    await start($, on, DETAIL_SCENE)
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()

    // 1.25 + 2.5 + 0.75; 10 + 15 + 10 minutes; 3 runs.
    expect(await shows(ui, /\$4\.50/)).toBe(true)
    expect(await shows(ui, /35 min/)).toBe(true)
    expect(await shows(ui, /3 runs/)).toBe(true)
    await ui.unmount()
  })

  test(`D3 going from Overview to Runs leaves a single active tab (${surface})`, async ($, on) => {
    await start($, on, DETAIL_SCENE)
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()
    expect(await isTabOn(ui, 'Overview')).toBe(true)

    await ui.press({ key: 'mission:tab:review:E50' })
    await settle()
    expect(await isTabOn(ui, 'Review')).toBe(true)
    await ui.press({ key: 'mission:tab:runs:E50' })
    await settle()
    expect(await isTabOn(ui, 'Runs')).toBe(true)
    expect(await isTabOn(ui, 'Review')).toBe(false)
    expect(await isTabOn(ui, 'Overview')).toBe(false)
    expect(await shows(ui, /rick · claude-opus-4 · 10 min/)).toBe(true)

    await ui.press({ key: 'mission:tab:overview:E50' })
    await settle()
    expect(await isTabOn(ui, 'Overview')).toBe(true)
    expect(await isTabOn(ui, 'Runs')).toBe(false)
    await ui.unmount()
  })

  test(`D4 the Design notes tab offers Structured and Raw, with the cards by type (${surface})`, async ($, on) => {
    await start($, on, DETAIL_SCENE)
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()

    await ui.press({ key: 'mission:tab:notes:E50' })
    await settle()

    expect(await ui.find({ key: 'mission:structured' })).toBeDefined()
    expect(await ui.find({ key: 'mission:raw' })).toBeDefined()
    expect(await ui.find({ key: 'fold:mission:E50:measures' })).toBeDefined()
    expect(await shows(ui, /Measures · 1/)).toBe(true)
    // The review notes belong to the Review tab.
    expect(await shows(ui, /Risks · 1/)).toBe(false)
    await ui.unmount()
  })

  test(`D5 at 40 columns every Text longer than 40 characters wraps or truncates (${surface})`, async ($, on) => {
    await start($, on, {
      ...DETAIL_SCENE,
      agents: [{ id: 'm9', type: 'microverse:morty', description: 'E50 a live agent with a long description' }],
    })
    const ui = await missions($, surface, 40)
    await ui.press({ key: 'open:E50' })
    await settle()

    for (const tab of ['runs', 'review', 'overview', 'notes']) {
      await ui.press({ key: `mission:tab:${tab}:E50` })
      await settle()
      if (tab === 'notes') {
        await ui.press({ key: 'mission:raw' })
        await settle()
      }
      const long: string[] = []
      walk(await rootOf(ui), one => {
        if (one.type === 'Text' && one.props?.wrap === undefined && textOf(one).length > 40) {
          long.push(textOf(one))
        }
      })
      expect(long).toEqual([])
    }
    await ui.unmount()
  })

  test(`D6 the Review tab exists only with a review file (${surface})`, async ($, on) => {
    await start($, on, DETAIL_SCENE)
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()
    expect(await ui.find({ key: 'mission:tab:review:E50' })).toBeDefined()
    await ui.press({ key: 'mission:tab:review:E50' })
    await settle()
    expect(await shows(ui, /Risks · 1/)).toBe(true)
    await ui.unmount()
  })

  test(`D6b without a review file there is no Review tab (${surface})`, async ($, on) => {
    await start($, on, {
      ...DETAIL_SCENE,
      notes: { 'E50.md': DETAIL_SCENE.notes?.['E50.md'] ?? '' },
    })
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()
    expect(await ui.find({ key: 'mission:tab:runs:E50' })).toBeDefined()
    expect(await ui.find({ key: 'mission:tab:review:E50' })).toBeUndefined()
    await ui.unmount()
  })
}

// ---- Mission cards and the detail (E33m-M20) -------------------------------

const HELD: Scene = {
  state: [
    TABLE('| E50 | `feat/detail-style` | en cours |', '| E51 | `notes/E51.md` | attend Q42 |'),
    '',
    '## Questions',
    '',
    '- Q41 (notes/E50.md) : Which border?',
    '- Q42 : Which name?',
  ].join('\n'),
  notes: {
    'E50.md': '# E50 Restyle the detail\n\n### Q41. Which border?\n\n- **a.** Thin : one\n- **b.** Thick : two\n',
    'E51.md': '# E51 — Rename the panel\n\nText.\n',
  },
}

const viewOf = (shape: object) => ({ id: 'E50', kind: 'design', agents: [], ...shape }) as never

test('M1 the state of a mission, in one word and one colour', () => {
  const question = 'Q1'
  const word = (column: string, questions: string[] = []) => {
    const { word, state } = stateOfMission(viewOf({ column }), questions)

    return [word, state]
  }

  expect(word('merged', [question])).toEqual(['Merged', 'well'])
  expect(word('building', [question])).toEqual(['Waits for you', 'waiting'])
  expect(word('merge')).toEqual(['To merge', 'progress'])
  expect(word('review')).toEqual(['In review', 'progress'])
  expect(word('building')).toEqual(['Building', 'progress'])
  expect(word('design')).toEqual(['Design', undefined])
  expect(word('brief')).toEqual(['Brief ready', undefined])
  expect(word('other')).toEqual(['No step read', undefined])
})

test('M2 a title is read with or without a separator after the Id', () => {
  expect(titleOf('E50', '# E50 Restyle')).toBe('Restyle')
  expect(titleOf('E50', '# E50 — Restyle')).toBe('Restyle')
  expect(titleOf('E50', '# E501 Other')).toBe(null)
  expect(titleOf('E50', '# E50')).toBe(null)
  expect(titleOf('E50', undefined)).toBe(null)
  expect(titleOf('E50', 'Intro\r\n\r\n# E50 — Restyle\r\n# E50 — Later\r\n')).toBe('Restyle')
  expect(titleOf('E50', '#\nE50 Restyle\n## E50 Part')).toBe(null)
  expect(titleOf('E50', '# Other\n# E50 Restyle')).toBe(null)
})

for (const surface of SURFACES) {
  test(`M3 a mission held by a question says so, by its file or by its row (${surface})`, async ($, on) => {
    await start($, on, HELD)
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E50')).toMatch(/^E50 Restyle the detail · Waits for you.*Q41/)
    expect(await lineOf(ui, 'E51')).toMatch(/^E51 Rename the panel · Waits for you.*Q42/)
    await ui.press({ key: 'open:E50' })
    await settle()
    expect((await ui.find({ key: 'mission:answer:Q41' })) !== undefined).toBe(true)
    await ui.unmount()
  })

  for (const columns of [60, WIDE]) {
    test(`a tab pressed in a detail closes it and shows (${surface}, ${columns})`, async ($, on) => {
      await start($, on, DETAIL_SCENE)
      const ui = await missions($, surface, columns)
      const isOpen = async () => (await ui.find({ key: 'mission:tab:notes:E50' })) !== undefined

      await ui.press({ key: 'open:E50' })
      await settle()
      expect(await isOpen()).toBe(true)
      await ui.press({ key: 'tab:settings' })
      await settle()
      expect(await isOpen()).toBe(false)
      expect(await ui.find({ key: 'open:E50' })).toBeUndefined()

      await ui.press({ key: 'tab:missions' })
      await settle()
      expect(await isOpen()).toBe(false)
      await ui.press({ key: 'open:E50' })
      await settle()
      // The tab already active leads back to its list.
      await ui.press({ key: 'tab:missions' })
      await settle()
      expect(await isOpen()).toBe(false)
      expect(await ui.find({ key: 'open:E50' })).toBeDefined()
      await ui.unmount()
    })
  }

  test(`M4 the detail lists the agent at work and opens it (${surface})`, async ($, on) => {
    await start($, on, {
      ...DETAIL_SCENE,
      trees: [{ branch: 'feat/detail-style', id: 'b1' }],
      agents: [{ id: 'b1', type: 'microverse:morty', description: 'E50 build' }],
    })
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()

    expect(await shows(ui, /^At work$/)).toBe(true)
    await ui.press({ key: 'agent:open:b1' })
    await settle()
    // The description already names the mission: its Id is not put in front.
    expect(await shows(ui, /^E50 build$/)).toBe(true)
    expect(await shows(ui, /E50 · E50/)).toBe(false)
    expect((await ui.find({ key: 'check:run:feat/detail-style' })) !== undefined).toBe(true)
    await ui.unmount()
  })

  test(`M5 the timeline of a merged mission ends with the merge, dated or not (${surface})`, async ($, on) => {
    await start($, on, {
      ...DETAIL_SCENE,
      state: TABLE('| E50 | `feat/detail-style` | mergé |'),
      trees: [{ branch: 'feat/detail-style', id: 'agent-e50', isMerged: true }],
    })
    const ui = await missions($, surface)
    await ui.press({ key: 'open:E50' })
    await settle()

    expect(await shows(ui, /1 review, merged/)).toBe(true)
    await ui.unmount()
  })

  test(`M6 a finished line shows no text of its row (${surface})`, async ($, on) => {
    await start($, on, { state: FOUR, ancestors: ['aaaaaaa', 'bbbbbbb', 'ccccccc'] })
    const ui = await missions($, surface)

    expect(await lineOf(ui, 'E12')).toMatch(/^E12 · Merged · Dec \d+/)
    expect(await lineOf(ui, 'E12')).not.toMatch(/première|gone-branch/)
    await ui.unmount()
  })
}

// The summary written for the user, at the head of a mission's notes.
const SUMMARY = (date: string) =>
  [
    '# E50 — Restyle the detail',
    '',
    '## En bref',
    `<!-- summary: ${date} -->`,
    '',
    '### Pourquoi',
    'The page was **hard** to read.',
    'It was written for agents.',
    '',
    '### Ce qui a été décidé',
    '- Show a `summary` first',
    '- Keep the notes one click away',
    '',
    '## Mesures',
    '',
    'Twelve units measured on the sample.',
  ].join('\n')

const summaryScene = (date: string, extra: Partial<Scene> = {}): Scene => ({
  state: TABLE('| E50 | `feat/detail-style` | en cours |'),
  notes: { 'E50.md': SUMMARY(date) },
  ...extra,
})

const openE50 = async (
  $: Kit[0],
  on: Kit[1],
  scene: Scene,
  surface: (typeof SURFACES)[number] = 'desktop',
) => {
  const seen = await start($, on, scene)
  const ui = await missions($, surface)
  await ui.press({ key: 'open:E50' })
  await settle()

  return { ui, ...seen }
}

const textsOf = async (ui: Mounted) => {
  const texts: string[] = []
  walk(await rootOf(ui), one => {
    if (one.type === 'Text') {
      texts.push(textOf(one))
    }
  })

  return texts
}

// The local day of a time, `days` away from it, as the marker writes it.
const markerDay = (ms: number, days = 0) => {
  const at = new Date(ms)
  const shifted = new Date(at.getFullYear(), at.getMonth(), at.getDate() + days)
  const two = (value: number) => String(value).padStart(2, '0')

  return `${shifted.getFullYear()}-${two(shifted.getMonth() + 1)}-${two(shifted.getDate())}`
}

test('E70a-T1 the marked section gives its parts in order, titles as written', () => {
  expect(summaryOf(SUMMARY('2026-03-04'))).toEqual({
    date: '2026-03-04',
    parts: [
      { title: 'Pourquoi', text: 'The page was hard to read. It was written for agents.' },
      { title: 'Ce qui a été décidé', text: '• Show a summary first\n• Keep the notes one click away' },
    ],
  })
  // Text before the first `###` is a part without a title; a `#` ends the section.
  expect(
    summaryOf('## Brief\n\n<!-- summary: 2026-03-04 -->\nPlain words.\n```\ncode\n```\n# Other\nLater.'),
  ).toEqual({ date: '2026-03-04', parts: [{ title: '', text: 'Plain words.' }] })
})

test('E70a-T2 no marker, an impossible date or an empty section give no summary', () => {
  expect(summaryOf('## En bref\n\nWords.')).toBe(null)
  expect(summaryOf('## En bref\n<!-- summary: 2026-13-40 -->\nWords.')).toBe(null)
  expect(summaryOf('## En bref\n<!-- summary: 2026-02-30 -->\nWords.')).toBe(null)
  expect(summaryOf('## En bref\n<!-- summary: 2026-03-04 -->\n\n## Mesures\n\nWords.')).toBe(null)
  expect(summaryOf('## En bref\n<!-- summary: 2026-03-04 -->\n### Why\n')).toBe(null)
  expect(summaryOf('## En bref\nWords.\n<!-- summary: 2026-03-04 -->')).toBe(null)
})

test('E70a-T2 an empty summary section keeps the current overview', async ($, on) => {
  const { ui, clock } = await openE50($, on, {
    ...summaryScene('2026-03-04'),
    notes: { 'E50.md': '# E50 — T\n\n## En bref\n<!-- summary: 2026-03-04 -->\n\n## Mesures\n\nTwelve units.\n' },
  })
  expect(await isTabOn(ui, 'Overview')).toBe(true)
  expect(await shows(ui, /Twelve units/)).toBe(true)
  expect(await shows(ui, /summary:/)).toBe(false)
  await ui.unmount()
  await clock.settle()
})

test('E70a-T3 a marker inside a code block is not one', () => {
  expect(summaryOf('## A\n```\n<!-- summary: 2026-03-04 -->\n```\nWords.')).toBe(null)
  expect(summaryOf('```\n## A\n<!-- summary: 2026-03-04 -->\nWords.\n```')).toBe(null)
})

test('E70a-T4 a summary sub-heading with a known word adds no item', async ($, on) => {
  const { ui, clock } = await openE50($, on, summaryScene('2026-03-04'))
  await ui.press({ key: 'mission:tab:notes:E50' })
  await settle()
  expect(await ui.find({ key: 'fold:mission:E50:measures' })).toBeDefined()
  expect(await ui.find({ key: 'fold:mission:E50:decided' })).toBeUndefined()
  expect(await ui.find({ key: 'fold:mission:E50:other' })).toBeUndefined()
  await ui.unmount()
  await clock.settle()
})

test('E70a-T4 an English summary title does not make a design mission a brief', async ($, on) => {
  const { clock } = await start($, on, {
    state: TABLE('| E50 | — | en cours |'),
    notes: { 'E50.md': '# E50 — T\n\n## In brief\n<!-- summary: 2026-03-04 -->\nWords.\n' },
  })
  const ui = await missions($, 'desktop')
  expect(await lineOf(ui, 'E50')).toMatch(/design/i)
  await ui.unmount()
  await clock.settle()
})

const STALE_LINE = /^Written on .+, before the last merge$/
const MERGED_AT = must(DATES.aaaaaaa) * 1000
const CLOSED: Partial<Scene> = {
  state: TABLE('| E50 | `feat/detail-style` | merged `aaaaaaa` |'),
  ancestors: ['aaaaaaa'],
}
const LOT: Partial<Scene> = {
  ...CLOSED,
  state: TABLE('| E50 | `feat/detail-style` | first batch `aaaaaaa`, the second runs |'),
  trees: [{ branch: 'feat/detail-style', id: 'm1' }],
}

for (const [name, extra] of [['closed', CLOSED], ['in progress', LOT]] as const) {
  test(`E70a-T5 a merge the day after the summary is said (${name})`, async ($, on) => {
    const { ui, clock } = await openE50($, on, summaryScene(markerDay(MERGED_AT, -1), extra))
    expect(await shows(ui, STALE_LINE)).toBe(true)
    await ui.unmount()
    await clock.settle()
  })
}

test('E70a-T5 a merge the same day says nothing', async ($, on) => {
  const { ui, clock } = await openE50($, on, summaryScene(markerDay(MERGED_AT), CLOSED))
  expect(await shows(ui, /Pourquoi/)).toBe(true)
  expect(await shows(ui, STALE_LINE)).toBe(false)
  await ui.unmount()
  await clock.settle()
})

test('E70a-T5 an unknown merge time says nothing', async ($, on) => {
  const { ui, clock } = await openE50($, on, summaryScene('2000-01-01'))
  expect(await shows(ui, /Pourquoi/)).toBe(true)
  expect(await shows(ui, STALE_LINE)).toBe(false)
  await ui.unmount()
  await clock.settle()
})

for (const surface of SURFACES) {
  test(`E70a-T6 the summary reads the same (${surface})`, async ($, on) => {
    const { ui, clock } = await openE50($, on, summaryScene('2026-03-04'), surface)
    const texts = await textsOf(ui)
    const from = texts.indexOf('Pourquoi')
    expect(texts.slice(from, from + 5)).toEqual([
      'Pourquoi',
      'The page was hard to read. It was written for agents.',
      'Ce qui a été décidé',
      '• Show a summary first',
      '• Keep the notes one click away',
    ])
    // Neither the first paragraph under the title nor the decisions list.
    expect(await shows(ui, /Twelve units|^Decisions$|summary:/)).toBe(false)
    expect(await shows(ui, /^Timeline$/)).toBe(true)
    await ui.unmount()
    await clock.settle()
  })

  test(`E70a-T9 the tabs are named after the summary (${surface})`, async ($, on) => {
    const { ui, clock } = await openE50($, on, summaryScene('2026-03-04'), surface)
    expect(await isTabOn(ui, 'In brief')).toBe(true)
    expect(await shows(ui, /^(▸ )?Technical notes$/)).toBe(true)
    expect(await shows(ui, /^(▸ )?(Overview|Design notes)$/)).toBe(false)
    await ui.unmount()
    await clock.settle()
  })

  test(`E70a-T9 without a summary the tabs keep their names (${surface})`, async ($, on) => {
    const { ui, clock } = await openE50($, on, DETAIL_SCENE, surface)
    expect(await isTabOn(ui, 'Overview')).toBe(true)
    expect(await shows(ui, /^(▸ )?Design notes$/)).toBe(true)
    expect(await shows(ui, /^(▸ )?(In brief|Technical notes)$/)).toBe(false)
    await ui.unmount()
    await clock.settle()
  })
}

// `readMissions` on a bare engine, to hand it a value kept by an older version.
const readOnce = async (kept: Record<string, unknown>) => {
  const text = SUMMARY('2026-03-04')
  const state = TABLE('| E50 | `feat/detail-style` | en cours |')
  const read: string[] = []
  const engine = {
    fs: {
      stat: async () => ({ mtimeMs: 7, size: state.length }),
      list: async () => [{ name: 'E50.md', kind: 'file', size: text.length, mtimeMs: 7 }],
      read: async (path: string) => {
        read.push(path)

        return path.endsWith('E50.md') ? text : state
      },
      exists: async () => true,
    },
    store: { get: async () => undefined },
  } as unknown as Parameters<typeof readMissions>[0]
  const previous = {
    stateStamp: `7:${state.length}`,
    rows: parseRows(state),
    notes: { 'E50.md': { stamp: `7:${text.length}`, raw: text, items: [], ...kept } },
    sections: {},
    notesStamp: null,
    briefs: {},
  } as unknown as Parameters<typeof readMissions>[2]
  const next = await readMissions(engine, ROOT, previous, [], [])

  return { before: previous!, next, read }
}

test('E70a-T7 a value kept without a summary is shown as before, then read again', async () => {
  const { before, next, read } = await readOnce({})
  expect(summaryFor(before, 'E50')).toBe(null)
  expect(read.length).toBe(1)
  expect(summaryFor(next, 'E50')?.date).toBe('2026-03-04')
})

test('E70a-T7 a value read with no summary is kept', async () => {
  const { read } = await readOnce({ summary: null })
  expect(read).toEqual([])
})

test('E70a-T8 a marker in a review or in a section of NOTES.local.md gives no summary', async ($, on) => {
  const marked = '## En bref\n<!-- summary: 2026-03-04 -->\n\n### Pourquoi\nWords.\n'
  const { ui, clock } = await openE50($, on, {
    state: TABLE('| E50 | `feat/detail-style` | en cours (NOTES § 3) |'),
    notes: { 'E50.review-1.md': `# E50 review\n\n${marked}` },
    journal: `## 3. Plan\n\n${marked}`,
  })
  expect(await isTabOn(ui, 'Overview')).toBe(true)
  expect(await shows(ui, /In brief|Technical notes/)).toBe(false)
  await ui.unmount()
  await clock.settle()
})
