# Quota contracts

What the quota component reads, writes and answers, as it stands. This file
describes; it changes nothing. `tests/quota-contract.test.js` pins the shapes
below, so a change of output fails there first.

The component is `bin/orch-quota`, `bin/orch-reading`, `scripts/statusline.js`,
`scripts/quota-guard.js` and the quota functions of `scripts/orch-lib.js`.
The readings, mode, limits and pacing code lives in `scripts/quota/` (`readings.js`,
`mode.js`, `pace.js`, and `events.js` with its `events.json`, 3.5); `orch-lib.js` re-exports it and the modules never require it.

When the quoca plugin is enabled and `~/.claude/quoca/quota-plugin.json` names
its folder (or `MICROVERSE_QUOCA_ROOT` does), `scripts/quoca-bridge.js` has
`orch-quota`, `orch-reading` and `orch-event` run `quoca advice`, `record` and
`event`: quoca answers under its own contract and writes under its own folder.
The built-in commands answer when quoca cannot start, and `orch-quota` also when
`advice` crashes; a `record` or `event` that started is not run again. The three
commands will be removed in a later version. `quota-guard` and the status line
stay built in; with quoca master the guard reads the `calibration.json` and the
`quota-events.json` of `~/.claude/quoca/` when they exist, in place of
microverse's (a file named by `MICROVERSE_USER_EVENTS_FILE` stays).

## Version rule

Every JSON the component owns carries `v` (an integer, today always `1`).

- A field added keeps the version. Readers ignore fields they do not know.
- A field renamed or removed, or whose unit or meaning changes, raises the
  version. The change goes through a transition version in which readers accept
  both the old and the new form.
- Readers of `v: 1` today: kumite, `types/board.d.ts`, the Board, `orch-status`,
  `orch-report`, `orch-doctor`. A file with another `v` is skipped by its
  reader (readings, history lines, marker), never read as v1.

Units used throughout: a percentage is a number from 0 to 100 (`used`), a
fraction is 0 to 1 (only inside the extension file). Times in the files and in
the JSON are milliseconds since the epoch (`at`, `resetsAt`, `observedAt`,
`start`, `end`). The one exception is the status line input, where `resets_at`
is in seconds; the status line converts it on reading.

"Absent" below means the key is not in the object. "`null`" means the key is
there with the value `null`. Nowhere does an absence stand for 0.

## 1. Reading: `orch-quota --json`

- Producer: `bin/orch-quota --json`. One line on stdout, one JSON object.
- Known readers: `bin/orch-status` and `bin/orch-report` (spawn it with
  `--no-write`), the Board (through `orch-status` and its own sensors,
  `types/board.d.ts` `QuotaJson`), kumite (`orch-quota --json --no-write`, reads
  `counters.five` and `counters.week` for `used` and `observedAt`), the
  orchestration skill (follows `advice`).
- Version: `v: 1`.
- Exit code: 0, except the error form (1).

The key order is not part of the contract. Three forms, told apart by `error`
first, then `mode`.

### 1.1 Metered (counters exist)

```json
{
  "v": 1,
  "mode": "metered",
  "project": "/work/demo",
  "counters": {
    "five": { "used": 17, "resetsAt": 1900007200000, "observedAt": 1900000000000, "source": "extension" },
    "week": { "used": 42, "resetsAt": 1900172800000, "observedAt": 1900000000000, "source": "statusline" }
  },
  "event": null,
  "nextEvent": null,
  "limits": { "target": 98, "reserve": 30, "reserveDays": 5, "fiveHour": 90 },
  "period": { "name": "last days", "start": 1899700000000, "end": 1900172800000, "target": 98 },
  "periods": [
    { "name": "first days", "start": 1899568000000, "end": 1899700000000, "target": 68 },
    { "name": "last days", "start": 1899700000000, "end": 1900172800000, "target": 98 }
  ],
  "pace": { "expected": 40, "actual": 42, "delta": 2, "left": 56 },
  "running": { "total": 2, "others": 1, "conversations": 0, "points": 18 },
  "agentCost": { "points": 7, "runs": 12, "cell": "morty/sonnet/medium", "source": "cell" },
  "advice": { "level": "launch", "more": 2, "text": "normal: up to 2 agents at once (morty on distinct zones, one per shared resource)" },
  "warnings": [],
  "history": [{ "at": 1899990000000, "used": 41 }]
}
```

With `--calibrate` one more key, `calibration` (see 4), is added.

