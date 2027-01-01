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
import { group } from './groups'
import {
  Action,
  Card,
  FoldHeader,
  Gauge,
  Picture,
  Pill,
  air,
  fitted,
  hasSvg,
  innerOf,
  isDesktop,
  lookOf,
  roleProps,
  stateBox,
  widthOf,
} from './kit'
import { boxed, isLocked, sendOf, stateOf, type QuestionState } from './outbox'
import { at } from './sensors'
import { SPACE, STATE, TONE } from './tokens'

type Engine = EngineInterface

const STATE_FILE = 'CLAUDE.local.md'
const NOTES_DIR = 'notes'
// `$.fs.read` refuses more than this.
const READ_LIMIT = 4 * 1024 * 1024
const MAX_LINE = 500
const SHOWN_ANSWERED = 5
// Two options stand side by side from this width.
const PAIR_COLUMNS = 90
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
      id: group(found, 1),
      answer: group(found, 2).replace(/^[\s=:→–-]+/u, '').replace(/[\s.]+$/, '').slice(0, 80),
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
    : { title: group(found, 1).trim(), effect: group(found, 2).trim() }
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
  const first = lines[from]
  const open = first === undefined ? null : FENCE_OPEN.exec(first)
  if (open === null) {
    return null
  }
  for (let index = from + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === undefined) {
      continue
    }
    const close = /^(`{3,})\s*$/.exec(line)
    if (close !== null && group(close, 1).length >= group(open, 1).length) {
      return { lang: group(open, 2).toLowerCase(), close: index }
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
    if (line === undefined) {
      continue
    }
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
  // What follows the recommendation argues for it, up to the wait line.
  const reasons: string[] = []
  let isReason = false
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
      options.push({ letter: group(option, 1), ...splitOption(group(option, 2)) })
    } else if (recommendation !== null) {
      recommended = group(recommendation, 1)
      reasons.push(group(recommendation, 2).trim())
      isReason = true
    } else if (wait !== null) {
      waits = group(wait, 1).trim()
      isReason = false
    } else {
      ;(isReason ? reasons : paragraphs).push(item.text)
    }
  }

  const reason = reasons.filter(one => one !== '').join('\n\n')

  return {
    id,
    title,
    ...(reason === '' ? {} : { reason }),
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
    const line = lines[index]
    if (line === undefined) {
      continue
    }
    const head = fenced[index] ? null : /^(#{2,4})\s+(Q\d+)\b\s*[.:)–—-]?\s*(.*)$/u.exec(line)
    if (head === null) {
      continue
    }
    const rest = lines.slice(index + 1)
    const end = rest.findIndex((line, at) => {
      const heading = fenced[index + 1 + at] ? null : /^(#{1,6})\s/.exec(line)

      return heading !== null && group(heading, 1).length <= group(head, 1).length
    })
    blocks.push(blockOfLines(group(head, 2), group(head, 3).trim(), end < 0 ? rest : rest.slice(0, end)))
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
    return own.length === 1 ? (own[0] ?? null) : null
  }
  if (!questions.isScanned) {
    return null
  }
  const all = Object.values(questions.files).flatMap(file =>
    file.blocks.filter(one => one.id === question.id),
  )

  return all.length === 1 ? (all[0] ?? null) : null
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

// Neither an answer chosen nor a send in progress.
const isUnanswered = (
  id: string,
  picks: AnswerPick[],
  items: OutboxItem[],
  readingAt: number | undefined,
) => ![...picks, ...boxed(items)].some(one => one.question === id) && !isLocked(items, id, readingAt)

// The question the list shows in full. `stored` is the one the user opened, kept
// while it is pending so that a redraw does not move it.
export const openQuestionId = (
  stored: string | null | undefined,
  pending: PendingQuestion[],
  picks: AnswerPick[],
  items: OutboxItem[],
  readingAt: number | undefined,
): string | null => {
  const kept = pending.find(one => one.id === stored)

  return (kept ?? pending.find(one => isUnanswered(one.id, picks, items, readingAt)))?.id ?? null
}

// The next question without an answer after `id`, then from the start.
export const nextQuestionId = (
  id: string,
  pending: PendingQuestion[],
  picks: AnswerPick[],
  items: OutboxItem[],
  readingAt: number | undefined,
): string | null => {
  const at = pending.findIndex(one => one.id === id)
  const after = [...pending.slice(at + 1), ...pending.slice(0, at + 1)]

  return after.find(one => isUnanswered(one.id, picks, items, readingAt))?.id ?? null
}

// ---- Renders ---------------------------------------------------------------

export const UNANSWERED = 'The app did not answer: check your input box before sending again.'

const REFUSALS: Record<Exclude<Refusal, 'dropped'>, string> = {
  dialog: 'A dialog holds the keyboard: close it, then send again.',
  no_composer: 'This session has no input box here: type the answer yourself.',
  draft: 'Your input box holds a draft: send or clear it, then send again.',
  unknown: 'The input box did not take the text.',
  unanswered: UNANSWERED,
  unread: 'The questions could not be read again: nothing was sent.',
}

// How a question reads once its answer left the Board.
const STATES: Record<QuestionState, { line: string; pill: string; isOk: boolean }> = {
  waiting: { line: 'Waiting for the current turn', pill: 'Waiting', isOk: false },
  sent: { line: 'Sent', pill: 'Sent', isOk: true },
  read: { line: 'Read', pill: 'Read', isOk: true },
  reopened: { line: 'Read, still open', pill: 'Still open', isOk: false },
  unconfirmed: { line: 'Not confirmed', pill: 'Unconfirmed', isOk: false },
}

const missionOf = (file: string | null) => file?.slice(`${NOTES_DIR}/`.length).split('.')[0] ?? null

const itemsOf = (context: BoardContext) => context.board.outbox?.items ?? []

// Null while nothing was sent: the options below already say it is waiting.
const pillOf = (ui: BoardUi, state: QuestionState | null) =>
  state === null
    ? null
    : Pill(ui, { label: STATES[state].pill, hue: STATES[state].isOk ? TONE.success : TONE.warning })

const olderText = (ids: string[]) =>
  `Your input box still holds an older answer to ${ids.join(', ')}: delete it before pressing Enter there.`

// The one button that sends every pick, and what the last press left out or was
// refused. `shown` are questions that carry their own warnings, `lead` a button
// at the other end of the row. Null when there is nothing to say.
const sendFoot = (
  context: BoardContext,
  suffix: '' | ':detail',
  shown: string[] = [],
  lead: ReturnType<typeof Action> | null = null,
) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const count = board.answer.picks?.length ?? 0
  const dropped = (board.answer.dropped ?? []).filter(id => !shown.includes(id))
  const refusal = board.answer.refusal ?? null
  const older = (board.outbox?.older ?? []).filter(id => !shown.includes(id))
  if (lead === null && count === 0 && dropped.length === 0 && refusal === null && older.length === 0) {
    return null
  }

  return (
    <Box flexDirection="column" minWidth={0}>
      {(count > 0 || lead !== null) && (
        <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" gap={1} minWidth={0}>
          <Box flexShrink={0}>{lead}</Box>
          {count > 0 && (
            <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap={1} minWidth={0}>
              <Text {...roleProps(ui, 'caption')}>Goes to this conversation</Text>
              {Action(ui, {
                keyName: `send:answers${suffix}`,
                label: count === 1 ? 'Send 1 answer' : `Send ${count} answers`,
                primary: true,
                onPress: () => actions.sendAnswers(),
              })}
            </Box>
          )}
        </Box>
      )}
      {older.length > 0 && (
        <Text color="warning" wrap="wrap">{olderText(older)}</Text>
      )}
      {dropped.map(id => (
        <Text key={`dropped:${id}${suffix}`} color="warning" wrap="wrap">{`${id} changed: choose again`}</Text>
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
// `isHere` picks the lines drawn at this place, from the questions they hold.
const lineActions = (context: BoardContext, suffix: '' | ':detail', isHere: (held: string[]) => boolean) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const items = itemsOf(context)
  const pending = board.light?.questions?.pending.map(one => one.id) ?? []

  return items.map(line => {
    const isUnconfirmed = line.stage === 'unconfirmed'
    // Sent with no turn recognised: nothing would ever move it on.
    const isStuck = isUnconfirmed || (line.stage === 'sent' && line.turnId === undefined)
    const held = pending.filter(
      id => line.answers.some(one => one.question === id) && sendOf(items, id)?.id === line.id,
    )
    if (!isStuck || held.length === 0 || !isHere(held)) {
      return null
    }

    return (
      <Box key={`line:${line.id}${suffix}`} flexDirection="column" minWidth={0}>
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

// What one question's answer looks like now. `suffix` keeps the keys of the
// detail apart from the list's, both being drawn when the pane is wide.
const answerParts = (
  context: BoardContext,
  question: PendingQuestion,
  block: QuestionBlock | null,
  suffix: '' | ':detail',
) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const items = itemsOf(context)
  const pick = board.answer.picks?.find(one => one.question === question.id)
  const state = stateOf(items, question.id, board.light?.questions?.startedAt)
  // Its options cannot be pressed while its answer is on the way.
  const isSent = state !== null && state !== 'reopened'
  const chosen =
    pick ??
    boxed(items).find(one => one.question === question.id) ??
    (isSent ? sendOf(items, question.id)?.answers.find(one => one.question === question.id) : undefined)
  const title = block?.options.find(one => one.letter === chosen?.option)?.title

  return {
    state,
    isSent,
    chosen,
    // The answer in words, when no send says where it stands.
    words: isSent
      ? null
      : chosen === undefined
        ? state === null
          ? 'Waiting for you'
          : null
        : chosen.option === undefined
          ? chosen.token.slice(question.id.length + 1)
          : `${chosen.option}${title === undefined ? '' : `: ${title}`}`,
    stateLine:
      state === null ? null : (
        <Box key={`state:${question.id}${suffix}`} minWidth={0}>
          <Text color={STATES[state].isOk ? 'success' : 'warning'} wrap="wrap">
            {STATES[state].line}
          </Text>
        </Box>
      ),
    // The user's own words, once added.
    own:
      !isSent && pick !== undefined && pick.option === undefined ? (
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
      ) : null,
  }
}

// One option. A press picks it, a second press removes it. Where the surface
// draws a card inside a button the whole tile is pressed; elsewhere only the
// letter is, the text wrapping beside it.
const optionTile = (
  context: BoardContext,
  question: PendingQuestion,
  block: QuestionBlock,
  option: QuestionOption,
  parts: ReturnType<typeof answerParts>,
  suffix: '' | ':detail',
) => {
  const { ui, actions } = context
  const { Box, Text, Button } = ui
  const look = lookOf(ui)
  const isRecommended = block.recommended === option.letter
  const isChosen = parts.chosen?.option === option.letter
  const keyName = `answer:${question.id}:${option.letter}${suffix}`
  const onPress = () => actions.chooseAnswer(question.id, option.letter)
  const marks = (
    <Box flexDirection="row" flexShrink={0} gap={1}>
      {isRecommended && Pill(ui, { label: 'Recommended', hue: TONE.success })}
      {isChosen && Pill(ui, { label: 'Chosen', hue: STATE.progress })}
    </Box>
  )
  const letter = <Text {...roleProps(ui, 'secondary')}>{option.letter}</Text>
  const text = (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
      <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={1} minWidth={0}>
        <Box flexShrink={1} minWidth={0}>
          <Text weight="semibold" wrap="wrap">{option.title}</Text>
        </Box>
        {(isRecommended || isChosen) && marks}
      </Box>
      {option.effect !== '' && <Text {...roleProps(ui, 'secondary')} wrap="wrap">{option.effect}</Text>}
    </Box>
  )
  if (!look.hasCard) {
    return (
      <Box key={`option:${option.letter}${suffix}`} flexDirection="row" gap={1} minWidth={0}>
        <Box flexShrink={0}>
          {parts.isSent
            ? letter
            : Action(ui, {
                keyName,
                // Where the surface ignores `variant`, the label carries the advice.
                label: `${isChosen ? '● ' : ''}${option.letter}${isRecommended && !look.hasVariant ? ' (recommended)' : ''}`,
                primary: isRecommended,
                onPress,
              })}
        </Box>
        {text}
      </Box>
    )
  }
  const card = Card(ui, {
    inner: true,
    box: { flexGrow: 1, ...(isChosen ? stateBox(ui, 'progress') : {}) },
    children: (
      <Box flexDirection="row" gap={1} minWidth={0}>
        <Box flexShrink={0}>{letter}</Box>
        {text}
      </Box>
    ),
  })

  return (
    <Box
      key={`option:${option.letter}${suffix}`}
      flexDirection="column"
      minWidth={0}
      {...(isPaired(context, block) ? { width: '50%' as const, flexShrink: 1 } : {})}
    >
      {parts.isSent ? card : <Button key={keyName} plain onPress={onPress}>{card}</Button>}
    </Box>
  )
}

const isPaired = ({ ui, columns }: BoardContext, block: QuestionBlock) =>
  isDesktop(ui) && columns >= PAIR_COLUMNS && block.options.length === 2

const optionList = (
  context: BoardContext,
  question: PendingQuestion,
  block: QuestionBlock,
  parts: ReturnType<typeof answerParts>,
  suffix: '' | ':detail',
) => {
  const { Box } = context.ui

  return (
    <Box
      flexDirection={isPaired(context, block) ? 'row' : 'column'}
      gap={air(context.ui, isPaired(context, block) ? 1 : 0.7)}
      minWidth={0}
    >
      {block.options.map(option => optionTile(context, question, block, option, parts, suffix))}
    </Box>
  )
}

// The user's own words. Null where the surface has no `Input`.
const freeInput = (context: BoardContext, question: PendingQuestion, suffix: '' | ':detail') => {
  const { ui, actions } = context
  const { Input } = ui

  return Input === undefined ? null : (
    <Input
      key={`free:${question.id}${suffix}`}
      {...(isDesktop(ui) ? {} : { label: 'Your answer' })}
      placeholder="Or write your own answer"
      submitLabel="Use this"
      onSubmit={(text: string) => actions.addFreeAnswer(question.id, text)}
    />
  )
}

// What a send needs the user to know or do about these questions.
const warnings = (context: BoardContext, id: string) => {
  const { ui, board } = context
  const { Text } = ui

  return [
    (board.answer.dropped ?? []).includes(id) && (
      <Text key={`dropped:${id}`} color="warning" wrap="wrap">{`${id} changed: choose again`}</Text>
    ),
    (board.outbox?.older ?? []).includes(id) && (
      <Text key={`older:${id}`} color="warning" wrap="wrap">{olderText([id])}</Text>
    ),
    ...lineActions(context, '', held => held[0] === id),
  ]
}

const splitText = (text: string | null | undefined) => (text ?? '').split('\n\n').filter(one => one !== '')

const reasonsOf = (block: QuestionBlock | null) =>
  block === null || block.recommended == null ? [] : splitText(block.reason)

// The paragraphs of a block from index `from`, and all its figures. Each figure
// comes after the paragraph of index `at - 1`.
const contextNodes = (ui: BoardUi, block: QuestionBlock, from: number, suffix: string, columns: number) => {
  const { Text } = ui
  const paragraphs = splitText(block.context)

  return [...paragraphs, null].flatMap((paragraph, index) => [
    // A cache entry made before figures existed has none.
    ...(block.figures ?? []).flatMap((figure, position) =>
      Math.min(figure.at, paragraphs.length) === index
        ? [figureNode(ui, figure, `figure:${position}${suffix}`, columns)]
        : [],
    ),
    ...(paragraph === null || index < from
      ? []
      : [<Text key={`context:${index}${suffix}`} wrap="wrap">{printable(paragraph)}</Text>]),
  ])
}

const reasonNode = (ui: BoardUi, block: QuestionBlock | null) => {
  const { Box, Text } = ui
  const reasons = reasonsOf(block)

  return (
    reasons.length > 0 && (
      <Box flexDirection="column" minWidth={0}>
        <Text weight="semibold">Why this recommendation</Text>
        {reasons.map((reason, index) => (
          <Text key={`reason:${index}`} wrap="wrap">{printable(reason)}</Text>
        ))}
      </Box>
    )
  )
}

// Where the question comes from and what it waits on.
const sourceNode = (ui: BoardUi, question: PendingQuestion, block: QuestionBlock | null) => {
  const { Box, Text } = ui
  const mission = missionOf(question.file)
  const waits = block?.waits ?? null

  return (
    (mission !== null || waits !== null || question.file !== null) && (
      <Box flexDirection="column" minWidth={0}>
        {mission !== null && <Text {...roleProps(ui, 'caption')}>{`Mission ${mission}`}</Text>}
        {waits !== null && <Text {...roleProps(ui, 'caption')} wrap="wrap">{`Waits on: ${waits}`}</Text>}
        {question.file !== null && (
          <Text {...roleProps(ui, 'id')} dimColor wrap="wrap">{`• ${question.file}`}</Text>
        )}
      </Box>
    )
  )
}

// What the open card does not show yet, unfolded in place. Absent when there is
// nothing to add; a question without a block keeps it until the other notes
// files have been searched.
const moreContext = (context: BoardContext, question: PendingQuestion, block: QuestionBlock | null) => {
  const { ui, board, actions } = context
  const { Box, Text } = ui
  const hasMore =
    block === null
      ? board.light?.questions?.isScanned !== true
      : splitText(block.context).length > 1 ||
        (block.figures ?? []).length > 0 ||
        reasonsOf(block).length > 0 ||
        block.waits !== null
  if (!hasMore) {
    return null
  }
  const isOpen = board.view.toggled.includes(contextKey(question.id))

  return (
    <Box flexDirection="column" gap={air(ui, 0.5)} minWidth={0}>
      {FoldHeader(ui, {
        keyName: `open:question:${question.id}`,
        open: isOpen,
        label: isOpen ? 'Less context' : 'More context',
        onPress: () => actions.showContext(question.id),
      })}
      {isOpen &&
        (block === null ? (
          <Text dimColor>Searching the notes…</Text>
        ) : (
          <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
            <Box flexDirection="column" gap={air(ui, 0.5)} minWidth={0}>
              {contextNodes(ui, block, 1, '', context.columns)}
            </Box>
            {reasonNode(ui, block)}
            {sourceNode(ui, question, block)}
          </Box>
        ))}
    </Box>
  )
}

// The one question shown in full.
const openCard = (context: BoardContext, question: PendingQuestion, block: QuestionBlock | null) => {
  const { ui } = context
  const { Box, Text } = ui
  const parts = answerParts(context, question, block, '')
  const first = splitText(block?.context)[0]

  return Card(ui, {
    box: stateBox(ui, parts.chosen !== undefined || parts.isSent ? 'progress' : 'waiting'),
    children: (
      <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
        <Box flexDirection="column" gap={air(ui, 0.3)} minWidth={0}>
          <Box flexDirection="row" justifyContent="space-between" gap={1} minWidth={0}>
            <Text {...roleProps(ui, 'caption')}>{question.id}</Text>
            {parts.stateLine}
          </Box>
          <Text {...roleProps(ui, 'heading')} wrap="wrap">{question.title}</Text>
          {block === null ? (
            <Text {...roleProps(ui, 'secondary')} wrap="wrap">
              No block found for this question: answer in your own words.
            </Text>
          ) : (
            first !== undefined && <Text {...roleProps(ui, 'secondary')} wrap="wrap">{printable(first)}</Text>
          )}
        </Box>
        {moreContext(context, question, block)}
        {block !== null && block.options.length > 0 && optionList(context, question, block, parts, '')}
        {parts.own}
        {!parts.isSent && freeInput(context, question, '')}
      </Box>
    ),
  })
}

// A question not open: one row that opens it.
const questionRow = (context: BoardContext, question: PendingQuestion, block: QuestionBlock | null) => {
  const { ui, actions } = context
  const { Box, Text, Button } = ui
  const parts = answerParts(context, question, block, '')
  const keyName = `focus:${question.id}`
  const onPress = () => actions.focusQuestion(question.id)
  const id = <Text {...roleProps(ui, 'caption')}>{question.id}</Text>
  const text = (
    <Box
      flexDirection="row"
      flexWrap="wrap"
      justifyContent="space-between"
      columnGap={2}
      flexGrow={1}
      flexShrink={1}
      minWidth={0}
    >
      <Box flexShrink={1} minWidth={0}>
        <Text wrap="wrap">{question.title}</Text>
      </Box>
      {parts.stateLine}
      {parts.words !== null && <Text {...roleProps(ui, 'caption')} wrap="wrap">{parts.words}</Text>}
    </Box>
  )
  const row = (
    <Box flexDirection="row" gap={1} minWidth={0}>
      <Box flexShrink={0}>{id}</Box>
      {text}
    </Box>
  )
  if (!lookOf(ui).hasCard) {
    return (
      <Box flexDirection="row" gap={1} minWidth={0}>
        <Box flexShrink={0}>
          <Button key={keyName} plain onPress={onPress}>{id}</Button>
        </Box>
        {text}
      </Box>
    )
  }

  return (
    <Button key={keyName} plain onPress={onPress}>
      {isDesktop(ui)
        ? Card(ui, {
            box: {
              ...stateBox(ui, parts.chosen !== undefined || parts.isSent ? 'progress' : 'waiting'),
              paddingY: 0.7,
            },
            children: row,
          })
        : row}
    </Button>
  )
}

// `Done`: the Board sent an answer for a question that has left the pending list.
const answeredLine = (one: AnsweredQuestion, items: OutboxItem[]) =>
  `${one.id} ${one.answer}${one.date === null ? '' : ` · ${one.date}`}${sendOf(items, one.id) === undefined ? '' : ' · Done'}`

export const renderQuestions = (context: BoardContext) => {
  const { ui, board, actions, columns } = context
  const { Box, Text } = ui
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
  const { pending, startedAt } = questions
  const picks = board.answer.picks ?? []
  const open = openQuestionId(board.view.question, pending, picks, items, startedAt)
  const total = pending.length
  const done = pending.filter(one => !isUnanswered(one.id, picks, items, startedAt)).length

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      <Box flexDirection="column" gap={air(ui, 0.7)} minWidth={0}>
        <Box flexDirection="row" flexWrap="wrap" justifyContent="space-between" columnGap={2} minWidth={0}>
          <Text {...roleProps(ui, 'heading')}>
            {total === 0 ? 'No question for you' : `${total} ${total === 1 ? 'question' : 'questions'} for you`}
          </Text>
          {total >= 2 && <Text {...roleProps(ui, 'caption')}>{`${done} of ${total} answered`}</Text>}
        </Box>
        {total >= 2 && Gauge(ui, { percent: (done / total) * 100, ...widthOf(columns), state: 'progress' })}
      </Box>
      {total > 0 && (
        <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
          {pending.map(question => {
            const block = blockOf(questions, question)

            return (
              <Box key={`question:${question.id}`} flexDirection="column" minWidth={0}>
                {question.id === open
                  ? openCard(context, question, block)
                  : questionRow(context, question, block)}
                {warnings(context, question.id)}
              </Box>
            )
          })}
        </Box>
      )}
      <Box flexDirection="column" minWidth={0}>
        {waiting > 0 && <Text color="success" wrap="wrap">{counterText(waiting)}</Text>}
        {sendFoot(
          context,
          '',
          pending.map(one => one.id),
          recommended >= 2
            ? Action(ui, {
                keyName: 'choose:recommended',
                label: 'Choose all recommended',
                onPress: () => actions.chooseRecommended(),
              })
            : null,
        )}
      </Box>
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

// The `toggled` key of a question whose context is unfolded in the list.
export const contextKey = (id: string) => `context:${id}`

const SVG_LIMIT = 131_072

// Whether a figure source may reach `Svg`: checked before the call, never
// after. A figure needs no link, no script and no embedded document.
export const isSafeSvg = (source: string) =>
  /^\s*<svg/.test(source) &&
  source.length <= SVG_LIMIT &&
  !/<script|<foreignObject|href\s*=|data:/i.test(source)

// The size the markup gives itself, or the one a browser gives an image without any.
export const sizeOfSvg = (source: string) => {
  const head = /<svg\b[^>]*>/.exec(source)?.[0] ?? ''
  const own = (name: string) =>
    Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`).exec(head)?.[1])
  const box = /\sviewBox\s*=\s*["']([^"']*)["']/.exec(head)?.[1]?.trim().split(/[\s,]+/).map(Number) ?? []
  const [, , across = 0, down = 0] = box
  const [boxWidth, boxHeight]: [number, number] = across > 0 && down > 0 ? [across, down] : [300, 150]
  const [width, height] = [own('width'), own('height')]
  if (width > 0) {
    return { width, height: height > 0 ? height : (width * boxHeight) / boxWidth }
  }

  return height > 0
    ? { width: (height * boxWidth) / boxHeight, height }
    : { width: boxWidth, height: boxHeight }
}

