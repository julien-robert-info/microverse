import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type {
  Activity,
  AnswerPick,
  AnswerState,
  QuestionsLight,
  BoardActions,
  CheckResult,
  Heavy,
  HubActions,
  HubState,
  EngineRow,
  Light,
  OrchConfig,
  SettingsState,
  View,
} from '../../types/board'
import { safeBranch } from './brief'
import { renderCockpit } from './cockpit'
import { lookFor, readTheme } from './kit'
import { readFacts, readMissions } from './notes'
import {
  captureBrief,
  readActivity,
  readAhead,
  readBranch,
  readBrief,
  runAgentCheck,
  runningAgents,
  worktreeOf,
} from './observe'
import { renderProjects } from './projects'
import { EDITABLE, footAfterWrite, isWritable, validateValue } from './settings'
import { isDue, readQuota, sendQuota } from './quota'
import {
  blockOf,
  fillAnswer,
  freeText,
  optionText,
  parseBlocks,
  readBlockFiles,
  readQuestionsLight,
  openRecommended,
  sentKey,
  submittedIn,
  withAnswers,
} from './questions'
import {
  autoOpenOf,
  modeOf,
  readHeavy,
  readHub,
  readHubBlock,
  readLight,
  runHub,
  samePath,
} from './sensors'

// The engine lists what a module reads and writes from the atoms declared in
// this file, with literal references. The shape tag changes with the shape of
// what the atom holds: a reload declines what an earlier version stored.
const lightAtom = atom({ plugin: 'microverse', key: 'light' } as const, null, {
  shape: 'light-1',
})
const heavyAtom = atom({ plugin: 'microverse', key: 'heavy' } as const, null, {
  shape: 'heavy-1',
})
const viewAtom = atom(
  { plugin: 'microverse', key: 'view' } as const,
  { tab: 'cockpit', detail: null, toggled: [] } as View,
  { shape: 'view-1' },
)
// Agent-check results, the last quota reading sent, the answer in progress and
// the per-agent activity. The shape tag keeps a reload from reading an older
// shape.
const checksAtom = atom({ plugin: 'microverse', key: 'checks' } as const, {}, {
  shape: 'checks-1',
})
const quotaSentAtom = atom({ plugin: 'microverse', key: 'quotaSent' } as const, null, {
  shape: 'quotaSent-1',
})
const answerAtom = atom(
  { plugin: 'microverse', key: 'answer' } as const,
  { sent: [] } as AnswerState,
  { shape: 'answer-2' },
)
const activityAtom = atom({ plugin: 'microverse', key: 'activity' } as const, {}, {
  shape: 'activity-1',
})
// The Settings tab: the last `orch-config` reading, the value waiting for
// Apply and the line at the foot. Kept here because a write reloads the module.
const settingsAtom = atom(
  { plugin: 'microverse', key: 'settings' } as const,
  {} as SettingsState,
  { shape: 'settings-1' },
)
// The hub's reading and the question open in its detail (E57 B5).
const hubAtom = atom(
  { plugin: 'microverse', key: 'hub' } as const,
  { status: null, readAt: null, error: null, open: null, blocks: {}, refusal: null } as HubState,
  { shape: 'hub-1' },
)
void [checksAtom, answerAtom, activityAtom, settingsAtom]

const PANE = 'microverse-board'
const LIGHT_MS = 30_000
const HEAVY_EVERY_MS = 120_000
// Two writes this close share one fill of the prompt box.
const FILL_DELAY_MS = 1_500

// What one load of the module keeps between hooks. It lives in `register`'s
// closure, not at module level: two sessions never share a timer or a lock.
// The helpers below sit at the top of the file because the engine follows `$`
// only through functions declared there.
type Run = {
  // `/board` is registered: set only after a `register` that succeeded.
  isCommandRegistered: boolean
  cancel: (() => void) | undefined
  isHeavyRunning: boolean
  isLightRunning: boolean
  lastHeavyAt: number | undefined
  // A fill of the prompt box is under way (questions).
  isFilling: boolean
  // The last `bodyColumns` logged.
  columns: number | undefined
  // What the folder is, as of the last gate: a profile (project), the hub
  // marker (hub) or neither.
  mode: 'project' | 'hub' | null | undefined
  isHubRunning: boolean
  lastHubAt: number | undefined
  // Writes of the Board not yet announced in the prompt box, and the text this
  // load last put there.
  batch: { count: number; names: string[] }
  isFillDue: boolean
  isFillTimer: boolean
  filled: string | undefined
}

const reasonOf = (error: unknown) =>
  String(error).replace(/\s+/g, ' ').slice(0, 80)

// No hook of the board throws into the engine: a failure is a debug line.
const guarded = async ($: EngineInterface, what: string, body: () => Promise<void>) => {
  try {
    await body()
  } catch (error) {
    $.ui.log(`board: ${what} failed: ${reasonOf(error)}`, { to: 'debug' })
  }
}

