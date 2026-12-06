---
name: init
description: Prepare a project for orchestration by agents — examine the stack and write the profile `.claude/orchestration/profile.json` (worktree setup, checks, servers, patterns, shared resources) and `rules.md` (the project's rules and traps), then check `.gitignore` and write `.worktreeinclude`. Use when the user asks to initialize orchestration in a project ("initialise l'orchestration"), or when the `orchestration` skill finds no profile.
---

# A project's orchestration profile

Write reports, questions and summaries in the language the user writes in.

The profile tells agents and scripts how to work in this project. It is
kept out of the repository by default, in `.claude/orchestration/` (git-ignored;
only `rules.md` is copied into the agents' worktrees, by a `.worktreeinclude`).
A project that shares the profile with a team removes the `.gitignore` line and
versions it.

## 1. Examine the project

Read the manifests present (`package.json`, `pyproject.toml`, `Cargo.toml`,
`go.mod`, `pom.xml`, `Makefile`, `docker-compose.yml`…), the lint and test
configuration, the project's `CLAUDE.md`, the skills and agents under
`.claude/`, and a `README`. Derive from them:

- what a fresh worktree must run to be usable (dependency installation, code
  generation);
- a branch's checks: typing, tests, lint, build; and those that only matter if
  certain folders change;
- the servers an agent may start (development server, preview server);
- the resources only one task at a time may touch (database schema, local
  database, shared configuration file);
- the project's own rules and traps.

## 2. Write `profile.json`

```json
{
  "setup": ["npm ci"],
  "checks": [
    { "name": "typecheck", "run": "npm run typecheck" },
    { "name": "tests", "run": "npm test" },
    { "name": "build", "run": "npm run build", "paths": ["src/", "app/"] }
  ],
  "teardown": ["git checkout -- next-env.d.ts"],
  "servers": ["/next/"],
  "diffPatterns": [{ "pattern": "console\\.log\\(", "why": "leftover debug trace" }],
  "shared": ["database schema (migration number reserved in CLAUDE.local.md)"]
}
```

- `setup`: commands the `morty` runs in order in a fresh worktree.
- `checks`: run by `agent-check` in the agent's worktree, and by the agent
  before its report. `paths` (optional): path prefixes; the check runs only if
  the diff touches one of them.
- `teardown`: commands `agent-check` runs after the checks to restore tracked
  files they rewrite (generated code); a worktree left modified cannot be
  removed by `agent-cleanup`.
- `servers`: command-line substrings of a server (`/` or `\` separators are
  interchangeable); the `SubagentStop` hook stops the finished agent's
  processes that contain one. Stay precise: a pattern that is too broad would
  stop tests still running.
- `diffPatterns`: regular expressions (JavaScript) searched by `agent-check` in
  the added lines, with the reason. UTF-8 double encoding is already searched.
- `shared`: free text read by the orchestrator before launching two agents.

## 3. Write `rules.md`

Short, in imperatives, read first by every agent: stack conventions (versions
to check, imposed style, language of code and interface), what an agent must
never do (production, reserved ports, containers), how to verify an interface
or a processing step, the project's skills to follow for a given kind of change.
No generic procedure: it is already in the agents' definitions.

## 4. Have it validated, then write

Show both files to the user, integrate their corrections, then write them.
Also check:

- `.gitignore` contains `CLAUDE.local.md`, `NOTES.local.md`, `notes/`,
  `.claude/worktrees/` and `.claude/orchestration/`; offer to add what is
  missing;
- if `git ls-files .claude/orchestration` is not empty (profile already
  tracked), say so and offer `git rm -r --cached .claude/orchestration` (the
  files stay on disk). Warn that the history keeps them and that, for anyone
  who pulls that commit, the tracked files are deleted from their working
  folder. Never run it without the user's agreement;
- write `.worktreeinclude` at the project root with the line
  `.claude/orchestration/rules.md`: create it if missing, keep the existing
  lines, add no duplicate. This file is versioned (it holds only a path).
  `rules.md` is the only file listed: `profile.json` is read from the main
  worktree by the scripts and `orch-trust`, never from a branch's, and `rick`,
  `council` and `meeseeks` run in the main worktree. Offer to add other
  unversioned files a worktree needs (`.env`…) to it;
- offer to merge `"autoCompactWindow"` into `.claude/settings.local.json`
  (create it if missing, keep every existing key), set to
  `${user_config.compact_window}` + 33000 (at most 1000000), so Claude Code
  compacts the orchestrating conversation at `compact_window` tokens: it
  compacts about 33K below this setting (reserved output budget and buffer);
  merge `"model": "sonnet"` and `"advisorModel": "opus"` in the same file: the
  orchestrating conversation runs on Sonnet and consults Opus at decision
  points, so no model has to be chosen when opening a conversation. These keys
  take effect in conversations opened after the write: tell the user to open a
  new conversation before orchestrating. Check that file is ignored by git;
- offer the microverse status line, which records the quota counters for
  `orch-quota` in terminal sessions (the VS Code panel runs no status line):
  run `node "${CLAUDE_PLUGIN_ROOT}/scripts/statusline.js" --install`, which
  copies the script to `~/.claude/microverse/` and prints the `statusLine`
  setting, then look at `statusLine` in `.claude/settings.local.json`:
  - absent, or already the printed command: merge the printed setting (nothing
    to do when it is already there);
  - a command that points into `.claude/microverse/` (an earlier microverse
    script): replace it once the user confirms, and give them the old command;
  - any other command: write nothing; show the printed setting and say that
    their own script can pass its stdin on to that command, or that they can
    replace it by hand;
- explain the four quota settings, unless
  `orch-quota --no-write --mode '${user_config.quota_mode}'`
  says `Quota: off` (nothing is paced then). Say it in the user's language,
  then ask whether they want to change the values; never change them yourself:
  `week_target` (98): the share of the weekly limit the orchestrator aims to
  have used when the week resets; past it no agent is resumed, and no new agent
  starts within 3 points of it. `end_reserve` (empty: `weekday_reserve`, else
  30) and `end_reserve_days` (5): the weekly window ends with a reserve: its
  last `end_reserve_days` days, the reset day included, from 00:00 local time,
  share the last `end_reserve` points up to the target; before them agents may
  use up to target minus reserve (68 % by default). With a Friday reset that is
  Monday to Friday. `weekday_reserve`, the old name of `end_reserve`, is read
  while `end_reserve` is empty. `five_hour_limit` (90): past it no new agent
  starts until the 5-hour window resets; 5 points higher none is resumed. Two
  common choices: one even pace over the whole window, set `end_reserve` to 0;
  no limit at all, set `quota_mode` to `off` (no counter is read, no advice, no
  launch is held). Lower the target to keep room for your own use. Change
  them with /plugin → microverse → configure, or
  `claude plugin configure microverse`. Never run that command yourself;
- offer to append to the state file `CLAUDE.local.md` a `# Compact instructions`
  section of three or four lines, in the user's language: the summary keeps the
  missions in progress with their branches, the agents launched and not yet
  returned, the decisions not yet written to the notes, the questions awaiting
  the user. The Board reads that file in a fixed format: read
  `${CLAUDE_PLUGIN_ROOT}/skills/orchestration/state-file.md`. When
  `CLAUDE.local.md` does not exist, propose creating it in one write with the
  skeleton of that file (headings and table header only, no example row), then
  `# Compact instructions` last. When it exists, rewrite nothing: check that a
  heading containing "question" sits above the question bullets (a plain
  `Pending questions:` line is not read) and that the first cell of each mission
  row is the Id alone (not `M1 Feed schema`), and show what to change;
- tell the user that once the profile exists, the plugin's `SessionStart` hook
  loads the orchestration skill in every conversation of the project (new,
  resumed, cleared or compacted); nothing to configure;
- once the user has approved the profile (`orch-trust --status` exits 0), run
  each command printed by `orch-trust --commands checks` once on the current
  branch, to verify it passes before making it a criterion; never run them
  from the unapproved file.
- end by asking the user to approve the profile you wrote: run `orch-trust`
  to show them its fingerprint and commands, then give them, word for
  word, the approval line it prints. Until then the hook, `agent-check` and
  the agents run none of its commands. Never run that line
  (`orch-trust <sha256>`, or its `node` form) yourself, and do not rewrite the profile after they approved it without
  asking again.
