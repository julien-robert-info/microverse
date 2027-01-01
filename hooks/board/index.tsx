import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type {
  History,
  BoardData,
  CostRun,
  Costs,
  Activity,
  AnswerPick,
  AnswerState,
  QuestionsLight,
  BoardActions,
  CheckResult,
  Heavy,
  QuotaRead,
  HubActions,
  HubState,
  EngineRow,
  Light,
  OrchConfig,
  Outbox,
  PastWeeks,
  OutboxItem,
  SettingsState,
  Talk,
  View,
} from '../../types/board'
import { safeBranch } from './brief'
import { DETAIL_KEY, renderCockpit } from './cockpit'
import { lookFor, readTheme } from './kit'
import { briefBranch, readAnswers, readFacts, readHistory, readMissions, readOpened } from './notes'
import { ownTreeOf } from './link'
import { isFinishedMission } from './mission-list'
import { keepLast } from './redraw'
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
import { GESTURE_TEXT, instructText } from './gestures'
import { renderProjects } from './projects'
import { EDITABLE, answerAfterWrite, isWritable, validateValue } from './settings'
import { failQuota, isDue, offerQuota, readQuota, sendQuota } from './quota'
import { PAST_WEEKS_EVERY_MS, heldAfter, pastAnswerOf } from './past-weeks'
import {
  blockOf,
  fillAnswer,
  freeText,
  joinTokens,
  optionText,
  parseBlocks,
  readBlockFiles,
  readQuestionsLight,
  openRecommended,
  openQuestionId,
  nextQuestionId,
  withAnswers,
  contextKey,
  type Refusal,
  UNANSWERED,
} from './questions'
import {
  append,
  boxed,
  boxWritten,
  carried,
  delivered,
  expired,
  isLocked,
  lineOf,
  rejected,
  remove,
  restarted,
  sendsDirectly,
  sentDirectly,
  turnEnded,
  turnHeard,
} from './outbox'
import { freshSigns, readSigns, writeSign, type Held } from './talks'
import {
  autoOpenOf,
  modeOf,
  readCosts,
  readHeavy,
  readHub,
  readHubBlock,
  readLight,
  readPastWeeks,
  readQuotaAlone,
  runHub,
  samePath,
} from './sensors'

// The engine lists what a module reads and writes from the atoms declared in
// this file, with literal references. The shape tag changes with the shape of
// what the atom holds: a reload declines what an earlier version stored.
const lightAtom = atom({ plugin: 'microverse', key: 'light' } as const, null, {
  shape: 'light-2',
})
const heavyAtom = atom({ plugin: 'microverse', key: 'heavy' } as const, null, {
  shape: 'heavy-1',
})
// The quota apart from the heavy reading, which may be slow or fail.
const quotaAtom = atom({ plugin: 'microverse', key: 'quota' } as const, null, {
  shape: 'quota-1',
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
  {} as AnswerState,
  { shape: 'answer-3' },
)
const outboxAtom = atom(
  { plugin: 'microverse', key: 'outbox' } as const,
  { items: [] } as Outbox,
  { shape: 'outbox-2' },
)
const costsAtom = atom({ plugin: 'microverse', key: 'costs' } as const, null as Costs | null, {
  shape: 'costs-1',
})
// Kept in an atom: a reload of the module must not forget that a turn runs.
const mainTurnAtom = atom({ plugin: 'microverse', key: 'mainTurn' } as const, null as string | null, {
  shape: 'mainTurn-1',
})
// Where the running turn of the conversation works.
const talkAtom = atom({ plugin: 'microverse', key: 'talk' } as const, null as Talk | null, {
  shape: 'talk-1',
})
const activityAtom = atom({ plugin: 'microverse', key: 'activity' } as const, {}, {
  shape: 'activity-1',
})
// The Settings tab: the last `orch-config` reading, the value waiting for
// Apply and what a change came to. Kept here because a write reloads the module.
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
// The missions of the notes, for the Missions tab.
const historyAtom = atom({ plugin: 'microverse', key: 'history' } as const, null as History | null, {
  shape: 'history-1',
})
// quoca's past weeks, for the Quota tab.
const pastWeeksAtom = atom({ plugin: 'microverse', key: 'pastWeeks' } as const, null as PastWeeks | null, {
  shape: 'pastweeks-1',
})
void [checksAtom, answerAtom, outboxAtom, mainTurnAtom, talkAtom, activityAtom, settingsAtom]

const PANE = 'microverse-board'
const LIGHT_MS = 30_000
const HEAVY_EVERY_MS = 120_000
// Two writes this close share one fill of the prompt box.
const FILL_DELAY_MS = 1_500
// What the person is told they agreed to when the Board sends for them.
const CONSENT = 'Pressed "Send N answers" on the Board'

// What `$.clock.every` answers: an object to cancel, not a function.
type Timer = ReturnType<EngineInterface['clock']['every']>

// What one load of the module keeps between hooks. It lives in `register`'s
// closure, not at module level: two sessions never share a timer or a lock.
// The helpers below sit at the top of the file because the engine follows `$`
// only through functions declared there.
type Run = {
  // `/board` is registered: set only after a `register` that succeeded.
  isCommandRegistered: boolean
  timer: Timer | undefined
  isHeavyRunning: boolean
  isLightRunning: boolean
  isHistoryRunning: boolean
  // The roots whose costs are being read.
  costsRunning: Set<string>
  lastHeavyAt: number | undefined
  isQuotaRunning: boolean
  lastQuotaAt: number | undefined
  isPastRunning: boolean
  // A press that sends answers is under way (questions).
  isSending: boolean
  // The last write of the prompt box with answers: the next one waits for it.
  boxWrite: Promise<unknown>
  // The sign of this session in the store, and the last write of it: the next
  // one waits, or a slow write would land after the erase.
  sign: Held | null
  signWrite: Promise<unknown>
  // Since when no turn of the conversation runs.
  idleSince: number
  // Tells apart two send lines of one instant.
  lines: number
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

// Time for a redraw to reach the surface: a key not drawn yet cannot be shown.
const REDRAW_MS = 60

// The pane scrolls as a whole on a desktop, so what a press opens or gives back
// may be out of sight. Nothing waits for it, and a surface or a Claude Code that
// cannot scroll leaves the pane where it is.
const scrollTo = ($: EngineInterface, to: 'start' | { key: string }) => {
  $.clock.after(REDRAW_MS, () =>
    guarded($, `scroll to ${to === 'start' ? to : to.key}`, async () => {
      await $.ui.scroll({ in: PANE, to })
    }),
  )
}

// The key of what opened a detail, in the lists.
const openerKey = ({ kind, id, from }: { kind: string; id: string; from?: string }) =>
  from ?? (kind === 'question' ? `question:${id}` : kind === 'agent' ? `agent:open:${id}` : `open:${id}`)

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
  run.timer?.cancel()
  run.timer = undefined
}

// Where each value the cockpit draws stands. Read at every draw, kept tree or not: the reads are
// what makes the engine draw again after a write. The time of the light reading tells two sessions
// apart when their versions agree. The keys are spelled out for `plugin validate`.
const versionsOf = async ($: EngineInterface) => {
  const held = await Promise.all([
    $.state.get({ plugin: 'microverse', key: 'light' }),
    $.state.get({ plugin: 'microverse', key: 'heavy' }),
    $.state.get({ plugin: 'microverse', key: 'view' }),
    $.state.get({ plugin: 'microverse', key: 'checks' }),
    $.state.get({ plugin: 'microverse', key: 'answer' }),
    $.state.get({ plugin: 'microverse', key: 'outbox' }),
    $.state.get({ plugin: 'microverse', key: 'activity' }),
    $.state.get({ plugin: 'microverse', key: 'settings' }),
    $.state.get({ plugin: 'microverse', key: 'quota' }),
    $.state.get({ plugin: 'microverse', key: 'talk' }),
    $.state.get({ plugin: 'microverse', key: 'mainTurn' }),
    $.state.get({ plugin: 'microverse', key: 'history' }),
    $.state.get({ plugin: 'microverse', key: 'costs' }),
    $.state.get({ plugin: 'microverse', key: 'pastWeeks' }),
  ])
  return [...held.map(({ version }) => version), held[0].value?.value?.at]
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

// The list moves on once the question open in it is answered; `before` is the
// answer as it stood. An answer given elsewhere leaves the list where it is.
async function moveOn($: EngineInterface, questions: QuestionsLight, id: string, before: AnswerState) {
  const { items } = await read($, outboxAtom)
  const { pending, startedAt } = questions
  const view = await read($, viewAtom)
  if (openQuestionId(view.question, pending, before.picks ?? [], items, startedAt) !== id) {
    return
  }
  const { picks = [] } = await read($, answerAtom)
  await openInList($, nextQuestionId(id, pending, picks, items, startedAt))
}

async function openInList($: EngineInterface, question: string | null) {
  await update($, viewAtom, (current: View) => ({ ...current, question }))
  // An answer given in a detail leaves the user there.
  if (question !== null && (await read($, viewAtom)).detail === null) {
    scrollTo($, { key: `question:${question}` })
  }
}

// Rule D-3: the other notes files are read when a question is opened, not at
// every refresh.
async function scanNotes($: EngineInterface, run: Run) {
  const root = await ensure($, run)
  const questions = (await read($, lightAtom))?.questions
  if (root === undefined || questions === undefined) {
    return
  }
  const files = await readBlockFiles($, root, null, questions.files)
  await update($, lightAtom, (light: Light | null) =>
    light?.questions === undefined
      ? light
      : { ...light, questions: { ...light.questions, files, isScanned: true } },
  )
}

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
    isLocked((await read($, outboxAtom)).items, id, questions.startedAt)
  ) {
    return
  }
  const before = await read($, answerAtom)
  let isRemoval = false
  // Decided on the value being written: quick presses must not lose a pick.
  await update($, answerAtom, (answer: AnswerState) => {
    isRemoval = (answer.picks ?? []).some(one => one.question === id && one.option === letter)

    return isRemoval ? withoutPick(answer, id) : withPick(answer, { question: id, token, option: letter })
  })
  // Taking an answer back opens its question.
  await (isRemoval ? openInList($, id) : moveOn($, questions, id, before))
}

