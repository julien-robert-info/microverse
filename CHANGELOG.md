# Changelog

## Unreleased

- Board: two sessions whose stored versions agree can no longer be shown each other's last drawing: the time of the light reading, which tells them apart, is now really read.

- Board: when the app does not answer a fill of the input box, the Board and the hub now say to check the box before sending again, instead of showing the internal code or only saying the text was not taken.

- Board: when a project's profile disappears during a session, the polling now stops instead of failing every 30 seconds, and starts again once the profile is back.

- Board: the Quota tab ends with `Past weeks`, the usage of up to a year of earlier weeks as recorded by the `quoca` plugin, which it needs: the 12 latest, then all of them on `Show N more`. When `quoca` is not installed, not started, disabled or broken, the card says so and what to do, and keeps the weeks it already shows. It is read when the tab is shown (at most every 2 minutes) and on `Refresh`, through the new `orch-board-quota --json`.

- Board: `Where the cost goes` and `Who runs when` move from the Quota tab to the Missions tab, as two folds under the total. The first now reads the same figures as the rest of the tab: the 30 days once the costs are loaded, else the agents of the running series, with their period. The Quota tab keeps the week and the quota.

- Board: the Missions tab and a mission's detail tell what its agents cost over the last 30 days, finished missions included, read on demand (`Load costs`, or a finished mission opened). The total is the attributed part plus `Not attributed`; a run without a price is said, never counted as free, and a sub-mission counted in its table mission says which. A description naming two missions no longer links the run to the first. `orch-usage --agents --json` takes `--limit <n>` (200 by default).

- Board: a mission opens on what it delivered (`Result`: its merges, with or without a row in the state table) and on the questions asked about it with their answers, read from `notes/answered-questions.md`. The Missions tab has a search on Id, sub-mission Id and title. A project that records no mission shows its latest merges, or its latest commits when git has no merge. Nothing is guessed: what is not recorded or could not be read is said.

- Board: the Missions tab keeps every mission that has notes, even once the state table has no row for it: under `Finished` when its notes prove a merge (a `Merged:` line, or, in older notes, a sentence naming a merge of the base that no other mission claims), else under `Still open` or `No result recorded`, with the merges no mission claims under `Other merges`. Each opens on its notes. Nothing is guessed: what could not be read is said.

- Board: in the Settings tab, a refused value and the result of `Apply` show under the setting they concern, no longer at the bottom of the tab.

- Board: a mission opens on a summary written for you (`In brief`) when its notes file holds one, the working notes moving to `Technical notes`; a line says when a merge is later than the summary. The `rick` and the orchestrator write and update it.

- Claude Code 2.1.341 or newer is required: the Board draws buttons that older versions refuse.

- Board: a mission worked on in another session, of the same repository or of another project, shows as in progress as `session <folder>`, and the missions tile counts the sessions at work. Each session with an orchestration profile says it is at work in the plugin store, under `talk:<session id>`. For another project, the mission's line in the state file has to cite the project's folder.

- Board: when the conversation itself works in a worktree, the mission it advances shows as in progress, in Cockpit, the list and the detail, with the time spent in the running turn. The worktree is linked to its mission by its folder name (`.claude/worktrees/<Id>-<name>`) or by the mission's branch; work on no mission is listed under `Other work`.

- Board: on Desktop a gauge or a curve wider than its card shrinks to it, instead of running over the card's right padding.

- With the `quoca` plugin installed and enabled, the quota is computed and set in one place: `orch-quota`, `orch-reading` and `orch-event` run `quoca advice`, `record` and `event`, the quota settings are the ones of quoca (the Settings tab shows them read-only), and `/microverse:doctor` says which plugin computes the quota. Without quoca nothing changes.

- `orch-quota`, `orch-reading` and `orch-event` will be removed in a later version, in favour of the `quoca` command.

- Board: scrolling is less jerky. The app asks for the whole panel again at each scroll step, and the Board now gives back its last drawing while nothing changed; the Missions and Quota tabs are also drawn much faster when there are many missions and long notes. Every image of the Board (gauges, bars, the curve, the figures of a question) now sits in a place of fixed height: the app takes the images out of the page while it redraws it, and without that place the page became shorter for a moment and climbed by itself, further at each redraw. On Desktop the buttons and the active tab have square corners instead of a pill shape.

- Board: a tab pressed while a mission, a question or an agent is open closes it and shows the tab. On a narrow panel the detail used to stay in front.

- Board: the week says how many points it is ahead of or behind the expected pace, on the Cockpit card and in the Quota tab.

- Board redesign. The Cockpit keeps what you act on: the quota, missions and context tiles, the questions, a card per mission in progress and the other running agents. The Usage tab becomes Quota and takes the 5-hour and weekly windows, the launch pace and the costs; the Missions tab takes the finished missions and what was merged since the last report. A mission opens on a plain summary with its agents, decisions and timeline, its design notes apart. The Settings tab names each option in plain words. A terminal under 60 columns draws each tile as one line. A mission merged once and continued on another branch cited in its line stays in progress.

- Board: `Launch next`, `Pause` / `Resume` and `Report` buttons on the Cockpit and `Instruct` on a mission card send a message to the conversation. A pause is a `Launches: paused since <date>` line in the state file, during which the orchestrator starts no agent.

- Board: pending questions are answered one after the other. One question is open with its context and options, the others take a row each, and an answer opens the next one. On Desktop and terminal the whole option tile and the whole row can be pressed. `More context` unfolds the rest of the explanation in the card, with the reason for the recommendation, and is not offered when nothing more is written.

- Board: opening a mission, an agent or the next question brings it into view, and closing a detail goes back to where it was opened. On Desktop the buttons are drawn like the rest of the Board.

- Board: the quota is read on its own, so it shows without waiting for `orch-status` and stays on screen when that script is slow or fails. The quota tiles say `Loading…` until a read answers, `Read failed` with its reason when it does not, and a failed read keeps the last value with its age.

- Quota: the readings, history and `--none` marker of the quoca plugin (`~/.claude/quoca/`) count too; nothing is written or deleted there. The installed status line is now version 3, so a command replaces the previous copy.

- Board: the Cockpit opens on one quota card with the 5-hour window and the week, a missions tile and a context tile, on one row, on two or stacked with the width, tinted and worded by their state, with rounded gauges, and puts the questions before the missions; a running agent is now blue, and a promotion badge is neutral until its last 24 hours.

- Orchestration skill: each merge adds a line `Merged: <hash>, <date>` to the mission's notes file, so a script can tell which commit delivered the mission.

- The installed status line is no longer replaced by an older one: `statusline.js` carries a version, a command refreshes the copy only with a higher one, and `--install` keeps a higher copy.