// Rule C1: from the main loop's end of turn only, with or without a profile.
// A failed write is one line at the foot of the pane and is tried again at the
// next turn, since `quotaSent` moves only on success.
const recordQuota = async ($: EngineInterface) => {
  const reading = await readQuota($)
  if (reading === null) {
    return
  }
  const now = await $.clock.now()
  if (!isDue(await read($, quotaSentAtom), reading.sent, now)) {
    return
  }
  try {
    await sendQuota($, reading.payload)
  } catch (error) {
    const line = `quota: ${reasonOf(error)}`
    $.ui.log(`board: ${line}`, { to: 'debug' })
    await update($, lightAtom, (light: Light | null) =>
      light === null
        ? light
        : { ...light, failures: [...light.failures.filter(item => !item.startsWith('quota: ')), line] },
    )

    return
  }
  await update($, quotaSentAtom, () => ({ at: now, ...reading.sent }))
}

const stop = (run: Run) => {
  run.cancel?.()
  run.cancel = undefined
}

const isPaneOpen = async ($: EngineInterface) =>
  (await $.ui.panes().catch(() => [])).some(pane => pane.id === PANE)

// The pick of one question, replaced where it stands; a question picked again
// is no longer reported as changed.
const withPick = (answer: AnswerState, pick: AnswerPick): AnswerState => ({
  ...answer,
  picks: withAnswers(answer.picks ?? [], [pick]),
  dropped: (answer.dropped ?? []).filter(id => id !== pick.question),
  refusal: null,
})

const withoutPick = (answer: AnswerState, id: string): AnswerState => ({
  ...answer,
  picks: (answer.picks ?? []).filter(one => one.question !== id),
  refusal: null,
})

// Picks an option, or removes the pick when it is that option. Nothing reaches
// the prompt box.
async function markAnswer($: EngineInterface, id: string, letter: string) {
  const questions = (await read($, lightAtom))?.questions
  const question = questions?.pending.find(one => one.id === id)
  if (questions === undefined || question === undefined) {
    return
  }
  const block = blockOf(questions, question)
  const token = optionText(id, letter)
  if (
    block === null ||
    !block.options.some(one => one.letter === letter) ||
    token === null ||
    (await read($, answerAtom)).sent.includes(sentKey(id, questions.stateStamp))
  ) {
    return
  }
  // Decided on the value being written: quick presses must not lose a pick.
  await update($, answerAtom, (answer: AnswerState) =>
    (answer.picks ?? []).some(one => one.question === id && one.option === letter)
      ? withoutPick(answer, id)
      : withPick(answer, { question: id, token, option: letter }),
  )
}

async function addFree($: EngineInterface, id: string, text: string) {
  const questions = (await read($, lightAtom))?.questions
  const token = freeText(id, text)
  if (
    questions === undefined ||
    !questions.pending.some(one => one.id === id) ||
    token === null ||
    (await read($, answerAtom)).sent.includes(sentKey(id, questions.stateStamp))
  ) {
    return
  }
  await update($, answerAtom, (answer: AnswerState) => withPick(answer, { question: id, token }))
}

async function pickRecommended($: EngineInterface) {
  const questions = (await read($, lightAtom))?.questions
  if (questions === undefined) {
    return
  }
  await update($, answerAtom, (answer: AnswerState) =>
    openRecommended(questions, answer).reduce(withPick, answer),
  )
}

async function removePick($: EngineInterface, id: string) {
  await update($, answerAtom, (answer: AnswerState) => withoutPick(answer, id))
}

// The questions as the files stand now, kept in the light reading. Null when
// they cannot be read: nothing is then filled from the older reading.
async function rereadQuestions($: EngineInterface): Promise<QuestionsLight | null> {
  const light = await read($, lightAtom)
  if (light === null || light.questions === undefined) {
    return null
  }
  const failures: string[] = []
  const questions = await readQuestionsLight($, light.root, light.questions, failures)
  await update($, lightAtom, (current: Light | null) =>
    current === null
      ? current
      : {
          ...current,
          questions: failures.length === 0 ? questions : current.questions,
          failures: [...current.failures.filter(item => !failures.includes(item)), ...failures],
        },
  )

  return failures.length === 0 ? questions : null
}

