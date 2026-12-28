# State file contract

The Board and `orch-status` read `CLAUDE.local.md` at the project root. They
match fixed English tokens, whatever language the user writes in; free text
(titles, the state sentence) stays in the user's language. Keep the tokens
below exactly.

## Skeleton

```markdown
## Missions

| Id | Branch | State |
| --- | --- | --- |

## Questions

## Resume
```

## Missions

- Heading `## Missions`; header row `| Id | Branch | State |`.
- First cell: the Id alone, letters then digits (`M1`), or a range (`M1-M3`).
  Never a title there: `M1 Feed schema` is not read as a mission. Put the title
  in the state cell.
- Second cell: the branch in backticks, starting with `feat/`, `fix/`, `docs/`,
  `chore/`, `refactor/`, `test/` or `perf/`. Any other branch is shown but not
  linked.
- State cell: one sentence (state, commit, what waits), with the merged commit
  as a backticked hash of 7 to 40 hex characters.
- Optional: `NOTES § N` in the row links it to the `## N.` heading of
  `NOTES.local.md`; without such headings it links nothing.
- A mission's notes file is `notes/<Id>.md` or `notes/<Id>.review-<n>.md`; any
  other name is not attached to the mission.

Example row, added under the header (never part of the skeleton):

```text
| M1 | `feat/example` | merged `abc1234` |
```

A mission run by a session of the app in another repository has no branch here:
the branch cell is `—` and the state reads
`session <name> (local_…) in <folder>: <step>`; on return, the hash of the other
repository followed by "(other repository)". See `sessions.md`.

```text
| E12 | — | session cache-work (local_0a1b2c) in D:\work\other-repo: review under way |
| E12 | — | merged `abc1234` (other repository) |
```

The Board shows such a row under design and never as merged (its hash is not in
this repository).

## Questions

- Exactly one `## Questions` heading. It must be the first heading of the file
  whose text contains "question": a line such as `Pending questions:` without
  a heading is ignored.
- The section holds only bullets, ended by the next heading:
  `- Q<n> (notes/<file>.md) : <title>`. The file is read through the path in the
  bullet. `Pending:` may prefix a pending bullet.
- An answered question moves to one bullet starting with `Answered`:
  `- Answered: Q1 a, Q2 b (2026-01-01)`.
- The block format of a question in the notes file is in `questions.md` (§ 3),
  next to this file.

## Resume

The `## Resume` heading holds free text to restart from. `orch-status` shows the
sections whose title starts with missions, questions, resume or reprise. Keep
the whole state file under 80 lines and 6 KB: `context-guard` warns past either.

## Paused launches

A line `Launches: paused since <date>`, anywhere in the file, means the user
paused launches (the Board's `Pause` button, or in any words): start no agent,
let the running ones finish and handle their reports. Remove the line when the
user resumes. The Board shows `Resume` while it is there.

## Open items

Leftovers are boxes in the notes (`orch-open --syntax`). Cite each followed
`[ ]` or `[?]` Id in its mission's row or under Resume, else mark it `[>]` or
close it. No box under `## Questions`, which the Board reads.
`after-compact` lists the uncited ones.

## Mission summary

The Board shows first a `##` section of `notes/<Id>.md` whose first line with
text is `<!-- summary: YYYY-MM-DD -->`, the day of its last rewrite. It goes at
the head of the notes, under the title. Its heading and `###` headings are free,
in the user's language. Advised parts, one to three plain sentences each, no
file name or internal id: why; what changes for you; where it stands; what is
expected of you; what was decided.

## What state-guard checks

The `Stop` hook `state-guard` refuses once to end a turn in the main worktree when the file lacks the 7-character SHA of the last merge commit (only if that merge is newer than the file) or the branch name of an agent worktree under `.claude/worktrees/`. It compares no other text, so it cannot see a sentence that became false (a Resume line that still says an agent runs): re-read that line yourself.
