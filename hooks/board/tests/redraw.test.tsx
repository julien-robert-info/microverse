import { expect, test } from 'claude-code/testing'

import { ECHO_MS, echoGuard, keepLast } from '../redraw'

test('a kept tree answers for its own key only, and the last one replaces it', () => {
  const last = keepLast<object>()
  const [one, two] = [{}, {}]

  expect(last.find('a')).toBe(undefined)
  expect(last.keep('a', one)).toBe(one)
  expect(last.find('a')).toBe(one)
  expect(last.find('b')).toBe(undefined)
  last.keep('b', two)
  expect(last.find('a')).toBe(undefined)
  expect(last.find('b')).toBe(two)
})

test('one row up right after a draw is an echo, once per draw', () => {
  const guard = echoGuard()

  expect(guard.isEcho(-1, 1000)).toBe(false)
  guard.drawn(1000)
  expect(guard.isEcho(-1, 1000 + ECHO_MS)).toBe(true)
  expect(guard.isEcho(-1, 1000 + ECHO_MS)).toBe(false)
  guard.drawn(2000)
  expect(guard.isEcho(-1, 2001 + ECHO_MS)).toBe(false)
})

test('a move of the person after a draw is kept, and settles that draw', () => {
  const guard = echoGuard()

  for (const by of [1, -2, 7, -30]) {
    guard.drawn(1000)
    expect(guard.isEcho(by, 1100)).toBe(false)
    expect(guard.isEcho(-1, 1150)).toBe(false)
  }
})