| Field | Type, unit | Absent or `null` | Written by |
|---|---|---|---|
| `v` | integer | never absent | `emit` in `bin/orch-quota` |
| `mode` | `"metered"` | never absent | `orch-quota` |
| `project` | string, main worktree path of the working directory, else the working directory | never absent | `orch-quota` (`mainRoot`) |
| `counters.five` | counter object, or `null` | `null`: no five-hour window is current (its reset is past or no reading); the pacing then treats the 5 h used as 0, but the key says "no reading" | `orch-quota` |
| `counters.week` | counter object | never `null` in metered mode: without a current weekly reading the form is the error form | `orch-quota` |
| `counters.*.used` | integer, % 0-100 (rounded) | never absent in a counter | `orch-quota` |
| `counters.*.resetsAt` | number, ms epoch | never absent | the reading with the latest `observedAt` of the current window |
| `counters.*.observedAt` | number, ms epoch | never absent | same |
| `counters.*.source` | `"extension"` or `"statusline"` (the status line readings, `orch-reading` and the history all say `"statusline"`) | never absent | same |
| `event` | `{id, factor, start, end, counters, source}` or `null`: the dated promotion in force (3.5); `start` and `end` are ms epoch, `counters` lists `"five-hour"` and/or `"seven-day"` | `null`: none in force | `currentEvent` |
| `nextEvent` | same shape as `event`: the next promotion to begin, the soonest `start` after now (3.5), never one refused or covered | `null`: none to come | `nextEvent` |
| `limits.target` | number, % (weekly target, default 98) | never absent | option `--target` |
| `limits.reserve` | number, points kept for the last days of the window (default 30) | never absent | option `--reserve`, else `--weekday-reserve` |
| `limits.reserveDays` | integer 0-6, days (default 5) | never absent | option `--reserve-days` |
| `limits.fiveHour` | number, % (default 90) | never absent | option `--five-hour` |
| `period.name` | `"first days"`, `"last days"` or `"whole window"`; a label to show, not a value to test | never absent | `quotaState` |
| `period.start`, `period.end` | number, ms epoch | never absent | `quotaState` |
| `period.target` | number, % (the target at the end of this period: `target - reserve` in the first days, `target` otherwise) | never absent | `quotaState` |
| `periods` | array of `{ name, start, end, target }` (same fields as `period`), ordered and contiguous from the window start to the reset; one or two | never absent | `quotaPeriods` |
| `pace.expected` | integer, % the pacing line gives now | never absent | `quotaState`, rounded |
| `pace.actual` | integer, % (the weekly counter) | never absent | `quotaState` |
| `pace.delta` | integer, points, `actual - expected` (positive: ahead of the line) | never absent | `quotaState`, rounded |
| `pace.left` | number, points left in the period, never negative | never absent | `orch-quota` |
| `running.total` | integer, agents | never absent | see below |
| `running.others` | integer, agents of other projects, or `null` | `null`: the count was given with `--running`, the other projects are unknown | `countRunning` |
| `running.conversations` | integer, conversations of other projects active within the last 10 minutes, or `null` | `null`: the count was given with `--running` | `countRunning` |
| `running.points` | integer, points of the 5 h counter the running agents may use, each at the cost of its own cell (5.2), plus 6 per conversation of `running.conversations` | `null`: the count was given with `--running` (each is then counted at `agentCost.points`) | `runningTotalCost` |
| `agentCost.points` | integer, at least 1, points of the 5 h counter the launch to come may use (the agent of `--launch`, else the dearest launch) | never absent | given (`--agent-cost`), else `launchCost` (4, 5.2), else 15 |
| `agentCost.runs` | integer, or `null` | `null`: `given` or `default`; else the runs of the level taken | `launchCost` |
| `agentCost.cell` | string, the level taken (`morty/sonnet/medium`, `morty/sonnet` or `rick`), or `null` | `null`: `given` or `default` | `launchCost` |
| `agentCost.source` | `given`, `cell`, `model`, `role` or `default` | never absent | `launchCost` |
| `priority` | `{rank, paused, reserve, ahead}` or `null` (see below) | `null`: no registry, an unreadable one (a warning says so), or the project is not in it | `projectPriority` |
| `advice` | verdict object (5) | never absent | `paceDecision` |
| `warnings` | array of strings, possibly empty | never absent | `orch-quota` |
| `history` | array of `{at, used}`, plus `reset: true` on a counter reset | empty array when no point; never absent | `orch-quota` |
| `calibration` | calibration object (4) or `null` | absent without `--calibrate`; `null` with it when none could be computed | `orch-quota --calibrate` |

