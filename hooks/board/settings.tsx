import type { BoardContext, EngineRow, OrchConfig, OrchOption } from '../../types/board'
import {
  Action,
  Card,
  Pill,
  SplitLine,
  air,
  lookFor,
  roleProps,
  withLook,
  type Look,
} from './kit'
import { PALETTE, SPACE, TONE } from './tokens'

export type SettingsContext = BoardContext & { look?: Look }

// What the tab lets the person change. `end_reserve` is the only reserve line:
// `weekday_reserve` is its old name and is never written.
export const EDITABLE = [
  'week_target',
  'end_reserve',
  'end_reserve_days',
  'five_hour_limit',
  'quota_mode',
  'max_agents',
  'compact_window',
  'board_autoopen',
]

// Whole numbers only; the other numbers take any value in their bounds.
const INTEGERS = ['max_agents', 'end_reserve_days']

const TITLES: Record<string, string> = {
  quota: 'Quota',
  context: 'Context',
  board: 'Board',
  trace: 'Traces',
}

// What each option is, in plain words. An option absent here shows its own name.
const WORDS: Record<string, { title: string; about: string; unit?: string }> = {
  week_target: { title: 'Weekly target', about: 'share of the week to have used at its reset', unit: ' %' },
  end_reserve: { title: 'Reserve', about: 'kept aside for the last days of the week', unit: ' %' },
  end_reserve_days: { title: 'Days the reserve covers', about: 'at the end of the week' },
  five_hour_limit: { title: '5-hour limit', about: 'no new agent past it', unit: ' %' },
  quota_mode: { title: 'Pacing', about: 'off launches without looking at the quota' },
  quota_file: { title: 'Quota file', about: 'where the readings come from' },
  max_agents: { title: 'Agents at once', about: 'never more, even with room left' },
  compact_window: { title: 'Compaction', about: 'tokens before the conversation is compacted' },
  board_autoopen: { title: 'Open the Board', about: 'by itself when a session starts' },
}

const QUOTA_MOMENT = 'on the Board now, in hooks at their next pass, in scripts at their next call'

// When a written value takes effect, by option.
export const appliesOf = (name: string) =>
  name === 'max_agents'
    ? 'at the next orch-quota'
    : name === 'compact_window'
      ? "in the context hook at its next pass; Claude Code's own threshold after /microverse:init and a new conversation"
      : name === 'board_autoopen'
        ? 'at the next session start'
        : QUOTA_MOMENT

// The value as the engine would take it, or why not. A number comes back as a
// number, never as the text of the field.
export const validateValue = (
  name: string,
  option: OrchOption,
  raw: string,
): { value: number | string } | { why: string } => {
  const { spec } = option
  if (spec.options !== undefined) {
    const picked = raw.trim().toLowerCase()

    return spec.options.includes(picked)
      ? { value: picked }
      : { why: `${name}: pick one of ${spec.options.join(', ')}` }
  }
  const number = raw.trim() === '' ? Number.NaN : Number(raw)
  if (!Number.isFinite(number)) {
    return { why: `${name}: "${raw.trim()}" is not a number` }
  }
  if (INTEGERS.includes(name) && !Number.isInteger(number)) {
    return { why: `${name}: ${number} is not a whole number` }
  }
  if ((spec.min !== undefined && number < spec.min) || (spec.max !== undefined && number > spec.max)) {
    return { why: `${name}: ${number} is outside ${spec.min ?? '-inf'}..${spec.max ?? 'inf'}` }
  }

  return { value: number }
}

// The engine's row that holds the value a line shows: the old name when it
// supplied the value.
const rowKeyOf = (name: string, option: OrchOption) =>
  `microverse.${option.source === 'weekday_reserve' ? 'weekday_reserve' : name}`