async function addFree($: EngineInterface, id: string, text: string) {
  const questions = (await read($, lightAtom))?.questions
  const token = freeText(id, text)
  if (
    questions === undefined ||
    !questions.pending.some(one => one.id === id) ||
    token === null ||
    isLocked((await read($, outboxAtom)).items, id, questions.startedAt)
  ) {
    return
  }
  const before = await read($, answerAtom)
  await update($, answerAtom, (answer: AnswerState) => withPick(answer, { question: id, token }))
  await moveOn($, questions, id, before)
}

async function pickRecommended($: EngineInterface) {
  const questions = (await read($, lightAtom))?.questions
  if (questions === undefined) {
    return
  }
  const { items } = await read($, outboxAtom)
  await update($, answerAtom, (answer: AnswerState) =>
    openRecommended(questions, answer, items).reduce(withPick, answer),
  )
  const { picks = [] } = await read($, answerAtom)
  await openInList($, openQuestionId(undefined, questions.pending, picks, items, questions.startedAt))
}

async function removePick($: EngineInterface, id: string) {
  await update($, answerAtom, (answer: AnswerState) => withoutPick(answer, id))
  await openInList($, id)
}

// The questions as the files stand now, kept in the light reading. Null when
// they cannot be read: nothing is then filled from the older reading.
async function rereadQuestions($: EngineInterface): Promise<QuestionsLight | null> {
  const light = await read($, lightAtom)
  if (light === null || light.questions === undefined) {
    return null
  }
  const failures: string[] = []
  const startedAt = await $.clock.now()
  const questions = {
    ...(await readQuestionsLight($, light.root, light.questions, failures)),
    startedAt,
  }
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

// The send lines, written only when a change moves one. Decided again on the
// value being written: the hooks and the presses move lines side by side.
async function moveLines($: EngineInterface, change: (items: OutboxItem[]) => OutboxItem[]) {
  const { items } = await read($, outboxAtom)
  const next = change(items)
  if (next.length === items.length && next.every((line, index) => line === items[index])) {
    return
  }
  await update($, outboxAtom, (outbox: Outbox) => ({ ...outbox, items: change(outbox.items) }))
}

const lineId = (run: Run, at: number) => `${at}-${(run.lines += 1)}`

const without = (picks: AnswerPick[], gone: AnswerPick[]) =>
  picks.filter(one => !gone.some(item => item.question === one.question && item.token === one.token))

const idsOf = (picks: AnswerPick[]) => [...new Set(picks.map(one => one.question))]

// Whether an answer still applies to the questions as they stand: its question
// is pending, not on its way already, and its option is still offered.
const appliesTo = (questions: QuestionsLight, items: OutboxItem[]) => (one: AnswerPick) => {
  const question = questions.pending.find(item => item.id === one.question)

  return (
    question !== undefined &&
    !isLocked(items, one.question, questions.startedAt) &&
    (one.option === undefined ||
      blockOf(questions, question)?.options.some(item => item.letter === one.option) === true)
  )
}

// The only place that fills the prompt box: the answers waiting there that
// `keeps` accepts, plus `added`. One write at a time, the next reading what
// this one left. `erased` are the answers the new text leaves out. `source` is an
// unconfirmed line the write replaces: nothing is filled once it has moved on.
async function writeBox(
  $: EngineInterface,
  run: Run,
  added: AnswerPick[],
  keeps: (one: AnswerPick) => boolean,
  source?: OutboxItem,
): Promise<{ refusal: Refusal | null; erased: AnswerPick[]; isSkipped?: boolean }> {
  const write = async () => {
    const answer = await read($, answerAtom)
    const waiting = boxed((await read($, outboxAtom)).items)
    const kept = waiting.filter(keeps)
    const isWanted = async () =>
      source === undefined ||
      lineOf((await read($, outboxAtom)).items, source.id)?.stage === 'unconfirmed'
    const result = await fillAnswer($, { answers: kept, filled: answer.filled }, added, isWanted)
    if (result.isSkipped) {
      return { refusal: null, erased: [], isSkipped: true }
    }
    if (result.refusal !== null) {
      return { refusal: result.refusal, erased: [] }
    }
    const at = await $.clock.now()
    const line = { id: lineId(run, at), text: result.filled ?? '', answers: result.answers, at }
    await update($, outboxAtom, (outbox: Outbox) => boxWritten(outbox, line, source))
    await update($, answerAtom, (current: AnswerState) => ({ ...current, filled: result.filled }))

    return { refusal: null, erased: waiting.filter(one => !kept.includes(one)) }
  }
  const written = run.boxWrite.then(write, write)
  run.boxWrite = written

  return written
}

// A send the engine or a hook turned down did not leave: its answers go to the
// prompt box, or back to the picks when the box refuses them too.
async function fillDropped($: EngineInterface, run: Run, id: string, reason: string) {
  const line = lineOf((await read($, outboxAtom)).items, id)
  // Dismissed, or already heard in a turn: nothing to take back.
  if (line === undefined || (line.stage !== 'queued' && line.stage !== 'unconfirmed')) {
    return
  }
  await moveLines($, items => remove(items, id))
  if (line.kind === 'gesture') {
    await fillText($, line.text)

    return
  }
  const { refusal } = await writeBox($, run, line.answers, () => true)
  const [head] = line.answers
  await update($, answerAtom, (answer: AnswerState) => ({
    ...answer,
    // A pick made since wins over the one that was sent.
    picks: refusal === null ? (answer.picks ?? []) : withAnswers(line.answers, answer.picks ?? []),
    refusal: head === undefined ? null : { question: head.question, cause: refusal ?? 'dropped', reason },
  }))
}

// A message of a button that could not be sent: written in the input box when it
// is empty, for the person to send. A toast says which.
export async function fillText($: EngineInterface, text: string) {
  // Stays undefined when the box holds a draft or the call failed.
  let filled: Awaited<ReturnType<EngineInterface['prompt']['fill']>> | undefined
  try {
    if ((await $.prompt.read()).text.trim() === '') {
      filled = await $.prompt.fill({ text, mode: 'replace' })
    }
  } catch (error) {
    $.ui.log(`board: input box not filled: ${reasonOf(error)}`, { to: 'debug' })
  }
  const notFilled =
    filled?.refusal === 'unanswered' ? UNANSWERED : 'Not sent: empty your input box, then press the button again.'
  $.ui.toast(filled?.isFilled ? 'The message waits in your input box: press Enter there to send it.' : notFilled)
}

// Not awaited by the press: the call answers only once the conversation is
// idle. The call is made before any await, within the press the person made.
async function deliver($: EngineInterface, run: Run, id: string, text: string) {
  let dropped: string | undefined
  try {
    dropped = (await $.prompt.submit({ text, asUser: true, consent: CONSENT })).drop
  } catch (error) {
    // Whether it left is not known: nothing is filled or sent again.
    $.ui.log(`board: send failed: ${reasonOf(error)}`, { to: 'debug' })
    await guarded($, 'send', () => moveLines($, items => rejected(items, id)))

    return
  }
  await guarded($, 'send', () =>
    dropped === undefined
      ? moveLines($, items => delivered(items, id))
      : fillDropped($, run, id, dropped),
  )
}

// A release that cannot say its version is filled for, not sent for.
async function canSend($: EngineInterface) {
  try {
    return sendsDirectly((await $.session.version()).version)
  } catch {
    return false
  }
}

// Sends the picks. What leaves is rebuilt here from them, checked against the
// files as they stand now, never taken from a render. A function declaration:
// the engine follows `$` only through those.
async function sendPicks($: EngineInterface, run: Run) {
  // Taken before the first await: a second press arriving meanwhile finds it held.
  if (run.isSending) {
    return
  }
  run.isSending = true
  try {
    const picks = (await read($, answerAtom)).picks ?? []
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
    const applies = appliesTo(questions, (await read($, outboxAtom)).items)
    const valid = picks.filter(applies)
    const gone = picks.filter(one => !applies(one))
    // What leaves the picks: the stale ones, and those that leave the Board.
    // A pick made meanwhile is neither.
    const settle = (left: AnswerPick[], erased: AnswerPick[], refusal: AnswerState['refusal']) =>
      update($, answerAtom, (answer: AnswerState) => ({
        ...answer,
        picks: without(answer.picks ?? [], left),
        dropped: idsOf([...gone, ...erased]).filter(id => !valid.some(one => one.question === id)),
        refusal,
      }))
    if (valid.length === 0) {
      await settle(gone, [], null)
    } else if (await canSend($)) {
      const text = joinTokens(valid)
      const at = await $.clock.now()
      const id = lineId(run, at)
      // Written before the call: its turn may be heard while it runs.
      await update($, outboxAtom, (outbox: Outbox) =>
        sentDirectly(outbox, { id, kind: 'answers', text, answers: valid, at, stage: 'queued' }),
      )
      await settle([...gone, ...valid], [], null)
      // Refused by `append`: the person sent these answers meanwhile.
      if (lineOf((await read($, outboxAtom)).items, id) !== undefined) {
        void deliver($, run, id, text)
      }
    } else {
      // An answer already in the box is written again: it is checked too.
      const { refusal, erased } = await writeBox($, run, valid, applies)
      const [head] = valid
      await (refusal === null
        ? settle([...gone, ...valid], erased, null)
        : settle(gone, [], head === undefined ? null : { question: head.question, cause: refusal }))
    }
  } finally {
    run.isSending = false
  }
}

// A button of the control row, or an instruction about a mission. The earlier
// lines of the same button leave: only the latest is shown.
async function sendMessage(
  $: EngineInterface,
  run: Run,
  { text, gesture, mission }: Pick<OutboxItem, 'text' | 'gesture' | 'mission'>,
) {
  if (!(await canSend($))) {
    await fillText($, text)

    return
  }
  const at = await $.clock.now()
  const id = lineId(run, at)
  const line: OutboxItem = { id, kind: 'gesture', text, answers: [], gesture, mission, at, stage: 'queued' }
  await moveLines($, items => {
    const added = append(items, line)

    return lineOf(added, id) === undefined
      ? items
      : added.filter(
          one =>
            one.id === id ||
            one.gesture !== gesture ||
            one.mission !== mission ||
            one.stage === 'queued' ||
            one.stage === 'sent',
        )
  })
  // Refused by `append`: the same message is already on its way.
  if (lineOf((await read($, outboxAtom)).items, id) !== undefined) {
    void deliver($, run, id, text)
  }
}

// An unconfirmed message, written in the prompt box instead: the person sends it.
async function putInBox($: EngineInterface, run: Run, id: string) {
  if (run.isSending) {
    return
  }
  run.isSending = true
  try {
    const line = lineOf((await read($, outboxAtom)).items, id)
    if (line === undefined || line.kind === 'gesture' || line.stage !== 'unconfirmed') {
      return
    }
    const questions = await rereadQuestions($)
    if (questions === null) {
      const [head] = line.answers
      await update($, answerAtom, (answer: AnswerState) => ({
        ...answer,
        refusal: head === undefined ? null : { question: head.question, cause: 'unread' as const },
      }))

      return
    }
    const applies = appliesTo(questions, remove((await read($, outboxAtom)).items, id))
    const valid = line.answers.filter(applies)
    const gone = line.answers.filter(one => !applies(one))
    // Refused: the line stays, to be tried again.
    const { refusal, erased, isSkipped } =
      valid.length === 0
        ? { refusal: null, erased: [], isSkipped: false }
        : await writeBox($, run, valid, applies, line)
    if (isSkipped) {
      return
    }
    if (valid.length === 0) {
      await moveLines($, items =>
        lineOf(items, id)?.stage === 'unconfirmed' ? remove(items, id) : items,
      )
    }
    const [head] = valid
    await update($, answerAtom, (answer: AnswerState) => ({
      ...answer,
      dropped: idsOf([...gone, ...erased]),
      refusal: refusal === null || head === undefined ? null : { question: head.question, cause: refusal },
    }))
  } finally {
    run.isSending = false
  }
}

// `prompt.submit` of the person: the answers of the box whose token is in the
// message become a line of their own, the others stay waiting. `turnId` is the
// running turn the message was typed over, which may or may not carry it; with
// `wait` it does not. `emptiesBox`: the person sent the input box, older answers
// with it. Returns the line. Never throws: it runs on every message.
async function markSubmitted(
  $: EngineInterface,
  run: Run,
  { text, turnId, wait, emptiesBox }: { text: unknown; turnId?: string; wait?: boolean; emptiesBox: boolean },
) {
  try {
    const outbox = await read($, outboxAtom)
    if (emptiesBox && (outbox.older?.length ?? 0) > 0) {
      await update($, outboxAtom, (current: Outbox) => ({ items: current.items }))
    }
    const waiting = boxed(outbox.items)
    const gone = typeof text === 'string' ? (carried(waiting, text) as AnswerPick[]) : []
    if (gone.length === 0) {
      return undefined
    }
    const at = await $.clock.now()
    const id = lineId(run, at)
    const left = without(waiting, gone)
    await moveLines($, items => {
      const sent = append(
        items.filter(line => line.stage !== 'boxed'),
        {
          id,
          kind: 'answers',
          text: joinTokens(gone),
          answers: gone,
          at,
          ...(turnId === undefined || wait === true
            ? { stage: 'queued' }
            : { stage: 'sent', turnId, viaSubmit: true }),
        },
      )
      const box = items.find(line => line.stage === 'boxed')

      return box === undefined || left.length === 0 ? sent : append(sent, { ...box, answers: left })
    })
    await update($, answerAtom, (answer: AnswerState) => ({
      ...answer,
      picks: (answer.picks ?? []).filter(one => !gone.some(item => item.question === one.question)),
      filled: left.length === 0 ? null : (answer.filled ?? null),
    }))

    return id
  } catch (error) {
    $.ui.log(`board: submit failed: ${reasonOf(error)}`, { to: 'debug' })

    return undefined
  }
}

// The turn of the conversation now running. One whose end was not heard is
// forgotten as soon as the session says it is idle.
async function runningTurn($: EngineInterface): Promise<string | null> {
  const turnId = await read($, mainTurnAtom)
  if (turnId === null) {
    return null
  }
  let status: string | undefined
  try {
    status = (await $.session.info()).state?.status
  } catch {
    // Not said: the turn is taken to run.
  }
  if (status !== 'idle') {
    return turnId
  }
  await forgetTurn($, turnId)

  return null
}

async function forgetTurn($: EngineInterface, turnId: string) {
  await update($, mainTurnAtom, (current: string | null) => (current === turnId ? null : current))
}

// Where turn `turnId` of the conversation works. `at` is the time of the light
// reading that asks, so that the time at work is counted on its clock. Read
// from timers, gestures and main turns only: in a subagent's hook the folder is
// the subagent's.
async function refreshTalk($: EngineInterface, turnId: string | null, at?: number) {
  let folder: string | undefined
  if (turnId !== null) {
    try {
      folder = await $.session.cwd()
    } catch {
      // Not said: nothing is shown as at work.
    }
  }
  const previous = await read($, talkAtom)
  let next: Talk | null = null
  if (turnId !== null && folder !== undefined) {
    const since = previous?.turnId === turnId ? { ...previous.since } : {}
    const tree = ownTreeOf(folder, (await read($, lightAtom))?.worktrees?.value ?? [])
    if (tree !== null && since[tree.path] === undefined) {
      since[tree.path] = at ?? (await $.clock.now())
    }
    next = { turnId, folder, since }
  }
  // A slow reading does not overwrite what a later turn has written.
  if ((await read($, mainTurnAtom)) !== turnId || JSON.stringify(previous) === JSON.stringify(next)) {
    return
  }
  await update($, talkAtom, () => next)
}

// Says, or takes back, that this session works. Never rejects, and no turn
// waits for it: the store may be locked by another session.
function publishSign($: EngineInterface, run: Run, isEnding = false) {
  const written = run.signWrite.then(() =>
    guarded($, 'sign', async () => {
      // Read once the writes before are done: the turn may have ended since.
      const isTurn = (await read($, mainTurnAtom)) !== null
      run.sign = await writeSign($, run.sign, { isTurn, isEnding })
    }),
  )
  run.signWrite = written

  return written
}

// A queued line whose turn never came, once no turn has run for a while.
async function expireQueued($: EngineInterface, run: Run) {
  if ((await runningTurn($)) !== null) {
    return
  }
  const now = await $.clock.now()
  await moveLines($, items => expired(items, now, run.idleSince))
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
    const { draft: _draft, answer: _answer, ...rest } = current

    return 'why' in checked ? { ...rest, answer: { key, text: checked.why } } : { ...rest, draft: { key, value: checked.value } }
  })
}

