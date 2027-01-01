import { expect, test } from 'claude-code/testing'

import { followUp, instructText, renderGestures } from '../gestures'
import { lookFor, withLook } from '../kit'

type Node = { type?: string; props?: Record<string, any>; children?: unknown[]; onPress?: () => unknown }

const flat = (node: unknown): Node[] =>
  Array.isArray(node)
    ? node.flatMap(flat)
    : node !== null && typeof node === 'object'
      ? [node as Node, ...flat((node as Node).children)]
      : []

const words = (node: Node): string =>
  (node.children ?? [])
    .flat(9)
    .map(one => (typeof one === 'string' ? one : one !== null && typeof one === 'object' ? words(one as Node) : ''))
    .join('')

const SURFACES = ['terminal', 'desktop'] as const

const draw = (
  surface: (typeof SURFACES)[number],
  { isPaused = false, items = [] as object[], sent = [] as string[] } = {},
) => {
  const ui = withLook({ Box: 'Box', Text: 'Text', Button: 'Button' } as never, lookFor(surface, 'dark'))

  return flat(
    renderGestures({
      ui,
      board: { light: { state: { value: { isPaused }, at: 0 } }, outbox: { items } },
      actions: { sendGesture: (name: string) => sent.push(name) },
    } as never),
  )
}

const keyed = (nodes: Node[], key: string) => nodes.find(one => one.props?.key === key)

const line = (gesture: string, stage: string, mission?: string) => ({
  id: 'g1',
  kind: 'gesture',
  text: 'x',
  answers: [],
  gesture,
  mission,
  at: 0,
  stage,
})

for (const surface of SURFACES) {
  test(`G1 a button per gesture, and Resume in place of the first two when paused (${surface})`, () => {
    const names = (nodes: Node[]) =>
      ['launch', 'pause', 'resume', 'report'].filter(name => keyed(nodes, `gesture:${name}`)?.type === 'Button')

    expect(names(draw(surface))).toEqual(['launch', 'pause', 'report'])
    expect(names(draw(surface, { isPaused: true }))).toEqual(['resume', 'report'])
  })

  test(`G2 a press sends its gesture (${surface})`, () => {
    const sent: string[] = []
    keyed(draw(surface, { sent }), 'gesture:pause')!.onPress!()

    expect(sent).toEqual(['pause'])
  })

  test(`G3 the button gives way to where its message stands, and comes back once read (${surface})`, () => {
    for (const [stage, said] of [
      ['queued', 'Pause: waiting for the current turn'],
      ['sent', 'Pause: sent'],
    ] as const) {
      const nodes = draw(surface, { items: [line('pause', stage)] })
      expect(keyed(nodes, 'gesture:pause')).toBe(undefined)
      expect(nodes.some(one => one.type === 'Text' && words(one) === said)).toBe(true)
    }
    const read = draw(surface, { items: [line('pause', 'read')] })
    expect(keyed(read, 'gesture:pause')!.type).toBe('Button')
    expect(read.some(one => words(one) === 'not confirmed')).toBe(false)
  })

  test(`G4 an unconfirmed message keeps its button, with a word beside it (${surface})`, () => {
    const nodes = draw(surface, { items: [line('report', 'unconfirmed')] })

    expect(keyed(nodes, 'gesture:report')!.type).toBe('Button')
    expect(nodes.some(one => one.type === 'Text' && words(one) === 'not confirmed')).toBe(true)
  })
}

test('G5 an instruction names its mission', () => {
  expect(instructText('E50', '  hold the merge ')).toBe('About E50: hold the merge')
  expect(followUp(undefined)).toBe(null)
  expect(followUp(line('instruct', 'unconfirmed', 'E50') as never)).toBe(null)
})
