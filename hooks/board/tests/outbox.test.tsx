import { expect, test } from 'claude-code/testing'

import type { OutboxItem, OutboxStage } from '../../../types/board'
import {
  LINES_MAX,
  QUEUE_PATIENCE_MS,
  append,
  boxed,
  carried,
  delivered,
  expired,
  isLocked,
  rejected,
  restarted,
  sendsDirectly,
  stateOf,
  turnEnded,
  turnHeard,
  turnStarted,
  withBoxed,
} from '../outbox'
import { must } from './fakes'

const line = (id: string, stage: OutboxStage, tokens: string[], extra: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  kind: 'answers',
  text: tokens.join(', '),
  answers: tokens.map(token => ({ question: must(token.split(' ')[0]), token, option: token.split(' ')[1] })),
  at: 1000,
  stage,
  ...extra,
})

const stages = (items: OutboxItem[]) => items.map(one => `${one.id}:${one.stage}`)
const at = (items: OutboxItem[], index = 0) => must(items[index])

test('T5 only a release that has asUser and consent sends directly', () => {
  for (const version of ['2.1.354', '2.2.0', '3.0.0', '2.1.354-dev', '2.10.1']) {
    expect(sendsDirectly(version)).toBe(true)
  }
  for (const version of ['2.1.306', '2.1.353', '2.0.999', '1.9.999', '', '2.1', 'dev', undefined, null, 354]) {
    expect(sendsDirectly(version)).toBe(false)
  }
})

test('T9 a token stands alone: Q9 is not Q97, a longer word is not the option', () => {
  const answers = line('x', 'queued', ['Q9 a', 'Q97 a']).answers
  expect(carried(answers, 'Q97 a').map(one => one.token)).toEqual(['Q97 a'])
  expect(carried(answers, 'AQ9 a, Q97 avant')).toEqual([])
  expect(carried(answers, 'Q9 a, Q97 a')).toHaveLength(2)
})

test('a turn that carries only part of a message is not its turn', () => {
  const items = [line('x', 'queued', ['Q97 b', 'Q98 a'])]
  expect(stages(turnStarted(items, 't2', 'Q97 b'))).toEqual(['x:queued'])
  expect(stages(turnStarted(items, 't2', 'Q98 a, Q97 b'))).toEqual(['x:sent'])
})

test('a line goes forward only, and only its own turn reads it', () => {
  const started = turnStarted([line('x', 'queued', ['Q97 b'])], 't2', 'Q97 b')
  expect(at(turnEnded(started, 't1', 5000)).stage).toBe('sent')
  const read = turnEnded(started, 't2', 5000)
  expect([at(read).stage, at(read).readAt]).toEqual(['read', 5000])
  expect(at(turnStarted(read, 't3', 'Q97 b')).turnId).toBe('t2')
  expect(at(delivered(read, 'x')).stage).toBe('read')
  expect(at(rejected(read, 'x')).stage).toBe('read')
  expect(at(turnEnded(read, 't2', 9000)).readAt).toBe(5000)
})

test('T10 an unconfirmed line moves on when its turn starts, a rejection changes a queued one only', () => {
  const lost = rejected([line('x', 'queued', ['Q97 b'])], 'x')
  expect(at(lost).stage).toBe('unconfirmed')
  expect(at(turnStarted(lost, 't7', 'Q97 b'))).toMatchObject({ stage: 'sent', turnId: 't7' })
  const started = turnStarted([line('y', 'queued', ['Q98 a'])], 't3', 'Q98 a')
  expect(at(rejected(started, 'y'))).toMatchObject({ stage: 'sent', turnId: 't3' })
})

test('a queued line waits from the later of its launch and the last turn', () => {
  const items = [line('x', 'queued', ['Q97 b'], { at: 1000 })]
  const after = (now: number, idleSince: number) => at(expired(items, now, idleSince)).stage
  expect(after(1000 + QUEUE_PATIENCE_MS - 1, 0)).toBe('queued')
  expect(after(1000 + QUEUE_PATIENCE_MS, 0)).toBe('unconfirmed')
  expect(after(9000 + QUEUE_PATIENCE_MS - 1, 9000)).toBe('queued')
  expect(at(expired([line('b', 'boxed', ['Q97 b'])], 10 * QUEUE_PATIENCE_MS, 0)).stage).toBe('boxed')
})