// Second step: the one write path is `$.config.set`, as `/config` does it. A
// refusal, a throw or a lock leaves the value as it was and says why.
async function settingsApply($: EngineInterface) {
  const { draft, locked } = await read($, settingsAtom)
  if (draft === undefined) {
    return
  }
  const finish = (text: string, lock = false) =>
    update($, settingsAtom, (current: SettingsState) => {
      const { draft: _draft, ...rest } = current

      return { ...rest, answer: { key: draft.key, text }, ...(lock ? { locked: [...(locked ?? []), draft.key] } : {}) }
    })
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
  await finish(answerAfterWrite(draft.key, draft.value, fresh?.options[draft.key]))
}

const refreshLight = async ($: EngineInterface, run: Run, root: string) => {
  if (run.isLightRunning) {
    return
  }
  run.isLightRunning = true
  try {
    const previous = await read($, lightAtom)
    // Read before the clock of the reading: a sign written while the sensors
    // run would pass for one from the future.
    const stored = await readSigns($)
    const sensed: Light = await readLight($, root, previous)
    const earlier = previous !== null && samePath(previous.root, root) ? previous : undefined
    const missions = await readMissions(
      $,
      root,
      earlier?.missions,
      (sensed.agents?.value ?? []).map(agent => agent.id),
      sensed.failures,
    )
    const found = sensed.failures.length
    const startedAt = await $.clock.now()
    const questions = await readQuestionsLight($, root, earlier?.questions, sensed.failures)
    const next: Light = {
      ...sensed,
      missions,
      signs: freshSigns($, stored, sensed.at),
      // A reading that missed something says nothing newer than the one before.
      questions: {
        ...questions,
        startedAt: sensed.failures.length === found ? startedAt : earlier?.questions?.startedAt,
      },
    }
    await update($, lightAtom, () => next)
    // Apart from the reading: a failure here is no gap of the Board.
    await guarded($, 'talk', async () => refreshTalk($, await runningTurn($), next.at))
  } finally {
    run.isLightRunning = false
  }
}

