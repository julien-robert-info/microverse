// The history of the missions, from text alone: no engine call, no `.tsx`
// import, so that plain Node can run this module on real notes.
import type {
  AnswerLine,
  HistoryClaim,
  HistoryEntry,
  HistoryMerge,
  HistoryPlaces,
  HistoryRow,
  NoteFacts,
} from '../../types/board'
import { group } from './groups'

export const MAIN_NOTES = /^[A-Z]{1,4}\d+[A-Za-z0-9-]*\.md$/
export const MERGE_CAP = 500
export const NOTES_CAP = 200
// Merges, or commits, shown by a project that records no mission.
export const RECENT_SHOWN = 20
export const PASS_FILES = 25

const IDS = /(?<![A-Za-z0-9-])[A-Z]{1,4}\d+[A-Za-z0-9-]*/g
const FENCE = /^\s*(```|~~~)/
const OPEN_BOX = /^\s*[-*+]\s+\[ \]/
// Kind a: the line states the merge and its day.
const MERGED =
  /^\s*(?:[-*+]\s+)?(?:\*\*)?Merged(?:\*\*)?:(?:\*\*)?\s*`?([0-9a-f]{7,40})(?![0-9A-Za-z])`?.*?(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)/
// Kind c: older notes say it in a sentence, in French or in English.
const SAID = /(?:fusionn|merg[eé])[^\n]{0,60}?`([0-9a-f]{7,40})`/giu

export const familyOf = (id: string) => /^[A-Za-z]+\d+/.exec(id)?.[0] ?? id

const dayOf = (day: string) => {
  const time = Date.parse(`${day}T00:00:00Z`)

  return Number.isFinite(time) && new Date(time).toISOString().startsWith(day) ? time : null
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// The H1 of `notes/<id>.md` without its `# <id> — ` lead, or null when the file
// is absent, has no H1, or the H1 does not start with the id.
export const titleOf = (id: string, raw: string | undefined): string | null => {
  // Not split into lines: a note can be long, and every row of every draw asks.
  const heading = raw?.match(/^#[^\S\r\n].*$/m)?.[0]
  if (heading === undefined) {
    return null
  }
  const lead = new RegExp(`^#\\s*${escaped(id)}(?:\\s*[—–:-]\\s*|\\s+)`)
  if (!lead.test(heading)) {
    return null
  }
  const title = heading.replace(lead, '').trim()

  return title === '' ? null : title
}

// The output of `git log --format=%H%x09%ct%x09%s`, newest first. Null when a
// line is not of that shape: a list with holes would pass for the whole one.
export const parseMerges = (stdout: string): HistoryMerge[] | null => {
  const merges: HistoryMerge[] = []
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') {
      continue
    }
    const [hash = '', seconds, ...subject] = line.replace(/\r$/, '').split('\t')
    if (!/^[0-9a-f]{40,64}$/.test(hash) || !/^\d+$/.test(seconds ?? '') || subject.length === 0) {
      return null
    }
    merges.push({ hash, at: Number(seconds) * 1000, subject: subject.join(' ') })
  }

  return merges
}

// The facts of a main notes file, small enough to keep in state.
export const factsOf = (id: string, raw: string, stamp: string, changedAt: number): NoteFacts => {
  const claims: HistoryClaim[] = []
  const mentions: NoteFacts['mentions'] = []
  let hasOpenBox = false
  let fence = false
  for (const line of raw.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      fence = !fence
      continue
    }
    if (fence) {
      continue
    }
    hasOpenBox ||= OPEN_BOX.test(line)
    const named = line.match(IDS) ?? []
    const sub = named.find(one => one !== id && familyOf(one) === familyOf(id)) ?? null
    const merged = MERGED.exec(line)
    if (merged !== null && dayOf(group(merged, 2)) !== null) {
      claims.push({ hash: group(merged, 1), at: dayOf(group(merged, 2)), sub })
    }
    for (const said of line.matchAll(SAID)) {
      mentions.push({ hash: group(said, 1).toLowerCase(), named, sub })
    }
  }

  return {
    stamp,
    changedAt,
    title: titleOf(id, raw),
    hasOpenBox,
    claims,
    // Older notes only: a `Merged:` line speaks for the whole file.
    mentions: claims.length === 0 ? mentions : [],
    isUnread: false,
  }
}