// The only place that fills the prompt box. What it writes is rebuilt here from
// the picks, checked against the files as they stand now, never taken from a
// render. A function declaration: the engine follows `$` only through those.
async function fillPicks($: EngineInterface, run: Run) {
  // Taken before the first await: a second press arriving meanwhile finds it held.
  if (run.isFilling) {
    return
  }
  run.isFilling = true
  try {
    const current = await read($, answerAtom)
    const picks = current.picks ?? []
    const [first] = picks
    if (first === undefined) {
      return
    }
    const questions = await rereadQuestions($)
    if (questions === null) {
      await update($, answerAtom, (answer: AnswerState) => ({
        ...answer,
        refusal: { question: first.question, cause: 'unread' as const },
      }))

      return
    }
    const applies = (one: AnswerPick) => {
      const question = questions.pending.find(item => item.id === one.question)

      return (
        question !== undefined &&
        !current.sent.includes(sentKey(one.question, questions.stateStamp)) &&
        (one.option === undefined ||
          blockOf(questions, question)?.options.some(item => item.letter === one.option) === true)
      )
    }
    const valid = picks.filter(applies)
    const gone = picks.filter(one => !applies(one))
    // An answer already in the box is written again: it is checked too. A
    // waiting token carries no letter, so it is read back from the token.
    const waiting = (current.answers ?? []).filter(one => {
      const letter = new RegExp(`^${one.question} ([a-z])$`).exec(one.token)?.[1]

      return applies({ ...one, option: letter })
    })
    const result =
      valid.length === 0
        ? null
        : await fillAnswer(
            $,
            { answers: waiting, filled: current.filled },
            valid.map(one => ({ question: one.question, token: one.token })),
          )
    // What left the picks: the stale ones, and those the box took. A pick made
    // during the fill is neither.
    const left = result !== null && result.refusal === null ? [...gone, ...valid] : gone
    // An answer the new text leaves out of the box is reported too.
    const erased =
      result !== null && result.refusal === null
        ? (current.answers ?? []).filter(one => !waiting.includes(one))
        : []
    await update($, answerAtom, (answer: AnswerState) => ({
      ...answer,
      picks: (answer.picks ?? []).filter(
        one => !left.some(item => item.question === one.question && item.token === one.token),
      ),
      dropped: [...new Set([...gone, ...erased].map(one => one.question))].filter(
        id => !valid.some(one => one.question === id),
      ),
      ...(result === null
        ? { refusal: null }
        : result.refusal === null
          ? { answers: result.answers, filled: result.filled, refusal: null }
          : { refusal: { question: (valid[0] ?? first).question, cause: result.refusal } }),
    }))
  } finally {
    run.isFilling = false
  }
}

// `prompt.submit`: the answers whose token is in the message just sent become
// sent, the others stay waiting. Never throws: it runs on every message.
async function markSubmitted($: EngineInterface, text: unknown) {
  try {
    const current = await read($, answerAtom)
    const waiting = current.answers ?? []
    const gone = typeof text === 'string' ? submittedIn(waiting, text) : []
    if (gone.length === 0) {
      return
    }
    const stamp = (await read($, lightAtom))?.questions?.stateStamp ?? null
    await update($, answerAtom, (answer: AnswerState) => {
      const left = (answer.answers ?? []).filter(one => !gone.some(item => item.question === one.question))
      const keys = gone.map(one => sentKey(one.question, stamp))

      return {
        ...answer,
        picks: (answer.picks ?? []).filter(one => !gone.some(item => item.question === one.question)),
        answers: left,
        filled: left.length === 0 ? null : (answer.filled ?? null),
        sent: [...answer.sent, ...keys.filter(key => !answer.sent.includes(key))],
      }
    })
  } catch (error) {
    $.ui.log(`board: submit failed: ${reasonOf(error)}`, { to: 'debug' })
  }
}

// `orch-config --json`: the options as the scripts read them. A failed read
// keeps the previous reading and says why.
async function readSettings($: EngineInterface, root: string): Promise<OrchConfig | undefined> {
  let config: OrchConfig
  try {
    const out = await $.process.run(
      ['node', `${$.plugin.root}/bin/orch-config`, '--json', '--project', root],
      { cwd: root, timeoutMs: 30_000 },
    )
    config = JSON.parse(out.stdout.trim()) as OrchConfig
    if (out.exitCode !== 0 || typeof config?.options !== 'object' || typeof config?.groups !== 'object') {
      throw new Error(out.exitCode === 0 ? 'unreadable output' : `exit ${out.exitCode}`)
    }
  } catch (error) {
    await update($, settingsAtom, (current: SettingsState) => ({
      ...current,
      error: `orch-config: ${reasonOf(error)}`,
    }))

    return undefined
  }
  const at = await $.clock.now()
  await update($, settingsAtom, (current: SettingsState) => {
    const { error: _error, ...rest } = current

    return { ...rest, config, at }
  })

  return config
}

// The plugin's rows of `/config`, or null when the engine will not list them.
async function engineRowsOf($: EngineInterface): Promise<EngineRow[] | null> {
  try {
    return (await $.config.list()).map(row => ({
      key: row.key,
      value: row.value,
      isLocked: row.isLocked,
    }))
  } catch {
    return null
  }
}