// The text of the mission whose detail is open, when the light reading has
// none: read when the detail opens, and again once its stamp moved.
const loadOpened = async ($: EngineInterface, root: string, isForced: boolean) => {
  const { detail } = await read($, viewAtom)
  if (detail?.kind !== 'mission') {
    return
  }
  const { id } = detail
  const name = `${id}.md`
  const light = await read($, lightAtom)
  const history = await read($, historyAtom)
  if (history === null || light?.missions?.notes[name] !== undefined) {
    return
  }
  const held = history.opened?.id === id ? history.opened : null
  const stamp = history.notes[name]?.stamp
  const isCurrent = held !== null && !held.isLoading && held.files[name]?.stamp === stamp
  if ((held === null && stamp === undefined) || (!isForced && isCurrent)) {
    return
  }
  // The text already on screen stays while it is read again.
  if (held === null) {
    await update($, historyAtom, (current: History | null) =>
      current === null ? null : { ...current, opened: { id, isLoading: true, isMissing: false, files: {} } },
    )
  }
  const opened = await readOpened($, root, id)
  // A late answer for a mission no longer asked for is dropped.
  await update($, historyAtom, (current: History | null) =>
    current === null || current.opened?.id !== id ? current : { ...current, opened },
  )
}

// The answered questions, for the detail of a mission.
const loadAnswers = async ($: EngineInterface, root: string) => {
  const history = await read($, historyAtom)
  if (history === null || history.root !== root) {
    return
  }
  const answers = await readAnswers($, root, history.answers)
  await update($, historyAtom, (current: History | null) =>
    current === null ? null : { ...current, answers },
  )
}

