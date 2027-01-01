import type { EngineInterface } from 'claude-code'

import type {
  AnswersRead,
  History,
  MissionRow,
  MissionsHeavy,
  MissionsLight,
  NoteType,
  NotesFile,
  NotesItem,
  NotesSummary,
  OpenedNotes,
  RowFolder,
} from '../../types/board'
import { group } from './groups'
import {
  MAIN_NOTES,
  MERGE_CAP,
  NOTES_CAP,
  PASS_FILES,
  RECENT_SHOWN,
  factsOf,
  parseAnswers,
  parseMerges,
  unreadFacts,
} from './history'
import { at } from './sensors'

type Engine = EngineInterface

const STATE_FILE = 'CLAUDE.local.md'
const NOTES_FILE = 'NOTES.local.md'
const NOTES_DIR = 'notes'
const ANSWERS_FILE = 'answered-questions.md'
// `$.fs.read` refuses more than this.
const READ_LIMIT = 4 * 1024 * 1024
const BRANCH_PREFIXES = /^(?:feat|fix|docs|chore|refactor|test|perf)\//
const GIT_ENV = { GIT_OPTIONAL_LOCKS: '0' }
const TITLE_CUT = 60
const ITEM_CUT = 280
const MAX_HASHES = 80

// `\b` does not see accented letters: the edges are explicit.
const word = (source: string) =>
  new RegExp(`(?<![\\p{L}])(?:${source})(?![\\p{L}])`, 'iu')

// Tried in this order; the first match gives the type of a heading.
const VOCABULARY: [NoteType, RegExp][] = [
  ['brief', word('brouillons? de brief|draft brief|briefs?')],
  ['decided', word('d[ée]cid[ée]e?s?|decided')],
  ['measures', word('mesures?|constats?|measure(?:ment)?s?')],
  ['risks', word('risques?|d[ée]fauts?|risk(?:y|s)?|defects?')],
  ['open', word('points? ouverts?|questions?|[àa] confirmer|open points?|to confirm')],
  ['verified', word('r[ée]sultats?|essais|v[ée]rifi[ée]e?s?|verified|results?|trials?')],
]

export const NOTE_TYPES: NoteType[] = [
  'decided',
  'measures',
  'risks',
  'open',
  'verified',
  'brief',
  'other',
]

const typeOfTitle = (title: string): NoteType | null =>
  VOCABULARY.find(([, pattern]) => pattern.test(title))?.[0] ?? null

const plain = (text: string) =>
  text.replace(/[`*_]/g, '').replace(/\s+/g, ' ').trim()

const cut = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text

const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map(cell => cell.trim())

const ticks = (text: string): string[] =>
  [...text.matchAll(/`([^`]+)`/g)].map(match => group(match, 1).trim())

const ID = /^[A-Za-z]+\d+[A-Za-z0-9]*$/
const RANGE = /^[A-Za-z]+\d+[A-Za-z0-9]*(?:\s*(?:[-–,]|et)\s*[A-Za-z]*\d+[A-Za-z0-9]*)+$/

const sectionsCited = (text: string): string[] => {
  const numbers: string[] = []
  for (const match of text.matchAll(/NOTES\s*§§?\s*(\d+)(?:\s*[-–]\s*(\d+))?/g)) {
    const first = Number(match[1])
    const last = match[2] === undefined ? first : Math.min(Number(match[2]), first + 30)
    for (let number = first; number <= last; number += 1) {
      numbers.push(String(number))
    }
  }

  return numbers
}

// An absolute path, between backticks or free of spaces. The lookbehinds leave
// out URLs, relative paths and `~/`.
const FOLDER =
  /`((?:[A-Za-z]:[\\/]|\/)[^`]*)`|((?<![\p{L}\p{N}])[A-Za-z]:[\\/][^\s`()|,;"'<>]*|(?<![\p{L}\p{N}_:.~…>*\/\\`-])\/[^\s`()|,;"'<>]*)/gu

