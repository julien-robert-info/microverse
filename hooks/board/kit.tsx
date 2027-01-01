
import type { BoardUi, UiComponent } from '../../types/board'
import {
  BLUE_ON_LIGHT,
  GAUGE_HUE,
  LIGHT_SURFACES,
  PALETTE,
  ROLE,
  SPACE,
  STATE,
  TONE,
  textColor,
  tint,
  type Role,
  type State,
} from './tokens'

// What the surface and the theme allow, derived once per render. The elements
// below read it from `ui` (see `withLook`), so a call site never repeats a test.
export type Look = {
  surface: string
  // Null when the theme is `auto` or unknown: no background is painted then, so
  // a card cannot clash with the host theme.
  theme: 'dark' | 'light' | null
  // The VS Code extension ignores Button `variant`/`plain` and Text `size`.
  hasVariant: boolean
  hasSize: boolean
  // Draws a `Box` held by a `Button`; elsewhere the label alone is drawn.
  hasCard: boolean
}

export const lookFor = (surface: string | undefined, theme: Look['theme']): Look => ({
  surface: surface ?? 'terminal',
  theme,
  hasVariant: surface !== 'vscode',
  hasSize: surface !== 'vscode',
  hasCard: surface === undefined || surface === 'terminal' || surface === 'desktop',
})

const DEFAULT_LOOK = lookFor('terminal', null)

export const withLook = (ui: BoardUi, look: Look): BoardUi => ({ ...ui, look }) as unknown as BoardUi

export const lookOf = (ui: BoardUi): Look => (ui as unknown as { look?: Look }).look ?? DEFAULT_LOOK

type SvgUi = BoardUi & { Svg: UiComponent }

export const hasSvg = (ui: BoardUi): ui is SvgUi => ui.Svg !== undefined

// The `theme` line of `$.config.list()`: `dark`/`light` and their variants give
// a theme, `auto` or anything else gives null.
export const themeOf = (list: unknown): Look['theme'] => {
  const entries: unknown[] = Array.isArray(list)
    ? list
    : typeof list === 'object' && list !== null
      ? Object.entries(list)
      : []
  const value = entries
    .map((entry): unknown => {
      if (typeof entry === 'string') {
        const found = /^\s*theme\s*[:=]\s*(.+)$/i.exec(entry)

        return found === null ? undefined : found[1]
      }
      const pair = Array.isArray(entry)
        ? { key: entry[0], value: entry[1] }
        : (entry as { key?: unknown; name?: unknown; value?: unknown })

      return (pair.key ?? (pair as { name?: unknown }).name) === 'theme' ? pair.value : undefined
    })
    .find(one => typeof one === 'string')
  const word = typeof value === 'string' ? value.toLowerCase() : ''

  return word.includes('light') ? 'light' : word.includes('dark') ? 'dark' : null
}

// Read at each render so a changed setting shows at once. `list` is a thunk
// (`() => $.config.list()`): the engine refuses `$.config` passed as a value.
// A failing read is an unknown theme, never a guessed one.
export const readTheme = async (list: () => Promise<unknown>): Promise<Look['theme']> => {
  try {
    return themeOf(await list())
  } catch {
    return null
  }
}

const surfaces = (look: Look) =>
  look.theme === 'light' ? { ...PALETTE, ...LIGHT_SURFACES } : PALETTE

// A background that follows the theme: absent when the theme is unknown.
const paint = (look: Look, hex: string) => (look.theme === null ? {} : { backgroundColor: hex })
const tinted = (look: Look, hue: string) => paint(look, tint(hue, 0.15, surfaces(look).base))

export const isDesktop = (ui: BoardUi) => lookOf(ui).surface === 'desktop'

// Space that only a desktop can give: in a terminal it would cost a whole line.
export const air = (ui: BoardUi, cells: number) => (isDesktop(ui) ? cells : 0)

// Padding of a card, in cells. A desktop cell is 8 pixels wide and 11 high.
export const cardPad = (ui: BoardUi) => ({
  paddingX: isDesktop(ui) ? 2 : SPACE.cardX,
  paddingY: isDesktop(ui) ? 1 : SPACE.cardY,
})