test('a session starting again keeps nothing waiting on a turn of before', () => {
  const items = restarted([
    line('q', 'queued', ['Q1 a']),
    line('s', 'sent', ['Q2 b'], { turnId: 't1' }),
    line('r', 'read', ['Q3 c'], { turnId: 't0', readAt: 3000 }),
    line('b', 'boxed', ['Q4 d']),
  ])
  expect(stages(items)).toEqual(['q:unconfirmed', 's:sent', 'r:read', 'b:boxed'])
  expect(at(items, 1).turnId).toBeUndefined()
  expect(at(items, 2).turnId).toBe('t0')
})

test('T16 a live line with the same answers is not doubled, and read lines are evicted first', () => {
  const live = [line('x', 'queued', ['Q97 b', 'Q98 a'])]
  expect(append(live, line('y', 'sent', ['Q98 a', 'Q97 b']))).toHaveLength(1)
  expect(append(live, line('y', 'sent', ['Q97 c', 'Q98 a']))).toHaveLength(2)
  expect(append([line('x', 'read', ['Q97 b'])], line('y', 'queued', ['Q97 b']))).toHaveLength(2)

  let items = [line('box', 'boxed', ['Q0 a']), line('old', 'unconfirmed', ['Q1 a']), line('done', 'read', ['Q2 a'])]
  for (let index = 3; index <= LINES_MAX; index += 1) {
    items = append(items, line(`n${index}`, 'queued', [`Q${index} a`]))
  }
  expect(items).toHaveLength(LINES_MAX)
  expect(items.map(one => one.id)).not.toContain('done')
  expect(items.map(one => one.id)).toContain('old')
  items = append(items, line('last', 'queued', ['Q99 a']))
  expect(items.map(one => one.id)).not.toContain('old')
  expect(items.map(one => one.id)).toContain('box')
})

test('the box holds one line, emptied with its last answer', () => {
  const one = withBoxed([line('s', 'sent', ['Q1 a'])], { id: 'b1', text: 'Q2 b', answers: line('', 'boxed', ['Q2 b']).answers, at: 1 })
  const two = withBoxed(one, { id: 'b2', text: 'Q3 c', answers: line('', 'boxed', ['Q3 c']).answers, at: 2 })
  expect(stages(two)).toEqual(['s:sent', 'b2:boxed'])
  expect(boxed(two).map(answer => answer.token)).toEqual(['Q3 c'])
  expect(stages(withBoxed(two, { id: 'b3', text: '', answers: [], at: 3 }))).toEqual(['s:sent'])
})

test('T11 a read question comes back only with a reading begun after the turn ended', () => {
  const items = [line('x', 'read', ['Q97 b'], { readAt: 5000 })]
  expect(stateOf(items, 'Q97', 4999)).toBe('read')
  expect(stateOf(items, 'Q97', 5000)).toBe('read')
  expect(stateOf(items, 'Q97', undefined)).toBe('read')
  expect(stateOf(items, 'Q97', 5001)).toBe('reopened')
  expect(isLocked(items, 'Q97', 4999)).toBe(true)
  expect(isLocked(items, 'Q97', 5001)).toBe(false)
  expect(isLocked(items, 'Q98', 4999)).toBe(false)
  // The latest message of the question decides.
  expect(stateOf([...items, line('y', 'queued', ['Q97 c'])], 'Q97', 9000)).toBe('waiting')
  expect(stateOf([line('b', 'boxed', ['Q97 b'])], 'Q97', 9000)).toBeNull()
})

test('D1 a turn takes the box line only when it carries all of it', () => {
  const outbox = { items: [line('x', 'boxed', ['Q97 b', 'Q98 a'])] }
  expect(turnHeard(outbox, 't', 'Q98 a')).toBe(outbox)
  const heard = turnHeard(outbox, 't', 'Q98 a, Q97 b')
  expect(stages(heard.items)).toEqual(['x:sent'])
  expect(heard.older).toEqual(['Q97', 'Q98'])
})

test('D3 a turn known from the submission gives way while still running', () => {
  const sent = line('x', 'sent', ['Q97 b'], { turnId: 't1', viaSubmit: true })
  const [taken] = turnStarted([sent], 't2', 'Q97 b')
  expect([taken?.turnId, taken?.viaSubmit]).toEqual(['t2', undefined])
})