const foldersCited = (line: string): RowFolder[] => {
  const folders: RowFolder[] = []
  for (const match of line.matchAll(FOLDER)) {
    // `file:///D:/x` is a URL, not the drive path it ends with.
    if (line.slice(0, match.index).endsWith(':///')) {
      continue
    }
    // One side of the `|` matched.
    const path = (match[1] ?? match[2] ?? '').replace(/\\/g, '/').replace(/[\/.:!?*\]}]+$/, '')
    // A root, a slash command and an elided path name no folder.
    if (path.includes('…') || !/^(?:[A-Za-z]:\/.|\/[^/]+\/.)/.test(path)) {
      continue
    }
    const after = line.slice((match.index ?? 0) + match[0].length)
    folders.push({ path, isSession: /^\s*\(session\b/i.test(after) })
  }

  return folders
}

// Rule E-1. The table is free text in a free language: a line is a mission
// when its first cell looks like an Id (or a range of Ids).
export const parseRows = (text: string): MissionRow[] => {
  const rows: MissionRow[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('|')) {
      continue
    }
    const cells = cellsOf(line)
    const id = cells[0]?.replace(/`/g, '') ?? ''
    const isRange = RANGE.test(id)
    if (cells.length < 2 || !(ID.test(id) || isRange)) {
      continue
    }
    const branch = ticks(cells[1] ?? '').find(token => BRANCH_PREFIXES.test(token)) ?? null
    const state = cells.slice(2).join(' | ')
    rows.push({
      id,
      isRange,
      branch,
      title: cut(plain(state), TITLE_CUT),
      hashes: ticks(line).filter(token => /^[0-9a-f]{7,40}$/.test(token)),
      sections: isRange ? [] : sectionsCited(line),
      cited: ticks(line).filter(token => BRANCH_PREFIXES.test(token)),
      folders: foldersCited(line),
    })
  }

  return rows
}

const headingOf = (line: string) => /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)

const FENCE = /^\s*(```|~~~)/
const MARKER = /^<!--\s*summary:\s*(\d{4})-(\d{2})-(\d{2})\s*-->$/

// The headings outside code blocks.
const headingsOf = (lines: string[]) => {
  let fence = false
  const headings: { index: number; level: number; title: string }[] = []
  lines.forEach((line, index) => {
    if (FENCE.test(line)) {
      fence = !fence
    }
    const heading = fence ? null : headingOf(line)
    if (heading !== null) {
      headings.push({ index, level: group(heading, 1).length, title: group(heading, 2) })
    }
  })

  return headings
}

const isDay = (year: number, month: number, date: number) => {
  const at = new Date(Date.UTC(year, month - 1, date))

  return at.getUTCMonth() === month - 1 && at.getUTCDate() === date
}

// The summary is found by its marker, not by its title, which is in the language
// of the notes: the `##` section whose first line with text is a dated comment.
const summarySpan = (lines: string[]) => {
  const headings = headingsOf(lines)
  for (const [position, heading] of headings.entries()) {
    if (heading.level !== 2) {
      continue
    }
    let marker = heading.index + 1
    while (marker < lines.length && lines[marker]?.trim() === '') {
      marker += 1
    }
    const match = MARKER.exec(lines[marker]?.trim() ?? '')
    if (match === null || !isDay(Number(match[1]), Number(match[2]), Number(match[3]))) {
      continue
    }
    const next = headings.slice(position + 1).find(one => one.level <= 2)

    return {
      start: heading.index,
      body: marker + 1,
      end: next?.index ?? lines.length,
      date: `${match[1]}-${match[2]}-${match[3]}`,
    }
  }

  return null
}

export const withoutSummary = (markdown: string) => {
  const lines = markdown.split(/\r?\n/)
  const span = summarySpan(lines)

  return span === null
    ? markdown
    : [...lines.slice(0, span.start), ...lines.slice(span.end)].join('\n')
}

export const summaryOf = (markdown: string): NotesSummary | null => {
  const lines = markdown.split(/\r?\n/)
  const span = summarySpan(lines)
  if (span === null) {
    return null
  }
  const parts: { title: string; lines: string[] }[] = [{ title: '', lines: [] }]
  let fence = false
  let isOpen = false
  for (const line of lines.slice(span.body, span.end)) {
    if (FENCE.test(line)) {
      fence = !fence
      isOpen = false
      continue
    }
    if (fence) {
      continue
    }
    const heading = headingOf(line)
    if (heading !== null && group(heading, 1).length === 3) {
      parts.push({ title: plain(group(heading, 2)), lines: [] })
      isOpen = false
      continue
    }
    const trimmed = line.trim()
    if (trimmed === '') {
      isOpen = false
      continue
    }
    // `parts` starts with one part: the fallback is never reached.
    const own = parts[parts.length - 1]?.lines ?? []
    // The bullet goes first: `plain` would take a `*` bullet for emphasis.
    const bullet = /^[-*+]\s+/.exec(trimmed)
    const text = plain(trimmed.slice(bullet?.[0].length ?? 0))
    if (bullet !== null) {
      own.push(`• ${text}`)
    } else if (isOpen && !/^\d+[.)]\s/.test(trimmed)) {
      own[own.length - 1] += ` ${text}`
    } else {
      own.push(text)
    }
    isOpen = true
  }

  return parts.some(part => part.lines.length > 0)
    ? {
        date: span.date,
        parts: parts
          .filter(part => part.title !== '' || part.lines.length > 0)
          .map(part => ({ title: part.title, text: part.lines.join('\n') })),
      }
    : null
}

