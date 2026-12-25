# Short circuit

A small request starts at once and costs little: no design step, no mission
notes, a brief of a few rules in the prompt.

## Below the short circuit

- A text fix of a few lines, without code: the orchestrator makes it itself.
- An isolated request in a project with no mission in progress does not need
  this plugin's orchestration at all.

## Entry

Judged before launching. All five must hold:

1. **No rule left to settle**: the request can be rewritten as at most 4 rules
   without assuming anything.
2. **No risky zone**: amounts or units, storage or deduplication keys,
   migration, deletion, concurrency, security, nor a resource listed in
   `shared` of the profile.
3. **At most 3 code files**, named in advance (a test file counts, a
   documentation file does not).
4. **A plain git revert undoes it**: no data transformed, no format another tool
   reads.
5. **No mission in progress on the same zone.**

The size of the diff is not a criterion: it is not known yet.

## Choice

The orchestrator decides and tells the user in one sentence which path it takes
and why. In doubt, the full circuit. The user can impose either. A short circuit
they impose although an entry condition fails: say which one, and write it in the
brief as waived, so that it does not switch the mission back.

## What changes

Dropped: the `rick`, the mission notes file, the advisor consultation before the
brief, the `council` (an organisation with `review: always` keeps its
`council`).

Kept: profile approval, quota check, own branch and worktree, state file line,
`agent-check`, the orchestrator reading the diff against each rule, merge and
cleanup.

The brief is only in the prompt. Its first line is `Short circuit`, then what
`brief.md` asks for, with at most 4 rules (R1-R4) and their tests. The state
file line says `short circuit` and the request in one sentence: a resume
rewrites the brief from it and the branch's log, and takes the full circuit when
the rules cannot be recovered from them.

## Switching to the full circuit

As soon as one of these happens:

- more than 100 lines of code changed (`git diff --stat`), or more than 3 code
  files;
- a risky zone or a `shared` resource touched;
- a choice of behaviour the request did not settle;
- a second send-back to the `morty`;
- more than 60 tool calls.

The orchestrator judges it; no script does. Nothing is lost: the branch is kept,
the `morty` commits, stops and reports what it knows. A `rick` receives the
branch and the criterion that fell, and decides to keep, fix or restart
(`agent-cleanup --keep-branch <branch>` frees the branch for the next `morty`).
A full circuit never becomes short again.