`running.total` is the number of agents active within the last 10 minutes and
not finished, meeseeks left out. It is counted over the whole account (all
projects); `--running` replaces it, and `--live-session` with `--live-count`
replaces the agents of that one session by the count given (both or neither).
`running.conversations` counts the conversations of projects other than the
current one (a session the orchestrator opened, or one of the user) whose last
timestamp written in the transcript is within the last 10 minutes; the file
time alone does not count, nor a conversation with no readable timestamp.
Those of the current project are never counted. A conversation is not an
agent: it is not in `running.total`, but each reserves 6 points of the 5 h
counter in `running.points` (a measure on one sample). The agents of such a
conversation stay counted as agents. The text line `Running:` ends with
`, N conversation(s) in other projects` inside the parentheses when `N` is not 0.
`priority` comes from the account's hub registry (`~/.claude/microverse/projects.json`,
`docs/hub-contract.md`), added to the object without changing `v`: `rank` is the
project's rank (integer, at least 1; 1 goes first), `paused` its pause, `reserve`
the points of the 5 h counter kept for projects of a better rank (integer, rounded
like `running.points`; 0 when paused), `ahead` the names of those projects, best rank first. A project of a better
rank counts only if it is not paused and a conversation of it wrote its last
timestamp within the last 10 minutes (same rule as `running.conversations`); each
one keeps the dearest launch (`launchCost` without a launch, at least 1 point), once.
An equal rank keeps nothing. The reserve is added to `running.points` only inside
the `no-room` decision: `running.total` and `running.points` do not change. With
`--running`, the other projects are unknown and the reserve is 0. A paused project
gets the level `paused` (5.1). The text line `Priority: rank 2; 15 points kept for
kumite` (names joined by `, `) or `Priority: rank 1; paused by the hub` appears
before `Advice:` only when the reserve is positive or the project is paused.

`--launch role[/model[/effort]]` names the agent about to be launched (`morty`,
`rick/sonnet`, `morty/sonnet/high`; the plugin prefix `microverse:` is ignored).
Without it, or with a value that names no `rick`, `morty` or `council`, the
launch is the dearest one: a rick or a morty with its review. It is never an
error. `--agent-cost` wins over it and is the cost of every agent and of the
launch; `--running` alone counts each agent at the cost of the launch.

`history` holds the points where the weekly counter rose, in the current weekly
window only (a reset an hour or more apart is another window), all sources
merged, oldest first, at most the last 500. A point with `reset: true` is lower
than the one before it: the counter was reset inside its window, and the pace
line restarts there. `at` is ms epoch, `used` is an
integer %.

### 1.2 Off (no quota to pace)

```json
{
  "v": 1,
  "mode": "off",
  "reason": "quota_mode=off",
  "running": { "total": 0, "others": 0, "conversations": 0, "points": null },
  "maxAgents": 2,
  "advice": { "level": "off", "more": 2, "text": "no quota: at most 2 agents (0 running)" },
  "warnings": ["Warning: quota_mode \"x\" unknown, read as auto."]
}
```

`maxAgents` (integer >= 1, the `max_agents` setting) is also in the metered
form; `advice.more` never exceeds `max(0, maxAgents - running.total)`. In the
off form `running` has the metered shape, `points` always `null`.

Exit code 0, and no `error` key: off is a normal answer, not a failure.
Absent: `counters`, `event`, `nextEvent`, `limits`, `period`, `periods`, `pace`, `agentCost`,
`history`. `warnings` is absent when there is none (unlike metered, where it is
an empty array). `reason` is one of `quota_mode=off`, `no quota windows, from
get_usage`, `no quota windows, said by the user`, `no counter source`. The text
form of the reason is for display; callers decide from `mode` and
`advice.level` (`"off"`).

Off is reached by option (`--mode off`, or `quota_mode`), by the marker
`orch-reading --none` (until a reading newer than it appears), or when no source
exists at all and the extension file was not explicitly named or is readable.

### 1.3 Error

```json
{ "v": 1, "error": "No current weekly reading: ask the user for the counters, or run orch-reading --none if the plan has no limits." }
```

Exit code 1. Raised when no source has any reading, or when no weekly window is
current. `error` is a sanitised single-line string, for display. No other key.

## 2. Readings and records

The quoca plugin keeps the same three records, in the same formats, under
`~/.claude/quoca/`. microverse's own code reads them there as well and writes,
prunes, replaces and creates nothing in that folder; only the relayed quoca
commands write there.

### 2.1 Reading file: `~/.claude/microverse/statusline/<session>.json`

- Producers: `scripts/statusline.js` (status line command, session = the
  `session_id` of the input), `bin/orch-reading` (session `desktop`; the Board
  also feeds a payload to `statusline.js`).
