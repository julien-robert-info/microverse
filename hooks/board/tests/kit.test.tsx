import { expect, test } from 'claude-code/testing'

import { must } from './fakes'
import { Action, Bar, Gauge, Picture, StackedBar, StateCard, barRuns, fitted, inkOf, markerOf, splitCells, withLook, lookFor, hasSvg } from '../kit'
import { GAUGE_HUE, LIGHT_SURFACES, PALETTE, STATE, TONE, tint } from '../tokens'

// Components as plain strings: an element is then `{ type, props }` to walk.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fake = (surface = 'terminal'): any =>
  withLook({ Box: 'Box', Text: 'Text', Button: 'Button' } as never, lookFor(surface, null))

// The test runtime keeps children beside `props`, not inside.
type Node = { type?: unknown; props?: Record<string, unknown>; children?: unknown }

const cellsOf = (bar: Node) => {
  const list = [bar.children].flat(2) as Node[]

  return list
    .filter(one => one !== null && one !== undefined)
    .map(one => ({
      width: one.props?.width as number,
      color: one.props?.backgroundColor as string | undefined,
    }))
}

const sum = (values: number[]) => values.reduce((one, other) => one + other, 0)

test('T1 tint lays a hue over a surface as an opaque hex', async () => {
  expect(tint('#7cc99a', 0.15, '#1e1e1b')).toBe('#2c382e')
  expect(tint('#ffffff', 0, '#102030')).toBe('#102030')
  expect(tint('#ffffff', 1, '#102030')).toBe('#ffffff')
})

test('T2 a bar fills round(p/100*cells), at least one cell above 0, red above 100 %', async () => {
  const filled = (percent: number) => {
    const runs = barRuns(percent, 10, PALETTE.green)

    return {
      cells: sum(runs.filter(run => run.hue !== null).map(run => run.width)),
      hues: new Set(runs.map(run => run.hue)),
    }
  }

  expect(filled(0).cells).toBe(0)
  expect(filled(4).cells).toBe(1)
  expect(filled(50).cells).toBe(5)
  expect(filled(15).cells).toBe(2)
  expect(filled(96).cells).toBe(10)
  expect(filled(100).cells).toBe(10)
  const over = filled(130)
  expect(over.cells).toBe(10)
  expect(over.hues.has(TONE.error)).toBe(true)
  expect(over.hues.has(PALETTE.green)).toBe(false)

  // The same through the element: 4 widths of a 10-cell row.
  const bar = cellsOf(Bar(fake(), { percent: 50, cells: 10, hue: PALETTE.teal }))
  expect(sum(bar.map(one => one.width))).toBe(10)
  expect(sum(bar.filter(one => one.color === PALETTE.teal).map(one => one.width))).toBe(5)

  expect([-5, 0, 100, 140].map(at => markerOf(at, 10))).toEqual([0, 0, 9, 9])
  const marked = barRuns(10, 10, PALETTE.green, [{ at: 60, hue: PALETTE.text }])
  expect(marked.find(run => run.hue === PALETTE.text)?.width).toBe(1)
  expect(sum(marked.map(run => run.width))).toBe(10)
})

test('T3 a stacked bar shares its cells by largest remainder and sums exactly', async () => {
  expect(splitCells([88, 12], 10)).toEqual([9, 1])
  expect(splitCells([1, 1, 98], 10)).toEqual([1, 1, 8])
  expect(splitCells([0, 100], 10)).toEqual([0, 10])

  for (const values of [[88, 12], [1, 1, 98], [0, 100], [33, 33, 34], [7, 7, 7, 79]]) {
    expect(sum(splitCells(values, 10))).toBe(10)
  }

  const stacked = cellsOf(
    StackedBar(fake(), {
      parts: [
        { label: 'a', value: 0, hue: PALETTE.violet },
        { label: 'b', value: 100, hue: PALETTE.teal },
      ],
      cells: 10,
    }),
  )
  expect(stacked).toEqual([{ width: 10, color: PALETTE.teal }])
})