// Whether a pass has nothing left to do.
const isHistoryRead = (history: History | null, root: string) =>
  history !== null &&
  history.root === root &&
  history.pending === 0 &&
  (history.merges !== null || history.mergesFailed)

// One pass of the history, while the Missions tab is shown, or a mission is open
// whose history is not read to the end. `isOpening` is the pass of a detail that
// was just opened elsewhere.
const refreshHistory = async ($: EngineInterface, run: Run, root: string, isOpening = false) => {
  if (run.isHistoryRunning) {
    return
  }
  run.isHistoryRunning = true
  try {
    const view = await read($, viewAtom)
    const isAsked = view.detail?.kind === 'mission' && (isOpening || !isHistoryRead(await read($, historyAtom), root))
    if (view.tab !== 'missions' && !isAsked) {
      return
    }
    const heavy = await read($, heavyAtom)
    const status = heavy?.status?.value
    const light = await read($, lightAtom)
    const next = await readHistory(
      $,
      root,
      status?.base.name ?? null,
      status === undefined && (heavy?.failure ?? null) !== null,
      light?.missions,
      await read($, historyAtom),
    )
    // A detail opened while the pass ran keeps what it read.
    await update($, historyAtom, (current: History | null) => ({
      ...next,
      opened: current?.opened ?? null,
      answers: current?.root === root ? current.answers : undefined,
    }))
    await loadOpened($, root, false)
    const after = await read($, viewAtom)
    if (after.detail?.kind === 'mission' && (await read($, historyAtom))?.answers === undefined) {
      await loadAnswers($, root)
    }
  } finally {
    run.isHistoryRunning = false
  }
}

