# A mission in another repository: a session

An agent shares the folder of the conversation that launched it, and
`agent-check` and `agent-cleanup` read the repository of the current folder and
its approved profile. So a mission in **another repository** cannot be an agent:
it goes to a session of the desktop app, which orchestrates in that repository.
In this repository, missions are always agents.

## 1. Prerequisites, in this order

1. The `mcp__ccd_session__start_session` tool exists (desktop app). It is a
   deferred tool: load it first with `ToolSearch` (`select:mcp__ccd_session__start_session`;
   load `SendMessage`, `list_sessions` and `stop_session` the same way when
   needed). If it does not exist, use the CLI fallback (§ 9).
2. The user named the folder in the chat. The tool accepts another `cwd` only
   with `initiation: user_asked` and a place the user named. Otherwise ask
   for it: only the user can name it.
3. No live session already has that folder (`list_sessions`). If one does,
   write to it with `SendMessage` instead of opening a second one: one
   conversation orchestrates a repository.
4. If the other repository has no profile, tell the user they will have to
   approve it with `orch-trust` inside the session.

## 2. Parameters of `start_session`

- `initiation: "user_asked"`.
- `context: "fresh"`, with a `background` of at least 80 characters.
- `cwd`: the real folder, written with backslashes on Windows
  (`D:\work\other-repo`). The form `D:/work/other-repo` is refused as "reached
  through a symbolic link or another spelling of its folder".
- `use_worktree: false`: the session creates the worktrees of its own agents.
- `model`: always passed, the orchestration model of the roles table (Sonnet).
  Left out, the session inherits the parent's model, often Opus.
- `effort` and `permission_mode`: not passed.
- `title`: starts with the mission's Id (`E12 other-repo cache`).

## 3. Prompt of the session

Fill the fields between chevrons; the session does not read the parent's notes,
so the brief goes in whole.

```text
Load the skill microverse:orchestration. You orchestrate mission <Id> in this
repository (<folder>) and nothing else.

Brief:
<the whole brief, as in brief.md>

Done means: merged on the local main of this repository, checks green,
worktrees of your agents cleaned up with agent-cleanup.

Limits: no push, no publication and no installation without the user. Open no
other session. Write nothing in <parent repository>.

Report: the last message of every turn starts with ONE line of fewer than 400
characters, then the detail:
<Id>: done|blocked|waiting for the user; main <hash>; tests <n> green; remaining: <...>
```

## 4. Report

Only the first 400 characters of a session's last message reach the parent in
the end-of-turn note, so the first line carries the verdict: done, blocked or
waiting for the user; the `main` hash; the number of passing tests; what
remains. The detail follows it.

## 5. Following up

- Read the end-of-turn notes. A note is not the end of the mission until its
  report line says done.
- Answer with `SendMessage`; `to` is the session id (`local_…`).
- Read the session's transcript (`list_events`) only when the report line is
  missing or contradicts itself.

## 6. Verification and merge

The session runs `agent-check`, the review (council, per `review.md`), the
merge and `agent-cleanup` in its own repository. The parent checks read-only:

- `git -C <folder> log --oneline -3`: the announced hash is on `main`;
- `git -C <folder> worktree list`: no agent worktree is left;
- the mission's line in that repository's state file.

The parent never writes in the other repository.

## 7. State file of the parent

The mission's row has branch `—` and a state of the form
`session <name> (local_…) in <folder>: <step>`; on return, the hash of the other
repository followed by "(other repository)". The form is in `state-file.md`.

## 8. End of the session

The parent never archives a session: archiving needs the user's agreement. It
stops it (`stop_session`) only when the user asks, or when the budget says stop.

`orch-quota` and the quota guard already keep 6 points of the 5h counter per
active session in another project, and count its agents: see `budget.md`.

## 9. CLI fallback

Without `start_session`, ask the user to open a conversation in that folder and
give them the prompt of § 3, filled in.

## 10. Opened by a hub

A conversation a microverse hub opened for the whole repository has no imposed
mission: it applies the inbox events and reports in one line. The hub's
prompts, detaching and the quota are in `skills/hub/SKILL.md`; the rules of §§
1-9 do not change.