// What the engine holds when it differs from what the scripts read, else
// undefined. A default is not compared (nothing was written), nor a field
// the engine does not list.
export const mismatchOf = (
  name: string,
  option: OrchOption,
  rows: EngineRow[] | null | undefined,
): string | undefined => {
  if (option.source === 'default' || option.value === null || rows == null) {
    return undefined
  }
  const row = rows.find(one => one.key === rowKeyOf(name, option))
  if (row === undefined) {
    return undefined
  }
  const same =
    typeof option.value === 'number'
      ? Number(row.value) === option.value
      : name === 'quota_mode'
        ? String(row.value).trim().toLowerCase() === option.value
        : String(row.value) === option.value

  return same ? undefined : `engine sees ${String(row.value)}`
}

// The tail of a settings path: enough to tell the three files apart.
const tailOf = (file: string | undefined) =>
  file === undefined ? 'another source' : file.split(/[\\/]/).filter(Boolean).slice(-2).join('/')

// The answer after a write that went through, from the value read back.
export const answerAfterWrite = (name: string, written: number | string, read: OrchOption | undefined) => {
  if (read === undefined) {
    return `written, but ${name} could not be read back`
  }

  return read.value === written && read.source === 'user'
    ? `saved — applies ${appliesOf(name)}`
    : `written, but ${tailOf(read.file)} overrides it`
}

// Whether the line can be changed: the engine lists the plugin's rows, the row
// is not locked and no earlier write of it failed.
export const isWritable = (
  name: string,
  rows: EngineRow[] | null | undefined,
  locked: string[] | undefined,
) => {
  const row = rows?.find(one => one.key === `microverse.${name}`)

  return (
    EDITABLE.includes(name) &&
    rows?.some(one => one.key.startsWith('microverse.')) === true &&
    row?.isLocked !== true &&
    locked?.includes(name) !== true
  )
}

const sourceHue = (source: string) =>
  source === 'default' ? TONE.muted : source === 'user' ? TONE.info : TONE.warning

const sourceLabel = (option: OrchOption) =>
  option.source === 'weekday_reserve' ? 'weekday_reserve (old name)' : option.source