- Readers: `orch-quota`, `quota-guard`, `orch-doctor` (through
  `readReadings`, which returns the files of this folder then those of
  `~/.claude/quoca/statusline/`, each folder read on its own).
- Version: `v: 1`. One file per session, replaced whole (temp file and rename).
  A file that is truncated, of another `v`, or without a numeric `at` is
  skipped. Readings older than 8 days are deleted by `orch-quota` (not with
  `--no-write`).

```json
{ "v": 1, "at": 1900000000000, "five": { "used": 17.4, "resetsAt": 1900007200000 }, "week": { "used": 42, "resetsAt": 1900172800000 } }
```

| Field | Type, unit | Absent | Written by |
|---|---|---|---|
| `v` | integer | never | writer |
| `at` | number, ms epoch, time of the write | never | writer |
| `five` | `{used, resetsAt}` | the payload had no usable five-hour window | writer |
| `week` | `{used, resetsAt}` | the payload had no usable seven-day window | writer |
| `*.used` | number, % 0-100, as given, not rounded or clamped | never inside a window | writer |
| `*.resetsAt` | number, ms epoch (the input seconds times 1000) | never inside a window | writer |

A window that is missing or malformed in the input is left out: it is never
written as 0. At least one window exists, else no file is written. A window
with a non-numeric `used` or `resetsAt` read back from a file is dropped by
the reader.

### 2.2 History line: `~/.claude/microverse/statusline-history/YYYY-MM-DD.jsonl`

- Producers: `statusline.js` and `orch-reading` (`historyLines`, `appendHistory`).
  The file name is the UTC day of `at`.
- Readers: `orch-quota`, `quota-guard`, `orch-doctor` (`readHistory`, 15 days by
  default, any age for the mode check), which reads this folder and
  `~/.claude/quoca/statusline-history/`. Only `orch-quota` deletes files older
  than 365 days, whatever the days read, and only in this folder.
- Version: `v: 1`. One JSON object per line; torn, foreign-version and
  non-numeric lines are skipped.

```json
{ "v": 1, "at": 1900000000000, "type": "five-hour", "used": 18, "resetsAt": 1900007200000 }
```

| Field | Type, unit | Absent |
|---|---|---|
| `v` | integer | never |
| `at` | number, ms epoch | never |
| `type` | `"five-hour"` or `"seven-day"` | never |
| `used` | integer, % 0-100 (rounded, clamped) | never |
| `resetsAt` | number, ms epoch | never |
| `reset` | `true`: the counter fell by 10 points or more inside its window | no reset seen |

A `reset` line counts only when it is 10 points or more under the highest value
read since the previous reset; the readings before it are then ignored.

A line is written only when the counter rose or was reset: first value of a
session for that counter, a new window (reset moved by an hour or more), a
strictly higher rounded value than the session's previous reading, or a reset.
Repeats and smaller falls append nothing. The two questions read the session's
files differently:

- **Rise:** the previous reading is the session's file in this folder; the one
  of `~/.claude/quoca/` serves only when there is none here, so a file that
  exists but cannot be read means no previous reading.
- **Reset:** the fall is measured from the newer of the session's two files (by
  `at`), this folder's on a tie. An unreadable or future-dated file does not
  compete. `orch-reading` also measures it from the value the pacing holds.

Known limit: a session left idle since before a reset that another session saw
still redisplays its old value, which can then be read as a rise.

### 2.3 Marker: `~/.claude/microverse/quota-mode.json`

- Producer: `orch-reading --none [--source get_usage|user]`.
- Readers: `orch-quota`, `quota-guard`, `orch-doctor` (`readQuotaMarker`,
  which returns the newer of this marker and `~/.claude/quoca/quota-mode.json`,
  this one on a tie; a marker of quoca dated in the future is ignored).
- Version: `v: 1`.

```json
{ "v": 1, "mode": "off", "at": 1900000000000, "source": "get_usage" }
```

`mode` is always `"off"`; `at` is ms epoch; `source` is `get_usage` or `user`.
A file that does not match this exactly is read as no marker (an unknown
`source` reads as `get_usage`). The marker turns the component off only while it
is newer than every reading of any source: a newer reading cancels it. Readings
are never deleted by it.

## 3. Inputs

### 3.1 Status line payload (stdin of `scripts/statusline.js`)

The vocabulary of reference is the one of the Claude Code status line.

Read:

| Key | Use |
|---|---|
| `session_id` | string matching `[A-Za-z0-9_-]{1,100}`: names the reading file and gates the history. Without it (or unsafe) no file and no history are written; the line is still printed |
| `rate_limits.five_hour.used_percentage` | number, % 0-100 |
| `rate_limits.five_hour.resets_at` | number, **seconds** epoch |
| `rate_limits.seven_day.used_percentage`, `.resets_at` | same, for the week |
| `model.display_name`, `context_window.used_percentage` | printed on the line only, never stored |

A window is kept only when both its `used_percentage` and its `resets_at` are
finite numbers; otherwise it is left out (the other window may still be kept).
Without `rate_limits`, or without any usable window, nothing is stored.

Ignored: every other key, `rate_limits.spend_limit` among them (no spend
reading exists today; the stored reading keeps `five` and `week` only), and
any other window name.

Output: one line on stdout (the status text); exit code always 0, whatever the
input.

### 3.2 VS Code extension file

- Producer: the extension "Claude Code Usage"; read-only for us. Default
  location per platform (`defaultQuotaFile`), overridden by `--file`, the option
  `quota_file`, or `CLAUDE_PLUGIN_OPTION_QUOTA_FILE`.
- Version: none (not ours). Shape read:

```json
{ "observations": [{ "periodType": "five-hour", "usedFraction": 0.17, "resetAt": 1900007200000, "observedAt": 1900000000000, "provider": "claude" }] }
```

| Field | Type, unit | Absent |
|---|---|---|
| `observations` | array | read as empty |
| `periodType` | `"five-hour"` or `"seven-day"` | other values are ignored |
| `usedFraction` | number, **fraction 0-1** (the component multiplies by 100) | |
| `resetAt` | number, ms epoch | an observation without it belongs to no window |
| `observedAt` | number, ms epoch | |
| `provider` | string | absent means `"claude"`; other providers are ignored |

A missing or unreadable file is allowed when status line readings exist.

### 3.2.1 Options and guard variables