// First step of a change: the value is checked and kept, nothing is written.
async function settingsDraft($: EngineInterface, key: string, raw: string) {
  const option = (await read($, settingsAtom)).config?.options[key]
  if (option === undefined || !EDITABLE.includes(key)) {
    return
  }
  const checked = validateValue(key, option, raw)
  await update($, settingsAtom, (current: SettingsState) => {
    const { draft: _draft, foot: _foot, ...rest } = current

    return 'why' in checked ? { ...rest, foot: checked.why } : { ...rest, draft: { key, value: checked.value } }
  })
}

// Second step: the one write path is `$.config.set`, as `/config` does it. A
// refusal, a throw or a lock leaves the value as it was and says why.
async function settingsApply($: EngineInterface) {
  const { draft, locked } = await read($, settingsAtom)
  const finish = (foot: string, lock = false) =>
    update($, settingsAtom, (current: SettingsState) => {
      const { draft: _draft, ...rest } = current

      return { ...rest, foot, ...(lock && draft !== undefined ? { locked: [...(locked ?? []), draft.key] } : {}) }
    })
  if (draft === undefined) {
    return
  }
  if (!isWritable(draft.key, await engineRowsOf($), locked)) {
    await finish(`${draft.key}: change it with /config`)

    return
  }
  try {
    const result = await $.config.set({ key: `microverse.${draft.key}`, value: draft.value })
    if (result.deny !== undefined) {
      await finish(`refused: ${result.deny}`)

      return
    }
  } catch (error) {
    await finish(`${draft.key}: change it with /config (${reasonOf(error)})`, true)

    return
  }
  const fresh = await readSettings($, await $.session.root())
  await finish(footAfterWrite(draft.key, draft.value, fresh?.options[draft.key]))
}

const refreshLight = async ($: EngineInterface, run: Run, root: string) => {
  if (run.isLightRunning) {
    return
  }
  run.isLightRunning = true
  try {
    const previous = await read($, lightAtom)
    const sensed: Light = await readLight($, root, previous)
    const next: Light = {
      ...sensed,
      missions: await readMissions(
        $,
        root,
        previous !== null && samePath(previous.root, root) ? previous.missions : undefined,
        (sensed.agents?.value ?? []).map(agent => agent.id),
        sensed.failures,
      ),
      questions: await readQuestionsLight(
        $,
        root,
        previous !== null && samePath(previous.root, root) ? previous.questions : undefined,
        sensed.failures,
      ),
    }
    await update($, lightAtom, () => next)
  } finally {
    run.isLightRunning = false
  }
}

// At most once per HEAVY_EVERY_MS unless `force`, and never two at a time.
const refreshHeavy = async (
  $: EngineInterface,
  run: Run,
  options: PluginOptions,
  root: string,
  force: boolean,
) => {
  // The lock is taken before the first await: a second caller arriving while
  // this one waits for the clock must find it held.
  if (run.isHeavyRunning) {
    return
  }
  run.isHeavyRunning = true
  try {
    const now = await $.clock.now()
    if (!force && run.lastHeavyAt !== undefined && now - run.lastHeavyAt < HEAVY_EVERY_MS) {
      return
    }
    run.lastHeavyAt = now
    const previous = await read($, heavyAtom)
    const sensed: Heavy = await readHeavy($, root, options, previous)
    const status = sensed.status?.value
    const light = await read($, lightAtom)
    // The rows come from the light reading; a heavy one that races ahead of the
    // first light reading reads them itself.
    const rows =
      light?.missions?.rows ?? (await readMissions($, root, undefined, [], [])).rows
    const runs = status?.report?.agents ?? status?.agents ?? undefined
    const next: Heavy = {
      ...sensed,
      missions:
        status === undefined
          ? previous?.missions
          : await readFacts(
              $,
              root,
              status.base.name,
              rows,
              runs !== undefined && 'runs' in runs ? runs.runs.map(run => run.agentId) : [],
              previous?.missions,
            ),
    }
    await update($, heavyAtom, () => next)
  } finally {
    run.isHeavyRunning = false
  }
}

// E33g: agents. What this load keeps for them: its own timer (the roster is
// read at the light rhythm, only for an open pane) and the branches an
// agent-check is running on, one lock per branch.
type Watch = {
  cancel: (() => void) | undefined
  isRunning: boolean
  checking: Set<string>
}

const ACTIVITY_KEPT = 40