// D4-1: one item per `##` or `###` heading, the first paragraph under it. A
// heading the vocabulary does not know takes the type of the heading it sits
// under, and is `other` when none is classified. A heading with no text of its
// own and sub-headings below is a container, not an item.
export const itemsOf = (markdown: string): NotesItem[] => {
  const lines = markdown.split(/\r?\n/)
  const items: NotesItem[] = []
  const parents: { level: number; type: NoteType | null }[] = []
  const headings = headingsOf(lines)
  headings.forEach((heading, position) => {
    while (parents.length > 0 && (parents[parents.length - 1]?.level ?? 0) >= heading.level) {
      parents.pop()
    }
    const own = typeOfTitle(heading.title)
    const inherited = [...parents].reverse().find(parent => parent.type !== null)?.type ?? null
    parents.push({ level: heading.level, type: own })
    if (heading.level !== 2 && heading.level !== 3) {
      return
    }
    const next = headings[position + 1]
    const body = lines.slice(heading.index + 1, next?.index ?? lines.length)
    const first = body.findIndex(line => line.trim() !== '')
    const paragraph: string[] = []
    if (first >= 0) {
      for (const line of body.slice(first)) {
        if (line.trim() === '') {
          break
        }
        paragraph.push(line.trim())
      }
    }
    const text = cut(plain(paragraph.join(' ')), ITEM_CUT)
    if (text === '' && next !== undefined && next.level > heading.level) {
      return
    }
    items.push({
      title: plain(heading.title),
      type: own ?? inherited ?? 'other',
      text,
    })
  })

  return items
}

// D4: the bullets of a section with no `###` that start with « Vérifié » or
// « Décidé » are items of those types.
const bulletItems = (markdown: string): NotesItem[] => {
  const items: NotesItem[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^[-*]\s+(?:\*\*)?(v[ée]rifi[ée]e?s?|d[ée]cid[ée]e?s?)(?![\p{L}])/iu.exec(line)
    if (match !== null) {
      const text = plain(line.replace(/^[-*]\s+/, ''))
      items.push({
        title: cut(text.split(/[:.]/)[0] ?? '', TITLE_CUT),
        type: /^v/i.test(group(match, 1)) ? 'verified' : 'decided',
        text: cut(text, ITEM_CUT),
      })
    }
  }

  return items
}

// The `## N.` sections of NOTES.local.md, by number.
export const sectionsOf = (markdown: string): Record<string, { title: string; body: string }> => {
  const sections: Record<string, { title: string; body: string }> = {}
  let current: string | null = null
  let fence = false
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
    }
    const heading = fence ? null : /^##\s+(\d+)\.?\s*(.*)$/.exec(line)
    if (heading !== null) {
      current = group(heading, 1)
      sections[current] = { title: plain(group(heading, 2)), body: '' }
    } else if (current !== null) {
      // `current` is only set along with its section.
      const section = sections[current]
      if (section !== undefined) {
        section.body += `${line}\n`
      }
    }
  }

  return sections
}

// A mission's summary is the one of its own notes file, never of a review.
export const summaryFor = (missions: MissionsLight, id: string) =>
  missions.notes[`${id}.md`]?.summary ?? null

const stampOf = (stat: { mtimeMs: number; size: number }) => `${stat.mtimeMs}:${stat.size}`

// `isMain`: the file is `notes/<Id>.md`, the one that may hold a summary.
const parseFile = (raw: string, stamp: string, isMain: boolean): NotesFile => ({
  stamp,
  raw,
  items: itemsOf(isMain ? withoutSummary(raw) : raw),
  summary: isMain ? summaryOf(raw) : null,
})

