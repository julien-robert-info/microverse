// The send lines of the Board: what left it, or waits to leave, and how far it
// got. Pure functions over the list: `$` stays in index.tsx.

import type { AnswerPick, Outbox, OutboxItem, OutboxStage } from '../../types/board'

export const LINES_MAX = 20

// How long a message may wait while no turn of the conversation runs.
export const QUEUE_PATIENCE_MS = 60_000

// The first release whose `prompt.submit` takes `asUser` and `consent`.
const DIRECT_FROM = [2, 1, 354]

// Read from the three leading numbers, so a build of that release counts as it.
// What is not spelled that way is not trusted.
export const sendsDirectly = (version: unknown): boolean => {
  const found = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null
  if (found === null) {
    return false
  }
  const numbers = found.slice(1).map(Number)
  const first = numbers.findIndex((one, index) => one !== DIRECT_FROM[index])

  // `first` indexes both lists of three: neither fallback is reached.
  return first === -1 || (numbers[first] ?? 0) > (DIRECT_FROM[first] ?? 0)
}

// Whether `token` stands alone in `text`: `Q97 a` is not in `Q97 avant`, nor in
// `AQ97 a`.
const carries = (text: string, token: string) => {
  const edge = /[\p{L}\p{N}]/u
  for (let from = text.indexOf(token); from !== -1; from = text.indexOf(token, from + 1)) {
    const before = Array.from(text.slice(0, from)).at(-1) ?? ''
    const after = Array.from(text.slice(from + token.length))[0] ?? ''
    if (!edge.test(before) && !edge.test(after)) {
      return true
    }
  }

  return false
}

export const carried = (answers: AnswerPick[], text: string) =>
  answers.filter(one => carries(text, one.token))

// A line with no answer matches nothing, although `every` would say it does.
const isWhole = (line: OutboxItem, text: string) =>
  line.kind === 'gesture'
    ? text.includes(line.text)
    : line.answers.length > 0 && carried(line.answers, text).length === line.answers.length

const isLive = (line: OutboxItem) => line.stage === 'queued' || line.stage === 'sent'

const isSame = (one: OutboxItem, two: OutboxItem) =>
  one.kind === 'gesture' || two.kind === 'gesture'
    ? one.kind === two.kind && one.text === two.text
    : one.answers.length === two.answers.length &&
      one.answers.every(item => two.answers.some(other => other.token === item.token))

// Adds a line unless a live one already carries the same message. Past the
// limit the lines already read go first; the box's line never goes.
export const append = (items: OutboxItem[], line: OutboxItem): OutboxItem[] => {
  if (items.some(one => isLive(one) && isSame(one, line))) {
    return items
  }
  const out = [...items, line]
  while (out.length > LINES_MAX) {
    const read = out.findIndex(one => one.stage === 'read')
    out.splice(read !== -1 ? read : out.findIndex(one => one.stage !== 'boxed'), 1)
  }

  return out
}

// The latest send of a button, or of an instruction about `mission`.
export const gestureSend = (items: OutboxItem[], gesture: OutboxItem['gesture'], mission?: string) =>
  items.filter(one => one.gesture === gesture && one.mission === mission).at(-1)

export const remove = (items: OutboxItem[], id: string) => items.filter(one => one.id !== id)

export const lineOf = (items: OutboxItem[], id: string) => items.find(one => one.id === id)

// The answers waiting in the input box, at most one line of them.
export const boxed = (items: OutboxItem[]): AnswerPick[] =>
  items.find(one => one.stage === 'boxed')?.answers ?? []

export const withBoxed = (items: OutboxItem[], line: Omit<OutboxItem, 'stage' | 'kind'>) => {
  const others = items.filter(one => one.stage !== 'boxed')

  return line.answers.length === 0
    ? others
    : append(others, { ...line, kind: 'answers', stage: 'boxed' })
}

// Every transition below moves a line forward only, so hearing an event twice,
// or late, changes nothing.
const move = (
  items: OutboxItem[],
  isFor: (line: OutboxItem) => boolean,
  from: OutboxStage[],
  change: (line: OutboxItem) => Partial<OutboxItem>,
) => items.map(line => (from.includes(line.stage) && isFor(line) ? { ...line, ...change(line) } : line))

// A turn of the conversation started with `text`. A line already `sent` without
// a turn takes it too: the call may end before the turn is heard. So does the
// box's line: its message left by another way. A turn known only from the
// person's submission gives way to the one that carries the text.
export const turnStarted = (items: OutboxItem[], turnId: string, text: string) =>
  move(
    move(
      items,
      line => line.turnId === undefined && isWhole(line, text),
      ['boxed', 'queued', 'unconfirmed', 'sent'],
      () => ({ stage: 'sent', turnId, viaSubmit: undefined }),
    ),
    line => line.viaSubmit === true && line.turnId !== turnId && isWhole(line, text),
    ['sent', 'read'],
    () => ({ stage: 'sent', turnId, viaSubmit: undefined, readAt: undefined }),
  )