`orch-quota` and `scripts/quota-guard.js` read the quota options through
`scripts/quota/options.js`: flag (`orch-quota` only), then
`CLAUDE_PLUGIN_OPTION_<NAME>`, then `pluginConfigs` of the settings files
(local, project, user), then the `plugin.json` default. A value left as
`${user_config.x}` or empty counts as not given. The hook takes the project
from `CLAUDE_PROJECT_DIR` (else the payload's `cwd`) and does not apply
`max_agents`.

Two environment variables configure the hook; no `plugin.json` key exists for them:

| Variable | Meaning | Default |
|---|---|---|
| `QUOTA_GUARDED_AGENTS` | comma-separated agent types the hook guards; empty is the default | `microverse:morty,microverse:rick` |
| `QUOTA_GUARD_REQUIRES` | path, relative to the project, that must exist for the guard to apply; set and empty: always applies | `.claude/orchestration/profile.json` |

### 3.3 `orch-reading` options

`orch-reading --five-hour <pct> --five-hour-resets <ISO> --week <pct> --week-resets <ISO>`
or `orch-reading --none [--source get_usage|user]`.

- `<pct>`: a number 0-100. `<ISO>`: ISO-8601 with a zone, in the future (it is
  stored as ms epoch).
- A percentage and its reset go together; at least one window is needed.
- Writes the reading of session `desktop` (2.1) and its history lines (2.2);
  `--none` writes the marker (2.3) and takes no counter flag.
- A value 10 points or more under the counter the pacing holds is a counter
  reset: its history line carries `reset: true` and a second line of output says so.
- Exit codes: 0 written, 2 invalid input (nothing written), 1 write failed.

### 3.4 `orch-quota` options

`--target`, `--reserve`, `--reserve-days`, `--weekday-reserve`, `--five-hour`,
`--running`, `--agent-cost`, `--launch`, `--file`, `--mode auto|off`, `--live-session`
with `--live-count`, `--calibrate`, `--no-write`, `--json`. An empty or
non-numeric value is unset (never 0; an explicit `0` is a value). The reserve
is `--reserve` while set, else `--weekday-reserve` (the old name), else 30. `--no-write` skips the installed status line refresh, the pruning
of old readings and history, and the saving of the calibration.

### 3.5 Dated promotions: `scripts/quota/events.json` and the user's declarations

A list of `{ id, start, end, factor, counters, source }`, shipped with the
plugin: `start` and `end` are ISO-8601 in UTC (ending in `Z`), `start` included
and `end` excluded; `factor` 2 means the same usage takes half the points of the
counters listed (`five-hour`, `seven-day`). An invalid entry is ignored, an
absent or unreadable file means no promotion, never an error. When several are
in force on a counter the largest factor applies, not the product.
`MICROVERSE_EVENTS_FILE` names another file (tests).

The user's declarations are in `~/.claude/microverse/quota-events.json`, one
file for the account; `MICROVERSE_USER_EVENTS_FILE` names another one (tests;
empty or unset, the path above):
`{ "v": 1, "events": [], "ends": {}, "refused": [], "watch": true }`. `events`
has the form of the shipped list, `ends` gives a corrected end (UTC) by name,
`refused` lists names, `watch` asks for new promotions to be looked for (absent:
off). Every write keeps the fields it does not change, unknown ones included.
Both readers (`orch-quota`, `quota-guard`) build the list in force in
this order:

1. the valid shipped entries, and the valid declared ones;
2. the corrected ends;
3. the refused names are removed;
4. a declared entry that overlaps in time a remaining shipped one on a same
   counter is removed (likely the same promotion: the shipped one wins).

A corrected end that is not a UTC date (`...Z`) is ignored: the entry keeps its
end, and `list` says so. An entry whose corrected end is not after its start
holds at no time. An absent or unreadable file leaves the shipped list alone,
never an error.

`orch-event` writes the file:

- `list`: each entry, `shipped` or `declared`, and its state (`upcoming`,
  `running`, `over`, `refused`, `covered by <name>`);
- `add --start <date|now> --end <date> [--factor 2]
  [--counters five-hour,seven-day] [--id <name>] [--source <text>]`: the start
  is required, so that a promotion already running is not declared from now and
  counted twice; name `manual-<UTC day of the start>`, source `user` by
  default;
- `end <name> [--at <date>]`: the new end, earlier or later; without `--at`,
  now, and only for a running promotion. Past usage keeps the factor;
- `refuse <name>` removes it everywhere, past usage included; `restore <name>`
  undoes it.

- `add --watch`: the same, for a promotion read on an official page. It takes
  `--start` (a date, not `now`), `--end`, `--factor`, `--counters` and
  `--source`, none by default, the source being `https://` followed by exactly
  `support.claude.com`, `claude.com`, `www.claude.com`,
  `support.anthropic.com`, `anthropic.com` or `www.anthropic.com` (no port, no
  user name), then nothing or a path in `[A-Za-z0-9/._~-]` (no query, no
  fragment, no `%`, no space, no line break);
- `watch on|off` sets or removes `watch`;
- `checked` writes `{ "v": 1, "at": "<UTC date>" }` to
  `quota-events-checked.json`, beside the declarations file, which it leaves
  alone.

`end`, `refuse` and `restore` name each other entry that comes back in force.

While `watch` is `true` and the counters are read, the text reading of
`orch-quota` has a `Promotion check due:` line when that file gives no date, a
date in the future, or one more than 2 days old. `--json` has nothing for it.

A covered declaration is dropped whole, even after the end of the shipped entry.
To keep that part: `end <shipped> --at <date>`, or `refuse <declared>` then `add
--start <end of the shipped entry> --end <date> --id <other>`.

`ends` and `refused` go by name: a shipped entry added later under the same name
inherits the corrected end and the refusal. The way out: `add --id <other>`, or
`restore <name>` for a refusal.

A date takes `Z` or an offset and is stored in UTC. The file is replaced by
rename, and no entry is ever erased from it. Exit codes: 0 done (or nothing to
change); 2 refused, nothing written; 1 the file cannot be read or written (an
unreadable one is never overwritten). Refused: a date without a zone, an end
not after the start, more than 60 days (`end`: only when it moves the end later), an end more than
14 days past (`add`),
a factor outside ]1, 10], an unknown counter, a name already used, outside
`[a-z0-9-]{1,40}` or starting with `-`, an option whose value is missing or
starts with `--`, an unknown name, an `add` overlapping on a same counter an
entry that is not refused, and an `end --at` that would create such an overlap.

- Agents are costed, by `orch-quota` and the hook, at the calibration's ratios
  at factor 1 (`base5`, `base7`, 4) divided by the factor in force
  (`calibrationInForce`). `--agent-cost` and the 6 points of a conversation are
  not divided. The factor is the one in force at the time of the reading, for the
  launch to come and the agents already running: a launch just before an end is
  judged at the event's factor, though its usage mostly falls after it.
- An event changes neither the end reserve nor the periods.
- An ended promotion stays in `events.json` for at least 14 days after its end
  (the calibration window): without it its intervals count as ordinary ones and
  agents are costed too low until they leave the window.
- While an event is in force the text reading has `Event: <id>, usage counts
  1/<factor> until <date>` after `Counters:`.
- `--json` gives the event in force as `event` and the next one to begin, from
  the same list in force, as `nextEvent`.