const figureNode = (ui: BoardUi, figure: QuestionFigure, key: string, columns: number) => {
  const { Box, Text, Code } = ui
  if (figure.kind === 'svg') {
    const size = sizeOfSvg(figure.source)

    return hasSvg(ui) && isSafeSvg(figure.source) ? (
      Picture(
        ui,
        { source: figure.source, alt: figure.alt, ...fitted(size.width, size.height, innerOf(ui, columns).pixels) },
        key,
      )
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
  const { ui, board } = context
  const { Box, Text } = ui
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
  const parts = answerParts(context, question, block, ':detail')
  const figures = block?.figures ?? []

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      <Box flexDirection="column" minWidth={0}>
        <Box flexDirection="row" gap={1} minWidth={0}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text {...roleProps(ui, 'title')} wrap="wrap">{`${question.id} ${block?.title ?? question.title}`}</Text>
          </Box>
          <Box flexShrink={0} alignSelf="flex-start">
            {pillOf(ui, parts.state)}
          </Box>
        </Box>
        {parts.stateLine}
      </Box>
      {block === null ? (
        <Box flexDirection="column" minWidth={0}>
          <Text wrap="wrap">{question.title}</Text>
          <Text dimColor wrap="wrap">No block found for this question: answer in your own words.</Text>
        </Box>
      ) : (
        <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
          {(block.context !== '' || figures.length > 0) &&
            Card(ui, {
              children: (
                <Box flexDirection="column" minWidth={0}>
                  <Text weight="semibold">Why it is asked</Text>
                  {contextNodes(ui, block, 0, ':detail', context.columns)}
                </Box>
              ),
            })}
          {block.options.length > 0 && optionList(context, question, block, parts, ':detail')}
          {reasonNode(ui, block)}
        </Box>
      )}
      {!parts.isSent && freeInput(context, question, ':detail')}
      {parts.own}
      {sendFoot(context, ':detail')}
      {lineActions(context, ':detail', held => held.includes(question.id))}
      {sourceNode(ui, question, block)}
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