const refreshAgents = async ($: EngineInterface, watch: Watch) => {
  if (watch.isRunning) {
    return
  }
  watch.isRunning = true
  try {
    const light = await read($, lightAtom)
    if (light === null) {
      return
    }
    const heavy = await read($, heavyAtom)
    // Null until the heavy reading has run: "ahead" then says nothing.
    const base = heavy?.status?.value.base.name
    const trees = light.worktrees?.value ?? []
    const previous = (await read($, activityAtom)) as Record<string, Activity>
    const seen = new Map((light.agents?.value ?? []).map(agent => [agent.id, agent.firstSeenAt]))
    const next: Record<string, Activity> = {}
    for (const agent of await runningAgents($)) {
      const before = previous[agent.id]
      const startedAt = before?.startedAt ?? seen.get(agent.id) ?? (await $.clock.now())
      const activity = await readActivity($, agent, startedAt, before)
      next[agent.id] = {
        ...activity,
        ahead: await readAhead($, worktreeOf(light.project, agent.id, trees).path, base),
        brief: before?.brief,
        branch: before?.branch,
      }
    }
    await update($, activityAtom, (current: Record<string, Activity>) => {
      const merged = { ...current, ...next }
      const recent = Object.keys(merged)
        .sort((one, other) => merged[other].updatedAt - merged[one].updatedAt)
        .slice(0, ACTIVITY_KEPT)

      return Object.fromEntries(recent.map(id => [id, merged[id]]))
    })
  } finally {
    watch.isRunning = false
  }
}

const agentActions = (
  $: EngineInterface,
  watch: Watch,
): Pick<BoardActions, 'openAgent' | 'runCheck'> => ({
  openAgent: id =>
    guarded($, 'agent', async () => {
      await update($, viewAtom, (current: View) => ({ ...current, detail: { kind: 'agent', id } }))
      const light = await read($, lightAtom)
      const heavy = await read($, heavyAtom)
      const known =
        light?.agents?.value.find(agent => agent.id === id) ??
        (await $.agent.list()).find(agent => agent.id === id)
      const brief = await readBrief($, {
        id,
        type: known?.type ?? '',
        description: known?.description ?? '',
      })
      const tree = worktreeOf(light?.project ?? (await $.session.root()), id, light?.worktrees?.value ?? [])
      const branch = await readBranch($, tree.path, heavy?.status?.value.base.name)
      const now = await $.clock.now()
      await update($, activityAtom, (current: Record<string, Activity>) => ({
        ...current,
        [id]: {
          lastTool: '',
          calls: 0,
          step: '',
          startedAt: now,
          updatedAt: now,
          ...current[id],
          brief,
          branch,
        },
      }))
    }),
  runCheck: branch =>
    guarded($, 'check', async () => {
      const put = (result: CheckResult) =>
        update($, checksAtom, (current: Record<string, CheckResult>) => ({
          ...current,
          [branch]: result,
        }))
      const now = await $.clock.now()
      if (!safeBranch(branch)) {
        await put({ at: now, state: 'error', checks: [], error: 'invalid branch name' })

        return
      }
      if (watch.checking.has(branch)) {
        await update($, checksAtom, (current: Record<string, CheckResult>) =>
          current[branch] === undefined
            ? current
            : { ...current, [branch]: { ...current[branch], note: 'already running' } },
        )

        return
      }
      watch.checking.add(branch)
      try {
        await put({ at: now, state: 'running', checks: [] })
        const light = await read($, lightAtom)
        await put(await runAgentCheck($, light?.project ?? (await $.session.root()), branch))
      } finally {
        watch.checking.delete(branch)
      }
    }),
})

// ---- Hub mode (E57 B5) -----------------------------------------------------
// One `orch-hub status --json` per slow refresh, files only: no git, no
// orch-status. Writes go through `orch-hub` (rank, pause) and `orch-inbox`
// (answers), always from the hub folder.

const refreshHub = async ($: EngineInterface, run: Run, root: string, force: boolean) => {
  // Taken before the first await, as in refreshHeavy.
  if (run.isHubRunning) {
    return
  }
  run.isHubRunning = true
  try {
    const now = await $.clock.now()
    if (!force && run.lastHubAt !== undefined && now - run.lastHubAt < HEAVY_EVERY_MS) {
      return
    }
    run.lastHubAt = now
    const next = await readHub($, root, await read($, hubAtom))
    // Only the reading moves: the open question and the blocks may have
    // changed while the process ran.
    await update($, hubAtom, (current: HubState) => ({
      ...current,
      status: next.status,
      readAt: next.readAt,
      error: next.error,
    }))
  } finally {
    run.isHubRunning = false
  }
}

const refuse = (reason: string | null) => (current: HubState) => ({ ...current, refusal: reason })

// The one fill of the prompt box after writes: never sent, never over a draft.
// A function declaration, so that the engine sees `$.prompt` here.
async function fillInbox($: EngineInterface, run: Run) {
  const { count, names } = run.batch
  if (count === 0) {
    return
  }
  const text = `Boîte de réception : ${count} événement(s) pour ${names.join(', ')}`
  const box = (await $.prompt.read()).text
  if (box.trim() !== '' && box.trim() !== run.filled?.trim()) {
    await update($, hubAtom, refuse('Votre zone de saisie contient un brouillon : envoyez-le ou effacez-le, puis refaites une action.'))

    return
  }
  const result = await $.prompt.fill({ text, mode: 'replace' })
  if (result.isFilled) {
    run.filled = text
  } else {
    await update($, hubAtom, refuse(`La zone de saisie n'a pas pris le texte (${result.refusal ?? 'inconnu'}).`))
  }
}