## 4. Calibration: `calibration.json`

- Location: `$CLAUDE_PLUGIN_DATA/calibration.json`, else
  `~/.claude/microverse/calibration.json`. (`quota-guard` runs with the first
  set and the Bash tool without it: it clears the variable to read the second,
  as `orch-quota` does.)
- Producer: `orch-quota` only, when the stored one is older than 6 hours, was
  computed with other events than those loaded now (`eventsKey` differs or is absent, or `base5` or
  `base7` is absent), or with `--calibrate`; never with `--no-write`
  (it is then computed in memory).
- Readers: `orch-quota`, `quota-guard` (agent cost), kumite (`base5`,
  `base7`, else `ratio5`, `ratio7`). The division by the factor in force is made on a copy, never in the
  file. A calibration computed with other events is not divided: the hook, which
  does not recompute, costs agents at its `ratio5`.
- Version: none stored today (`v` is absent from the file); the shape below is
  v1 by the version rule.

```json
{
  "at": 1900000000000,
  "source": "extension",
  "eventsKey": "[]",
  "ratio5": 3.2,
  "n5": 6,
  "ratio7": null,
  "n7": 0,
  "base5": 3.2,
  "base7": null,
  "since": null,
  "change": null,
  "roles": {
    "rick": { "n": 0, "median": null },
    "morty": { "n": 6, "median": 1.8 },
    "council": { "n": 0, "median": null }
  },
  "cells": {
    "morty/sonnet/medium": { "n": 6, "median": 1.8 },
    "morty/sonnet": { "n": 6, "median": 1.8 }
  }
}
```

| Field | Type, unit | `null` or absent | Written by |
|---|---|---|---|
| `at` | number, ms epoch of the computation | never absent (a file without a numeric `at` is not read) | `computeCalibration` |
| `source` | `"extension"` or `"statusline"`, the single source of the intervals | never absent | `orch-quota` |
| `eventsKey` | string, fingerprint of the events loaded at the computation (id, start, end, factor, counters), whatever their order; to compare, not to parse | absent in a file written before: it is recomputed, neither compared for a plan change nor read for `since`, and never divided | same |
| `ratio5`, `ratio7` | number, points of the counter per API-equivalent dollar as observed (low quartile of the interval ratios, those inside or across an event included) | `null`: fewer than 5 usable intervals | `computeCalibration` |
| `base5`, `base7` | number, the same at factor 1 (3.5): an interval inside an event is multiplied by its factor, one across its start or end is left out. A plan change is detected on these, and agent costs come from `base5` | `null`: fewer than 5 usable intervals; absent in a file written before: see `eventsKey` | same |
| `n5`, `n7` | integer, intervals behind `ratio5`, `ratio7` (`base*` may rest on fewer) | 0 when none | same |
| `since` | number, ms epoch of a detected plan change, the window then starts there | `null`: no change in the last 14 days | same |
| `change` | string, the notice of a plan change, for display; its ratios are those at factor 1 (`base*`) | `null` | same |
| `roles.<role>` | `{n, median}` for `rick`, `morty`, `council` | all three keys always present | same |
| `roles.*.n` | integer, finished runs priced | | |
| `roles.*.median` | number, API-equivalent dollars of one run | `null`: fewer than 5 runs | |
| `cells.<key>` | `{n, median}` over the same runs as `roles`, keyed `role/model/effort` (`morty/sonnet/medium`) and `role/model` (all efforts); `model` is the family (`opus`, `sonnet`, `haiku`, `fable`, else `other`), the effort the one the transcript carries, else the role's default. Keys exist only for runs seen | absent in a file written before cells; `median` `null`: fewer than 5 runs | same |

The cost of one agent of a cell (`agentCostOf`, used by `orch-quota` and the hook, 5.2) is `base5` divided by the factor in force (3.5; `ratio5` as it stands for a calibration computed with other events), times the `median` of the first level with at least 5 runs among `role/model/effort`, `role/model`, `roles.<role>`; else 15. With `--calibrate`, the `calibration` key of the
JSON reading (1.1) holds this object, or `null`.

## 5. Verdict

### 5.1 `advice`

`{level, more, text}`, produced by `paceDecision`, or by `orch-quota` for the
off form.

- `level`: string, the branch taken; callers decide from it, never from `text`.
  `text` is for display and may change.
- `more`: integer, how many agents may still be launched now. Above 0 only at
  `launch`; 0 at every other level.

The levels, in the order they are tested (the first that applies wins):

