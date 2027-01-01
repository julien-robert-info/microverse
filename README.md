# microverse

Run a Claude Code project as missions delegated to background agents: one task, one branch, one worktree.

[![CI](https://github.com/julien-robert-info/microverse/actions/workflows/ci.yml/badge.svg)](https://github.com/julien-robert-info/microverse/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## About

microverse turns a Claude Code conversation into an orchestrator. It designs a
mission, writes the brief, launches an agent in its own git worktree, reviews
the agent's branch, merges it and cleans up. The launch pace follows your usage
quota, so a series of missions can run without exhausting the 5-hour or weekly
window. Agents run only commands you approved for the project, and nothing is
pushed or deployed without your word.

## Features

- Four agents with fixed roles and models: `rick` designs, `morty` implements,
  `council` reviews, `meeseeks` answers one factual question.
- Quota pacing from the 5-hour and weekly counters, with a confirmation prompt
  when a launch would cross a limit.
- Per-project profile (setup, checks, servers, diff patterns) that you approve
  once; agents never run commands from their own branch's profile.
- `/microverse:status` and `/microverse:doctor`: terminal reports that need no
  model request.
- A Board pane for Claude Desktop (`/board`) with pace, context, series cost,
  missions, questions and agents.
- A series that survives compaction, an announced stop and a new conversation:
  state lives in `CLAUDE.local.md`.
- Optional audio report (mp3, through the `microverse-speak` plugin) and optional JSON traces of launches, checks and
  merges.

## Quick start

Prerequisites: Claude Code 2.1.341 or newer, Node.js 22 or newer, Git 2.38 or
newer ([details](#requirements)).

1. Install the plugin; the repository is its own catalog, no clone needed:

   ```bash
   claude plugin marketplace add julien-robert-info/microverse
   claude plugin install microverse@microverse
   ```

2. In a conversation opened at your project's root, run `/microverse:init`. It
   writes the project profile and the agents' rules.
3. Approve the profile in a terminal with the line `orch-trust` prints (see
   [Trust model](#trust-model)). Nothing it contains runs before.
4. Run `/microverse:doctor`: one line per check, with the action for any
   problem.
5. Ask for a mission, for example "start a mission to add pagination to the
   list view".

## Requirements

- Claude Code 2.1.341 or newer (`/microverse:doctor` flags an older one).
- Node.js 22 or newer (the scripts in `bin/` have no dependencies).
- Git 2.38 or newer (`agent-check` needs it for its merge check).
- Optional, quota counters: the VS Code extension "Claude Code Usage", or the
  microverse status line in a terminal session (`/microverse:init` offers to set
  it up); `orch-quota` merges the readings of both. Without a counter source, or
  with `quota_mode` set to `off` (API key, Bedrock, Vertex, gateway), there is
  no pacing. When readings exist but none is current, the orchestrator asks you
  for the counters.

## Installation

### Install the plugin

The commands are in the [Quick start](#quick-start). From a clone, add
`<path to the clone>` instead of `julien-robert-info/microverse`; a change then
takes effect in the next conversation or after `/reload-plugins`. In the VS Code
extension without the CLI, use `/plugin` in the chat panel (Marketplaces, then
Discover). Release notes are on the
[GitHub Releases page](https://github.com/julien-robert-info/microverse/releases)
and in [CHANGELOG.md](CHANGELOG.md).

### Prepare a project

`/microverse:init` examines the stack and writes
`.claude/orchestration/profile.json` and `rules.md`, checks `.gitignore`, and
writes a `.worktreeinclude` that copies `rules.md` into the agents' worktrees. It
also offers, with your consent, to set `autoCompactWindow`, `"model": "sonnet"`
and `"advisorModel": "opus"` in `.claude/settings.local.json` (the conversation
runs on Sonnet and consults Opus at decision points) and to install the status
line. Approve the profile once; see [Trust model](#trust-model).

## Usage

In a conversation opened at the project root, the `orchestration` skill loads
on requests about missions and series; `/microverse:orchestration` forces it.
Requests are understood by intent, in any language.

A small request (few rules, few files, nothing risky) takes a shorter path: no
design step, no mission notes, no review agent, a brief of a few rules. It
switches to the full path if it grows. The orchestrator says which path it takes
and why, and you can force either one. Entry conditions and limits:
`skills/orchestration/short-circuit.md`.

| You say (example) | The orchestrator |
|---|---|
| start a mission, or a series with its goal | designs or briefs it, launches it; the series then runs on its own |
| next mission | launches the next one after a fresh quota check |
| where are we | summarizes the state |
| report | writes the series report |
| "Q1 as recommended, Q2 b" | applies the answers to the numbered questions |
| the counters "5h x% \| wk y%" | fills in the quota when neither the extension nor the status line has a reading |
| yes to a push or deploy | pushes or deploys; nothing remote happens before |
| "I'm stopping soon" | agents commit their work, the state file gets a Resume section, the last message is "Ready to shut down" |
| "resume", in a new conversation | relaunches interrupted missions from their branches |

The orchestrator asks you only what you alone can settle: taste, what users
of your product get, priorities, a risk to accept, an action only you can do.
What the code, the notes, a past answer or a cheap measurement settles is
decided without you and listed under "To confirm" in the next report; name
one to reopen it. Each question starts with the concept in plain words and a
real example, says what each option changes for you, and may carry a figure.

On an announced stop, each running `morty` commits its work as `wip:`, each
`rick` writes its notes, and the state file lists per mission the branch, the
last commit and the next step. On an unannounced one, a `morty` has committed
after each step, so at most one step is lost. In the next conversation the
`SessionStart` hook lists the agent worktrees; interrupted branches are freed
with `agent-cleanup --keep-branch` and relaunched.

A mission in another repository goes to a session of the desktop app instead of
an agent (`skills/orchestration/sessions.md`): it needs the `start_session` tool
and a folder you named in the chat; the session merges in its own repository
and reports in one line.

### Status

`/microverse:status [<commit>]` shows the missions and questions of
`CLAUDE.local.md`, the agent worktrees, the merges since the last report, agent
runs and their cost, the quota and the context size. A `UserPromptExpansion`
hook runs `orch-status` and blocks the command with its output, so no model
request is sent (with hooks disabled, the skill asks the model to run it).
`--agents` lists each agent run and `--verbose` adds the quota detail. Nothing
is written.

`orch-status` and the Board read `CLAUDE.local.md` through fixed English tokens
(`## Missions`, `## Questions`, `| Id | Branch | State |`, `Answered`);
`skills/orchestration/state-file.md` is the contract.

### Doctor

`/microverse:doctor` (`orch-doctor [--json] [--project <dir>]`, read-only)
prints one line per control, `ok`, `warn` or `fix`, with the action for the
last two: `node`, `claude-code` (against the versions in `testedWith` of
`package.json`), `git`, `profile` (present, valid, approved), `servers`,
`hooks` (`disableAllHooks`), `organisation` (only when the file exists: invalid is `fix`, models beyond the defaults `warn`), `counters` and, with the audio report on,
`audio-plugin` (the `microverse-speak` plugin is enabled).
`fix` means the plugin will not
work as intended until corrected. With `--json` the exit code is 1 when a
control is `fix`.

### Board

`/board` is registered at the start of every session; it opens the Board pane
of Claude Desktop, and in a project with no orchestration profile it says so
and points to `/microverse:init` instead. With a profile, the pane also opens
at the start of a session on Desktop, on a terminal only `/board` opens it
(the `board_autoopen` option changes this).

| Tab | Shows |
|---|---|
| Cockpit | the quota card (5-hour window, and week with its points ahead of or behind the pace), the missions and context tiles, the buttons `Launch next`, `Pause` and `Report`, the questions waiting on you, a card per mission in progress, the other running agents and, on no mission, the work of this conversation and of other sessions |
| Missions | missions in progress and finished ones, latest first; then, from the notes files and the merges of the base, the missions the state table no longer lists (`Still open`, `No result recorded`, `Other merges`), each opening on its notes; what was merged since the last report; on demand (`Load costs`, or a finished mission opened), what each mission's agent runs cost over the last 30 days, with the rest under `Not attributed`; two folds, `Where the cost goes` (share of each model, cost per mission; the agents of the current series alone until the costs are loaded) and `Who runs when` (the last 90 minutes). A search by Id, sub-mission Id or title; a project that records no mission shows its latest merges, or commits |
| Quota | the week's curve against the expected pace, the 5-hour and weekly windows, how many agents fit; with the `quoca` plugin enabled, up to a year of past weeks, the 12 latest until `Show N more` (usage at each, counter resets, quota promotions, full 5-hour windows), read when the tab is shown or on `Refresh`; without it, how to get `quoca` or turn it on |
| Settings | the plugin options, each with its value and the file it comes from |

A mission opens on the summary written for you in its notes (`In brief`), its
running agents and a timeline; the working notes are under `Technical notes`,
and a line says when the mission was merged on a later day than the summary.
Without a summary it opens on an `Overview` with the first paragraph of the
notes and the decisions taken, and the notes are under `Design notes`. Agent
runs and reviews have their own tabs. Every mission also lists its merges
(`Result`) and its questions with the answers of `notes/answered-questions.md`.
A tile's colour always comes with words saying the same thing.

When this conversation itself works in a worktree, its mission shows as being
built by the `conversation`, with the time since the Board first saw it there in
the running turn. Name the folder after the mission
(`.claude/worktrees/<Id>-<name>`) to link the two; the mission's branch links a
folder of any other name.

A mission worked on in another session shows as built by `session <folder>`, with
the time since that session started working. The other session must run a
version of the plugin that does this, in a project with an orchestration
profile. A session of this repository is linked by its worktree, as above, while
a turn of it runs. A session of another project is linked to the mission whose
line in the state file cites its folder, or a folder containing it, as an
absolute path without spaces or between backticks; if several lines do, write
`(session …)` right after the folder on one of them.

`Launch next`, `Pause`, `Report`, and `Instruct` on a mission card, send a
message to this conversation; the button is replaced by the state of that
message until it is read. While launches are paused, running agents finish and
`Resume` takes the place of `Launch next` and `Pause`.

Pending questions are answered one after the other: one is open with its context
and its options, the others take a row each, and picking an answer opens the
next. `More context` unfolds the rest of the explanation in place. You pick an
option or type your own words, and nothing leaves until you press `Send N answers`: the message
then goes to this conversation, and each question shows how far it got.
Before Claude Code 2.1.354, or when a send is dropped, the
answers are written in your input box for you to send. A send that cannot be
confirmed is never repeated by itself: the Board offers to put it in the input
box or to dismiss it.

The Settings tab edits the common options in two steps: pick or type a value,
then press `Apply`. The write goes through the same setting as `/config`, so it
applies to every project; a value another file overrides, or a line the engine
will not write, is shown read-only. With the `quoca` plugin enabled, the quota
settings are quoca's and are changed in its plugin settings. A quota promotion is announced from 7 days
before its start and marked on the week's curve while it runs. The mod is
inert in a project without `.claude/orchestration/profile.json`, except that it
records the quota counters for `orch-quota` where no status line runs.

In the hub folder (marked by `orch-hub init`, no profile) the pane shows a
"Projets" view instead: every registered project by rank, with buttons to move
it up or down and to pause or resume it, its activity and agent count, and its
pending questions. A question opens on its block; its option buttons leave an
answer in the account's inbox (`orch-inbox`), and the question reads « en
attente d'application » until the project's orchestrator applies it. After
changes the Board fills your input box once (`Boîte de réception : N
événement(s) pour <projets>`) without sending it: you send it, and the hub
conversation applies the events. It runs no `git` and never opens a
conversation.

### Audio report

Tell the orchestrator to turn the audio report on or off. The setting is the
line `Audio report: on` of the state file. While it is on, the orchestrator
loads the skill of the separate
[`microverse-speak`](https://github.com/julien-robert-info/microverse-speak)
plugin, which sends each message for you (`▶`) also as an mp3. Without that
plugin the orchestrator writes one trace line and `/microverse:doctor` warns
(`audio-plugin`); install it from its README.

### Scripts

The scripts of `bin/` are on the Bash tool's PATH and can be run by hand from
the repository root:

```bash
orch-quota                            # pace advice, options read from your settings (flags such as --target 98 --reserve 30 override them); counts running agents and active conversations of other projects, learns their cost
orch-quota --no-write --json          # read-only, one JSON object
orch-status --agents --verbose        # what /microverse:status prints, in full
orch-usage --since 2026-01-01         # tokens and API-equivalent cost per model
orch-usage --agents --json --limit 500  # the latest agent runs as JSON (200 by default)
orch-usage --context                  # context size of a session
orch-report --since a0f5690           # merges, runs, cost and quota since a commit
orch-reading --five-hour 40 --five-hour-resets 2026-01-01T12:00:00Z   # Desktop: record counters
orch-trust                            # fingerprint and commands of the profile
orch-inbox pending --target "$PWD"    # decisions left for this project in the account's inbox
agent-check feat/subject              # checks of an agent's branch (--merged: on the merge result)
agent-cleanup feat/subject            # remove a merged branch and its worktree
```

| Script | Role |
|---|---|
| `orch-quota` | reads the quota counters and advises the launch pace; `--launch role[/model[/effort]]` prices the launch by its cell; with a hub registry, keeps room for active projects of a better rank and stops a paused project (`priority` in `--json`); `--calibrate`, `--mode auto\|off`, `--no-write`, `--json` |
| `orch-reading` | under Claude Desktop, records counters from `get_usage` as a reading; `--none` records that the plan has no quota windows |
| `orch-event` | declares a quota promotion by hand: `list`, `add --start <date\|now> --end <date>`, `end`, `refuse`, `restore`; `watch on\|off` has new ones looked for on official pages (off by default), `checked` notes such a check |
| `orch-board-quota --json` | quoca's report as the Board's Quota tab reads it: up to 52 weeks in one JSON object, or why there is none (`missing`: not installed, not started, disabled, broken; `failed`); always exit 0 |
| `orch-usage` | tokens and cost per model, per agent run (`--agents`) or per session (`--context`) |
| `orch-report` | series report in Markdown; `--json` |
| `orch-status` | plain-text overview behind `/microverse:status`, with an `Event:` line while a quota promotion runs |
| `orch-doctor` | environment checks behind `/microverse:doctor` |
| `orch-config` | shows the plugin options as the scripts read them (`--json`, `--project <dir>`): files in order local > project > user settings, source of each value, invalid values noted and read as unset; read-only |
| `orch-trust` | shows and approves the project profile; `--status` exits 0 when approved or without profile, `--commands setup\|checks` prints the approved commands, `--project <dir>` |
| `orch-open` | the to-do boxes (`- [ ] <Id>: text`) of `notes/*.md` in the main worktree and the ones `CLAUDE.local.md` does not cite: `--all`, `--missing`, `--user`, `--json`, `--check` (exit 1 on malformed boxes or duplicate ids), `--syntax`, `--root <dir>`; no model involved |
| `orch-inbox` | the account's inbox `~/.claude/microverse/inbox.jsonl`, append only: `add`, `ack <id>…`, `pending`, `list` (`--target <root>\|hub`, `--json`); contract in [docs/inbox-contract.md](docs/inbox-contract.md) |
| `orch-hub` | the account's project registry `~/.claude/microverse/projects.json` and the hub folder: `init [--move]`, `add <folder>`, `remove`, `rank <name> <n>`, `pause`, `resume`, `session`, `status [--json]` (run in the hub folder); contract in [docs/hub-contract.md](docs/hub-contract.md) |
| `microverse:hub` skill | loaded in the hub folder (the one `orch-hub init` marked): follows the registered projects, opens and wakes their conversations, applies the user's priorities and the hub's inbox |
| `agent-check <branch>` | commits, merge with the base, clean worktree, profile checks (once approved), suspicious patterns in the diff; one run per worktree at a time; `--json` |
| `agent-cleanup [--keep-branch] <branch>` | removes an agent's worktree (only under `.claude/worktrees`) and merged branch |

When the `quoca` plugin is installed and enabled, `orch-quota`, `orch-reading`
and `orch-event` run `quoca advice`, `record` and `event` with the same
arguments, and the quota settings are read from quoca's plugin settings, then
from microverse's. The built-in code answers when quoca is missing, disabled or
fails to start (a `record` or `event` it started is never run a second time).
`/microverse:doctor` says which one computes the quota. These three commands
will be removed in a later version.

`agent-check` and `agent-cleanup` refuse (exit 2) a branch name that git
accepts but that is unsafe in a shell. On Windows outside Git Bash, run a script
as `node <plugin dir>\bin\<script> <args>`; never pass it text taken from a
repository through cmd.exe or PowerShell, which expand `& | % "` before Node starts.

## Components

| Component | Role |
|---|---|
| skill `orchestration` | procedure: roles and models, budget, brief, review, series report, compaction, stopping and resuming |
| skill `init` | writes the project profile and offers the settings above |
| skills `status`, `doctor` | `/microverse:status`, `/microverse:doctor` |
| agent `rick` (Opus, or Sonnet for a small mission) | designs a mission: measurements, rules, draft brief, questions; writes only its notes file |
| agent `morty` (Sonnet) | implements a brief in its worktree |
| agent `council` (Opus) | reviews a risky diff, returns a verdict and one line per defect; writes only its review file |
| agent `meeseeks` (Haiku, or Sonnet for a code map) | answers one question with facts and evidence; writes only the new file its prompt names |
| `PreToolUse` `agent-model-guard` (`Agent\|Task`) | denies a launch of a `microverse:` agent with no model or one its role does not allow (or that the project's `organisation.json` disables) |
| `PreToolUse` `quota-guard` (`Agent\|Task`) | asks you to confirm a `morty` or `rick` launch when the `orch-quota` advice is at a limit; see below |
| `PreToolUse` `powershell-guard` (`PowerShell`) | denies a PowerShell command that runs a `bin/` script by name (Windows opens an "Open with" dialog) |
| `PreToolUse` `trace-launch`, `PostToolUse` `trace-merge`, `SubagentStop` `trace-stop` | record launches, merges and stops when `trace_dir` is set; format in [docs/traces.md](docs/traces.md) |
| `UserPromptExpansion` `status-command`, `doctor-command` | answer `/microverse:status` and `/microverse:doctor` with no model request |
| `UserPromptSubmit` `context-guard` | warns when the context nears or passes the auto-compaction window, when `autoCompactWindow` looks wrong, or when `CLAUDE.local.md` exceeds 80 lines or 6 KB |
| `UserPromptSubmit` `inbox-hook` | in a project with an approved profile, shows the inbox events waiting for it (10 at most) and tells the orchestrator to apply and acknowledge them; silent otherwise |
| `SessionStart` `after-compact` (`compact\|startup\|resume\|clear`) | in a project with a profile, loads the orchestration skill and lists the agent worktrees; with an approved one, also the to-do boxes of `notes/*.md` that `CLAUDE.local.md` does not cite (5 at most, under 1 KB; see `orch-open`), those gone since the last pass and the malformed ones; silent without a profile |
| `Stop` `state-guard` | in the main worktree of a project with a profile and a `CLAUDE.local.md`, refuses once to end the turn when the last merge commit (newer than the file) or an agent worktree branch is absent from the file; silent otherwise |
| `SubagentStop` `stop-agent-servers` | stops the servers a finished agent left running (`servers` patterns) |
| `board` mod (`hooks/board/`) | the Board pane |

### Launches at a quota limit

In a project with a profile, `quota-guard` computes the `orch-quota` advice at
each launch of a `morty` or `rick` and asks you to confirm when the week is at
the target or 3 points under it, the 5-hour counter is at its limit, or no room
is left for one more agent (an active conversation of another project keeps 6 points of the 5-hour counter). It allows with a note when the weekly counter is
above the pacing line or the 5-hour reading is over 15 minutes old. In a
non-interactive run (`claude -p`) the prompt cannot be answered, so the launch
is denied with the reason. The hook only reads; with no weekly reading, or on
any error, the launch goes through. During a dated promotion where usage counts less (`scripts/quota/events.json`), `orch-quota` and the hook cost each agent accordingly.

## Configuration

Plugin settings (`/config`):

| Key | Default | Meaning |
|---|---|---|
| `week_target` | 98 | consumption aimed at the end of the week (%); beyond it no more resuming, 3 points before no new agent |
| `end_reserve` | none: `weekday_reserve`, else 30 | points kept for the last `end_reserve_days` days of the weekly window; before them usage rises to `week_target` minus this value |
| `end_reserve_days` | 5 | last days of the weekly window, the reset day included, from 00:00 local time, that share the reserve (0 to 6); with a Friday reset, Monday to Friday |
| `weekday_reserve` | 30 | old name of `end_reserve`, read while it is empty |
| `five_hour_limit` | 90 | beyond it, no new agent until the 5-hour counter resets; 5 points higher, no more resuming (%) |
| `compact_window` | 150000 | context size (tokens, 100000 to 1000000) at which Claude Code compacts the orchestrating conversation; `/microverse:init` writes it + 33000 as `autoCompactWindow`, because Claude Code compacts about 33K below that setting |
| `quota_mode` | auto | `auto`: pace agents when a counter source exists; `off`: no pacing. Any other value is read as `auto` |
| `max_agents` | 2 | fixed ceiling on the agents running at once, all projects of the account together, with or without quota pacing (1 or more); `orch-quota --max-agents` |
| `board_autoopen` | desktop | where the Board pane opens by itself at the start of a session, in a project with a profile: `desktop`: on the desktop app only; `always`: on every surface (in a terminal it opens inline in the transcript); `off`: never, `/board` still opens it. Any other value is read as `desktop` |
| `quota_file` | none | readings file, if the extension is not at its default location |
| `trace_dir` | none | folder where hooks and `agent-check` record launches, stops, checks and merges as JSON; empty: nothing is recorded |

`orch-quota`, `orch-status` and `orch-report` read these options themselves: a flag wins, then `CLAUDE_PLUGIN_OPTION_*`, then the settings files (`orch-config` shows them), then the default. `orch-quota` prints where each value came from (`Options:` line, `optionSources` in `--json`: `flag`, `env`, `local`, `project`, `user`, `weekday_reserve` or `default`).

Two common choices: one even pace over the whole window, set `end_reserve` to 0; no limit at all, set `quota_mode` to `off` (no counter is read, no advice, no launch is held).

Per project, `/microverse:init` writes `.claude/orchestration/`:

- `profile.json`: `setup` (commands for a fresh worktree), `checks` (`name`,
  `run`, optional `paths`), `teardown` (commands restoring files the checks
  rewrite), `servers` (command-line patterns), `diffPatterns` (`pattern`,
  `why`), `shared` (exclusive resources);
- `rules.md`: the project's rules and traps, read first by the agents;
- `organisation.json` (optional, written by hand): `name`, `models` (role to a
  list of `haiku`, `sonnet`, `opus`, replacing that role's allowed models;
  an empty list disables the role) and `review` (`risky`, the default,
  `always` or `never`). `agent-model-guard` reads it from the main worktree;
  an invalid file is ignored (the defaults apply) and `orch-doctor` reports
  it. `orch-status` shows it in its header. Detail:
  `skills/orchestration/organisation.md`.

The folder is git-ignored by default; a project that shares the profile with a
team removes that line and versions it. `CLAUDE.local.md`, `NOTES.local.md`,
`notes/` and `.claude/worktrees/` are ignored too.

## Trust model

`.claude/orchestration/profile.json` is code, like the scripts of a
`package.json`: when it is versioned, review it on each pull. Nothing in it
runs until you approve it on your machine. `orch-trust` shows its fingerprint
(sha256) and commands and prints the approval line, which records the approval
in `~/.claude/microverse/trust.json`:

```
! node "/path/to/plugin/bin/orch-trust" <sha256> --project "/path/to/project"   # Claude Code CLI: type it at the prompt
node "/path/to/plugin/bin/orch-trust" <sha256> --project "/path/to/project"     # VS Code extension, desktop app: run it in a terminal
```

The `!` prefix exists only in the Claude Code CLI. No agent ever runs the
line, so never put `orch-trust` in a permission allow list.

The approval covers the profile of the main worktree; `agent-check` and
`orch-trust --commands setup|checks` take the commands from it, so what an agent
runs is what you approved, never the profile of its branch. Any edit to the
file, including one brought by a merged branch, revokes the approval. Until it
is approved, `agent-check` exits 2, `morty` stops and the `SessionStart` hook
does not load the orchestration skill. Edge cases are in
[SECURITY.md](SECURITY.md#details).

- Runs: `setup` (each `morty`, in its worktree); `checks[].run` and `teardown`
  (`agent-check`, the agent, `/microverse:init`), which execute the branch's
  code with your session's rights.
- Reads: transcripts of `~/.claude/projects/` (token counts and agent metadata,
  never message text), the quota file, the quoca plugin's readings in
  `~/.claude/quoca/`, `CLAUDE.local.md`, git data and the process list.
- Writes: `~/.claude/microverse/` (or `CLAUDE_PLUGIN_DATA`) for status line data,
  calibration, approvals and logs; `.claude/settings.local.json` with your
  consent; a lock file in the worktree's git directory.
- Deletes or stops: `agent-cleanup` removes a merged branch's worktree under
  `.claude/worktrees/` and the branch; the `SubagentStop` hook kills the
  processes of a finished agent that match a `servers` pattern.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Contributing

Contributions are welcome: open an issue or a pull request on
[GitHub](https://github.com/julien-robert-info/microverse).

### Development setup

```bash
git clone https://github.com/julien-robert-info/microverse.git
claude plugin marketplace add ./microverse    # loads the plugin in place
```

The plugin has no dependencies. Scripts in `bin/` and `scripts/` are plain
Node.js; the Board is in `hooks/board/`.

### Running tests

```bash
npm test
```

The suite uses `node:test` (`tests/`, `hooks/board/tests/`) and runs in CI on
Linux, macOS and Windows with Node.js 22 and 24.

### Evaluation

`evals/` holds a `claude plugin eval` suite checking that the skills trigger on
natural phrasing, in French and English: `orchestration` on requests to start a
mission, chain the next one, or ask for status or a report; `init` on a request
to initialize orchestration; and neither on an ordinary code question. It calls
the API on your own credential, so it is not part of CI.

```bash
npm run eval                                    # 12 cases x 3 runs
claude plugin eval . --runs 1 --ablation none   # cheaper pass
claude plugin eval . --case "neg-*"             # one case or glob
```

Results land in `evals/results/` (ignored by git).

### Layout

```
.claude-plugin/   plugin.json (manifest, settings), marketplace.json (catalog)
skills/           orchestration, init, status, doctor
agents/           rick, morty, council, meeseeks
bin/              dependency-free Node scripts, added to the Bash tool's PATH
scripts/          orch-lib.js (shared by bin/ and the hooks) and the hook programs
hooks/            hooks.json (hook declaration), board/ (the Board mod)
docs/             traces.md
evals/            plugin eval cases
tests/            node:test suite
```

## License

MIT, see [LICENSE](LICENSE).