// Counts one more event for `name`; the fill waits for the writes that follow
// closely, so a series of clicks leaves one line.
const announce = ($: EngineInterface, run: Run, name: string) => {
  run.batch = {
    count: run.batch.count + 1,
    names: run.batch.names.includes(name) ? run.batch.names : [...run.batch.names, name],
  }
  run.isFillDue = true
  // One timer per load, never cancelled: each tick makes at most one fill, for
  // the writes since the last one.
  if (!run.isFillTimer) {
    run.isFillTimer = true
    $.clock.every(FILL_DELAY_MS, () => {
      if (run.isFillDue) {
        run.isFillDue = false
        void guarded($, 'fill', () => fillInbox($, run))
      }
    })
  }
}

// A write of the Board: refused or failed, the reason stays at the foot of the
// list and nothing is announced.
async function hubWrite(
  $: EngineInterface,
  run: Run,
  name: string,
  command: (root: string) => Promise<{ exitCode: number; stdout: string }>,
) {
  const root = await $.session.root()
  try {
    const out = await command(root)
    if (out.exitCode !== 0) {
      await update($, hubAtom, refuse(reasonOf(out.stdout === '' ? `exit ${out.exitCode}` : out.stdout)))

      return
    }
  } catch (error) {
    await update($, hubAtom, refuse(reasonOf(error)))

    return
  }
  await update($, hubAtom, refuse(null))
  announce($, run, name)
  await refreshHub($, run, root, true)
}

const hubActions = ($: EngineInterface, run: Run): HubActions => ({
  refresh: () =>
    guarded($, 'refresh', async () => {
      await refreshHub($, run, await $.session.root(), true)
    }),
  setRank: (name, rank) =>
    guarded($, 'rank', () =>
      hubWrite($, run, name, root => runHub($, root, ['rank', name, String(rank), '--via', 'board'])),
    ),
  setPaused: (name, paused) =>
    guarded($, 'pause', () =>
      hubWrite($, run, name, root => runHub($, root, [paused ? 'pause' : 'resume', name, '--via', 'board'])),
    ),
  openQuestion: (name, id) =>
    guarded($, 'question', async () => {
      await update($, hubAtom, (current: HubState) => ({ ...current, open: { name, id }, refusal: null }))
      const root = await $.session.root()
      const { markdown, error } = await readHubBlock($, root, name, id)
      const block = markdown === null ? undefined : parseBlocks(markdown).find(one => one.id === id)
      await update($, hubAtom, (current: HubState) => ({
        ...current,
        blocks: {
          ...current.blocks,
          [`${name}:${id}`]: {
            block: block ?? null,
            error: markdown === null ? error : block === undefined ? 'bloc introuvable' : null,
          },
        },
      }))
    }),
  closeQuestion: () =>
    update($, hubAtom, (current: HubState) => ({ ...current, open: null, refusal: null })),
  answerOption: (name, id, letter) =>
    guarded($, 'answer', () => hubAnswer($, run, name, id, letter)),
  answerFree: (name, id, text) =>
    guarded($, 'answer', () => hubAnswer($, run, name, id, text.replace(/\s+/g, ' ').trim())),
})

// The answer is an event of the project's inbox; the project's orchestrator
// applies it at its next turn. A second answer to a question already waiting is
// refused here, not only hidden by the view.
async function hubAnswer($: EngineInterface, run: Run, name: string, id: string, value: string) {
  const project = (await read($, hubAtom)).status?.projects.find(one => one.name === name)
  if (project === undefined || !/^Q\d+$/.test(id) || value === '') {
    return
  }
  if (project.inbox.answers?.includes(id) === true) {
    await update($, hubAtom, refuse(`${id} a déjà une réponse en attente d'application.`))

    return
  }
  await hubWrite($, run, name, root =>
    $.process.run(
      [
        'node',
        `${$.plugin.root}/bin/orch-inbox`,
        'add',
        '--kind',
        'answer',
        '--via',
        'board',
        '--author',
        'user',
        '--target',
        project.root,
        '--question',
        id,
        `--value=${value}`,
      ],
      { cwd: root, timeoutMs: 30_000 },
    ),
  )
}