const questionsOf = (answers: AnswerPick[]) => answers.map(one => one.question)

const union = (one: string[], two: string[]) => [...new Set([...one, ...two])]

// The same, on the stored value: a box line the turn takes leaves its text in
// the box.
export const turnHeard = (outbox: Outbox, turnId: string, text: string): Outbox => {
  const taken = outbox.items.filter(line => line.stage === 'boxed' && isWhole(line, text))
  const items = turnStarted(outbox.items, turnId, text)
  if (taken.length === 0) {
    return items.every((line, index) => line === outbox.items[index]) ? outbox : { ...outbox, items }
  }

  return {
    items,
    older: union(outbox.older ?? [], taken.flatMap(line => questionsOf(line.answers))),
  }
}

// A line that leaves without the box: what the box holds for its questions is
// older, and no longer announced.
export const sentDirectly = (outbox: Outbox, line: OutboxItem): Outbox => {
  const items = append(outbox.items, line)
  if (lineOf(items, line.id) === undefined) {
    return outbox
  }
  const sent = questionsOf(line.answers)
  const stale = questionsOf(boxed(items)).filter(question => sent.includes(question))
  if (stale.length === 0) {
    return { ...outbox, items }
  }

  return {
    items: items.flatMap(one => {
      if (one.stage !== 'boxed') {
        return [one]
      }
      const answers = one.answers.filter(item => !sent.includes(item.question))

      return answers.length === 0 ? [] : [{ ...one, answers }]
    }),
    older: union(outbox.older ?? [], stale),
  }
}

// The box was just written with `line`, which also replaces `source`, the line
// it was put there for. A `source` that moved on during the write has left: it
// stays, and its copy in the box is not to be sent.
export const boxWritten = (
  outbox: Outbox,
  line: Omit<OutboxItem, 'stage' | 'kind'>,
  source?: OutboxItem,
): Outbox => {
  if (source === undefined) {
    return { items: withBoxed(outbox.items, line), older: [] }
  }
  if (lineOf(outbox.items, source.id)?.stage === 'unconfirmed') {
    return { items: withBoxed(remove(outbox.items, source.id), line), older: [] }
  }
  const gone = questionsOf(source.answers)
  const answers = line.answers.filter(one => !gone.includes(one.question))

  return { items: withBoxed(outbox.items, { ...line, answers }), older: gone }
}

export const turnEnded = (items: OutboxItem[], turnId: string, now: number) =>
  move(
    items,
    line => line.turnId === turnId,
    ['sent'],
    () => ({ stage: 'read', readAt: now }),
  )

// The call that sent the line ended: without a drop, or rejected.
export const delivered = (items: OutboxItem[], id: string) =>
  move(items, line => line.id === id, ['queued', 'unconfirmed'], () => ({ stage: 'sent' }))

export const rejected = (items: OutboxItem[], id: string) =>
  move(items, line => line.id === id, ['queued'], () => ({ stage: 'unconfirmed' }))

// For when no turn runs: a queued line that waited long enough, counted from
// the later of its launch and the end of the last turn.
export const expired = (items: OutboxItem[], now: number, idleSince: number) =>
  move(
    items,
    line => now - Math.max(line.at, idleSince) >= QUEUE_PATIENCE_MS,
    ['queued'],
    () => ({ stage: 'unconfirmed' }),
  )

// A session starting again: nothing queued is known to be, and no turn of the
// earlier one can end. A `sent` line loses its turn, which offers to drop it.
export const restarted = (items: OutboxItem[]) =>
  move(
    move(items, () => true, ['queued'], () => ({ stage: 'unconfirmed' })),
    () => true,
    ['sent'],
    () => ({ turnId: undefined }),
  )

export type QuestionState = 'waiting' | 'sent' | 'read' | 'reopened' | 'unconfirmed'

// The latest send line of a question, the box's aside.
export const sendOf = (items: OutboxItem[], question: string) =>
  items.findLast(line => line.stage !== 'boxed' && line.answers.some(one => one.question === question))

// `readingAt` is when the reading that lists the question as pending began: only
// one begun after the turn ended says the answer was not enough.
export const stateOf = (
  items: OutboxItem[],
  question: string,
  readingAt: number | undefined,
): QuestionState | null => {
  const line = sendOf(items, question)
  if (line === undefined) {
    return null
  }
  if (line.stage === 'queued') {
    return 'waiting'
  }
  if (line.stage === 'read') {
    return readingAt !== undefined && line.readAt !== undefined && readingAt > line.readAt
      ? 'reopened'
      : 'read'
  }

  return line.stage === 'unconfirmed' ? 'unconfirmed' : 'sent'
}

// Its options are hidden: answering again could send it twice.
export const isLocked = (items: OutboxItem[], question: string, readingAt: number | undefined) => {
  const state = stateOf(items, question, readingAt)

  return state !== null && state !== 'reopened'
}