// Border of a tinted card, soft where the card behind it is painted by the Board.
const edgeOf = (ui: BoardUi, hue: string) => {
  const look = lookOf(ui)

  return isDesktop(ui) && look.theme !== null ? tint(hue, 0.4, surfaces(look).base) : hue
}

// A neutral card on a desktop: the host's own border is brighter than a tinted one.
const plainEdge = (ui: BoardUi) => {
  const look = lookOf(ui)

  return isDesktop(ui) && look.theme !== null ? { borderColor: surfaces(look).border } : {}
}

// `textColor`, with the blue that depends on the theme.
export const inkOf = (ui: BoardUi, hue: string) =>
  hue === PALETTE.blue && lookOf(ui).theme === 'light' ? BLUE_ON_LIGHT : textColor(hue)

// Text props of a role. The big figure keeps a bold weight where `size` is lost.
export const roleProps = (ui: BoardUi, role: Role): Record<string, unknown> => {
  const look = lookOf(ui)
  const { size: _size, mono: _mono, tabular: _tabular, ...rest } = ROLE[role] as Record<string, unknown>

  return look.hasSize
    ? { ...ROLE[role] }
    : { ...rest, ...(role === 'figure' || role === 'title' ? { weight: 'bold' } : {}) }
}

// Button `variant`, absent where the surface ignores it.
const variantOf = (ui: BoardUi, variant: 'primary' | 'secondary') =>
  lookOf(ui).hasVariant ? { variant } : {}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Bar width in cells for a pane of `columns`.
export const cellsFor = (columns: number) => clamp(Math.floor(columns * 0.25), 10, 30)

export type Marker = { at: number; hue: string }

export const fillOf = (percent: number, cells: number) => {
  const fill = clamp(Math.round((percent / 100) * cells), 0, cells)

  return percent > 0 ? Math.max(1, fill) : fill
}

export const markerOf = (at: number, cells: number) =>
  clamp(Math.round((at / 100) * cells), 0, cells - 1)

// Runs of equal cells, `hue` null being the track.
export const barRuns = (percent: number, cells: number, hue: string, markers: Marker[] = []) => {
  const fill = fillOf(percent, cells)
  const color = percent > 100 ? TONE.error : hue
  const cell: (string | null)[] = Array.from({ length: cells }, (_, index) =>
    index < fill ? color : null,
  )
  for (const marker of markers) {
    cell[markerOf(marker.at, cells)] = marker.hue
  }
  const runs: { width: number; hue: string | null }[] = []
  for (const one of cell) {
    const last = runs[runs.length - 1]
    if (last !== undefined && last.hue === one) {
      last.width += 1
    } else {
      runs.push({ width: 1, hue: one })
    }
  }

  return runs
}

// Largest-remainder split of `cells` between `values`; a non-zero part keeps
// at least one cell. The sum is `cells`, or 0 when every value is 0.
export const splitCells = (values: number[], cells: number) => {
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0)
  if (total <= 0) {
    return values.map(() => 0)
  }
  const quota = values.map(value => (Math.max(0, value) / total) * cells)
  const shares = quota.map(Math.floor)
  const order = quota
    .map((one, index) => ({ index, rest: one - Math.floor(one) }))
    .sort((one, other) => other.rest - one.rest || one.index - other.index)
  for (let left = cells - shares.reduce((sum, one) => sum + one, 0), at = 0; left > 0; left -= 1) {
    const next = order[at % order.length]
    if (next !== undefined) {
      shares[next.index] = (shares[next.index] ?? 0) + 1
    }
    at += 1
  }
  for (const [index, value] of values.entries()) {
    if (value > 0 && shares[index] === 0) {
      const most = Math.max(...shares)
      shares[shares.indexOf(most)] = most - 1
      shares[index] = 1
    }
  }

  return shares
}

type Children = { children?: unknown }

