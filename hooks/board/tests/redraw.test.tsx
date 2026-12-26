import { expect, test } from 'claude-code/testing'

import { keepLast } from '../redraw'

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
