import type { EngineInterface } from 'claude-code'

import type {
  AnswerPick,
  AnswerState,
  AnswerToken,
  AnsweredQuestion,
  BoardContext,
  BoardUi,
  OutboxItem,
  PendingQuestion,
  QuestionBlock,
  QuestionFigure,
  QuestionOption,
  QuestionsLight,
} from '../../types/board'
import { Action, Avatar, Card, FoldHeader, Pill, hasSvg, lookOf, roleProps } from './kit'
import { boxed, isLocked, sendOf, stateOf, type QuestionState } from './outbox'
import { at } from './sensors'
import { SPACE, TONE } from './tokens'

type Engine = EngineInterface

const STATE_FILE = 'CLAUDE.local.md'
const NOTES_DIR = 'notes'
// `$.fs.read` refuses more than this.
const READ_LIMIT = 4 * 1024 * 1024
const MAX_LINE = 500
const SHOWN_ANSWERED = 5
// "Répondu", "Répondue(s)", "Répondus" and "Answered", whatever follows.
const ANSWERED = /^(répondu(?:e|s|es)?|answered)(?![\p{L}])/iu
const WAITING_PREFIX = /^(?:en attente|pending|waiting)\s*:\s*/iu

const stampOf = (stat: { mtimeMs: number; size: number }) => `${stat.mtimeMs}:${stat.size}`

// ---- State file (rule D-2) ------------------------------------------------