- Board: answer several questions at once. A press picks an option and a second one removes it, `Choose all recommended` fills the gaps, your own words are added with Enter, and `Send N answers` sends them all to the conversation (before Claude Code 2.1.354, or when the send is dropped, they go to your input box), each question then showing whether it is waiting, sent or read. The notes are read again first: an answer that no longer applies is left out and named. It replaces the per-question `Fill Q…` and `Fill all recommended` buttons.

- `calibration.json` is written aside and then renamed, so a reader never sees a truncated file. When Windows keeps refusing the replacement, the old file stays, `orch-quota` goes on with the computed calibration, and `--calibrate` says on stderr that it was not saved.

- Short circuit for small requests: with at most 4 settled rules, 3 code files, nothing risky and a plain revert, the orchestrator launches a `morty` at once, without `rick`, mission notes or `council`, and says which path it takes; you can impose either. It switches to the full circuit past 100 lines, 3 files or 60 tool calls, on a risky zone, an unsettled choice or a second send-back (`skills/orchestration/short-circuit.md`).

- Quota promotions announced before they start: `orch-quota --json` adds `nextEvent`, the next one to begin, and the Board shows `Quota x2 from …` during the 7 days before. Optional watch, off until `orch-event watch on`: `orch-quota` then says when a check is more than 2 days old, `budget.md` says how to look for a promotion on official pages, `orch-event checked` notes the check and `orch-event add --watch` takes only what such a page gives.

- Removed `user/CLAUDE.md`, writing rules that no part of the plugin reads. If your `~/.claude/CLAUDE.md` imports it from the catalog, copy the rules you want to keep before updating, then drop the import.

- New `orch-event list|add|end|refuse|restore`: declare a quota promotion the plugin does not know of (`add` takes its start, a date or `now`, and its end), stop or extend one, or refuse one that does not cover your plan. Declarations are kept in `~/.claude/microverse/quota-events.json`, apart from the plugin; `orch-quota` and the `quota-guard` hook read them with the shipped list, which wins over a declaration overlapping it.

- Board: the quota types (`types/board.d.ts`) say what `orch-quota --json` prints, the error form apart, and a test compares both ways; the output does not change.

- Orchestration skill and `rick`: leftovers and requests to the user are written as to-do boxes in the notes (`[?]` for a request, its id named in the state file) instead of a list in the state file; `rick` no longer repeats the question block of `questions.md`.

- Board: while a quota promotion runs, the header shows it on every tab (`Quota x2 until …`, a countdown in the last 24 h) and the week curve marks its zone when it covers the week counter. `orch-status` prints `orch-quota`'s `Event:` line, and `budget.md` says how to launch during a promotion.

- `SessionStart` (startup, resume, clear and after a compaction): in an approved project the `after-compact` hook lists the open or user to-do boxes of `notes/*.md` that `CLAUDE.local.md` does not cite (at most 5, newest first), the ids gone from every note since the last pass (snapshot in `<plugin data>/open-items/`) and the count of malformed boxes; it also says when notes could not be read, and says nothing when there is none of these.

- The state file line limit goes from 60 to 80 (`context-guard`, skills); the 6 KB limit is unchanged.

- Quota: dated promotions during which usage counts less (`scripts/quota/events.json`, the first one from 21 December 2026 to 4 January 2027). While one runs, agents are costed at the divided ratio, so more of them fit, by `orch-quota` and the `quota-guard` hook; `orch-quota` prints an `Event:` line and `--json` adds `event`. `calibration.json` adds `base5` and `base7`, the ratios at factor 1, so nothing drifts when the promotion ends, and `eventsKey`, the events it was computed with: a calibration computed with other events is recomputed. `ratio5` and `ratio7` keep their meaning.

- Quota: a counter reset inside its window is recognised. A fall of 10 points or more seen by one session, or by `orch-reading` against the value held, is written to the history as `reset: true`; the pacing then ignores the earlier readings, and the old value an idle session rewrites later, and its line restarts from the reset. `orch-quota --json` marks the point in `history`.

- A Claude model newer than every known version of its family takes the price of the newest known one; `orch-usage` names the prices it estimated that way. Model ids with a date or context suffix are priced too.

- Prices of Claude Opus 5.6 and Claude Sonnet 5.6 added: their runs were left out of the quota calibration and shown as `?` by `orch-usage`.

- Quota history (`~/.claude/microverse/statusline-history/`): files are kept 365 days instead of 15. The pacing still reads the last 15 days.

- Internal: the quota reads the hub's priorities in `scripts/quota/priority.js` (`projectPriority`, `priorityLine`, still re-exported by `orch-lib`), which reads `projects.json` itself and requires neither `hub-lib.js` nor `orch-lib.js`; `LAUNCH_ROLES` in `orch-lib` is the one list of roles `orch-quota --launch` accepts. The file format is described in `docs/quota-contract.md` § 7. No visible change.

- New `orch-open [--all|--missing|--user] [--json] [--check] [--syntax] [--root <dir>]`: lists, without a model, the to-do boxes written in `notes/*.md` of the main worktree (`- [ ] <Id>: text`; statuses open, done `x`, dropped `-`, parked `>`, user `?`; fenced code ignored) and flags the open or user ones that `CLAUDE.local.md` does not cite (whole-id match, or a pending `Q<n>` of the Questions section for `[?]`). `--check` exits 1 on malformed boxes or duplicate ids and reports `[?]` boxes whose questions are all answered. `scripts/open-items.js` exports `readOpenItems` and `missingItems`.

- The `quota-guard` hook reads its options as `orch-quota` does: environment, then the settings files (project taken from `CLAUDE_PROJECT_DIR`), then the `plugin.json` default, so a setting made only in `settings.json` now counts. It still ends with code 0 whatever happens. Two environment variables set what it guards: `QUOTA_GUARDED_AGENTS` (comma separated agent types, default `microverse:morty,microverse:rick`) and `QUOTA_GUARD_REQUIRES` (file relative to the project that must exist, default `.claude/orchestration/profile.json`; set and empty: always). The generic reader moves to `scripts/plugin-options.js` (plugin prefix and manifest as parameters), the quota options to `scripts/quota/options.js`; `scripts/options.js` keeps its exports and outputs.

- Board: new Settings tab, fed by `orch-config --json`. Options are grouped (Quota, Context, Board, Traces) with their source file; `week_target`, `end_reserve`, `end_reserve_days`, `five_hour_limit`, `quota_mode`, `max_agents`, `compact_window` and `board_autoopen` are editable in two steps (choose a value, then `Apply`) through `$.config.set`, validated against the `plugin.json` bounds. After a write the value is read back: it reports when it applies, or which file overrides it. A line is read-only when the engine refuses the write or exposes no `microverse.*` setting. A mismatch between the file value and what the engine sees is flagged. Changes apply to every project.