// ---- State cards and gauges ------------------------------------------------

const drawn = (surface: string, theme: 'dark' | 'light' | null = 'dark', svg = true) =>
  withLook(
    { Box: 'Box', Text: 'Text', ...(svg ? { Svg: 'Svg' } : {}) } as never,
    lookFor(surface, theme),
  )

const nodes = (node: Node): Node[] => [
  node,
  ...[node.children, node.props?.children]
    .flat(Infinity)
    .filter((one): one is Node => typeof one === 'object' && one !== null)
    .flatMap(nodes),
]

const rects = (percent: number, markers: { at: number; hue: string }[] = []) => {
  const box = Gauge(drawn('desktop'), { percent, cells: 20, state: 'well', markers }) as Node
  const image = nodes(box).find(one => one.type === 'Svg') as Node
  const source = String(image.props?.source)

  return {
    alt: String(image.props?.alt),
    source,
    all: [...source.matchAll(/<rect ([^>]*)\/>/g)].map(found =>
      Object.fromEntries([...must(found[1]).matchAll(/([a-z-]+)="([^"]*)"/g)].map(one => [one[1], one[2]])),
    ),
  }
}

test('T3 the gauge image clamps, keeps a visible start and never lacks an alt', async () => {
  const cases: [number, number, string][] = [
    [-5, 0, '0 %'],
    [0, 0, '0 %'],
    [0.4, 12, '0 %'],
    [50, 80, '50 %'],
    [100, 160, '100 %'],
    [130, 160, '100 %'],
    [NaN, 0, '0 %'],
  ]

  for (const [percent, width, alt] of cases) {
    const image = rects(percent)
    const [track, fill] = image.all

    expect(image.alt).toBe(alt)
    expect(track.width).toBe('160')
    expect(Number(fill?.width ?? 0)).toBe(width)
    expect(image.all).toHaveLength(width === 0 ? 1 : 2)
    expect(image.source).not.toMatch(/NaN|Infinity/)
  }
})

test('T3 a marker stays inside the image and crosses the whole track', async () => {
  const image = rects(60, [0, 40, 100].map(at => ({ at, hue: TONE.error })))
  const [track, fill, ...marks] = image.all

  expect(marks.map(one => one.x)).toEqual(['0', '63', '158'])
  for (const mark of marks) {
    expect(Number(mark.height)).toBe(Number(track.height))
    expect(mark.fill).not.toBe(fill.fill)
    expect(Number(mark.x) + Number(mark.width)).toBeLessThanOrEqual(160)
  }
})

test('T3 without an image the gauge is the cells of Bar', async () => {
  const tree = Gauge(drawn('terminal', 'dark', false), {
    percent: 50,
    cells: 10,
    state: 'progress',
  }) as Node

  expect(nodes(tree).some(one => one.type === 'Svg')).toBe(false)
  expect(sum(cellsOf(tree).map(one => one.width))).toBe(10)
  expect(sum(cellsOf(tree).filter(one => one.color === STATE.progress).map(one => one.width))).toBe(5)
})

test('T4 a state card is tinted only on a known theme, and always says its word', async () => {
  const card = (theme: 'dark' | 'light' | null) =>
    StateCard(drawn('desktop', theme), {
      state: 'blocked',
      word: 'Limit reached',
      title: '5 h window',
      children: null as never,
    }) as Node

  expect(card('dark').props?.backgroundColor).toBe(tint(STATE.blocked, 0.15, PALETTE.base))
  expect(card('light').props?.backgroundColor).toBe(tint(STATE.blocked, 0.15, LIGHT_SURFACES.base))
  expect(card(null).props?.backgroundColor).toBeUndefined()
  for (const theme of ['dark', 'light', null] as const) {
    expect(card(theme).props?.borderColor).toBe(
      theme === null
        ? STATE.blocked
        : tint(STATE.blocked, 0.4, theme === 'dark' ? PALETTE.base : LIGHT_SURFACES.base),
    )
    expect(nodes(card(theme)).some(one => one.children === 'Limit reached' || [one.children].flat().includes('Limit reached' as never))).toBe(true)
  }

  const neutral = StateCard(drawn('desktop'), {
    word: 'Nothing running',
    title: 'Missions',
    children: null as never,
  }) as Node
  expect(neutral.props?.backgroundColor).not.toBe(tint(STATE.well, 0.15, PALETTE.base))
  expect(nodes(neutral).find(one => [one.children].flat().includes('Nothing running' as never))?.props?.dimColor).toBe(true)
})

// WCAG relative luminance of `#rrggbb`.
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255

    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * must(r) + 0.7152 * must(g) + 0.0722 * must(b)
}
const contrast = (one: string, other: string) => {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a)

  return (must(high) + 0.05) / (must(low) + 0.05)
}