const noteFileOf = (name: string, id: string) =>
  name === `${id}.md` || (name.startsWith(`${id}.review-`) && name.endsWith('.md'))

// The notes files of one mission, `notes/<Id>.md` first.
export const filesOf = (missions: MissionsLight, id: string): string[] =>
  Object.keys(missions.notes)
    .filter(name => noteFileOf(name, id))
    .sort()

// Light sensor of the missions. The state file is read when its stamp changed,
// NOTES.local.md (111 KB and more) only when its stamp changed and a row cites
// one of its sections, each notes file when its own stamp changed.
export async function readMissions(
  $: Engine,
  root: string,
  previous: MissionsLight | undefined,
  agentIds: string[],
  failures: string[],
): Promise<MissionsLight> {
  const missions: MissionsLight = {
    stateStamp: previous?.stateStamp ?? null,
    rows: previous?.rows ?? [],
    notes: {},
    sections: previous?.sections ?? {},
    notesStamp: previous?.notesStamp ?? null,
    briefs: {},
  }
  const stateFile = at(root, STATE_FILE)
  try {
    const stat = await $.fs.stat(stateFile)
    const stamp = stampOf(stat)
    if (stamp !== previous?.stateStamp) {
      if (stat.size > READ_LIMIT) {
        throw new Error('file too large')
      }
      missions.rows = parseRows(String(await $.fs.read(stateFile)))
      missions.stateStamp = stamp
    }
  } catch (error) {
    if (!(await $.fs.exists(stateFile).catch(() => true))) {
      missions.rows = []
      missions.stateStamp = null
    } else {
      failures.push(`missions: ${String(error).replace(/\s+/g, ' ').slice(0, 80)}`)
    }
  }

  try {
    const entries = await $.fs
      .list(at(root, NOTES_DIR))
      .catch(() => [] as Awaited<ReturnType<Engine['fs']['list']>>)
    const wanted = missions.rows.filter(row => !row.isRange)
    for (const entry of entries) {
      if (entry.kind !== 'file' || !wanted.some(row => noteFileOf(entry.name, row.id))) {
        continue
      }
      const stamp = stampOf(entry)
      const old = previous?.notes[entry.name]
      // A value kept without the key predates the summary: read it again.
      if (old?.stamp === stamp && 'summary' in old) {
        missions.notes[entry.name] = old
      } else if (entry.size <= READ_LIMIT) {
        missions.notes[entry.name] = parseFile(
          String(await $.fs.read(at(root, `${NOTES_DIR}/${entry.name}`))),
          stamp,
          wanted.some(row => entry.name === `${row.id}.md`),
        )
      }
    }
  } catch (error) {
    failures.push(`missions notes: ${String(error).replace(/\s+/g, ' ').slice(0, 80)}`)
  }

  const cited = [...new Set(missions.rows.flatMap(row => row.sections))]
  if (cited.length === 0) {
    missions.sections = {}
    missions.notesStamp = null
  } else {
    try {
      const notesFile = at(root, NOTES_FILE)
      const stat = await $.fs.stat(notesFile)
      const stamp = stampOf(stat)
      const unchanged =
        stamp === previous?.notesStamp && cited.every(number => number in missions.sections)
      if (!unchanged && stat.size <= READ_LIMIT) {
        const all = sectionsOf(String(await $.fs.read(notesFile)))
        missions.sections = {}
        for (const number of cited) {
          const section = all[number]
          if (section !== undefined) {
            missions.sections[number] = {
              title: section.title,
              stamp,
              raw: section.body.trim(),
              items: [...itemsOf(section.body), ...bulletItems(section.body)],
              summary: null,
            }
          }
        }
        missions.notesStamp = stamp
      }
    } catch {
      // No NOTES.local.md: the rows still stand without their excerpts.
      missions.sections = {}
      missions.notesStamp = null
    }
  }

  for (const id of agentIds) {
    const branch = await briefBranch($, id)
    if (branch !== null) {
      missions.briefs[id] = branch
    }
  }

  return missions
}