// `/board` exists in every folder, once per load; the gate of rule A4 follows:
// with neither a profile nor the hub marker nothing else is started, and a
// folder that loses both stops the timer. A profile wins over the marker.
const gate = async ($: EngineInterface, run: Run) => {
  const root = await $.session.root()
  if (!run.isCommandRegistered) {
    await $.command.register({
      name: 'board',
      description: 'Open the orchestration board',
      immediate: true,
    })
    run.isCommandRegistered = true
  }
  run.mode = await modeOf($, root)
  if (run.mode === null) {
    stop(run)

    return { root, mode: null }
  }
  if (run.cancel === undefined) {
    run.cancel = $.clock.every(LIGHT_MS, () => {
      void guarded($, 'refresh', async () => {
        const current = await gate($, run)
        if (current.mode !== null && (await isPaneOpen($))) {
          await (current.mode === 'project'
            ? refreshLight($, run, current.root)
            : refreshHub($, run, current.root, false))
        }
      })
    })
  }

  return { root, mode: run.mode }
}

// The root of a project folder, undefined in the hub or elsewhere.
const ensure = async ($: EngineInterface, run: Run): Promise<string | undefined> => {
  const current = await gate($, run)

  return current.mode === 'project' ? current.root : undefined
}

// The root of the hub folder, undefined elsewhere.
const ensureHub = async ($: EngineInterface, run: Run): Promise<string | undefined> => {
  const current = await gate($, run)

  return current.mode === 'hub' ? current.root : undefined
}