- `orch-quota` (and so `orch-status` and `orch-report`) reads the plugin options itself: flag, then `CLAUDE_PLUGIN_OPTION_*`, then the settings files through `readOptions`, then the `plugin.json` default (new `resolveOption` in `scripts/options.js`). `orch-quota` prints an `Options:` line and `--json` adds `optionSources` (where each option came from) in both modes; `orch-status --json` carries it in `quota`. The orchestration and status skills no longer pass the options. A number given as a flag or variable that is not numeric is ignored with a warning, and the next source applies.

- New `orch-config [--json] [--project <dir>]` and `scripts/options.js` (`readOptions`): one reader of the plugin options for scripts, from `pluginConfigs` (`microverse@*`) in `.claude/settings.local.json`, `.claude/settings.json`, then `~/.claude/settings.json`, first valid value wins. Defaults and bounds come from `plugin.json`; an absent, empty, templated (`${`), non-numeric, out-of-bounds or not-listed value is read as unset with a note naming the file; an unreadable file counts as absent. The end-of-window reserve follows `end_reserve`, then `weekday_reserve`, then 30, and says which. Groups `quota`, `context`, `board`, `trace`; `project` reports `model`, `advisorModel`, `autoCompactWindow` and `compactMismatch`. Nothing consumes it yet.

- Organisation as data: optional `.claude/orchestration/organisation.json` (`name`, `models`, `review`), read from the main worktree root. `models.<role>` replaces that role's allowed models in `agent-model-guard` (aliases `haiku`, `sonnet`, `opus`); an empty list refuses the launch with the organisation's name; an unreadable or invalid file is ignored (defaults, never a block). `review` is `risky` (default), `always` or `never`. `orch-status` shows the organisation in its header (`--json`: `organisation`), `orch-doctor` gets an `organisation` control (invalid: `fix`; models beyond the defaults: `warn`). New `loadOrganisation` in `orch-lib` returns `{ organisation, error }`. Detail in `skills/orchestration/organisation.md`.

- Quota: after a weekly or five-hour counter reset, the gauge and the pace show the new value even when an idle session has just written a history line of the previous window.

## [0.8.0] - 2026-12-13

- Hook `Stop` `state-guard`: at the end of a turn in the main worktree of a project with a profile and a `CLAUDE.local.md`, refuses once (never twice in a turn) when the short SHA of the last merge commit, if newer than the file, or the branch of an agent worktree is absent from it. Checks SHAs and branch names only, so it cannot see a sentence that became false. `SKILL.md` § 3 step 6 also asks to re-read the Resume line.

- Quota: new setting `max_agents` (default 2, `orch-quota --max-agents`, else `CLAUDE_PLUGIN_OPTION_MAX_AGENTS`), a fixed ceiling on the agents running at once, all projects together. The advice's `more` is cut to `max_agents - running`; with quota off it is that room (it was 0) and the advice reads `no quota: at most N agents (k running)`. `orch-quota` prints a `Max agents` line; `--json` adds `maxAgents` in both modes and `running` in mode off. An invalid value reads as 2, with a warning.

## [0.7.0] - 2026-12-12

- Repository: `homepage` and `repository` in `plugin.json`; issue templates for bug reports and feature requests.
- Inbox: `orch-inbox add` and `ack` exit 2 from inside a `.claude/worktrees/` folder, so a task agent cannot answer or acknowledge in the orchestrator's place; `pending` and `list` stay allowed. `inbox.md`: an `answer` with `via: cli` is quoted to the user and applied only after the user confirms; an `ack` the orchestrator did not write proves nothing.