| `level` | Meaning | `more` |
|---|---|---|
| `stop` | weekly counter at or above the target: no resuming either | 0 |
| `week-limit` | within 3 points of the target: no new agent | 0 |
| `no-resume` | 5 h counter 5 points or more above its limit: no resuming | 0 |
| `paused` | the hub's registry marks this project paused: no new agent, the running ones finish and may be resumed (only while there is a quota decision: with quota off, in mode `ask` or with no reading, the pause is not enforced) | 0 |
| `five-hour` | 5 h counter at its limit: no new agent | 0 |
| `smooth` | ahead of the pacing line by more than 5 points, or at the period target: no new agent | 0 |
| `no-room` | the room left under the 5 h limit does not fit one more agent beside the running ones and the `priority.reserve` | 0 |
| `launch` | go; `more` agents may start (at most 2, 3 when more than 10 points behind the line) | 0 or more |
| `off` | not from `paceDecision`: the off form (1.2) | 0 |

### 5.2 Hook answer: `scripts/quota-guard.js`

PreToolUse hook, matcher `Agent|Task`. It only looks at `microverse:morty` and
`microverse:rick` launches, in a project that has an orchestration profile,
and always exits 0. Its answer is on stdout, as JSON under `hookSpecificOutput`
(`hookEventName: "PreToolUse"`), one of:

- `permissionDecision: "ask"` with `permissionDecisionReason` (a string): the
  level is `stop`, `week-limit`, `no-resume`, `paused`, `five-hour` or `no-room`. The user
  confirms or refuses the launch.
- `additionalContext` (a string): the level is `smooth`, and/or the five-hour
  reading is older than 15 minutes. The launch goes on, the model is told.
- nothing (empty stdout): the level is `launch` with a fresh reading, or no
  decision can be made (quota off, mode `ask`, no source, no current weekly
  reading, another tool or agent type, no profile, unreadable input).

The hook never denies and never blocks.

The hook counts each running agent, and the launch it is asked about, at the
cost of its cell (`agentCostOf`), not at one cost for all. The launch comes from
`tool_input`: `subagent_type` (after the `:`), `model` and `effort`, the
role's defaults when missing (`launchCost`). A morty, running or planned, costs its own cost plus the share of a council review the calibration measured (`min(1, roles.council.n / roles.morty.n)` times the council cost: a council is not guarded, its room is kept when its morty starts), except a morty that fell back to the default cost (15), which adds no share; a running council or rick costs its own cost only. A running agent of another type, or without a role, costs the dearest launch, a rick or a morty with its review (`launchCost` without a launch); the hook passes no live registry, so every agent it counts has a transcript. Only the cost of the launch has a floor of 1 point (it divides the room left); running costs are not floored. Costs are rounded only for display. The 1-point floor means an `--agent-cost` under 1 no longer gives exactly the old result (the cautious side; decided). The `ask` reason reads
`Quota: <text>. 5h <used> % (<reading>), week <used> %, N running (~P points), ~C points for this launch. Confirm to launch anyway.`

## 6. Running agents

`running` counts agents active within the last 10 minutes, not finished,
meeseeks left out. How the activity is detected is not part of the contract.
The room kept for them (`running.points`, and the `~P points` of the hook's
reason) also includes 6 points per active conversation of another project,
which the hook counts too; `running` itself does not change.

## 7. Priorities: `~/.claude/microverse/projects.json`

The file the hub writes (`docs/hub-contract.md`) and the quota reads, with
`scripts/quota/priority.js`, which depends on none of the hub's code. Only what
the quota uses is validated; any other field, `v` included, is ignored.

```json
{ "projects": [ { "name": "alpha", "root": "/path/to/alpha", "rank": 1, "paused": false } ] }
```

| Field | Type | Use |
|---|---|---|
| `projects` | array | required; each element an object |
| `projects[].root` | non-empty string | the project's main worktree; compared with the current project as the hub does (folder resolved, symlinks followed, lower-cased on Windows, so `\` and `/` are equivalent there) |
| `projects[].name` | string | named in `priority.ahead`, and the tie-break of its order |
| `projects[].rank` | number | smaller is better; only a better rank reserves room |
| `projects[].paused` | boolean | a paused project reserves nothing, and the current one, if paused, gets `paused: true` |

A project's transcripts are matched by the slug of its `root`: every
character other than a letter or a digit becomes `-`, lower-cased (the same as
`projectSlug` of `scripts/orch-lib.js`).

Absent file: no priority and no problem (`priority: null`). A file that cannot
be read, is not JSON, or breaks a line of the table: `priority: null` and the
warning `Priorities ignored: registry <reason>`. The rules for the reserve are
those of § 1.1 (`priority`).