export const Card = (
  ui: BoardUi,
  props: Children & { inner?: boolean; hue?: string; box?: Record<string, unknown> },
) => {
  const { Box } = ui
  const look = lookOf(ui)
  const { inner = false, hue, children, box = {} } = props
  const body = (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
      {children}
    </Box>
  )

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      {...cardPad(ui)}
      minWidth={0}
      {...plainEdge(ui)}
      {...paint(look, inner ? surfaces(look).inner : surfaces(look).card)}
      {...box}
    >
      {hue === undefined ? (
        body
      ) : (
        <Box flexDirection="row" gap={1} minWidth={0}>
          <Box width={1} flexShrink={0} backgroundColor={hue} />
          {body}
        </Box>
      )}
    </Box>
  )
}

// A desktop rounds a box only with its border: one of the fill's own colour.
const rounded = (ui: BoardUi, fill: { backgroundColor?: string }) =>
  isDesktop(ui) && fill.backgroundColor !== undefined
    ? { borderStyle: 'round' as const, borderColor: fill.backgroundColor }
    : {}

export const Pill = (ui: BoardUi, props: { label: string; hue: string }) => {
  const { Box, Text } = ui
  const look = lookOf(ui)
  const fill = tinted(look, props.hue)

  return (
    <Box paddingX={1} flexShrink={1} minWidth={0} {...fill} {...rounded(ui, fill)}>
      {props.hue === TONE.muted ? (
        <Text dimColor wrap="truncate">
          {props.label}
        </Text>
      ) : (
        <Text color={inkOf(ui, props.hue)} weight="semibold" wrap="truncate">
          {props.label}
        </Text>
      )}
    </Box>
  )
}

// A run of cells painted with background; an empty `Box` has no height unless
// it is given one.
const Run = (ui: BoardUi, width: number, color: string | undefined, key: string) => {
  const { Box } = ui

  return (
    <Box
      key={key}
      width={width}
      height={1}
      flexShrink={0}
      {...(color === undefined ? {} : { backgroundColor: color })}
    />
  )
}

export const Bar = (
  ui: BoardUi,
  props: { percent: number; cells: number; hue: string; markers?: Marker[] },
) => {
  const { Box } = ui
  const look = lookOf(ui)
  const track = look.theme === null ? undefined : surfaces(look).track

  return (
    <Box flexDirection="row" width={props.cells} height={1} flexShrink={0}>
      {barRuns(props.percent, props.cells, props.hue, props.markers).map((run, index) =>
        Run(ui, run.width, run.hue ?? track, `run:${index}`),
      )}
    </Box>
  )
}

// The border and tint of a state, for a `Card`. The card must write it too.
export const stateBox = (ui: BoardUi, state: State): Record<string, unknown> => ({
  borderColor: edgeOf(ui, STATE[state]),
  ...tinted(lookOf(ui), STATE[state]),
})

// A card that says a state: border and tint in its colour, the word written in
// it. No pill: its tint would be the card's own. Without a state it is neutral.
export const StateCard = (
  ui: BoardUi,
  props: Children & {
    state?: State
    word: string
    title: string
    box?: Record<string, unknown>
  },
) => {
  const { Box, Text } = ui
  const { state, word, title, children, box = {} } = props
  const hue = state === undefined ? undefined : STATE[state]

  return Card(ui, {
    box: {
      ...(state === undefined ? {} : stateBox(ui, state)),
      ...box,
    },
    children: (
      <Box flexDirection="column" minWidth={0}>
        <Text {...roleProps(ui, 'caption')}>{title}</Text>
        {hue === undefined ? (
          <Text dimColor wrap="wrap">
            {word}
          </Text>
        ) : (
          <Text color={inkOf(ui, hue)} weight="semibold" wrap="wrap">
            {word}
          </Text>
        )}
        {children}
      </Box>
    ),
  })
}

// Gauge image, in pixels.
const CELL_PIXELS = 8
const GAUGE_HEIGHT = 12
const TRACK_HEIGHT = 12
const MARKER_WIDTH = 2