// A bullet may continue on indented lines.
const bulletsOf = (section: string[]): string[] => {
  const bullets: string[] = []
  for (const line of section) {
    if (/^[-*]\s/.test(line)) {
      bullets.push(line.slice(2).replace(/[`*]/g, '').trim())
    } else if (/^\s+\S/.test(line)) {
      const last = bullets.pop()
      if (last !== undefined) {
        bullets.push(`${last} ${line.replace(/[`*]/g, '').trim()}`)
      }
    }
  }

  return bullets
}

const questionSection = (lines: string[]): string[] => {
  const start = lines.findIndex(line => /^#{1,6}\s/.test(line) && /question/i.test(line))
  if (start < 0) {
    return []
  }
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^#{1,6}\s/.test(line))

  return end < 0 ? rest : rest.slice(0, end)
}

const idsOf = (text: string) => [...new Set(text.match(/\bQ\d+\b/g) ?? [])]

// The file comes from text of the state file: only a plain name under notes/.
const fileOf = (bullet: string) => /\((notes\/[\w.-]+\.md)\)/.exec(bullet)?.[1] ?? null

const titleOf = (bullet: string) => {
  const first = /\bQ\d+\b/.exec(bullet)
  const colon = first === null ? -1 : bullet.slice(first.index).search(/\s*:\s/)
  if (first !== null && colon >= 0) {
    return bullet.slice(first.index + colon).replace(/^\s*:\s*/, '').trim()
  }

  return bullet.replace(/\(notes\/[^)]*\)/, '').replace(/\bQ\d+\b/g, '').trim()
}

// One answer bullet: `Q34 d, Q35 oui`, the answer being a letter or a word.
const answersOf = (bullet: string): AnsweredQuestion[] => {
  const date = /\b\d{4}-\d{2}-\d{2}\b/.exec(bullet)?.[0] ?? null

  return bullet.split(/[,;]/).flatMap(piece =>
    [...piece.matchAll(/\b(Q\d+)\b((?:(?!\bQ\d+\b).)*)/g)].map(found => ({
      id: found[1],
      answer: found[2].replace(/^[\s=:→–-]+/u, '').replace(/[\s.]+$/, '').slice(0, 80),
      date,
    })),
  )
}

// A bullet without `Q<n>` is a note. One that cites several questions lists
// each of them, and an answer settles a question whatever bullet listed it.
// Pure on text, shared by both modes: `section` is the lines under the
// questions heading (the hub gets them already cut out of the state file).
export const parseQuestionSection = (
  section: string[],
): { pending: PendingQuestion[]; answered: AnsweredQuestion[] } => {
  const answered = new Map<string, AnsweredQuestion>()
  const pending = new Map<string, PendingQuestion>()
  for (const raw of bulletsOf(section)) {
    if (ANSWERED.test(raw)) {
      answersOf(raw).forEach(one => answered.set(one.id, one))
      continue
    }
    const bullet = raw.replace(WAITING_PREFIX, '')
    const file = fileOf(bullet)
    const title = titleOf(bullet)
    for (const id of idsOf(bullet)) {
      if (!pending.has(id)) {
        pending.set(id, { id, file, title })
      }
    }
  }

  return {
    pending: [...pending.values()].filter(one => !answered.has(one.id)),
    answered: [...answered.values()],
  }
}

export const parseStateQuestions = (
  text: string,
): { pending: PendingQuestion[]; answered: AnsweredQuestion[] } =>
  parseQuestionSection(questionSection(text.split(/\r?\n/)))

// ---- Question block (rule D-1) ---------------------------------------------

const OPTION = /^[-*]\s+\*\*([a-z])[.)]?\*\*\s*(.*)$/
const RECOMMENDATION = /^\*\*\s*(?:Recommandation|Recommendation)\s*:\s*([a-z])\.?\s*\*\*\s*(.*)$/is
const WAITS = /^\*\*\s*(?:Attend|Waits)\s*:?\s*\*\*\s*:?\s*(.*)$/is

// `title : what it changes`; the space before the colon may be a no-break one.
const splitOption = (text: string): { title: string; effect: string } => {
  const found = /^(.*?)\s+:\s+(.*)$/s.exec(text) ?? /^(.*?):\s+(.*)$/s.exec(text)

  return found === null
    ? { title: text.trim(), effect: '' }
    : { title: found[1].trim(), effect: found[2].trim() }
}

// Markdown draws tab and newline only.
const printable = (text: string) => text.replace(/[^\P{Cc}\t\n]/gu, ' ')

const FENCE_OPEN = /^(`{3,})\s*([^\s`]*)/
const TITLE = /<title[^>]*>([\s\S]*?)<\/title>/i

// The fenced block opening at `lines[from]`: its info word, lower-cased, and
// the index of its closing line. The closing line is backticks only, at least
// as many as the opening one (CommonMark). Null when none opens or none closes:
// an unclosed block is read as plain lines.
const fenceAt = (lines: string[], from: number): { lang: string; close: number } | null => {
  const open = FENCE_OPEN.exec(lines[from])
  if (open === null) {
    return null
  }
  for (let index = from + 1; index < lines.length; index += 1) {
    const close = /^(`{3,})\s*$/.exec(lines[index])
    if (close !== null && close[1].length >= open[1].length) {
      return { lang: open[2].toLowerCase(), close: index }
    }
  }

  return null
}

// True for every line of a closed fenced block, fences included.
const fencedLines = (lines: string[]): boolean[] => {
  const inside = lines.map(() => false)
  for (let index = 0; index < lines.length; index += 1) {
    const fence = fenceAt(lines, index)
    if (fence !== null) {
      inside.fill(true, index, fence.close + 1)
      index = fence.close
    }
  }

  return inside
}

const altOf = (id: string, lang: string, source: string) => {
  const title = lang === 'svg' ? TITLE.exec(source)?.[1] : undefined
  const text = printable(title?.replace(/<[^>]*>/g, ' ') ?? '').replace(/\s+/g, ' ').trim()

  return text === '' ? `Figure of ${id}` : text.slice(0, 200)
}

const blockOfLines = (id: string, title: string, lines: string[]): QuestionBlock => {
  type Item = { kind: 'option' | 'para'; text: string } | { kind: 'figure'; figure: QuestionFigure }
  const items: Item[] = []
  let current: { kind: 'option' | 'para'; text: string } | null = null
  const pushFigure = (lang: string, source: string) =>
    items.push({
      kind: 'figure',
      // `at` is set below, once the paragraphs before it are counted.
      figure: { kind: lang === 'svg' ? 'svg' : 'text', lang, source, alt: altOf(id, lang, source), at: 0 },
    })
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const fence = fenceAt(lines, index)
    if (fence !== null) {
      // Kept as written: never glued, never read as an option or a heading.
      pushFigure(fence.lang, lines.slice(index + 1, fence.close).join('\n'))
      current = null
      index = fence.close
    } else if (line.startsWith('|')) {
      const end = lines.findIndex((one, at) => at > index && !one.startsWith('|'))
      const last = end < 0 ? lines.length : end
      pushFigure('', lines.slice(index, last).join('\n'))
      current = null
      index = last - 1
    } else if (line.trim() === '') {
      current = null
    } else if (OPTION.test(line)) {
      current = { kind: 'option', text: line }
      items.push(current)
    } else if (current !== null && /^\s+\S/.test(line)) {
      current.text += ` ${line.trim()}`
    } else if (current !== null && current.kind === 'para') {
      current.text += ` ${line.trim()}`
    } else {
      current = { kind: 'para', text: line.trim() }
      items.push(current)
    }
  }

  const options: QuestionOption[] = []
  const paragraphs: string[] = []
  let recommended: string | null = null
  let waits: string | null = null
  const figures: QuestionFigure[] = []
  for (const item of items) {
    if (item.kind === 'figure') {
      figures.push({ ...item.figure, at: paragraphs.length })
      continue
    }
    const option = item.kind === 'option' ? OPTION.exec(item.text) : null
    const recommendation = item.kind === 'para' ? RECOMMENDATION.exec(item.text) : null
    const wait = item.kind === 'para' ? WAITS.exec(item.text) : null
    if (option !== null) {
      options.push({ letter: option[1], ...splitOption(option[2]) })
    } else if (recommendation !== null) {
      recommended = recommendation[1]
    } else if (wait !== null) {
      waits = wait[1].trim()
    } else {
      paragraphs.push(item.text)
    }
  }

  return {
    id,
    title,
    context: paragraphs.join('\n\n'),
    figures,
    options,
    // A letter that names no option marks nothing.
    recommended: options.some(one => one.letter === recommended) ? recommended : null,
    waits,
  }
}

// Every `### Q<n>. <question>` block of a notes file. The number is anchored:
// `Q3` never reads a `Q37` block.
export const parseBlocks = (markdown: string): QuestionBlock[] => {
  const lines = markdown.split(/\r?\n/)
  const blocks: QuestionBlock[] = []
  // A `#` line inside a fenced figure is not a heading.
  const fenced = fencedLines(lines)
  for (let index = 0; index < lines.length; index += 1) {
    const head = fenced[index] ? null : /^(#{2,4})\s+(Q\d+)\b\s*[.:)–—-]?\s*(.*)$/u.exec(lines[index])
    if (head === null) {
      continue
    }
    const rest = lines.slice(index + 1)
    const end = rest.findIndex((line, at) => {
      const heading = fenced[index + 1 + at] ? null : /^(#{1,6})\s/.exec(line)

      return heading !== null && heading[1].length <= head[1].length
    })
    blocks.push(blockOfLines(head[2], head[3].trim(), end < 0 ? rest : rest.slice(0, end)))
  }

  return blocks
}

// ---- Sensor ----------------------------------------------------------------

// The `.md` files of notes/ that carry blocks: the ones the bullets name, or
// all of them (`wanted` null) once a detail is opened (rule D-3). Re-read only
// when the stamp changed.
export async function readBlockFiles(
  $: Engine,
  root: string,
  wanted: string[] | null,
  previous: QuestionsLight['files'],
): Promise<QuestionsLight['files']> {
  const entries = await $.fs.list(at(root, NOTES_DIR)).catch(async (error: unknown) => {
    // A folder that is there and cannot be listed is not an empty one.
    if (await $.fs.exists(at(root, NOTES_DIR))) {
      throw error
    }

    return [] as Awaited<ReturnType<Engine['fs']['list']>>
  })
  const files: QuestionsLight['files'] = {}
  for (const entry of entries) {
    if (
      entry.kind !== 'file' ||
      !/^[\w.-]+\.md$/.test(entry.name) ||
      (wanted !== null && !wanted.includes(entry.name)) ||
      entry.size > READ_LIMIT
    ) {
      continue
    }
    const stamp = stampOf(entry)
    const old = previous[entry.name]
    files[entry.name] =
      old?.stamp === stamp
        ? old
        : {
            stamp,
            blocks: parseBlocks(String(await $.fs.read(at(root, `${NOTES_DIR}/${entry.name}`)))),
          }
  }

  return files
}

const namesOf = (pending: PendingQuestion[]) =>
  pending.flatMap(one => (one.file === null ? [] : [one.file.slice(`${NOTES_DIR}/`.length)]))

// Light sensor of the questions: the state file when its stamp changed, the
// notes files the bullets name when theirs did. No model token.
export async function readQuestionsLight(
  $: Engine,
  root: string,
  previous: QuestionsLight | undefined,
  failures: string[],
): Promise<QuestionsLight> {
  const out: QuestionsLight = {
    stateStamp: previous?.stateStamp ?? null,
    pending: previous?.pending ?? [],
    answered: previous?.answered ?? [],
    files: previous?.files ?? {},
    isScanned: previous?.isScanned ?? false,
  }
  const stateFile = at(root, STATE_FILE)
  try {
    const stat = await $.fs.stat(stateFile)
    const stamp = stampOf(stat)
    if (stamp !== previous?.stateStamp) {
      if (stat.size > READ_LIMIT) {
        throw new Error('file too large')
      }
      Object.assign(out, parseStateQuestions(String(await $.fs.read(stateFile))), {
        stateStamp: stamp,
      })
    }
  } catch (error) {
    if (!(await $.fs.exists(stateFile).catch(() => true))) {
      out.pending = []
      out.answered = []
      out.stateStamp = null
    } else {
      failures.push(`questions: ${String(error).replace(/\s+/g, ' ').slice(0, 80)}`)
    }
  }
  try {
    out.files = await readBlockFiles($, root, out.isScanned ? null : namesOf(out.pending), out.files)
  } catch (error) {
    failures.push(`question notes: ${String(error).replace(/\s+/g, ' ').slice(0, 80)}`)
  }

  return out
}

// The block of a question: the one of the file its bullet names; else, once the
// notes were scanned, the only one in all of them. Two candidates are none: a
// wrong set of options is worse than a free answer.
export const blockOf = (questions: QuestionsLight, question: PendingQuestion): QuestionBlock | null => {
  const named =
    question.file === null ? undefined : questions.files[question.file.slice(`${NOTES_DIR}/`.length)]
  const own = named?.blocks.filter(one => one.id === question.id) ?? []
  if (own.length > 0) {
    return own.length === 1 ? own[0] : null
  }
  if (!questions.isScanned) {
    return null
  }
  const all = Object.values(questions.files).flatMap(file =>
    file.blocks.filter(one => one.id === question.id),
  )

  return all.length === 1 ? all[0] : null
}

// ---- Texts that reach the prompt box (rule R4) -----------------------------

// The only text of the option route: built from an Id read in the state file
// and a letter read in a block, never from file text.
export const optionText = (id: string, letter: string): string | null => {
  const text = `${id} ${letter}`

  return /^Q\d+ [a-z]$/.test(text) ? text : null
}

// The user's own words: one line, no control character, no Unicode separator,
// `Q<id> ` included in the 500 characters. Null when nothing is left.
export const freeText = (id: string, text: string): string | null => {
  if (!/^Q\d+$/.test(id)) {
    return null
  }
  const cleaned = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Zs}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return cleaned === '' ? null : Array.from(`${id} ${cleaned}`).slice(0, MAX_LINE).join('').trimEnd()
}

export type Refusal = NonNullable<AnswerState['refusal']>['cause']

// Option tokens are joined with a comma: `Q96 a, Q97 b`. The user's own words
// may hold commas: with one of them, each answer gets its own line.
export const joinTokens = (answers: AnswerToken[]) =>
  answers
    .map(one => one.token)
    .join(answers.every(one => /^Q\d+ [a-z]$/.test(one.token)) ? ', ' : '\n')

// What the engine hands back from the box may differ from what `fill` wrote by
// its line ends or a trailing space.
const bare = (text: string) => text.replace(/\r\n/g, '\n').replace(/\s+$/, '')

// An answer for a question already in the list replaces it in place; another
// question goes last.
export const withAnswers = (answers: AnswerToken[], added: AnswerToken[]) =>
  added.reduce(
    (list, one) =>
      list.some(item => item.question === one.question)
        ? list.map(item => (item.question === one.question ? one : item))
        : [...list, one],
    answers,
  )

// `isSkipped`: `isWanted` said no just before the write.
export type Filled = {
  refusal: Refusal | null
  answers: AnswerToken[]
  filled: string | null
  isSkipped?: boolean
}

// Fills the prompt box with the answers waiting plus the new ones, never over a
// draft. The text is rebuilt from the list, never parsed from the box: the box
// is only compared with what was written last. A function declaration, so that
// the engine sees `$.prompt` here. On a refusal `answers` and `filled` are the
// ones given, untouched.
export async function fillAnswer(
  $: Engine,
  state: { answers?: AnswerToken[]; filled?: string | null },
  added: AnswerToken[],
  isWanted?: () => Promise<boolean>,
): Promise<Filled> {
  const kept = state.answers ?? []
  const filled = state.filled ?? null
  const untouched = { answers: kept, filled }
  try {
    const box = (await $.prompt.read()).text
    const isOurs = filled !== null && bare(box) === bare(filled)
    if (box.trim() !== '' && !isOurs) {
      return { refusal: 'draft', ...untouched }
    }
    const answers = withAnswers(box.trim() === '' ? [] : kept, added)
    const text = joinTokens(answers)
    if (isWanted !== undefined && !(await isWanted())) {
      return { refusal: null, ...untouched, isSkipped: true }
    }
    const result = await $.prompt.fill({ text, mode: 'replace' })

    return result.isFilled
      ? { refusal: null, answers, filled: text }
      : { refusal: result.refusal ?? 'unknown', ...untouched }
  } catch {
    return { refusal: 'unknown', ...untouched }
  }
}

export const counterText = (count: number) =>
  count === 1
    ? '1 answer waits in your input box: press Enter there to send it.'
    : `${count} answers wait in your input box: press Enter there to send them.`

// The recommended option of every open question that has a readable one and no
// answer yet: not sent, not picked, not waiting in the box.
export const openRecommended = (
  questions: QuestionsLight,
  answer: AnswerState,
  items: OutboxItem[] = [],
): AnswerPick[] => {
  const answered = [...(answer.picks ?? []), ...boxed(items)].map(one => one.question)

  return questions.pending.flatMap(question => {
    const letter = blockOf(questions, question)?.recommended ?? null
    const token = letter === null ? null : optionText(question.id, letter)

    return letter === null ||
      token === null ||
      answered.includes(question.id) ||
      isLocked(items, question.id, questions.startedAt)
      ? []
      : [{ question: question.id, token, option: letter }]
  })
}

// ---- Renders ---------------------------------------------------------------

const REFUSALS: Record<Exclude<Refusal, 'dropped'>, string> = {
  dialog: 'A dialog holds the keyboard: close it, then send again.',
  no_composer: 'This session has no input box here: type the answer yourself.',
  draft: 'Your input box holds a draft: send or clear it, then send again.',
  unknown: 'The input box did not take the text.',
  unread: 'The questions could not be read again: nothing was sent.',
}

// How a question reads once its answer left the Board.
const STATES: Record<QuestionState, { line: string; pill: string; isOk: boolean }> = {
  waiting: { line: 'Waiting for the current turn', pill: 'Waiting', isOk: false },
  sent: { line: 'Sent', pill: 'Sent', isOk: true },
  read: { line: 'Read', pill: 'Read', isOk: true },
  reopened: { line: 'Read, still open', pill: 'Pending', isOk: false },
  unconfirmed: { line: 'Not confirmed', pill: 'Unconfirmed', isOk: false },
}

const missionOf = (file: string | null) => file?.slice(`${NOTES_DIR}/`.length).split('.')[0] ?? null

const itemsOf = (context: BoardContext) => context.board.outbox?.items ?? []

const pillOf = (ui: BoardUi, state: QuestionState | null) =>
  Pill(ui, {
    label: state === null ? 'Pending' : STATES[state].pill,
    hue: state !== null && STATES[state].isOk ? TONE.success : TONE.warning,
  })

// The one button that sends every pick, and what the last press left out or was
// refused. Null when there is nothing to say.
const sendFoot = (context: BoardContext, suffix: '' | ':detail') => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const count = board.answer.picks?.length ?? 0
  const dropped = board.answer.dropped ?? []
  const refusal = board.answer.refusal ?? null
  const older = board.outbox?.older ?? []
  if (count === 0 && dropped.length === 0 && refusal === null && older.length === 0) {
    return null
  }

  return (
    <Box flexDirection="column" minWidth={0}>
      {count > 0 &&
        Action(ui, {
          keyName: `send:answers${suffix}`,
          label: count === 1 ? 'Send 1 answer' : `Send ${count} answers`,
          primary: true,
          onPress: () => actions.sendAnswers(),
        })}
      {count > 0 && <Text {...roleProps(ui, 'caption')}>Goes to this conversation</Text>}
      {older.length > 0 && (
        <Text color="warning" wrap="wrap">{`Your input box still holds an older answer to ${older.join(', ')}: delete it before pressing Enter there.`}</Text>
      )}
      {dropped.map(id => (
        <Text key={`dropped:${id}`} color="warning" wrap="wrap">{`${id} changed: choose again`}</Text>
      ))}
      {refusal?.reason !== undefined && (
        <Text color="warning" wrap="wrap">{`The send was dropped: ${refusal.reason}`}</Text>
      )}
      {refusal !== null && refusal.cause !== 'dropped' && (
        <Text color="warning" wrap="wrap">{REFUSALS[refusal.cause]}</Text>
      )}
    </Box>
  )
}

// What can still be done about a message the conversation may not have: put it
// in the box instead, or forget it. Shown while it holds a pending question;
// `only` narrows to one.
const lineActions = (context: BoardContext, suffix: '' | ':detail', only?: string) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const items = itemsOf(context)
  const pending = board.light?.questions?.pending.map(one => one.id) ?? []

  return items.map(line => {
    const isUnconfirmed = line.stage === 'unconfirmed'
    // Sent with no turn recognised: nothing would ever move it on.
    const isStuck = isUnconfirmed || (line.stage === 'sent' && line.turnId === undefined)
    const held = line.answers
      .map(one => one.question)
      .filter(id => pending.includes(id) && sendOf(items, id)?.id === line.id)
    if (!isStuck || held.length === 0 || (only !== undefined && !held.includes(only))) {
      return null
    }

    return (
      <Box key={`line:${line.id}`} flexDirection="column" minWidth={0}>
        <Text wrap="wrap">{`${held.join(', ')}: ${STATES[isUnconfirmed ? 'unconfirmed' : 'sent'].line}`}</Text>
        <Box flexDirection="row" flexWrap="wrap" gap={1} minWidth={0}>
          {isUnconfirmed &&
            Action(ui, {
              keyName: `putinbox:${line.id}${suffix}`,
              label: 'Put it in the input box',
              onPress: () => actions.putInBox(line.id),
            })}
          {Action(ui, {
            keyName: `dismiss:${line.id}${suffix}`,
            label: 'Dismiss',
            onPress: () => actions.dismissSend(line.id),
          })}
        </Box>
      </Box>
    )
  })
}

// The answer controls of one question: a press picks an option, a second press
// removes it. `suffix` keeps the keys of the detail apart from the list's, both
// being drawn when the pane is wide.
const answerParts = (
  context: BoardContext,
  question: PendingQuestion,
  block: QuestionBlock | null,
  suffix: '' | ':detail',
) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const questions = board.light?.questions
  const pick = board.answer.picks?.find(one => one.question === question.id)
  const state = stateOf(itemsOf(context), question.id, questions?.startedAt)
  // Its options are hidden while its answer is on the way.
  const isSent = state !== null && state !== 'reopened'
  // Where the surface ignores `variant`, the label alone carries the advice.
  const hasVariant = lookOf(ui).hasVariant

  // The recommended option is the primary action, the others secondary.
  const optionAction = (option: QuestionOption, title: string) => {
    const isRecommended = block?.recommended === option.letter

    return Action(ui, {
      keyName: `answer:${question.id}:${option.letter}${suffix}`,
      label: `${pick?.option === option.letter ? '● ' : ''}${title}${isRecommended && !hasVariant ? ' (recommended)' : ''}`,
      primary: isRecommended,
      onPress: () => actions.chooseAnswer(question.id, option.letter),
    })
  }

  return {
    state,
    isSent,
    optionAction,
    // What follows the options: the user's own words, once added.
    tail: (
      <Box flexDirection="column" minWidth={0}>
        {state !== null && (
          <Box key={`state:${question.id}${suffix}`}>
            <Text color={STATES[state].isOk ? 'success' : 'warning'} wrap="wrap">
              {STATES[state].line}
            </Text>
          </Box>
        )}
        {!isSent && pick !== undefined && pick.option === undefined && (
          <Box flexDirection="row" gap={1} minWidth={0}>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="wrap">{`● ${pick.token.slice(question.id.length + 1)}`}</Text>
            </Box>
            <Box flexShrink={0}>
              {Action(ui, {
                keyName: `remove:${question.id}${suffix}`,
                label: 'Remove',
                onPress: () => actions.removeAnswer(question.id),
              })}
            </Box>
          </Box>
        )}
      </Box>
    ),
  }
}

// `Done`: the Board sent an answer for a question that has left the pending list.
const answeredLine = (one: AnsweredQuestion, items: OutboxItem[]) =>
  `${one.id} ${one.answer}${one.date === null ? '' : ` · ${one.date}`}${sendOf(items, one.id) === undefined ? '' : ' · Done'}`

export const renderQuestions = (context: BoardContext) => {
  const { ui, board, actions } = context
  const { Box, Text, Button } = ui
  const questions = board.light?.questions
  if (
    questions === undefined ||
    (questions.pending.length === 0 && questions.answered.length === 0 && (board.answer.dropped?.length ?? 0) === 0)
  ) {
    return null
  }
  const isOpen = board.view.toggled.includes('answered')
  const items = itemsOf(context)
  const waiting = boxed(items).length
  const recommended = openRecommended(questions, board.answer, items).length

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      <Box flexDirection="column" minWidth={0}>
        <Text weight="semibold">{`Needs your decision (${questions.pending.length})`}</Text>
        {questions.pending.length === 0 && <Text dimColor>Nothing waits on you.</Text>}
        {waiting > 0 && <Text color="success" wrap="wrap">{counterText(waiting)}</Text>}
      </Box>
      {sendFoot(context, '')}
      {lineActions(context, '')}
      {recommended >= 2 &&
        Action(ui, {
          keyName: 'choose:recommended',
          label: 'Choose all recommended',
          onPress: () => actions.chooseRecommended(),
        })}
      {questions.pending.map(question => {
        const block = blockOf(questions, question)
        const { state, isSent, optionAction, tail } = answerParts(context, question, block, '')

        return (
          <Box key={`question:${question.id}`} flexDirection="column" minWidth={0}>
            {Card(ui, {
              children: (
                <Box flexDirection="column" minWidth={0}>
                  {/* The host's Button does not wrap its content: only the id is
                      clickable, the title wraps beside it. */}
                  <Box flexDirection="row" gap={1} minWidth={0}>
                    <Box flexShrink={0}>
                      <Button
                        key={`open:question:${question.id}`}
                        plain
                        onPress={() => actions.openQuestion(question.id)}
                      >
                        <Text {...roleProps(ui, 'id')} color="warning" weight="semibold">{question.id}</Text>
                      </Button>
                    </Box>
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Text weight="semibold" wrap="wrap">{question.title}</Text>
                    </Box>
                    <Box flexShrink={0} alignSelf="flex-start">
                      {pillOf(ui, state)}
                    </Box>
                  </Box>
                  {!isSent && block?.options.map(option => (
                    <Box key={`option:${option.letter}`} flexDirection="row" gap={1} minWidth={0}>
                      <Box flexShrink={0}>{optionAction(option, option.letter)}</Box>
                      <Box flexGrow={1} flexShrink={1} minWidth={0}>
                        <Text wrap="wrap">{option.title}</Text>
                      </Box>
                    </Box>
                  ))}
                  {tail}
                </Box>
              ),
            })}
          </Box>
        )
      })}
      {questions.answered.length > 0 && (
        <Box flexDirection="column" minWidth={0}>
          {FoldHeader(ui, {
            keyName: 'fold:answered',
            open: isOpen,
            label: `Answered (${questions.answered.length})`,
            onPress: () => actions.toggle('answered'),
          })}
          {isOpen &&
            questions.answered.slice(-SHOWN_ANSWERED).reverse().map(one => (
              <Text key={`answered:${one.id}`} dimColor wrap="truncate">
                {answeredLine(one, items)}
              </Text>
            ))}
        </Box>
      )}
    </Box>
  )
}

const SVG_LIMIT = 131_072

// Whether a figure source may reach `Svg`: checked before the call, never
// after. A figure needs no link, no script and no embedded document.
export const isSafeSvg = (source: string) =>
  /^\s*<svg/.test(source) &&
  source.length <= SVG_LIMIT &&
  !/<script|<foreignObject|href\s*=|data:/i.test(source)

const figureNode = (ui: BoardUi, figure: QuestionFigure, key: string) => {
  const { Box, Text, Svg, Code } = ui
  if (figure.kind === 'svg') {
    return hasSvg(ui) && isSafeSvg(figure.source) ? (
      <Svg key={key} source={figure.source} alt={figure.alt} />
    ) : (
      <Text key={key} dimColor wrap="wrap">{`Figure: ${figure.alt} (not shown here)`}</Text>
    )
  }
  const source = printable(figure.source)

  return Code === undefined ? (
    <Box key={key} flexDirection="column" minWidth={0}>
      {source.split('\n').map((line, index) => (
        <Text key={`${key}:${index}`} wrap="truncate">{line}</Text>
      ))}
    </Box>
  ) : (
    <Code key={key} source={source} />
  )
}

export const renderQuestionDetail = (context: BoardContext) => {
  const { ui, board, actions } = context
  // The mobile surface has no `Input`: no free answer there.
  const { Box, Text, Input } = ui
  const questions = board.light?.questions
  const id = board.view.detail?.id ?? ''
  const question = questions?.pending.find(one => one.id === id)
  if (questions === undefined || question === undefined) {
    const answer = questions?.answered.find(one => one.id === id)

    return (
      <Box flexDirection="column">
        <Text weight="semibold">{id}</Text>
        <Text dimColor>
          {answer === undefined ? 'This question is no longer waiting.' : `Answered: ${answer.answer}`}
        </Text>
        {sendFoot(context, ':detail')}
      </Box>
    )
  }
  const block = blockOf(questions, question)
  const { state, isSent, optionAction, tail } = answerParts(context, question, block, ':detail')
  const mission = missionOf(question.file)
  const paragraphs = (block?.context ?? '').split('\n\n').filter(one => one !== '')
  // A cache entry made before figures existed has none.
  const figures = block?.figures ?? []
  // Each figure comes after the paragraph of index `at - 1`.
  const contextNodes = [...paragraphs, null].flatMap((paragraph, index) => [
    ...figures.flatMap((figure, position) =>
      Math.min(figure.at, paragraphs.length) === index ? [figureNode(ui, figure, `figure:${position}`)] : [],
    ),
    ...(paragraph === null ? [] : [<Text key={`context:${index}`} wrap="wrap">{printable(paragraph)}</Text>]),
  ])

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      <Box flexDirection="column" minWidth={0}>
        <Box flexDirection="row" gap={1} minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text {...roleProps(ui, 'title')} wrap="wrap">{`${question.id} ${block?.title ?? question.title}`}</Text>
          </Box>
          <Box flexShrink={0} alignSelf="flex-start">
            {pillOf(ui, state)}
          </Box>
        </Box>
        {mission !== null && <Text {...roleProps(ui, 'caption')}>{`Mission ${mission}`}</Text>}
        {block !== null && block.waits !== null && (
          <Text {...roleProps(ui, 'caption')} wrap="wrap">{`Waits on: ${block.waits}`}</Text>
        )}
      </Box>
      {block === null ? (
        <Box flexDirection="column" minWidth={0}>
          <Text wrap="wrap">{question.title}</Text>
          <Text dimColor wrap="wrap">No block found for this question: answer in your own words.</Text>
        </Box>
      ) : (
        <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
          {(block.context !== '' || question.file !== null || figures.length > 0) &&
            Card(ui, {
              children: (
                <Box flexDirection="column" minWidth={0}>
                  <Text weight="semibold">Why it is asked</Text>
                  {contextNodes}
                  {question.file !== null && (
                    <Text {...roleProps(ui, 'id')} dimColor wrap="wrap">{`• ${question.file}`}</Text>
                  )}
                </Box>
              ),
            })}
          {block.options.map(option => {
            const isRecommended = block.recommended === option.letter

            return (
              <Box key={`option:${option.letter}`} flexDirection="column" minWidth={0}>
                {Card(ui, {
                  inner: true,
                  children: (
                    <Box flexDirection="column" minWidth={0}>
                      <Box flexDirection="row" gap={1} minWidth={0}>
                        {Avatar(ui, { letter: option.letter, hue: isRecommended ? TONE.success : TONE.muted })}
                        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                          <Box flexDirection="row" gap={1} minWidth={0}>
                            <Box flexShrink={1} minWidth={0}>
                              <Text weight="semibold" wrap="wrap">{option.title}</Text>
                            </Box>
                            {isRecommended && (
                              <Box flexShrink={0}>{Pill(ui, { label: 'recommended', hue: TONE.success })}</Box>
                            )}
                          </Box>
                          {option.effect !== '' && <Text dimColor wrap="wrap">{option.effect}</Text>}
                        </Box>
                      </Box>
                      {!isSent && (
                        <Box minWidth={0} paddingTop={SPACE.section}>
                          {optionAction(option, `Answer ${option.letter}`)}
                        </Box>
                      )}
                    </Box>
                  ),
                })}
              </Box>
            )
          })}
        </Box>
      )}
      {tail}
      {sendFoot(context, ':detail')}
      {lineActions(context, ':detail', question.id)}
      {Input !== undefined && !isSent &&
        Card(ui, {
          children: (
            <Input
              key={`free:${question.id}`}
              label="Your answer"
              placeholder="in your own words"
              submitLabel="add"
              onSubmit={(text: string) => actions.addFreeAnswer(question.id, text)}
            />
          ),
        })}
      {questions.answered.length > 0 && (
        <Box flexDirection="column" minWidth={0}>
          <Text weight="semibold">Answered before</Text>
          {questions.answered.slice(-SHOWN_ANSWERED).reverse().map(one => (
            <Text key={`before:${one.id}`} dimColor wrap="truncate">
              {answeredLine(one, itemsOf(context))}
            </Text>
          ))}
        </Box>
      )}
    </Box>
  )
}