const briefsOf = async ($: EngineInterface, runs: CostRun[]) => {
  const held = await Promise.all(runs.map(async run => [run.agentId, await briefBranch($, run.agentId)]))

  return Object.fromEntries(held.filter((one): one is [string, string] => one[1] !== null))
}

// What the agents of the last days cost, read on demand. No hook waits for it:
// the script may take longer than a dispatch has.
const refreshCosts = async ($: EngineInterface, run: Run, root: string) => {
  // Taken before the first await, as in refreshHeavy.
  if (run.costsRunning.has(root)) {
    return
  }
  run.costsRunning.add(root)
  try {
    await update($, costsAtom, (current: Costs | null) => ({
      root,
      isLoading: true,
      error: null,
      reading: current?.root === root ? current.reading : null,
    }))
    const result = await readCosts($, root)
    const reading =
      'reading' in result
        ? { ...result.reading, briefs: await briefsOf($, result.reading.runs) }
        : null
    // A folder that changed meanwhile must not get the figures of the old one.
    const isSame = samePath(await $.session.root(), root)
    await update($, costsAtom, (current: Costs | null) => {
      if (current === null || current.root !== root) {
        return current
      }

      return isSame
        ? {
            root,
            isLoading: false,
            error: 'error' in result ? result.error : null,
            reading: reading ?? current.reading,
          }
        : null
    })
  } finally {
    run.costsRunning.delete(root)
  }
}

// The detail of a finished mission reads the costs when none were read yet.
const readCostsOfFinished = async (
  $: EngineInterface,
  run: Run,
  root: string,
  board: BoardData,
  id: string,
) => {
  if (!isFinishedMission(board, id)) {
    return
  }
  const costs = await read($, costsAtom)
  if (costs === null || !samePath(costs.root, root) || costs.reading === null) {
    await refreshCosts($, run, root)
  }
}

// The quota on its own, at the heavy rhythm but under its own lock: it shows
// as soon as `orch-quota` answers.
const refreshQuota = async (
  $: EngineInterface,
  run: Run,
  options: PluginOptions,
  root: string,
  force: boolean,
) => {
  // Taken before the first await, as in refreshHeavy.
  if (run.isQuotaRunning) {
    return
  }
  run.isQuotaRunning = true
  try {
    const startedAt = await $.clock.now()
    if (
      !force &&
      run.lastQuotaAt !== undefined &&
      startedAt - run.lastQuotaAt < HEAVY_EVERY_MS
    ) {
      return
    }
    run.lastQuotaAt = startedAt
    const sensed = await readQuotaAlone($, root, options)
    const at = await $.clock.now()
    await update($, quotaAtom, (current: QuotaRead | null) =>
      'value' in sensed
        ? offerQuota(current, root, { value: sensed.value, startedAt, at, isDirect: true })
        : failQuota(current, root, sensed.failure, startedAt),
    )
  } finally {
    run.isQuotaRunning = false
  }
}