// Only numbers and constant colours go into the source, never a received text.
const gaugeSvg = (percent: number, width: number, hue: string, markers: Marker[]) => {
  const top = (GAUGE_HEIGHT - TRACK_HEIGHT) / 2
  const track = (size: number, fill: string) =>
    `<rect x="0" y="${top}" width="${size}" height="${TRACK_HEIGHT}" rx="${TRACK_HEIGHT / 2}" ${fill}/>`
  const filled =
    percent > 0 ? clamp(Math.round((percent / 100) * width), TRACK_HEIGHT, width) : 0
  const marks = markers
    .filter(marker => Number.isFinite(marker.at))
    .map(marker => {
      const x = clamp(
        Math.round((marker.at / 100) * width) - MARKER_WIDTH / 2,
        0,
        width - MARKER_WIDTH,
      )

      return `<rect x="${x}" y="0" width="${MARKER_WIDTH}" height="${GAUGE_HEIGHT}" fill="#808080"/>`
    })

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${GAUGE_HEIGHT}" viewBox="0 0 ${width} ${GAUGE_HEIGHT}">`,
    track(width, 'fill="#808080" fill-opacity="0.25"'),
    filled > 0 ? track(filled, `fill="${hue}"`) : '',
    ...marks,
    '</svg>',
  ].join('')
}

// A line of the app's body text, which a Box height counts in.
const LINE_PIXELS = 20

// An image in a place of its own height. The desktop app takes the images out of the panel for an
// instant at each redraw: a panel that gets shorter then moves the scroll up, and the move brings
// the next redraw. It gives way in width: a column of the app is not always `CELL_PIXELS` wide, so
// an image sized in pixels can be wider than its card.
export const Picture = (
  ui: SvgUi,
  props: { source: string; alt: string; width: number; height: number },
  key?: string,
) => {
  const { Box, Svg } = ui
  const place = props.height / LINE_PIXELS

  return (
    <Box key={key} height={place} minHeight={place} flexShrink={1} minWidth={0}>
      <Svg {...props} />
    </Box>
  )
}

