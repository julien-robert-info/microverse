# Hub contract

What the project registry and the hub folder store, who writes them and what
`orch-hub status --json` returns, as it stands. `tests/orch-hub.test.js` pins
the behaviour below.

The component is `bin/orch-hub` and `scripts/hub-lib.js`. The hub is the folder
where the user opens the conversation that follows all projects; it lives
outside every project and need not be a git repository.

## Registry

`~/.claude/microverse/projects.json` (the home of the account), the single
source of the projects and their priorities. `bin/orch-hub` is the only writer:
it writes a temporary file in the same folder, then renames it over the
registry, so another process reading it meanwhile sees the old file or the new
one. A missing file is an empty registry; an unreadable or invalid one is
reported and never replaced.

```json
{"v":1,"hub":"D:\\work\\hub","projects":[{"name":"kumite","root":"D:\\work\\kumite","rank":1,"paused":false,"session":"local_0a1b2c","added":"2026-12-06T10:00:00Z"}]}
```

| Field | Rule |
|---|---|
| `hub` | the hub folder (real path), or `null` before `orch-hub init` |
| `name` | `[a-z0-9-]{1,24}`, unique |
| `root` | the main worktree of the project when it was added; it holds `.claude/orchestration/profile.json`, approved or not; unique |
| `rank` | integer of at least 1; 1 goes first; two projects may share a rank |
| `paused` | boolean |
| `session` | the `local_…` id (`^local_[A-Za-z0-9-]{1,80}$`) the hub used last, or `null` |
| `added` | ISO 8601 UTC date, seconds |

Paths compare after `realpath`, without case on Windows.

## Marker

`<hub>/.claude/orchestration/hub.json` holds `{"v":1}`, written by
`orch-hub init`. A folder is the hub if and only if its marker exists **and**
`projects.json.hub` names the same folder, so a repository that happens to
hold a marker never switches the hub on. One hub per account: `init` in another
folder is refused without `--move`, which also removes the old marker.

## Version rule

`v` is `1` in the registry, the marker and the `status --json` output. A field
added to an object keeps `v`; a field removed or changed in meaning raises it.
A reader ignores fields it does not know and refuses a `v` it does not know.

## `orch-hub`

| Command | Effect |
|---|---|
| `init [--move]` | marks the current folder as the hub. Refused in a folder with a `profile.json`, inside a project, or when another hub is registered (without `--move`) |
| `add <folder> [--name <n>]` | registers the project whose main worktree holds `<folder>`; it must have a `profile.json`. Default name: the folder name, lowercase, anything else than a letter or digit as a hyphen, 24 characters at most. Rank: the largest plus 1. A duplicate name or root is refused |
| `remove <name>` | unregisters; no project file is touched |
| `rank <name> <n>`, `pause <name>`, `resume <name>` `[--via board\|hub\|cli] [--author user\|hub\|orchestrator]` | write the registry, then append an event of target `hub` to the inbox as the trace (`docs/inbox-contract.md`). Defaults: via `cli`, author `user` |
| `session <name> <local_id\|none>` | sets the conversation last used for the project |
| `status [--json]` | the status of every project; only in the hub folder |
| `question <name> Q<n> --json` | `{"v":1,"block":"<raw>"}`: the block (`### Q<n>` up to the next heading of the same level or above, 8 KiB at most, cleaned like `state`) of the notes file that the project's pending bullet of `Q<n>` cites as `(<path>.md)`. Only in the hub folder, for an approved project. Read-only |

Exit code 2, with nothing written, for a refusal (unknown project, option or
value, invalid id or rank, unreadable registry). `question` refuses, with
`{"v":1,"error":"…"}`, a `Q<n>` that is not pending, a bullet that cites no
`.md` file, a block missing or found twice, and a path that is absolute or
that leaves the project's root (`..`, or a link out of it; the real paths are
compared). `status` exits 1 with
`{"v":1,"error":"…"}` under `--json` when the current folder is not the hub or
the registry is not usable.

## `status --json`

```json
{"v":1,"hub":"<folder>","projects":[{"name":"…","root":"…","rank":1,"paused":false,"session":null,"trust":"approved","lastActivity":1765015200000,"agents":2,"state":{"exists":true,"missions":"<raw>","questions":"<raw>","lastReport":"<line>"},"inbox":{"pending":1}}],"inbox":{"pending":{"hub":0}},"warnings":[]}
```

It reads files only: it starts no process (no `git`) and writes nothing in a
project. Projects are sorted by rank.

| Field | Rule |
|---|---|
| `trust` | `approved`, `unapproved`, `invalid` or `none`, as `orch-trust` reads the profile of `root` |
| `lastActivity` | milliseconds: the latest `timestamp` written in a conversation transcript of the project, among those whose file time is under 24 hours old; `null` when none. The file time itself is never the answer. The transcript folder is matched without case |
| `agents` | agents of the project working now, counted as `orch-quota` counts them (`meeseeks` left out) |
| `state` | `null` unless `trust` is `approved`. Else `exists`, and from `CLAUDE.local.md`: the raw text of the `## Missions` and `## Questions` sections (up to the next level 1 or 2 heading), each cut at 8 KiB, and the first line that says "last report" or "dernier rapport" (400 characters at most, `null` without). Text is cleaned of control and hidden characters |
| `inbox.pending` | pending events of the project's `root`; the top-level `inbox.pending.hub` counts those of target `hub` |
| `inbox.answers` | the `Q<n>` of the pending `answer` events of the project's `root`, without duplicates: the answers sent and not yet acknowledged. The Board marks these questions "waiting to be applied". Added by `bin/orch-hub status` itself, so `hubStatus` is unchanged; the field is an addition, `v` stays `1` |
| `warnings` | strings: unreadable inbox lines, a missing `root`, two projects sharing a transcript folder |

The text form prints one line per project:
`<rank>. <name> — <trust>, <conversation active|idle Xm|none>, <n> agent(s), <q> question(s), inbox <p>`,
with `, paused` at the end for a paused project. A conversation is `active`
under 10 minutes after its last timestamp.