// quoca's past weeks, read for the Quota tab only: when it is shown with an old
// answer, and on Refresh.
const refreshPastWeeks = async ($: EngineInterface, run: Run, root: string, force: boolean) => {
  // Taken before the first await, as in refreshHeavy.
  if (run.isPastRunning) {
    return
  }
  run.isPastRunning = true
  try {
    const held = await read($, pastWeeksAtom)
    if (
      !force &&
      held !== null &&
      samePath(held.root, root) &&
      (await $.clock.now()) - held.readAt <= PAST_WEEKS_EVERY_MS
    ) {
      return
    }
    const answer = pastAnswerOf(await readPastWeeks($, root))
    const at = await $.clock.now()
    await update($, pastWeeksAtom, (current: PastWeeks | null) => heldAfter(current, root, answer, at))
  } finally {
    run.isPastRunning = false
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
    // Before the missions are read, which may take long; a failed run has no
    // new quota to offer.
    const quota = sensed.failure === null ? status?.quota : undefined
    const at = sensed.status?.at
    if (quota !== undefined && !('error' in quota) && at !== undefined) {
      await update($, quotaAtom, (current: QuotaRead | null) =>
        offerQuota(current, root, { value: quota, startedAt: now, at, isDirect: false }),
      )
    }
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
  timer: Timer | undefined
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
        .sort((one, other) => (merged[other]?.updatedAt ?? 0) - (merged[one]?.updatedAt ?? 0))
        .slice(0, ACTIVITY_KEPT)

      return Object.fromEntries(
        recent.flatMap(id => {
          const activity = merged[id]

          return activity === undefined ? [] : [[id, activity] as const]
        }),
      )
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
      await update($, viewAtom, (current: View) => ({ ...current, detail: { kind: 'agent' as const, id } }))
      scrollTo($, { key: DETAIL_KEY })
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
export async function fillInbox($: EngineInterface, run: Run) {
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
    // `unanswered` says the text may have landed: sending again could double it.
    const reason =
      result.refusal === 'unanswered'
        ? "L'application n'a pas répondu : vérifiez votre zone de saisie avant de refaire une action."
        : `La zone de saisie n'a pas pris le texte (${result.refusal ?? 'inconnu'}).`
    await update($, hubAtom, refuse(reason))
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
  if (run.timer === undefined) {
    run.timer = $.clock.every(LIGHT_MS, () => {
      void guarded($, 'refresh', async () => {
        const current = await gate($, run)
        if (current.mode === 'project') {
          await expireQueued($, run)
          void publishSign($, run)
        }
        if (current.mode !== null && (await isPaneOpen($))) {
          await (current.mode === 'project'
            ? refreshLight($, run, current.root)
            : refreshHub($, run, current.root, false))
          if (current.mode === 'project') {
            await refreshHistory($, run, current.root)
          }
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
    timer: undefined,
    isHeavyRunning: false,
    isLightRunning: false,
    isHistoryRunning: false,
    costsRunning: new Set(),
    lastHeavyAt: undefined,
    isQuotaRunning: false,
    lastQuotaAt: undefined,
    isPastRunning: false,
    isSending: false,
    boxWrite: Promise.resolve(),
    sign: null,
    signWrite: Promise.resolve(),
    idleSince: 0,
    lines: 0,
    columns: undefined,
    mode: undefined,
    isHubRunning: false,
    lastHubAt: undefined,
    batch: { count: 0, names: [] },
    isFillDue: false,
    isFillTimer: false,
    filled: undefined,
  }
  const watch: Watch = { timer: undefined, isRunning: false, checking: new Set() }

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
    await guarded($, 'outbox', async () => {
      run.idleSince = await $.clock.now()
      // A reload during a turn loses nothing: that turn and the ones queued
      // behind it are still to be heard.
      if ((await runningTurn($)) === null) {
        await moveLines($, restarted)
      }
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
      if (watch.timer === undefined) {
        watch.timer = $.clock.every(LIGHT_MS, () => {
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
      if (current.mode === 'project') {
        await refreshHistory($, run, current.root)
      }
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
        if ((await read($, viewAtom)).tab === 'usage') {
          void guarded($, 'past weeks', () => refreshPastWeeks($, run, current.root, false))
        }
        await Promise.all([
          refreshQuota($, run, options, current.root, false),
          refreshHeavy($, run, options, current.root, false),
        ])
        // After the status, which names the base whose merges are read.
        await refreshHistory($, run, current.root)
      }
    })

    return opened
  })

  // E33g. Rule R1: the launch passes unchanged and never waits for the store.
  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    const agentId = (result as { agentId?: string }).agentId
    // A refused spawn has no agent: testing `deny` is what types the model.
    if (e.resume === undefined && agentId !== undefined && result.deny === undefined) {
      void guarded($, 'brief', () => captureBrief($, e, agentId, result.model))
    }

    return result
  }).catch(($, e, next) => next(e))

  // Heard at a real session start and not at a reload: a turn left by the
  // conversation before cannot end. A compaction happens inside a turn.
  on('classic.SessionStart', async ($, e, next) => {
    if (e.source !== 'compact') {
      await guarded($, 'outbox', async () => {
        await update($, mainTurnAtom, () => null)
      })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // The turn that carries what the Board sent, told by its text. A subagent's
  // is not one of the conversation.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await guarded($, 'outbox', async () => {
        await update($, mainTurnAtom, () => e.turnId)
        await update($, outboxAtom, (outbox: Outbox) => turnHeard(outbox, e.turnId, e.text))
      })
      if (run.mode === 'project') {
        void publishSign($, run)
      }
      // Not awaited, and no `runningTurn`: the session may still say idle, and
      // the turn starting would be forgotten.
      void guarded($, 'talk', async () => {
        if (await isPaneOpen($)) {
          await refreshTalk($, e.turnId)
        }
      })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    // A subagent's end carries agentId: it is not a turn of the orchestrator.
    if (e.agentId === undefined) {
      // Not awaited, like what follows: the turn's end waits for nothing here.
      void guarded($, 'outbox', async () => {
        const now = await $.clock.now()
        // Idle from here only, unless another turn has started meanwhile.
        run.idleSince = now
        await forgetTurn($, e.turnId)
        if (run.mode === 'project') {
          void publishSign($, run)
        }
        await moveLines($, items => turnEnded(items, e.turnId, now))
      })
      void guarded($, 'quota', () => recordQuota($))
      void guarded($, 'turn', async () => {
        const current = await gate($, run)
        if (current.mode === 'project') {
          await Promise.all([
            refreshQuota($, run, options, current.root, false),
            refreshHeavy($, run, options, current.root, false),
          ])
        } else if (current.mode === 'hub' && (await isPaneOpen($))) {
          await refreshHub($, run, current.root, false)
        }
      })
    }

    return done
  })

  // Awaited: nothing runs after the end of the session.
  on('session.end', async ($, e, next) => {
    await publishSign($, run, true)

    return next(e)
  }).catch(($, e, next) => next(e))

  // Every message of the user passes through here, unchanged and unwaited-for
  // beyond one atom read.
  on('prompt.submit', async ($, e, next) => {
    let id: string | undefined
    if (e.isMeta !== true && e.command === undefined) {
      // A plugin's message empties no box, and the turn running when it was
      // submitted is not the one that carries it.
      if (e.origin?.kind !== 'plugin') {
        // Before the message goes on: its turn may start while it does.
        id = await markSubmitted($, run, {
          text: e.text,
          turnId: e.turnId,
          wait: e.wait,
          emptiesBox: e.origin === undefined || e.origin.kind === 'composer',
        })
      }
      // The line sent: the next writes start a new count.
      if (run.filled !== undefined && typeof e.text === 'string' && e.text.trim() === run.filled.trim()) {
        run.batch = { count: 0, names: [] }
        run.filled = undefined
      }
    }
    const result = await next(e)
    if (id !== undefined && result.drop !== undefined) {
      const dropped = id
      await guarded($, 'outbox', () => moveLines($, items => remove(items, dropped)))
    }

    return result
  }).catch(($, e, next) => next(e))

  const lastDraw = keepLast<ReturnType<typeof renderCockpit>>()

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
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
    const theme = await readTheme(() => $.config.list())
    const columns = e.props.bodyColumns
    const versions = await versionsOf($)
    const { tab } = await read($, viewAtom)
    const engineRows = tab === 'settings' ? await engineRowsOf($) : undefined
    const key = JSON.stringify([versions, engineRows, theme, columns, e.surface])
    const kept = lastDraw.find(key)
    if (kept !== undefined) {
      return kept
    }
    const talk = await read($, talkAtom)
    const mainTurn = await read($, mainTurnAtom)
    const [light, heavy, view, checks, answer, outbox, activity, settings] = [
      await read($, lightAtom),
      await read($, heavyAtom),
      await read($, viewAtom),
      await read($, checksAtom),
      await read($, answerAtom),
      await read($, outboxAtom),
      await read($, activityAtom),
      await read($, settingsAtom),
    ]
    const quota = await read($, quotaAtom)
    const history = await read($, historyAtom)
    const costs = await read($, costsAtom)
    const past = await read($, pastWeeksAtom)
    // Another folder's figures are never drawn, nor a reading no longer running:
    // one cut before its first answer leaves nothing, so costs are not loaded.
    const isHere = costs !== null && light !== null && samePath(costs.root, light.root)
    const isReading = costs?.isLoading === true && run.costsRunning.has(costs.root)
    const drawnCosts =
      isHere && (isReading || costs.reading !== null || costs.error !== null)
        ? { ...costs, isLoading: isReading }
        : null
    const board: BoardData = {
      light,
      heavy,
      quota,
      history,
      view,
      checks,
      answer,
      outbox,
      activity: activity as Record<string, Activity>,
      settings,
      engineRows,
      talk: talk !== null && talk.turnId === mainTurn ? talk : null,
      costs: drawnCosts,
      pastWeeks: past !== null && light !== null && samePath(past.root, light.root) ? past : null,
    }
    const actions: BoardActions = {
      refresh: () =>
        guarded($, 'refresh', async () => {
          const root = await ensure($, run)
          if (root !== undefined) {
            void guarded($, 'outbox', () => expireQueued($, run))
            if (view.tab === 'usage') {
              void guarded($, 'past weeks', () => refreshPastWeeks($, run, root, true))
            }
            await Promise.all([
              refreshLight($, run, root),
              refreshQuota($, run, options, root, true),
              refreshHeavy($, run, options, root, true),
              ...(view.tab === 'settings' ? [readSettings($, root)] : []),
            ])
            await refreshHistory($, run, root)
            const held = await read($, costsAtom)
            // Read again only what was read once.
            if (held !== null && held.reading !== null && samePath(held.root, root)) {
              void guarded($, 'costs', () => refreshCosts($, run, root))
            }
          }
        }),
      loadCosts: () => {
        void guarded($, 'costs', async () => {
          const root = await ensure($, run)
          if (root !== undefined) {
            await refreshCosts($, run, root)
          }
        })
      },
      setTab: tab =>
        guarded($, 'tab', async () => {
          // On a narrow panel a detail takes the tab's place: left open, it would hide the tab.
          await update($, viewAtom, (current: View) => ({ ...current, tab, detail: null }))
          if (tab !== view.tab) {
            scrollTo($, 'start')
          } else if (view.detail !== null) {
            scrollTo($, { key: openerKey(view.detail) })
          }
          if (tab === 'usage') {
            void guarded($, 'past weeks', async () => {
              await refreshPastWeeks($, run, await $.session.root(), false)
            })
          }
          if (tab === 'settings') {
            await readSettings($, await $.session.root())
          }
          if (tab === 'missions') {
            await refreshHistory($, run, await $.session.root())
          }
        }),
      settingsDraft: (key, raw) => guarded($, 'settings', () => settingsDraft($, key, raw)),
      settingsApply: () => guarded($, 'settings', () => settingsApply($)),
      closeDetail: () =>
        guarded($, 'detail', async () => {
          await update($, viewAtom, (current: View) => ({ ...current, detail: null }))
          if (view.detail !== null) {
            scrollTo($, { key: openerKey(view.detail) })
          }
        }),
      openDetail: (kind, id, from) =>
        guarded($, 'detail', async () => {
          await update($, viewAtom, (current: View) => ({ ...current, detail: { kind, id, from } }))
          scrollTo($, { key: DETAIL_KEY })
          if (kind === 'mission') {
            const root = await $.session.root()
            void guarded($, 'costs', () => readCostsOfFinished($, run, root, board, id))
            if (view.tab === 'missions') {
              await Promise.all([loadOpened($, root, true), loadAnswers($, root)])
            } else {
              await refreshHistory($, run, root, true)
              await loadAnswers($, root)
              // Only now may the history tell that the mission is finished.
              const later = { ...board, history: await read($, historyAtom) }
              void guarded($, 'costs', () => readCostsOfFinished($, run, root, later, id))
            }
          }
        }),
      toggle: key =>
        update($, viewAtom, (current: View) => ({
          ...current,
          toggled: current.toggled.includes(key)
            ? current.toggled.filter(item => item !== key)
            : [...current.toggled, key],
        })),
      setFilter: text => update($, viewAtom, (current: View) => ({ ...current, filter: text })),
      openQuestion: id =>
        guarded($, 'question', async () => {
          await update($, viewAtom, (current: View) => ({ ...current, detail: { kind: 'question' as const, id } }))
          scrollTo($, { key: DETAIL_KEY })
          await scanNotes($, run)
        }),
      showContext: id =>
        guarded($, 'question', async () => {
          await actions.toggle(contextKey(id))
          if (light?.questions?.isScanned !== true) {
            await scanNotes($, run)
          }
        }),
      focusQuestion: id => guarded($, 'question', () => openInList($, id)),
      chooseAnswer: (id, letter) => guarded($, 'answer', () => markAnswer($, id, letter)),
      chooseRecommended: () => guarded($, 'answer', () => pickRecommended($)),
      addFreeAnswer: (id, text) => guarded($, 'answer', () => addFree($, id, text)),
      removeAnswer: id => guarded($, 'answer', () => removePick($, id)),
      sendGesture: name =>
        guarded($, 'gesture', () => sendMessage($, run, { text: GESTURE_TEXT[name], gesture: name })),
      instruct: (id, text) =>
        guarded($, 'gesture', async () => {
          if (text.trim() !== '') {
            await sendMessage($, run, { text: instructText(id, text), gesture: 'instruct', mission: id })
          }
        }),
      sendAnswers: () => guarded($, 'answer', () => sendPicks($, run)),
      putInBox: id => guarded($, 'answer', () => putInBox($, run, id)),
      dismissSend: id => guarded($, 'answer', () => moveLines($, items => remove(items, id))),
      ...agentActions($, watch),
    }
    // Logged when the width changes, not at every redraw.
    if (run.columns !== columns) {
      run.columns = columns
      $.ui.log(`board: bodyColumns ${columns}`, { to: 'debug' })
    }

    return lastDraw.keep(
      key,
      renderCockpit({
        ui,
        board,
        columns,
        actions,
        look: lookFor(e.surface, theme),
      }),
    )
  })
}