// The size of an image scaled down to `room` pixels, never up.
export const fitted = (width: number, height: number, room: number) => {
  const scale = Math.min(1, room / width)

  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

// A rounded image where the host draws one, the cells of `Bar` elsewhere.
export const Gauge = (
  ui: BoardUi,
  props: { percent: number; cells: number; state: State; markers?: Marker[]; pixels?: number },
) => {
  const { cells, state, markers = [] } = props
  const percent = Number.isFinite(props.percent) ? props.percent : 0
  if (!hasSvg(ui)) {
    return Bar(ui, { percent, cells, hue: STATE[state], markers })
  }
  const shown = clamp(percent, 0, 100)
  const width = props.pixels ?? cells * CELL_PIXELS

  return Picture(ui, {
    source: gaugeSvg(shown, width, GAUGE_HUE[state], markers),
    alt: `${Math.round(shown)} %`,
    width,
    height: GAUGE_HEIGHT,
  })
}

// Room left inside a card `width` cells wide: borders are cells in a terminal,
// one pixel on a desktop.
export const innerOf = (ui: BoardUi, width: number) => {
  const cells = Math.max(1, width - 2 - 2 * cardPad(ui).paddingX)

  return {
    cells,
    pixels: Math.max(1, (width - 2 * cardPad(ui).paddingX) * CELL_PIXELS - 2),
  }
}

// A gauge as wide as the zone it sits in, `columns` cells across.
export const widthOf = (columns: number) => {
  const cells = Math.max(10, columns)

  return { cells, pixels: cells * CELL_PIXELS }
}

// A thin line between two rows of a card. A terminal has only whole lines, so it
// draws none.
export const SplitLine = (ui: BoardUi, keyName: string) => {
  const { Box } = ui

  return isDesktop(ui) ? (
    <Box key={keyName} height={0.1} backgroundColor={surfaces(lookOf(ui)).border} />
  ) : null
}

// Lets the boxes of a full row take the pixels that whole-cell widths leave, so
// that the row ends where the full-width cards do. A terminal draws whole cells.
export const fillRow = (ui: BoardUi) => (isDesktop(ui) ? { flexGrow: 1 } : {})

export type Stat = {
  keyName: string
  label: string
  state?: State
  value: string
  gauge?: { percent: number; markers?: Marker[] }
  notes?: string[]
}

// A figure of an overview: label, big number, gauge, then short captions.
const statBody = (ui: BoardUi, stat: Stat, room: { cells: number; pixels: number }) => {
  const { Box, Text } = ui
  const { keyName, label, state, value, gauge, notes = [] } = stat

  return (
    <Box flexDirection="column" minWidth={0}>
      <Text {...roleProps(ui, 'caption')}>{label}</Text>
      <Text {...roleProps(ui, 'figure')}>{value}</Text>
      {gauge !== undefined && state !== undefined && (
        <Box paddingY={air(ui, 0.5)}>{Gauge(ui, { ...gauge, ...room, state })}</Box>
      )}
      {notes.map((note, index) => (
        <Text key={`${keyName}:note:${index}`} {...roleProps(ui, 'caption')} wrap="wrap">
          {note}
        </Text>
      ))}
    </Box>
  )
}

export const StatTile = (ui: BoardUi, props: Stat & { width: number }) => {
  const { Box } = ui
  const { keyName, width, state } = props

  return (
    <Box key={keyName} flexDirection="column" width={width} flexShrink={0} {...fillRow(ui)}>
      {Card(ui, {
        box: { ...(state === undefined ? {} : stateBox(ui, state)), flexGrow: 1 },
        children: statBody(ui, props, innerOf(ui, width)),
      })}
    </Box>
  )
}

// Columns under which the two figures of a pair stack.
const PAIR_HALF_MIN = 18
const PAIR_GAP = 2

// Two figures that are read together, in one card: it takes the colour of its `state`, each
// gauge that of its own figure.
export const StatPair = (
  ui: BoardUi,
  props: { keyName: string; width: number; state?: State; stats: [Stat, Stat] },
) => {
  const { Box } = ui
  const { keyName, width, state, stats } = props
  const inner = innerOf(ui, width)
  const isBeside = inner.cells >= 2 * PAIR_HALF_MIN + PAIR_GAP
  const room = isBeside
    ? {
        cells: Math.floor((inner.cells - PAIR_GAP) / 2),
        pixels: Math.floor((inner.pixels - PAIR_GAP * CELL_PIXELS) / 2),
      }
    : inner

  return (
    <Box key={keyName} flexDirection="column" width={width} flexShrink={0} {...fillRow(ui)}>
      {Card(ui, {
        box: { ...(state === undefined ? {} : stateBox(ui, state)), flexGrow: 1 },
        children: (
          <Box flexDirection={isBeside ? 'row' : 'column'} gap={isBeside ? PAIR_GAP : 1} minWidth={0}>
            {stats.map(stat => (
              <Box
                key={stat.keyName}
                flexDirection="column"
                minWidth={0}
                {...(isBeside ? { width: room.cells, ...fillRow(ui) } : {})}
              >
                {statBody(ui, stat, room)}
              </Box>
            ))}
          </Box>
        ),
      })}
    </Box>
  )
}

// The same figure on one line, for a narrow terminal.
export const StatLine = (
  ui: BoardUi,
  props: { keyName: string; label: string; state?: State; value: string; notes?: string[] },
) => {
  const { Box, Text } = ui
  const { keyName, label, state, value, notes = [] } = props

  return (
    <Box key={keyName} flexDirection="row" columnGap={1} minWidth={0}>
      <Box width={8} flexShrink={0}>
        <Text {...roleProps(ui, 'caption')}>{label}</Text>
      </Box>
      <Box width={5} flexShrink={0}>
        <Text weight="bold" {...(state === undefined ? {} : { color: inkOf(ui, STATE[state]) })}>
          {value}
        </Text>
      </Box>
      <Box flexShrink={1} minWidth={0}>
        <Text {...roleProps(ui, 'caption')} wrap="truncate">
          {notes.join(', ')}
        </Text>
      </Box>
    </Box>
  )
}

export type Part = { label: string; value: number; hue: string }

// Rounded parts drawn from the last to the first, each from the left edge to its
// own end: every part then covers the start of the next one with a round end.
const stackedSvg = (parts: Part[], pixels: number) => {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  let end = 0
  const rects = parts
    .map(part => ({ hue: part.hue, end: (end += part.value) }))
    .map(part => {
      const width = Math.max(GAUGE_HEIGHT, Math.round((part.end / total) * pixels))

      return `<rect width="${width}" height="${GAUGE_HEIGHT}" rx="${GAUGE_HEIGHT / 2}" fill="${part.hue}"/>`
    })
    .reverse()

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${GAUGE_HEIGHT}" viewBox="0 0 ${pixels} ${GAUGE_HEIGHT}">${rects.join('')}</svg>`
}

// With `pixels` a surface that draws images gets a rounded bar.
export const StackedBar = (
  ui: BoardUi,
  props: { parts: Part[]; cells: number; pixels?: number },
) => {
  const { Box } = ui
  const { cells, pixels } = props
  const parts = props.parts.filter(part => part.value > 0)
  if (pixels !== undefined && parts.length > 0 && hasSvg(ui)) {
    return Picture(ui, {
      source: stackedSvg(parts, pixels),
      alt: parts.map(part => part.label).join(', '),
      width: pixels,
      height: GAUGE_HEIGHT,
    })
  }
  const shares = splitCells(
    props.parts.map(part => part.value),
    cells,
  )

  return (
    <Box flexDirection="row" width={cells} height={1} flexShrink={0}>
      {props.parts.map((part, index) => {
        const share = shares[index]

        return share === undefined || share === 0 ? null : Run(ui, share, part.hue, `part:${index}`)
      })}
    </Box>
  )
}

export const Legend = (ui: BoardUi, props: { parts: Part[] }) => {
  const { Box, Text } = ui

  return (
    <Box flexDirection="row" flexWrap="wrap" gap={2} minWidth={0}>
      {props.parts.map((part, index) => (
        <Box key={`legend:${index}`} flexDirection="row" gap={1} minWidth={0}>
          <Text color={textColor(part.hue)}>●</Text>
          <Text wrap="truncate">{part.label}</Text>
        </Box>
      ))}
    </Box>
  )
}

// What is pressed keeps square corners: on one line of text, the round border
// closes into a pill, the shape of a badge.
const PRESSED_BORDER = 'single' as const

// A row of tabs. A desktop draws the active one as a tinted box; elsewhere its
// name is bold and marked, as a tint alone would say nothing without colours.
export const Tabs = (
  ui: BoardUi,
  props: {
    keyOf: (id: string) => string
    items: { id: string; label: string }[]
    active: string
    onSelect: (id: string) => unknown
  },
) => {
  const { Box, Button, Text } = ui
  const look = lookOf(ui)
  const fill = tinted(look, PALETTE.blue)

  return (
    <Box flexDirection="row" flexWrap="wrap" gap={isDesktop(ui) ? 0.5 : 1} minWidth={0}>
      {props.items.map(item => {
        const isActive = item.id === props.active
        const text = (
          <Text
            {...(isActive
              ? { color: inkOf(ui, PALETTE.blue), weight: 'semibold' as const }
              : { dimColor: true })}
          >
            {isActive && !isDesktop(ui) ? `▸ ${item.label}` : item.label}
          </Text>
        )

        return isDesktop(ui) ? (
          <Button
            key={props.keyOf(item.id)}
            plain
            label={item.label}
            onPress={() => props.onSelect(item.id)}
          >
            <Box
              paddingX={1.5}
              paddingY={0.25}
              {...(isActive && fill.backgroundColor !== undefined
                ? { ...fill, borderStyle: PRESSED_BORDER, borderColor: fill.backgroundColor }
                : {})}
            >
              {text}
            </Box>
          </Button>
        ) : (
          <Button
            key={props.keyOf(item.id)}
            plain
            label={item.label}
            onPress={() => props.onSelect(item.id)}
          >
            {text}
          </Button>
        )
      })}
    </Box>
  )
}

// The one shape of a button with a text label.
export const Action = (
  ui: BoardUi,
  props: { keyName: string; label: string; primary?: boolean; onPress: () => unknown },
) => {
  const { Box, Button, Text } = ui
  if (isDesktop(ui)) {
    const look = lookOf(ui)
    const isPrimary = props.primary === true
    const colours = surfaces(look)

    // A button with a text alone takes the app's own filled look; a plain one
    // around a Box shows that Box only.
    return (
      <Button key={props.keyName} plain label={props.label} onPress={props.onPress}>
        <Box
          key={`${props.keyName}:box`}
          paddingX={1.5}
          paddingY={0.25}
          flexShrink={0}
          borderStyle={PRESSED_BORDER}
          {...(isPrimary
            ? { borderColor: edgeOf(ui, PALETTE.blue), ...tinted(look, PALETTE.blue) }
            : plainEdge(ui))}
          hover={{
            borderColor: isPrimary || look.theme === null ? PALETTE.blue : colours.borderStrong,
            ...paint(look, isPrimary ? tint(PALETTE.blue, 0.3, colours.base) : colours.inner),
          }}
        >
          <Text {...(isPrimary ? { color: inkOf(ui, PALETTE.blue), weight: 'semibold' as const } : {})}>
            {props.label}
          </Text>
        </Box>
      </Button>
    )
  }

  return (
    <Button
      key={props.keyName}
      label={props.label}
      {...variantOf(ui, props.primary === true ? 'primary' : 'secondary')}
      onPress={props.onPress}
    />
  )
}

export const Avatar = (ui: BoardUi, props: { letter: string; hue: string }) => {
  const { Box, Text } = ui

  return (
    <Box width={3} flexShrink={0} justifyContent="center" {...tinted(lookOf(ui), props.hue)}>
      <Text weight="bold" color={textColor(props.hue)}>
        {props.letter}
      </Text>
    </Box>
  )
}

export type Step = { label: string; state: 'done' | 'doing' | 'todo'; when?: string }

export const Steps = (ui: BoardUi, props: { steps: Step[] }) => {
  const { Box, Text } = ui

  return (
    <Box flexDirection="row" flexWrap="wrap" gap={2} minWidth={0}>
      {props.steps.map((step, index) => (
        <Box key={`step:${index}`} flexDirection="row" gap={1} minWidth={0}>
          <Text
            color={
              step.state === 'done'
                ? textColor(TONE.success)
                : step.state === 'doing'
                  ? inkOf(ui, TONE.info)
                  : undefined
            }
            dimColor={step.state === 'todo'}
          >
            ━
          </Text>
          <Text wrap="truncate" dimColor={step.state === 'todo'}>
            {step.when === undefined ? step.label : `${step.label} ${step.when}`}
          </Text>
        </Box>
      ))}
    </Box>
  )
}

export const FoldHeader = (
  ui: BoardUi,
  props: {
    keyName: string
    open: boolean
    label: string
    count?: number
    hue?: string
    // The label is an identifier: set in the monospace face where there is one.
    mono?: boolean
    onPress: () => unknown
  },
) => {
  const { Box, Button, Text } = ui

  return (
    <Box flexDirection="row" gap={1} minWidth={0}>
      {props.hue !== undefined && <Text color={textColor(props.hue)}>●</Text>}
      <Button key={props.keyName} plain onPress={props.onPress}>
        <Text weight="semibold" {...(props.mono === true ? { mono: true } : {})}>
          {`${props.open ? '▾' : '▸'} ${props.label}${props.count === undefined ? '' : ` · ${props.count}`}`}
        </Text>
      </Button>
    </Box>
  )
}

export const Tile = (ui: BoardUi, props: { label: string; value: string; note?: string }) => {
  const { Box, Text } = ui

  return Card(ui, {
    inner: true,
    children: (
      <Box flexDirection="column" minWidth={0}>
        <Text {...roleProps(ui, 'caption')}>{props.label}</Text>
        <Text {...roleProps(ui, 'figure')}>{props.value}</Text>
        {props.note !== undefined && <Text {...roleProps(ui, 'caption')}>{props.note}</Text>}
      </Box>
    ),
  })
}