test('T5 gauges and state words stay readable on both themes', async () => {
  const short: string[] = []
  const need = (what: string, found: number, least: number) => {
    if (found < least) {
      short.push(`${what} ${found.toFixed(2)}`)
    }
  }

  for (const state of Object.keys(STATE) as (keyof typeof STATE)[]) {
    for (const [theme, card, base] of [['dark', PALETTE.card, PALETTE.base], ['light', LIGHT_SURFACES.card, LIGHT_SURFACES.base]] as const) {
      const behind = tint(STATE[state], 0.15, base)
      const ink = inkOf(drawn('desktop', theme), STATE[state])

      need(`gauge ${state} on ${theme} card`, contrast(GAUGE_HUE[state], card), 3)
      need(`gauge ${state} on ${theme} tint`, contrast(GAUGE_HUE[state], behind), 3)
      // A theme key is resolved by the host: only a hex can be computed here.
      if (ink.startsWith('#')) {
        need(`text ${state} on ${theme} tint`, contrast(ink, behind), 4.5)
      }
    }
  }

  expect(short).toEqual([])
})

test('an action is a drawn box on Desktop and a native button elsewhere', async () => {
  const props = { keyName: 'go', label: 'Go', primary: true, onPress: () => undefined }
  const drawn = Action(fake('desktop'), props) as unknown as Node
  const box = [drawn.children].flat(2)[0] as Node
  expect(drawn.props?.plain).toBe(true)
  expect(drawn.props?.label).toBe('Go')
  expect(box.type).toBe('Box')
  expect(box.props?.borderStyle).toBe('single')

  const native = Action(fake('terminal'), props) as unknown as Node
  expect(native.props?.plain).toBe(undefined)
  expect([native.children].flat(2).filter(Boolean).length).toBe(0)
})

test('an image sits in a box as high as it is, with its own size stated', async () => {
  const ui = withLook(
    { Box: 'Box', Text: 'Text', Button: 'Button', Svg: 'Svg' } as never,
    lookFor('desktop', 'dark'),
  )
  const images = [
    Gauge(ui, { percent: 40, cells: 20, state: 'well' }),
    Picture(must(hasSvg(ui) ? ui : null), { source: '<svg/>', alt: 'figure', width: 300, height: 130 }),
  ] as unknown as Node[]

  for (const box of images) {
    const image = [box.children].flat(2)[0] as Node
    expect(box.type).toBe('Box')
    expect(image.type).toBe('Svg')
    expect((image.props?.width as number) > 0).toBe(true)
    expect((box.props?.height as number) * 20).toBe(image.props?.height)
    // The height is held by a minimum, so that a narrower card can still shrink the width.
    expect(box.props?.minHeight).toBe(box.props?.height)
    expect(box.props).toMatchObject({ flexShrink: 1, minWidth: 0 })
  }
})

test('fitted scales an image down to the room, never up', async () => {
  expect(fitted(600, 240, 300)).toEqual({ width: 300, height: 120 })
  expect(fitted(200, 100, 300)).toEqual({ width: 200, height: 100 })
})