// The merges of the base, newest first; `failed` rather than a short list when
// git or a line of its output cannot be trusted.
async function readMerges($: Engine, root: string, base: string) {
  try {
    const run = await $.process.run(
      ['git', 'log', '--first-parent', '--merges', '-n', String(MERGE_CAP + 1), '--format=%H%x09%ct%x09%s', base, '--'],
      { cwd: root, env: GIT_ENV },
    )
    const merges = run.exitCode === 0 && !run.isStdoutTruncated ? parseMerges(run.stdout) : null

    return merges === null
      ? null
      : { merges: merges.slice(0, MERGE_CAP), isCapped: merges.length > MERGE_CAP }
  } catch {
    return null
  }
}

// One pass of the history reading: the listing, the merges of `base` and at most
// PASS_FILES notes, so that a pass never waits for the whole. `base` is null
// while the status that names it is not read, and `isBaseLost` when it cannot be.
export async function readHistory(
  $: Engine,
  root: string,
  base: string | null,
  isBaseLost: boolean,
  light: MissionsLight | undefined,
  previous: History | null,
): Promise<History> {
  const earlier = previous?.root === root ? previous : null
  const history: History = {
    root,
    notes: earlier?.notes ?? {},
    pending: earlier?.pending ?? 0,
    merges: earlier?.merges ?? null,
    mergesFailed: isBaseLost,
    listFailed: false,
    isNotesCapped: earlier?.isNotesCapped ?? false,
    isMergesCapped: earlier?.isMergesCapped ?? false,
    opened: earlier?.opened ?? null,
    answers: earlier?.answers,
  }
  if (base !== null) {
    const read = await readMerges($, root, base)
    history.mergesFailed = read === null
    if (read !== null) {
      history.merges = read.merges
      history.isMergesCapped = read.isCapped
    }
  }

  const directory = at(root, NOTES_DIR)
  let entries: Awaited<ReturnType<Engine['fs']['list']>> = []
  try {
    entries = await $.fs.list(directory)
  } catch {
    // No notes folder is an empty history; a folder that cannot be listed is not.
    if (await $.fs.exists(directory).catch(() => true)) {
      history.listFailed = true

      return history
    }
  }
  const mains = entries
    .filter(entry => entry.kind === 'file' && MAIN_NOTES.test(entry.name))
    .sort((one, other) => other.mtimeMs - one.mtimeMs)
  history.isNotesCapped = mains.length > NOTES_CAP
  history.notes = {}
  const changed: typeof mains = []
  for (const entry of mains.slice(0, NOTES_CAP)) {
    const stamp = stampOf(entry)
    const old = earlier?.notes[entry.name]
    const held = light?.notes[entry.name]
    const id = entry.name.slice(0, -3)
    if (old !== undefined) {
      history.notes[entry.name] = old
    }
    if (old?.stamp === stamp) {
      continue
    }
    // The light reading already holds the text of the missions of the table.
    if (held?.stamp === stamp) {
      history.notes[entry.name] = factsOf(id, held.raw, stamp, entry.mtimeMs)
    } else if (entry.size > READ_LIMIT) {
      history.notes[entry.name] = unreadFacts(stamp, entry.mtimeMs)
    } else {
      changed.push(entry)
    }
  }
  // The files never read go first; a file that failed waits for the others.
  const rank = (name: string) => (history.notes[name] === undefined ? 0 : history.notes[name].stamp === '' ? 2 : 1)
  changed.sort((one, other) => rank(one.name) - rank(other.name))
  for (const entry of changed.slice(0, PASS_FILES)) {
    const id = entry.name.slice(0, -3)
    try {
      const raw = String(await $.fs.read(at(root, `${NOTES_DIR}/${entry.name}`)))
      history.notes[entry.name] = factsOf(id, raw, stampOf(entry), entry.mtimeMs)
    } catch {
      history.notes[entry.name] = unreadFacts('', entry.mtimeMs)
    }
  }
  history.pending = Math.max(0, changed.length - PASS_FILES)

  // A project with no mission shows its commits when it has no merge to show.
  // A failed merge read is not a project without merges.
  if (
    base !== null &&
    !history.mergesFailed &&
    history.merges?.length === 0 &&
    mains.length === 0 &&
    light !== undefined &&
    light.rows.length === 0
  ) {
    history.commits = await readCommits($, root, base)
  }

  return history
}