- Board: in the hub folder (the `hub.json` marker, no profile) the pane shows a "Projets" view instead of the cockpit, with no `git` and no `orch-status`, one `orch-hub status --json` per slow refresh. Each project, sorted by rank, shows its rank with up and down buttons (`orch-hub rank <name> <n> --via board`), a pause or resume button, its activity (`active`, `au repos depuis X`, `aucune conversation`), its agent count and its pending questions, read from the raw section by the same function as the project mode (none for a profile that is not approved). A question opens on its block, read by the new `orch-hub question <name> Q<n> --json` (`{v, block}`; refuses a path outside the project's root); the option buttons run `orch-inbox add --kind answer --via board --author user` and the question reads « en attente d'application » until the project's orchestrator moves it to Answered (`orch-hub status --json` gains `inbox.answers`, the question ids waiting). After writes the Board makes one fill of the prompt box, `Boîte de réception : N événement(s) pour <projets>`, never sent and never over a draft. The project mode is unchanged.
- Quota: the hub's priorities (`~/.claude/microverse/projects.json`) reach `orch-quota` and the `quota-guard` hook. A project keeps the room of one launch (the dearest, `launchCost(null)`) in the 5h counter for each project of a better rank, not paused, whose conversation wrote in the last 10 minutes; an equal rank reserves nothing. A project the registry marks paused gets the level `paused` (after `stop`, `week-limit` and `no-resume`): no new agent, the hook asks. `--json` adds `priority` (`{rank, paused, reserve, ahead}`, or `null` without a registry or outside it; `v` stays 1); the text adds `Priority: rank 2; 15 points kept for kumite` or `Priority: rank 1; paused by the hub` only then. An unreadable registry changes nothing and adds a warning. `countRunning` also returns `activeProjects`.
- Hub mode: a folder that the account registry names as the hub (and that holds the marker) is told at the start of a conversation to load the new `microverse:hub` skill, has its context and `CLAUDE.local.md` guarded, and reads the inbox events of target `hub`; a marker alone activates nothing. The `hub` skill covers setup, opening, waking and following project conversations, priorities, the inbox and the quota; `sessions.md` § 10 points to it.
- Hub: `orch-hub` keeps the account's project registry (`~/.claude/microverse/projects.json`: name, root, rank, paused, session) and marks a folder as the hub (`init`, `add`, `remove`, `rank`, `pause`, `resume`, `session`); `orch-hub status [--json]`, run in the hub folder, reads files only and gives each project's trust, last conversation activity, running agents, raw missions and questions sections and pending inbox events. Rank, pause and resume leave an event for the hub in the inbox. Nothing changes until `orch-hub init` is run. Contract in `docs/hub-contract.md`.
- Inbox: `orch-inbox` (`add`, `ack`, `pending`, `list`) keeps the user's decisions (answers, ranks, pause, notes) in one append-only file, `~/.claude/microverse/inbox.jsonl`, with the schema of `docs/inbox-contract.md`. The `inbox-hook` `UserPromptSubmit` hook shows an orchestrator the events waiting for its project (approved profile only), `after-compact` counts them at the start of a conversation, and `skills/orchestration/inbox.md` says how to apply and acknowledge them.
- Board: `/board` is registered at the start of every session, with or without a profile; with no profile it answers `No orchestration profile in this project. Run /microverse:init to set it up.` and opens nothing, and nothing else starts.
- `board_autoopen` option (`desktop`, `always`, `off`; default `desktop`): where the Board pane opens by itself at the start of a session with a profile; `/board` always opens it.
- `orch-quota` and the `quota-guard` hook keep 6 points of the 5h counter for each active conversation of another project (last timestamp written in its transcript under 10 minutes old; those of the current project never count): `running.conversations` in `--json` (`null` with `--running`, `v` stays 1), `, N conversation(s) in other projects` at the end of the `Running:` line when not 0 (also in `orch-status`), `running.points` includes them; `running` (agent places) is unchanged.
- Orchestration skill: `skills/orchestration/sessions.md` says how to give a mission in another repository to a session of the desktop app (`start_session`: prerequisites, parameters, prompt, one-line report under 400 characters, follow-up, read-only verification, CLI fallback); `state-file.md` gives the row form of such a mission. Text only; `orch-quota` keeps 6 points of the 5h counter for each active session in another project.
- `orch-quota` and `orch-status` price the launch to come by its cell: `--launch role[/model[/effort]]` (an invalid value gives the dearest launch, never an error); the running agents are each counted at their own cell. Text: `Running: N agents (~P points; K in other projects)` and `Agent cost: ~C points of 5h for morty/sonnet/medium (cell, 47 runs)`. `--json` adds `running.points`, `agentCost.cell` and `agentCost.source`; `agentCost.points` is now an integer of at least 1. `--calibrate` lists the cells with five runs. `learnedAgentCost` is removed in favour of `launchCost`.
- Questions: the orchestrator and `rick` settle alone what the code, the notes, past answers or a cheap measurement decide, list it under "To confirm", and ask only taste, product, priorities, risk and actions only you can do; questions follow a template (concept first, a real example, the effect of each option, a figure when abstract) in `skills/orchestration/questions.md`.
- Board: the detail of a question shows its figures: a fenced block (`text`, `svg`, any language) or a Markdown table in the block is kept line for line, never read as options or headings; an SVG goes to `Svg` only when the host has it and the source is under 131,072 characters with no script, `foreignObject`, link or `data:`; a text figure goes to `Code` or one line per `Text`.
- `calibration.json` gains `cells`: the median cost of finished runs per role, model family and effort (`morty/sonnet/medium`), with a fallback by model and by role (`agentCell`, `agentCostOf`, `ROLE_DEFAULTS`). The pacing is unchanged for now.
- The `quota-guard` hook counts each running agent, and the launch it is asked about (`subagent_type`, `model`, `effort` of the call), at the cost of its role, model and effort instead of one cost for all; a morty also reserves its measured share of a council review. A launch that the old single cost refused, such as a morty next to a running rick, may now pass. The `no-room` text reads `N running (~P points) and about C for the next`; the hook's reason ends `N running (~P points), ~C points for this launch.`
- The reserve of the weekly window now covers its last `end_reserve_days` days (default 5) whatever the reset day; a reserve of 0 gives one even pace over the whole window. `orch-quota --reserve-days`, `--weekday-reserve` (read when `--reserve` is unset); `--json` adds `periods` and `limits.reserveDays`; periods renamed `first days` / `last days`.
- Board: the week curve of the Usage tab follows the `periods` of `orch-quota` instead of cutting the window itself, and passes `end_reserve`, `end_reserve_days` and `weekday_reserve` to `orch-status`.
- `end_reserve` and `end_reserve_days` settings; `weekday_reserve` is read while `end_reserve` is empty; the doctor accepts either reserve key.
- `trace_dir` option and the `trace-launch` (`PreToolUse`, `Agent|Task`) and `trace-stop` (`SubagentStop`) hooks: with the option set, each agent launch leaves a `launch` record (repository head, brief copy and fingerprint, cited notes copied as at launch, plugin version, hook program names, settings fingerprints) and each stop a `stop` record (worktree branch, head, commits since the launch base), one file per record under `<trace_dir>/<project>/<session>/`. Empty by default: the hooks then do nothing. Format in `docs/traces.md`.
- Check and merge traces: with `trace_dir` set (or `--trace-dir <dir>`), `agent-check` leaves a `check.json` and the complete output of each check under `<trace_dir>/<project>/checks/<id>/`, and the new `trace-merge` hook (`PostToolUse`, `Bash|PowerShell`) records each `git merge` that produced a `merge:` commit (merge sha, the branch's commits, the linked check, the council's `notes/<mission>.review*.md` copied). The output and exit code of `agent-check` do not change. Format in `docs/traces.md`.
- `trace-merge`: a redirection (`2>&1`, `> file`, `&>file`) at the end of the `git merge` command is no longer recorded as the merged `branch`.
- `council` agent: each defect heading is `D<rank> [rule|code|test|doc]`.
- `orch-quota --live-session <id> --live-count <n>` (relayed by `orch-status`): the agents of that session are counted as `n`, as its registry says, instead of by their transcripts.

- Documentation: `docs/quota-contract.md` writes down the contracts of the quota component as they stand (reading, records, inputs, calibration, verdict), pinned by `tests/quota-contract.test.js`. No behaviour change.

### Fixed

- `orch-quota` no longer counts as running an agent whose transcript file time was rewritten by another process: an agent runs if the last timestamp recorded inside its transcript is recent (file time only as prefilter and fallback). The same reading decides `finished` in `orch-usage --agents` and the calibration's exclusion of running agents.
- Agents of the board's session stop counting as running as soon as they finish.
- Usage shows the same live 5-hour reading as the Cockpit; Running and Room say when their reading is stale.

- `context-guard` hook: also warns, once per session and independently of the line warning, when `CLAUDE.local.md` exceeds 6 KB (bytes, not characters): a few very long lines weigh as much as many lines in a file loaded in every conversation.
- State file contract: `skills/orchestration/state-file.md` lists the fixed English tokens the Board and `orch-status` read in `CLAUDE.local.md` (headings, table header, branch prefixes, `Answered`) with a skeleton; `/microverse:init` creates the state file from it when missing and checks the two shapes the Board cannot read when it exists, without rewriting it.
- Removed: the maintainers' bench tool (`tools/bench/`) and its tests; it is maintained in a separate repository.

### Changed

- Audio report: the core keeps the `Audio report: on` state line and, in `skills/orchestration/SKILL.md` section 6, hands the speech to the separate `microverse-speak` plugin (skill `microverse-speak:speak`). Without the plugin the orchestrator writes one trace line and speaks nothing.
- `orch-doctor`: the `audio-plugin` record replaces `audio`; with the audio report on, it is `ok` when `enabledPlugins` enables a `microverse-speak@…` plugin (local project settings, then project, then user settings; the first file naming it decides) and `warn` otherwise.

### Removed

- `orch-speak`, the `Stop` hook `audio-guard`, `skills/orchestration/audio.md`, the options `speak_voice`, `speak_rate`, `speak_pitch` and `speak_volume`, and the `audio` record of `orch-doctor`: they move to the `microverse-speak` plugin.

### Migration

1. Add the plugin's catalog (`claude plugin marketplace add julien-robert-info/microverse-speak`), install `microverse-speak@microverse-speak`, then run `/reload-plugins` or start a new conversation.
2. Enter `speak_voice`, `speak_rate`, `speak_pitch` and `speak_volume` again in the audio plugin's configuration: the values of the core are no longer read.
3. The `Audio report: on` line does not change.
4. While the plugin is not active there is no mp3, one trace line and the `audio-plugin` warning of the doctor.
5. edge-tts stays to be installed separately; `orch-speak --check` of the plugin verifies it.

## [0.6.0] - 2026-11-07

### Fixed

- `board` mod, narrow panes: a question card shows the id as the only button, with the title and each option title wrapping beside a letter button; the Pending/Sent pill no longer stretches; the Answer button has room above it; mission groups in list mode are separated by a blank row; a Merged card without a notes title no longer shows the long state sentence; "Cost per finished mission" ignores finished missions with no costed run in the period (a dash when none).

### Added

- Bench tool (`tools/bench/orch-bench.js`, maintainers only): `prepare` builds a throwaway one-commit copy of a repository at a task's base, `validate` checks that a task's hidden oracle fails at the base and passes at the tip and that its brief leaks nothing, `grade` scores what a pass delivered on `main`.
- bench: reading of pass transcripts (cost, leak, outcome)
- Quota off on the follow-up screens: `/microverse:status` and `orch-status` show `quota    off (<reason>)` with no advice line, `orch-report` prints and returns the same off answer, and the Board Cockpit shows a grey `Quota off: <reason>` line instead of the pace bars. `orch-status` and `orch-report` take `--mode auto|off`, passed from the `quota_mode` setting by the status hook, the skill's fallback and the Board.
- Portability CI: the tests run on Linux, macOS and Windows with Node.js 22 and 24 (`testedWith.node`), and a `clean-install` job runs `orch-doctor` and `plugin validate` on Linux and Windows with an empty home and the real Claude Code. The Claude Code version is written once, in `package.json` (`testedWith.claudeCode`); `engines.node` is now `>=22`.
- `board` mod: Usage tab (week quota curve with the expected pace, cost per mission and model with cache share, productivity tiles, agent lanes of the last 90 minutes, merges since the last report).
- `init` explains the three quota settings and how to change them; `orch-doctor` reports the audio engine (when the audio report is on) and whether the quota settings were ever adjusted (`audio` and `settings` records).
- `board` mod: questions section and detail in the style kit (a card per question with a Pending pill, the recommended option as the primary button, "Why it is asked" and option cards in the detail, folded Answered list).
- `board` mod: mission detail in the style kit (Id, title, state pill, six steps, cost / agent time / runs tiles, Overview / Runs / Review tabs, notes as cards by type); every line wraps, nothing is cut at 40 columns.
- `board` mod: agent cards and detail in the style kit (avatar, state pill, steps, Summary / Full text for the brief, tool call rows, usage split); briefs with numbered labels and no bold are read as templates.
- Audio report: the default voice follows the language (`orch-speak --lang <code>`, else the system language, else en-US-AndrewNeural) instead of being French. `orch-speak --check` looks for the engine and prints the voice, without a sound.
- `board` mod, foundation: a Board pane for Claude Desktop with the Cockpit tab (launch pace, context, series cost, running agents), the `/board` command and the types of its state. Inert without an orchestration profile. CI runs `plugin test` and uses Claude Code 2.1.306.
- `orch-quota --json` and `orch-usage --json` (by model, `--agents`, `--context`): one JSON object per run, with the same figures as the text, which is unchanged. A failure is `{ "v": 1, "error" }` with the exit code of the text. `orch-quota` also gives how many more agents the advice allows (`advice.more`).
- `agent-check --json`: one JSON object with the verdict, the commits and each control (`commits`, `merge`, `behind`, `worktree`, `merged`, `profile:<name>`, `patterns`) as `ok`, `fail` or `skip` with its detail and lines (a profile check not run by `--no-checks` is `skip`). The verdict and exit code are those of the text, which is unchanged. A refusal (unapproved profile, unknown branch, usage, lock held) is `{ "v": 1, "branch", "error" }`.
- `orch-report --json` and `orch-status --json`: one JSON object each (merges with their commits, agent runs and advisor calls, quota, context; for `orch-status` also the state file sections, the worktrees and the branches without one). A sibling that fails is `{ "error" }` under its key and the rest is still given. `orch-status` now reads its siblings as JSON in both modes instead of parsing their text, which is unchanged.

- Board, look: the top of the Cockpit follows the mock-up (header pills, segmented tabs, three bordered cards with full-cell bars, a stacked cost bar and big figures) on a reusable style kit (`hooks/board/tokens.ts`, `kit.tsx`); backgrounds are painted only when the host theme is known.

- Board, missions: six equal columns from 89 columns (folds below), headers and cards on the style kit (title from the notes file's H1, running agent, merge date and check state as pills), the mission notes as one fold per mission, a "Since the last report" list of merges, and an agent description such as `E33f2 …` or `E33j …` now links to mission `E33`.

- Board, wide layout: the detail drawer is 40 % of the pane and stays inside it, the main column no longer overflows, sections are drawn at the width of their own zone, `WIDE_AT` is 130 and the footer shows `N cols` to calibrate it.

- `orch-reading`: under Claude Desktop the model records the counters from `get_usage` as a `desktop` reading, so `orch-quota` and the quota guard see fresh 5h and week values where the extension and the status line do not run. The orchestration skill calls it before the budget check.

- `board` mod, questions: several answers go in one message (`Q97 b, Q98 a`). Each click adds to or replaces its question in the input box text, a typed draft still refuses the fill, a counter says how many answers wait, and "Fill all recommended" adds every recommendation. A question is marked answered when a message holding its answer is sent (new `prompt.submit` hook, which never alters a message).

- `board` mod, missions: the state file's mission table as columns (Design, Brief, Building, Review, To merge, Merged), agents linked to their mission, and a mission detail with its notes by type (Structured or Raw) and its runs.

- `board` mod, agents: each running agent as a card (captured brief summary, last tool, steps of a morty, commits ahead) with a detail (brief, activity, files changed) and a button that runs `agent-check` on its branch. The brief is kept in the store (40 most recent) at `agent.spawn`.

- `board` mod: at the end of each main turn it records the 5 h and week counters of `session.usage` through `scripts/statusline.js`, so `orch-quota` and the week's curve get readings under Claude Desktop where no status line runs. Written when a value changed or after 5 min; it works in projects with no orchestration profile.

- `orch-doctor` `counters` control: says where the quota counters come from and how old they are, or, with none, what to set up for the environment (status line in a terminal, the VS Code extension, the Board or `get_usage` on Desktop, `orch-reading --none` with a provider, gateway or API key). Reads `quota_mode`, never writes.
- `/microverse:doctor` and `orch-doctor [--json]`: reports in one command, with the action to take, whether Node.js, Claude Code and Git are at tested versions, the orchestration profile is present, valid and approved, the `servers` patterns are long enough and the hooks are enabled. Read-only; exit code 1 when a control is `fix`. The tested versions are `testedWith` in `package.json`.

- `quota_mode` setting (`auto` or `off`) and `orch-reading --none [--source get_usage|user]`: a plan with no quota windows (API key, Bedrock, Vertex, gateway) is no longer asked for counters and its agents start without pacing. `orch-quota --mode` and the quota guard resolve the mode: the `off` setting, else a `--none` marker newer than every reading, else counters when a weekly reading is current. `orch-quota --json` gains `mode`; when off it carries `mode`, `reason` and `advice`, with no counters. An old reading, a counters file that is unreadable or holds no Claude observation, or an explicit `--file` path that is absent, is never read as "no counter source": the counters are asked for.

- `board` mod, questions: the pending questions of the state file with their context, options and recommendation (read from the `### Q<n>.` block of the notes file), an Answered history, and an answer that fills your input box (`Q37 a`, or a free one) for you to send. `agents/rick.md` fixes the block format.

### Changed

- `/microverse:init` keeps `.claude/orchestration/` out of git by default (`.gitignore` line) and writes a `.worktreeinclude` that copies `rules.md` into the agents' worktrees; it offers `git rm -r --cached` for a profile already tracked.
- Audio report: the spoken text replaces or respells words from another language than the user's, so the voice no longer mispronounces them.

## [0.5.0] - 2026-10-28

### Added

- `quota-guard` hook (`PreToolUse`, `Agent|Task`): asks the user to confirm the launch of a `microverse:morty` or `microverse:rick` when the quota advice is at a limit, computed at each launch with no model request and read only; confirming launches the agent, and a non-interactive run (`claude -p`) denies it with the reason. It allows with a note when the weekly counter is above the pacing line.
- `orch-quota` warns when the 5h reading is over 15 minutes old; the hook passes the same warning to the orchestrator.

### Fixed

- An empty `orch-quota` numeric option (`--target ""`, `--five-hour ""`, `--agent-cost ""`) means unset instead of 0, which advised to stop everything.

### Changed

- `morty` instructions: plain single commands (no `cd &&`, `$(…)`, subshell), no search for unversioned files, background waits, and a per-test "red when <change>" line in the final report.
- `init` skill: tells the user that `model` and `advisorModel` apply to the next conversation, not the current one.
- `orchestration` skill: no longer asks to consult the advisor before ruling on a council review.

## [0.4.1] - 2026-10-27

- The approval line of `orch-trust` works outside the Claude Code CLI and without a local clone: it names the script by absolute path, wherever the plugin is installed (clone or plugin cache), and the project with the new `--project <dir>` option, valid in every mode. At the CLI prompt it starts with `!`; in the VS Code extension and the desktop app, where `!` would be sent to the model as a prompt, it is a command to run in a terminal. `agent-check` and the `after-compact` hook print the same line.

## [0.4.0] - 2026-10-24

- A `Stop` hook (`audio-guard`) makes the orchestrator send the mp3 of a `▶` message it showed without one while the audio report is on. The state file line is now written exactly `Audio report: on`.
- README: the writing rules are imported from the catalog folder Claude Code keeps for a GitHub install; the table of French voices gives way to `edge-tts --list-voices`.

## [0.3.2] - 2026-10-24

- The `orchestration` skill loads less text on every request: the series report format, the rules turning a defect into a mission and the design procedure with a `rick` moved to `report.md`, `series.md` and `design.md`, read when needed. The text is unchanged.
- README: installation commands for the public repository, and a link to the GitHub Releases page.
- README: the `powershell-guard` row was above the introduction; it is back in the Contents table.
- A `PreToolUse` hook denies a PowerShell command that runs a `bin/` script by name (`orch-*`, `agent-check`, `agent-cleanup`): the scripts have no extension and Windows opened an "Open with" dialog. `morty` is told to run them from Bash, or through `node`.
- Hooks and scripts no longer cut their output on a pipe: stdout is flushed before the process ends (a hook's JSON was truncated at 8192 bytes on macOS).
- `orch-quota` no longer counts an agent that has just finished as running: it reads the `finished` mark Claude Code writes to the agent's `.meta.json` (an agent resumed afterwards still counts). Agents without the mark keep the ten-minute window.

## [0.3.1] - 2026-10-21

- `notes/` is in the project's `.gitignore`, in the README and in the check of `/microverse:init`: the notes hold the design and the measurements of the missions and stay out of the repository.
- MIT license (`LICENSE`, `license` of the manifest).
- CI also runs the tests on macOS.

## [0.3.0] - 2026-10-21

- `/microverse:status` is easier to read: a header and a three-line summary (quota gauges with the expected pace, advice, context), state file lines cut at 100 characters, `✔ ● ? !` markers where the data says it, merges without their sub-commits, one total line for the agents (`--agents` lists the runs, `--verbose` adds the Pace, Running, Agent cost and Advice lines).
- The terminal status line shows the 5h and 7d counters as five-cell gauges, coloured green below the expected pace, yellow up to the target and red above (none with `NO_COLOR` or `TERM=dumb`). Run `statusline.js --install` again to refresh the copy.

## [0.2.0] - 2026-10-20

- The Windows `.cmd` wrappers of `bin/` are removed: cmd.exe expanded `& | % "` of an argument before Node started. Outside Git Bash and the Claude Code Bash tool, run a script as `node <plugin dir>\bin\<script> <args>`, and never give it text taken from a repository through cmd.exe or PowerShell.
- `council`, `rick` and `meeseeks` never use `Artifact` or `SendUserFile`: a review or notes go in the repository file the prompt names.
- Profile trust: `sanitize` also strips default-ignorable characters (variation selectors, soft hyphen, U+034F, U+3164…), so the approval screen and `orch-trust --commands` agree. The SessionStart hook tells the model to have an invalid profile fixed, or that the main worktree was not found, instead of asking for an approval; the README and the orchestration skill document both cases.

- Profile trust, strict schema: `setup`, `teardown` and `servers` must be arrays of strings and each check an object with a string `run`; anything else (or unreadable JSON) is state `invalid`: it cannot be approved, `--status` and `--commands` exit 1, `agent-check` exits 2 with the reason, and `agent-check` runs only the validated lists. `--commands` also refuses a command with hidden characters (tag, zero-width, bidi). A main worktree that cannot be found is unapproved, never `none`.

- Profile trust, review fixes: `orch-trust --commands setup|checks` prints the approved main profile's commands (agents run these, not their branch's file; exit 1 unapproved, exit 2 for a command with a line break or control character); `orch-trust` shows every command whole and ends by asking the user to type the approval, while `agent-check` bounds its listing and says what was omitted; `agent-check` compares the protected folder case-insensitively and sees renames out of it; the SubagentStop hook stops nothing until the profile is approved; a git dir not named `.git` (`--separate-git-dir`) resolves its main worktree; the fingerprint ignores CRLF conversion.
- Profile trust: the commands of `profile.json` run only after the user approves its fingerprint with the new `orch-trust` (`orch-trust <sha256>`, run by the user, never by an agent). The fingerprint is that of the main worktree's profile and is stored in `~/.claude/microverse/trust.json`. Unapproved, `agent-check` exits 2 without running anything, `morty` and the orchestration skill stop, and the SessionStart hook no longer loads the skill. A diff touching `.claude/orchestration/` fails `agent-check`. The README gains a trust-model section.
- `agent-check` and `agent-cleanup` refuse an invalid branch name (exit 2) and print everything from the repository sanitized; the branch listings show `(invalid name)`; git calls set `core.fsmonitor=false`.
- `agent-cleanup` only touches worktrees under `.claude/worktrees` and refuses any other worktree carrying the branch (it never unlocks or removes one of yours). Git calls set `GIT_OPTIONAL_LOCKS=0` so status checks do not take `index.lock` in live agent worktrees, and `agent-check` reclaims a stale lock atomically.
- Output hygiene: one shared `sanitize` strips terminal control sequences, line separators, bidi, zero-width and tag characters from commit subjects, branch names, agent descriptions and tool errors before `orch-status`, `orch-report`, `orch-usage`, `orch-speak`, the status hook and the SessionStart context print them (length-capped there). The stop-agent-servers journal is size-bounded and no longer records command-line arguments. The skills say how to write an apostrophe in a quoted option value.
- Optional audio report: tell the orchestrator to turn it on and each report or question message also arrives as an mp3 (SendUserFile). The new orch-speak turns the spoken text into speech with edge-tts (installed separately); options speak_voice (default fr-FR-HenriNeural), speak_rate (default +10%), speak_pitch and speak_volume.
- `/microverse:status` shows the orchestration at a glance in the terminal
  (missions and questions of `CLAUDE.local.md`, agent worktrees, branches
  without a worktree, merges since the last report, agent runs, quota,
  context) with no model request: a `UserPromptExpansion` hook runs the new
  read-only `orch-status` and blocks the command with its output. The last
  report is read from the `Last report` / `Dernier rapport` line of
  `CLAUDE.local.md` or given as argument. The skill body is the fallback when
  hooks are off.

- `orch-quota` reads the counters from the terminal status line readings as
  well as from the VS Code extension, so a CLI-only session gets its pacing
  advice. Per counter it takes the latest window not yet reset and its highest
  value; the `Counters:` line names the source and age of each. A weekly
  reading whose reset has passed is no longer used ("No current weekly
  reading"). Each run refreshes the installed copy of the status line script.
- The status line keeps a 15-day history of the rising readings
  (`statusline-history/<UTC day>.jsonl` in the data folder). `orch-quota` uses
  it for the usage at the start of the weekday period, and calibrates from it
  (points per dollar, agent cost) when the extension has no reading under 48
  hours old; the two sources are never mixed, `calibration.json` stores the
  `source`, a switch skips the plan-change comparison, and `--calibrate` names
  the source.
- `/microverse:init` offers the status line in `.claude/settings.local.json`;
  it replaces an earlier microverse status line once confirmed and leaves any
  other one untouched.
- `orch-quota --no-write` reads without writing: it does not refresh the
  installed status line script, deletes no expired reading and does not save the
  calibration (a stale one is recomputed in memory). `orch-report` accepts
  `--no-write`, passed to `orch-quota`, and `--session <id>`, passed to
  `orch-usage --context`.
- The `context-guard` hook ignores a prompt starting with `/microverse:status`,
  so its one-time warnings are not spent on a prompt that is not answered by
  the model.

- In a project set up with `/microverse:init`, every conversation (new,
  resumed, cleared or compacted) is told by the `SessionStart` hook to load the
  orchestration skill first; the hook now also runs on `clear` and no longer
  stays silent when there is no agent worktree.
- A series runs on its own by default: after a merge the next launchable
  mission starts, including missions generated from defects under guards
  (no new business rule, depth 1, fewer than three unconfirmed decisions in the
  zone, quota); questions wait for the series report unless nothing else can
  launch. New skill sections "Running a series" and "Stopping and resuming":
  on the user's word every agent commits its work and the state file gets a
  "Resume" section. The `SessionStart` hook also runs on `startup` and
  `resume` and lists the worktrees with last commit and uncommitted changes;
  `agent-cleanup --keep-branch` frees an interrupted branch; `morty` commits
  after each step and can resume a branch. The hook also gives the
  conversation's transcript path, and the stop procedure lives in
  `stop-resume.md`.
- The orchestration skill triggers on intent, in any language, instead of
  quoted phrases; the README documents what to say in "Talking to the
  orchestrator".
- Compaction happens at `compact_window`: Claude Code compacts about 33K below
  `autoCompactWindow`, so `/microverse:init` writes `compact_window` + 33000,
  `context-guard` warns when the setting is lower, and `orch-usage --context`
  uses the plugin option as its threshold.

- Agent/model combinations are a short table in the orchestration skill
  (`rick` Opus or Sonnet for a small mission, `morty` Sonnet, `council` Opus,
  `meeseeks` Haiku or Sonnet) and the new `PreToolUse` hook `agent-model-guard`
  denies any other launch of a `microverse:` agent, or one with no model.
- Cheaper, shorter work: design runs in two phases (a Sonnet `meeseeks` writes
  the code map, the `rick` requests measurements as recipes that a Haiku
  `meeseeks` runs, then the `rick` is resumed); `meeseeks` and `council` write
  one new file named by the prompt, so `council` returns only the verdict and
  one line per defect; briefs aim at about 60 tool calls and are split past
  about six rules or several layers.

- The unit of work is now called a mission (it was "chantier") in the skills,
  agents, hooks and scripts. Projects already set up rename the term in their
  state file (section titles, the `# Compact instructions` section) and in
  their notes index.
- The orchestration skill sorts its messages into trace lines (one line per
  event, detail in the notes, safe to skip) and messages for the user (report
  and questions) opened with `▶`. Each question is numbered and carries its
  context, the options and their effect, the recommendation and what waits on
  it, so it can be answered without reading the conversation; `rick` writes
  its open questions the same way.
- `rick` now designs chantiers instead of reviewing diffs: it measures on real
  data, settles the rules and writes them with a draft brief, the risky zones
  and the questions for the user in `notes/<chantier>.md`, the only file it
  writes. It runs in the background beside the `morty` agents. The diff
  review moves to the new `council` agent (Opus, read-only), which opens its
  report with a verdict. The orchestration skill no longer sends open
  investigations to a `general-purpose` Opus agent nor suggests opening the
  conversation on Opus for design.
- `orch-quota` allows agents side by side: up to 2 on the normal advice, 3 on
  speed up, bounded by the room left under the 5h limit. An agent is a
  `morty` or a `rick`; the advice moved to `paceAdvice` in `orch-lib.js`.
- `orch-quota --running <n> [--agent-cost 15]` launches no agent when the room
  left under `five_hour_limit`, minus the share of the running agents, is
  under what one agent uses (about 15 points of the 5h counter: a `morty` with
  its review, or a `rick`). It replaces the rule that only looked at the 5h
  counter being under 60 %; a series that started two missions at 80 % hit
  the limit.
- `orch-quota` counts the agents running on the whole account (subagent
  transcripts of all projects written in the last 10 minutes, `meeseeks` left
  out) when `--running` is not given, and learns the agent cost from the past
  runs: the 5h points per API-equivalent dollar, calibrated against the
  transcripts of all projects, times the median cost of a `rick` or of a
  `morty` plus its `council`. `--calibrate` recomputes and prints it; a ratio
  that moves by more than x2 in 48 hours is reported as a subscription change.
  The pricing code moved from `orch-usage` to `orch-lib.js`.
- The orchestration skill passes the `quota_file` option in single quotes: an
  unset option stays literal and made the command fail in bash.
- Briefs number their rules (R1…) and expected tests (T1…); the `morty`
  checks its diff against them before reporting, with a line per rule and
  test in its report; the orchestrator checks that table before calling
  `council` and passes it along. After a review, the fixes go back to the
  `morty` and are checked on the fix commits; `council` is relaunched only on
  what touches the risky zones again, on that range.
- `agent-check` refuses a second run on a worktree while the first is alive
  (lock file in the worktree's git dir, taken over when its process is gone):
  two `--merged` runs undid each other's merge and collided on the build
  tools' output lock.
- The series report aims at 15 to 20 lines through its wording, without
  dropping items: business decisions in full under "to confirm", technical
  choices and minor open points counted with their notes section, a new
  "incidents" section, the `council` verdict per merge, deployment steps once
  the user agrees to deploy, quota, agent cost and context on one line, with an
  example. Between reports, one line per event, under 150 characters.

- The orchestration skill lists what the orchestrator reads itself (state
  file, notes section, diff under review, code for a brief) and sends the rest
  to a `meeseeks`: database queries, logs, remote commands, searches through
  notes or large files, one `meeseeks` per measurement during design. A project
  skill holding the query recipe is named in the question; `meeseeks` follows
  it.

- The orchestrating conversation runs on Sonnet with Opus as advisor, so no
  model is chosen when opening it: `/microverse:init` offers to write
  `"model": "sonnet"` and `"advisorModel": "opus"` in
  `.claude/settings.local.json`, and the skill says when to consult the advisor.
  `lastContext` (hence `context-guard` and `orch-usage --context`) counts the
  last executor step of a request that called the advisor, not the sum of its
  steps. `orch-usage` lists advisor calls as `<model> (advisor)` rows priced at
  that model's rates, adds them to the cost of an agent run in `--agents`, and
  prices Haiku 5.5 steps one by one for the size tier; `orch-report` prints an
  `Advisor: N calls, X $` line. `meeseeks` never calls the advisor; `morty` only
  when a failure repeats.

- The orchestrating conversation is no longer switched around 150K tokens:
  Claude Code compacts it at the new `compact_window` setting (default 150000),
  which `/microverse:init` offers to write as `autoCompactWindow` in
  `.claude/settings.local.json`, along with a `# Compact instructions` section
  in `CLAUDE.local.md`. `context-guard` now warns once when the context nears
  the window (update the state file), re-armed after a compaction, and once when
  it is past the window (`autoCompactWindow` probably unset). New `SessionStart`
  hook (`scripts/after-compact.js`, matcher `compact`): lists the agent
  worktrees and whether they are merged. The skill's "Switching conversation"
  section became "Compaction".
- `morty` fast-forwards its worktree to `main` before working: with a remote,
  the worktree starts from `origin/HEAD`, not the local `HEAD`.
- New `UserPromptSubmit` hook (`scripts/context-guard.js`), active in projects
  with an orchestration profile: warns once per 50K step above 150K tokens of
  context, and once per session when `CLAUDE.local.md` exceeds 60 lines. The
  context computation moved to `orch-lib.js` (`lastContext`), shared with
  `orch-usage --context`.
- The orchestration skill describes `notes/<chantier>.md` with an index in
  `NOTES.local.md`; the brief asks for a test that fails before a bug fix.
- `agent-check` reports whether the branch merges cleanly into the base and how
  many commits the base gained; `--merged` runs the checks on the merge result.
- `agent-check`: an added line starting with `++` is no longer taken for a file
  header by the pattern scan.
- Script `orch-report --since <commit>`: the mechanical parts of the series
  report (merges, agent runs and cost, quota, context size) in Markdown.

## [0.1.0] - 2026-10-11

- Skills `orchestration` and `init`.
- Agents `morty` (implements a brief, Sonnet), `meeseeks` (answers one question,
  Haiku, read-only) and `rick` (reviews a risky diff, Opus, read-only).
- Scripts `orch-quota`, `orch-usage` (`--context`, `--agents`), `agent-check`
  (with the profile's `teardown`) and `agent-cleanup`.
- `SubagentStop` hook stopping the servers a finished agent left running, on
  Windows, macOS and Linux.
- Writing rules in `user/CLAUDE.md`.