export const register: Register = (on, options) => {
  const run: Run = {
    isCommandRegistered: false,
    cancel: undefined,
    isHeavyRunning: false,
    isLightRunning: false,
    lastHeavyAt: undefined,
    isFilling: false,
    columns: undefined,
    mode: undefined,
    isHubRunning: false,
    lastHubAt: undefined,
    batch: { count: 0, names: [] },
    isFillDue: false,
    isFillTimer: false,
    filled: undefined,
  }
  const watch: Watch = { cancel: undefined, isRunning: false, checking: new Set() }

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    // E33g. A check marked running by an earlier load cannot still be running.
    await guarded($, 'agents', async () => {
      await update($, checksAtom, (current: Record<string, CheckResult>) =>
        Object.fromEntries(
          Object.entries(current).map(([branch, result]) => [
            branch,
            result.state === 'running' ? { ...result, state: 'error', error: 'interrupted' } : result,
          ]),
        ),
      )
    })
    await guarded($, 'start', async () => {
      const hub = await ensureHub($, run)
      if (hub !== undefined) {
        const autoOpen = autoOpenOf(options)
        if (
          autoOpen === 'always' ||
          (autoOpen === 'desktop' && (await $.session.surfaces()).includes('desktop'))
        ) {
          await refreshHub($, run, hub, false)
          await $.ui.open({ id: PANE, title: 'Board' })
        }

        return
      }
      const root = await ensure($, run)
      if (root === undefined) {
        return
      }
      // Its own timer: the light rhythm of the cards, started only for a
      // project with a profile.
      if (watch.cancel === undefined) {
        watch.cancel = $.clock.every(LIGHT_MS, () => {
          void guarded($, 'agents', async () => {
            if (await isPaneOpen($)) {
              await refreshAgents($, watch)
            }
          })
        })
      }
      // On a terminal an unasked pane opens inline in the transcript: by
      // default only /board opens it there (`board_autoopen` changes that), and
      // the light sensors read only for an open pane.
      const autoOpen = autoOpenOf(options)
      if (
        autoOpen === 'always' ||
        (autoOpen === 'desktop' && (await $.session.surfaces()).includes('desktop'))
      ) {
        await refreshLight($, run, root)
        await $.ui.open({ id: PANE, title: 'Board' })
      }
    })

    return started
  })

  on('command.run', { command: 'board' }, async $ => {
    let opened = false
    await guarded($, 'command', async () => {
      const current = await gate($, run)
      if (current.mode === null) {
        return
      }
      await $.ui.open({ id: PANE, title: 'Board' })
      await (current.mode === 'project'
        ? refreshLight($, run, current.root)
        : refreshHub($, run, current.root, true))
      opened = true
    })

    return { text: opened ? 'Board opened.' : 'No orchestration profile in this project. Run /microverse:init to set it up.' }
  })

  // Opening the pane, by /board, at start or by the person, reads the heavy
  // sensor once (throttled).
  on('ui.open', { id: PANE }, async ($, e, next) => {
    const opened = await next(e)
    // Reads nothing without a light reading, which the hub folder never has.
    void guarded($, 'agents', () => refreshAgents($, watch))
    void guarded($, 'open', async () => {
      const current = await gate($, run)
      if (current.mode === 'hub') {
        await refreshHub($, run, current.root, false)
      } else if (current.mode === 'project') {
        await refreshHeavy($, run, options, current.root, false)
      }
    })

    return opened
  })

  // E33g. Rule R1: the launch passes unchanged and never waits for the store.
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    const agentId = (result as { agentId?: string }).agentId
    if (e.resume === undefined && agentId !== undefined) {
      void guarded($, 'brief', () => captureBrief($, e, agentId, result.model))
    }

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    // A subagent's end carries agentId: it is not a turn of the orchestrator.
    if (e.agentId === undefined) {
      void guarded($, 'quota', () => recordQuota($))
      void guarded($, 'turn', async () => {
        const current = await gate($, run)
        if (current.mode === 'project') {
          await refreshHeavy($, run, options, current.root, false)
        } else if (current.mode === 'hub' && (await isPaneOpen($))) {
          await refreshHub($, run, current.root, false)
        }
      })
    }

    return done
  })

  // Every message of the user passes through here, unchanged and unwaited-for
  // beyond one atom read.
  on('prompt.submit', async ($, e, next) => {
    if (e.isMeta !== true && e.command === undefined) {
      await markSubmitted($, e.text)
      // The line sent: the next writes start a new count.
      if (run.filled !== undefined && typeof e.text === 'string' && e.text.trim() === run.filled.trim()) {
        run.batch = { count: 0, names: [] }
        run.filled = undefined
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    if ((run.mode ?? (await modeOf($, await $.session.root()))) === 'hub') {
      return renderProjects({
        ui,
        hub: await read($, hubAtom),
        now: await $.clock.now(),
        columns: e.props.bodyColumns,
        actions: hubActions($, run),
        look: lookFor(e.surface, await readTheme(() => $.config.list())),
      })
    }
    const [light, heavy, view, checks, answer, activity, settings] = [
      await read($, lightAtom),
      await read($, heavyAtom),
      await read($, viewAtom),
      await read($, checksAtom),
      await read($, answerAtom),
      await read($, activityAtom),
      await read($, settingsAtom),
    ]
    const actions: BoardActions = {
      refresh: () =>
        guarded($, 'refresh', async () => {
          const root = await ensure($, run)
          if (root !== undefined) {
            await Promise.all([
              refreshLight($, run, root),
              refreshHeavy($, run, options, root, true),
              ...(view.tab === 'settings' ? [readSettings($, root)] : []),
            ])
          }
        }),
      setTab: tab =>
        guarded($, 'tab', async () => {
          await update($, viewAtom, (current: View) => ({ ...current, tab }))
          if (tab === 'settings') {
            await readSettings($, await $.session.root())
          }
        }),
      settingsDraft: (key, raw) => guarded($, 'settings', () => settingsDraft($, key, raw)),
      settingsApply: () => guarded($, 'settings', () => settingsApply($)),
      closeDetail: () => update($, viewAtom, (current: View) => ({ ...current, detail: null })),
      openDetail: (kind, id) =>
        update($, viewAtom, (current: View) => ({ ...current, detail: { kind, id } })),
      toggle: key =>
        update($, viewAtom, (current: View) => ({
          ...current,
          toggled: current.toggled.includes(key)
            ? current.toggled.filter(item => item !== key)
            : [...current.toggled, key],
        })),
      openQuestion: id =>
        guarded($, 'question', async () => {
          await update($, viewAtom, (current: View) => ({ ...current, detail: { kind: 'question', id } }))
          // Rule D-3: the other notes files are read now, not at every refresh.
          const root = await ensure($, run)
          const questions = (await read($, lightAtom))?.questions
          if (root !== undefined && questions !== undefined) {
            const files = await readBlockFiles($, root, null, questions.files)
            await update($, lightAtom, (light: Light | null) =>
              light?.questions === undefined
                ? light
                : { ...light, questions: { ...light.questions, files, isScanned: true } },
            )
          }
        }),
      chooseAnswer: (id, letter) => guarded($, 'answer', () => markAnswer($, id, letter)),
      chooseRecommended: () => guarded($, 'answer', () => pickRecommended($)),
      addFreeAnswer: (id, text) => guarded($, 'answer', () => addFree($, id, text)),
      removeAnswer: id => guarded($, 'answer', () => removePick($, id)),
      sendAnswers: () => guarded($, 'answer', () => fillPicks($, run)),
      ...agentActions($, watch),
    }
    // Logged when the width changes, not at every redraw.
    if (run.columns !== e.props.bodyColumns) {
      run.columns = e.props.bodyColumns
      $.ui.log(`board: bodyColumns ${e.props.bodyColumns}`, { to: 'debug' })
    }

    return renderCockpit({
      ui,
      board: {
        light,
        heavy,
        view,
        checks,
        answer,
        activity: activity as Record<string, Activity>,
        settings,
        engineRows: view.tab === 'settings' ? await engineRowsOf($) : undefined,
      },
      columns: e.props.bodyColumns,
      actions,
      look: lookFor(e.surface, await readTheme(() => $.config.list())),
    })
  })
}