async function readCommits($: Engine, root: string, base: string) {
  try {
    const run = await $.process.run(
      ['git', 'log', '-n', String(RECENT_SHOWN), '--format=%H%x09%ct%x09%s', base, '--'],
      { cwd: root, env: GIT_ENV },
    )

    return run.exitCode === 0 && !run.isStdoutTruncated ? parseMerges(run.stdout) : null
  } catch {
    return null
  }
}

// The answers file, read again only once its stamp moved. It is looked up in the
// listing, so that only a file that is there and cannot be read is a failure.
export async function readAnswers(
  $: Engine,
  root: string,
  previous: AnswersRead | undefined,
): Promise<AnswersRead> {
  const failed: AnswersRead = { stamp: '', isFailed: true, lines: [] }
  const none: AnswersRead = { stamp: '', isFailed: false, lines: [] }
  const directory = at(root, NOTES_DIR)
  try {
    const entry = (await $.fs.list(directory)).find(one => one.kind === 'file' && one.name === ANSWERS_FILE)
    if (entry === undefined) {
      return none
    }
    const stamp = stampOf(entry)
    if (previous?.stamp === stamp && !previous.isFailed) {
      return previous
    }

    return entry.size > READ_LIMIT
      ? failed
      : { stamp, isFailed: false, lines: parseAnswers(String(await $.fs.read(at(root, `${NOTES_DIR}/${ANSWERS_FILE}`)))) }
  } catch {
    return (await $.fs.exists(directory).catch(() => true)) ? failed : none
  }
}

// The text of one mission the light reading does not hold, for its detail.
export async function readOpened($: Engine, root: string, id: string): Promise<OpenedNotes> {
  const opened: OpenedNotes = { id, isLoading: false, isMissing: false, files: {} }
  try {
    for (const entry of await $.fs.list(at(root, NOTES_DIR))) {
      if (entry.kind !== 'file' || !noteFileOf(entry.name, id) || entry.size > READ_LIMIT) {
        continue
      }
      opened.files[entry.name] = parseFile(
        String(await $.fs.read(at(root, `${NOTES_DIR}/${entry.name}`))),
        stampOf(entry),
        entry.name === `${id}.md`,
      )
    }
  } catch {
    opened.files = {}
  }
  opened.isMissing = opened.files[`${id}.md`] === undefined

  return opened
}

// The brief E33g captures under `brief:<agentId>`; absent until it is merged.
export async function briefBranch($: Engine, agentId: string): Promise<string | null> {
  try {
    const brief = (await $.store.get(`brief:${agentId}`)) as { branch?: unknown } | undefined

    return typeof brief?.branch === 'string' && brief.branch !== '' ? brief.branch : null
  } catch {
    return null
  }
}

// Heavy sensor of the missions: one `merge-base --is-ancestor` per cited hash
// that is not yet known to be an ancestor (an ancestor stays one), and the
// briefs of the runs the report lists.
export async function readFacts(
  $: Engine,
  root: string,
  base: string,
  rows: MissionRow[],
  runIds: string[],
  previous: MissionsHeavy | undefined,
): Promise<MissionsHeavy> {
  const facts: MissionsHeavy = { hashes: {}, briefs: { ...previous?.briefs } }
  const hashes = [...new Set(rows.flatMap(row => row.hashes))].slice(0, MAX_HASHES)
  for (const hash of hashes) {
    const known = previous?.hashes[hash]
    if (known?.ancestor === true) {
      facts.hashes[hash] = known
      continue
    }
    try {
      const run = await $.process.run(['git', 'merge-base', '--is-ancestor', hash, base], {
        cwd: root,
        env: GIT_ENV,
      })
      if (run.exitCode !== 0) {
        facts.hashes[hash] = { ancestor: false, at: null }
        continue
      }
      const shown = await $.process.run(['git', 'show', '-s', '--format=%ct', hash], {
        cwd: root,
        env: GIT_ENV,
      })
      const seconds = Number(shown.stdout.trim())
      facts.hashes[hash] = {
        ancestor: true,
        at: shown.exitCode === 0 && Number.isFinite(seconds) ? seconds * 1000 : null,
      }
    } catch {
      // A failed call leaves the hash unknown, not "not merged".
      if (known !== undefined) {
        facts.hashes[hash] = known
      }
    }
  }
  for (const id of runIds) {
    if (!(id in facts.briefs)) {
      const branch = await briefBranch($, id)
      if (branch !== null) {
        facts.briefs[id] = branch
      }
    }
  }

  return facts
}