export const renderSettings = (context: SettingsContext) => {
  const ui = withLook(context.ui, context.look ?? lookFor('terminal', null))
  const { Box, Text, Input, Select } = ui
  const { board, actions } = context
  const settings = board.settings ?? {}
  const config: OrchConfig | undefined = settings.config
  const rows = board.engineRows
  const heading = (title: string) => <Text {...roleProps(ui, 'heading')}>{title}</Text>

  // `readOnly`: the line is another plugin's setting. The engine's rows are
  // microverse's own, so they are neither written nor compared.
  const line = (name: string, option: OrchOption, readOnly: boolean) => {
    const draft = settings.draft?.key === name ? settings.draft : undefined
    const shown = option.value === null ? '(not set)' : String(option.value)
    const mark = readOnly ? undefined : mismatchOf(name, option, rows)
    const canEdit = !readOnly && isWritable(name, rows, settings.locked)
    const choices = option.spec.options
    const hasControl =
      canEdit && (choices !== undefined ? Select !== undefined : Input !== undefined)

    const words = WORDS[name] ?? { title: name, about: '' }
    const about = [name === words.title ? '' : name, words.about].filter(Boolean).join(' · ')

    return (
      <Box key={`setting:${name}`} flexDirection="column" rowGap={air(ui, 0.5)} minWidth={0}>
        <Box flexDirection="row" flexWrap="wrap" columnGap={1} alignItems="center" minWidth={0}>
          <Box flexGrow={1} minWidth={0}>
            <Text weight="semibold">{words.title}</Text>
          </Box>
          <Text weight="semibold">{option.value === null ? shown : `${shown}${words.unit ?? ''}`}</Text>
          {Pill(ui, { label: sourceLabel(option), hue: sourceHue(option.source) })}
          {mark !== undefined && Pill(ui, { label: mark, hue: TONE.error })}
        </Box>
        {about !== '' && <Text {...roleProps(ui, 'caption')}>{about}</Text>}
        {!readOnly && !canEdit && EDITABLE.includes(name) && (
          <Text {...roleProps(ui, 'caption')}>change it with /config</Text>
        )}
        {hasControl && choices !== undefined && (
          <Select
            key={`settings:select:${name}`}
            label="Change to"
            options={choices.map(one => ({ value: one, label: one }))}
            value={String(draft?.value ?? option.value ?? '')}
            onSelect={(value: string) => actions.settingsDraft(name, value)}
          />
        )}
        {hasControl && choices === undefined && (
          <Input
            key={`settings:input:${name}`}
            label="Change to"
            placeholder={shown}
            submitLabel="check"
            onSubmit={(text: string) => actions.settingsDraft(name, text)}
          />
        )}
        {hasControl && draft !== undefined &&
          Action(ui, {
            keyName: 'settings:apply',
            label: `Apply ${name} = ${draft.value}`,
            primary: true,
            onPress: () => actions.settingsApply(),
          })}
        {settings.answer?.key === name && (
          <Text key={`settings:answer:${name}`} {...roleProps(ui, 'caption')} wrap="wrap">{settings.answer.text}</Text>
        )}
      </Box>
    )
  }

  // A value the tab only shows.
  const fact = (title: string, name: string, value: string | number | null) => (
    <Box key={`fact:${name}`} flexDirection="row" flexWrap="wrap" columnGap={1} minWidth={0}>
      <Box flexGrow={1} minWidth={0}>
        <Text>{title}</Text>
      </Box>
      <Text>{`${name} ${value ?? '(not set)'}`}</Text>
    </Box>
  )

  const card = (group: string, names: string[], config_: OrchConfig) => {
    const fromQuoca = group === 'quota' && config_.quoca !== undefined

    return Card(ui, {
      children: (
        <Box key={`group:${group}`} flexDirection="column" gap={SPACE.section} minWidth={0}>
          {heading(TITLES[group] ?? group)}
          {group === 'quota' && (
            <Text {...roleProps(ui, 'caption')}>
              {fromQuoca
                ? 'change it in the plugin settings of quoca'
                : 'moves to the quota plugin later'}
            </Text>
          )}
          {names
            // The old reserve name has no line of its own.
            .filter(name => name !== 'weekday_reserve' && config_.options[name] !== undefined)
            .flatMap((name, index) => {
              const option: OrchOption | undefined = config_.options[name]

              return [
                index === 0 ? null : SplitLine(ui, `split:${name}`),
                option === undefined ? null : line(name, option, fromQuoca),
              ]
            })}
        </Box>
      ),
    })
  }

  const project = config?.project

  return (
    <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
      <Text {...roleProps(ui, 'caption')}>Changes apply to every project</Text>
      {settings.error !== undefined && <Text color={PALETTE.red}>{`! ${settings.error}`}</Text>}
      {config === undefined && settings.error === undefined && <Text dimColor>Loading…</Text>}
      {config !== undefined &&
        Object.entries(config.groups).map(([group, names]) => card(group, names, config))}
      {project !== undefined &&
        Card(ui, {
          children: (
            <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
              {heading('Project')}
              {fact('Model', 'model', project.model)}
              {fact('Advisor', 'advisorModel', project.advisorModel)}
              {fact('Compaction', 'autoCompactWindow', project.autoCompactWindow)}
              {project.compactMismatch && (
                <Text color={TONE.warning}>
                  autoCompactWindow does not match compact_window: run /microverse:init
                </Text>
              )}
              <Text {...roleProps(ui, 'caption')}>read-only: these belong to the project's own settings</Text>
            </Box>
          ),
        })}
      {config !== undefined && config.notes.map((note, at) => (
        <Text key={`note:${at}`} {...roleProps(ui, 'caption')} wrap="truncate">{`note: ${note}`}</Text>
      ))}
    </Box>
  )
}