export const unreadFacts = (stamp: string, changedAt: number): NoteFacts => ({
  stamp,
  changedAt,
  title: null,
  hasOpenBox: false,
  claims: [],
  mentions: [],
  isUnread: true,
})

// Both sides have 7 characters or more; two merges under one prefix prove
// nothing.
const mergeOf = (merges: HistoryMerge[], hash: string) => {
  const found = merges.filter(merge => hash.length >= 7 && merge.hash.startsWith(hash))

  return found.length === 1 ? found[0] : undefined
}

export type PlaceInput = {
  // By file name.
  notes: Record<string, NoteFacts>
  // Null: git was not read.
  merges: HistoryMerge[] | null
  rows: HistoryRow[]
  // Every file was read, and git answered or failed.
  isComplete: boolean
  // Whether `isMerged` of the rows can be trusted.
  isJudged: boolean
}

const ANSWER_LINE = /^[-*]\s+(Q\d+(?:\([^)]*\)|[^:(])*):\s*(.*)$/
const QUESTION = /\bQ\d+\b/g

// The lines `- Q<n> (notes/<X>.md) : <answer>`. Questions are counted outside
// parentheses: an answer or a remark may name others. An indented line carries
// its answer on.
export const parseAnswers = (text: string): AnswerLine[] => {
  const lines: AnswerLine[] = []
  let last: AnswerLine | null = null
  for (const line of text.split(/\r?\n/)) {
    const found = ANSWER_LINE.exec(line)
    if (found !== null) {
      const head = group(found, 1)
      const answer = group(found, 2)
      const numbers = head.replace(/\([^)]*\)/g, ' ').match(QUESTION) ?? []
      last = {
        numbers,
        file: /\([^)]*?\bnotes\/([^\s,;)`]+\.md)[^)]*\)/.exec(head)?.[1] ?? null,
        text: numbers.length === 1 ? answer.trim() : null,
      }
      lines.push(last)
    } else if (last !== null && /^\s+\S/.test(line)) {
      if (last.text !== null) {
        last.text = `${last.text}\n${line.trim()}`
      }
    } else {
      last = null
    }
  }

  return lines
}

// The proofs and refusals shared by the groups and by the merges of one mission.
const attributionOf = ({ notes, merges, rows, isComplete, isJudged }: PlaceInput) => {
  const files = Object.entries(notes)
    .filter(([name]) => MAIN_NOTES.test(name))
    .map(([name, facts]) => ({ id: name.slice(0, -3), facts }))
  const stems = new Set(files.map(file => file.id))
  // A row named as a notes file is that mission's, even when its hyphen makes
  // the table's parser read it as a range.
  const single = rows.filter(row => !row.isRange || stems.has(row.id))
  const withRow = new Set(single.map(row => row.id))
  const families = new Set([...stems, ...single.map(row => row.id)].map(familyOf))
  const known = merges ?? []

  const claimants = new Map<string, Set<string>>()
  const claim = (hash: string, id: string) => {
    const merge = mergeOf(known, hash)
    if (merge !== undefined) {
      claimants.set(merge.hash, (claimants.get(merge.hash) ?? new Set()).add(id))
    }
  }
  const cited = new Set<string>()
  for (const row of rows) {
    if (!row.isMerged) {
      continue
    }
    for (const hash of row.hashes) {
      const merge = mergeOf(known, hash)
      if (merge !== undefined) {
        cited.add(merge.hash)
      }
      if (withRow.has(row.id)) {
        claim(hash, row.id)
      }
    }
  }

  // Kind c needs every claimant: a file not read yet may be a second one, and
  // so may a row while git has not said whether it is merged.
  const isLinkable = isComplete && merges !== null && (isJudged || rows.length === 0)
  // A sentence or a subject that names Ids without this mission speaks of it
  // only through children that have no notes of their own. After a digit, one
  // more digit makes another number (E33 is no child of E3). A name of no known
  // family is a label such as a rule number, not an Id.
  const isChild = (name: string, id: string) =>
    name.length > id.length && name.startsWith(id) && !(/\d$/.test(id) && /\d/.test(name[id.length] ?? ''))
  const isAboutAnother = (named: string[], id: string) =>
    !named.includes(id) &&
    !named.filter(name => families.has(familyOf(name))).every(name => isChild(name, id) && !stems.has(name))
  const said = files.map(({ id, facts }) => ({
    id,
    facts,
    mentions: facts.mentions.filter(mention => {
      const merge = mergeOf(known, mention.hash)

      return (
        merge !== undefined &&
        mention.named.every(name => !families.has(familyOf(name)) || familyOf(name) === familyOf(id)) &&
        !isAboutAnother(mention.named, id) &&
        !isAboutAnother(merge.subject.match(IDS) ?? [], id)
      )
    }),
  }))
  for (const { id, facts, mentions } of said) {
    for (const one of [...facts.claims, ...mentions]) {
      claim(one.hash, id)
    }
  }

  // Kind b, for the detail of one mission: a merged row's own hashes. A hash
  // that is no merge read is a result only when the row has no other.
  const rowProofs = (id: string) => {
    const found: HistoryClaim[] = []
    const unknown: HistoryClaim[] = []
    for (const row of rows.filter(one => one.id === id && one.isMerged)) {
      for (const hash of row.hashes) {
        const merge = mergeOf(known, hash)
        if (merge === undefined) {
          unknown.push({ hash, at: null, sub: null })
          continue
        }
        const named = merge.subject.match(IDS) ?? []
        // A range row speaks for all the missions it lists.
        if (!withRow.has(id) || !isAboutAnother(named, id)) {
          found.push({ hash, at: null, sub: named.find(name => name !== id && isChild(name, id)) ?? null })
        }
      }
    }
    const isAnyMerge = rows.some(
      row => row.id === id && row.isMerged && row.hashes.some(hash => mergeOf(known, hash) !== undefined),
    )

    return isAnyMerge ? found : unknown
  }

  const linkedOf = (id: string, proofs: HistoryClaim[]): HistoryEntry['merges'] => {
    const file = said.find(one => one.id === id)
    const all = [
      ...(file?.facts.claims ?? []),
      ...(isLinkable
        ? (file?.mentions ?? [])
            .filter(mention => [...(claimants.get(mergeOf(known, mention.hash)!.hash) ?? [])].every(one => one === id))
            .map(mention => ({ hash: mention.hash, at: null, sub: mention.sub }))
        : []),
      ...proofs,
    ]
    const linked: HistoryEntry['merges'] = []
    for (const proof of all) {
      const merge = mergeOf(known, proof.hash)
      const hash = merge?.hash ?? proof.hash
      const same = linked.find(one => one.hash === hash)
      if (same !== undefined) {
        same.sub ??= proof.sub
        continue
      }
      linked.push({
        hash,
        at: merge?.at ?? proof.at,
        sub: proof.sub,
        isKnown: merges === null ? null : merge !== undefined,
      })
    }

    return linked.sort((one, other) => (other.at ?? 0) - (one.at ?? 0))
  }

  return { single, withRow, known, claimants, cited, isLinkable, said, rowProofs, linkedOf }
}

// The merges attributed to a mission, latest first, with or without a row.
export const mergesById = (input: PlaceInput) => {
  const { rowProofs, linkedOf } = attributionOf(input)

  return (id: string) => linkedOf(id, rowProofs(id))
}

// Where each mission without a row of its own goes, and the merges none claims.
export const placeHistory = (input: PlaceInput): HistoryPlaces => {
  const { isComplete, isJudged } = input
  const { single, withRow, known, claimants, cited, isLinkable, said, linkedOf } = attributionOf(input)

  const places: HistoryPlaces = { finished: [], open: [], none: [], others: [] }
  for (const { id, facts } of said) {
    if (withRow.has(id)) {
      continue
    }
    const linked = linkedOf(id, [])
    const entry: HistoryEntry = {
      id,
      title: facts.title,
      changedAt: facts.changedAt,
      merges: linked,
      at: linked[0]?.at ?? null,
      isUnread: facts.isUnread,
    }
    const family = single.filter(row => familyOf(row.id) === familyOf(id))
    if (linked.length > 0 && !facts.hasOpenBox) {
      places.finished.push(entry)
    } else if (facts.hasOpenBox || (linked.length === 0 && isJudged && family.some(row => !row.isMerged))) {
      places.open.push(entry)
    } else if (isComplete && (isJudged || family.length === 0)) {
      places.none.push(entry)
    }
  }
  places.finished.sort((one, other) => (other.at ?? 0) - (one.at ?? 0))
  places.open.sort((one, other) => other.changedAt - one.changedAt)
  places.none.sort((one, other) => other.changedAt - one.changedAt)
  if (isLinkable) {
    places.others = known.filter(merge => !claimants.has(merge.hash) && !cited.has(merge.hash))
  }

  return places
}
