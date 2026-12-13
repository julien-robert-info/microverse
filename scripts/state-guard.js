// Stop hook: at the end of a turn of the orchestrating conversation, refuses
// once to stop when CLAUDE.local.md does not reflect a merge or a running agent.
// Two checks, both independent of the language of the file: the short SHA of
// the last merge commit of the branch (only when that merge is newer than the
// file) and the branch name of every agent worktree must appear in it. A
// sentence that became false is invisible to it.
//
// Active only in the main worktree of a repository with an orchestration
// profile and a CLAUDE.local.md. Silent on `stop_hook_active` (one refusal per
// turn), on input carrying an `agent_id`, and on any internal error: the hook
// never blocks because of itself. At most two git calls.
"use strict";

const { readFileSync, statSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { git, listWorktrees, sanitize } = require("./orch-lib.js");

const FIELD_MAX = 80;
const MAX_LINES = 5;

// Paths are compared in a normal form: git and the environment disagree on
// drive-letter case and separators on Windows.
const norm = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (payload.stop_hook_active || payload.agent_id) return;
  const cwd = resolve(payload.cwd || process.cwd());

  let state, mtimeMs;
  try {
    readFileSync(join(cwd, ".claude", "orchestration", "profile.json"));
    state = readFileSync(join(cwd, "CLAUDE.local.md"), "utf8");
    mtimeMs = statSync(join(cwd, "CLAUDE.local.md")).mtimeMs;
  } catch {
    return;
  }

  // The first worktree git lists is the main one.
  const all = listWorktrees(cwd);
  if (!all.length || norm(all[0].path) !== norm(cwd)) return;

  const reasons = [];
  const field = (s) => sanitize(s, FIELD_MAX).replace(/\n/g, " ");

  const log = git(["log", "-1", "--merges", "--first-parent", "--format=%H%x09%ct%x09%s"], cwd);
  if (log.code === 0 && log.out.trim()) {
    const [sha, ct, ...subject] = log.out.trim().split("\t");
    const sha7 = sha.slice(0, 7);
    // Epochs on both sides: commit time is in seconds, mtime in milliseconds.
    if (Number(ct) * 1000 > mtimeMs && !state.includes(sha7)) {
      reasons.push(`merge ${sha7} (${field(subject.join("\t"))}) is not in CLAUDE.local.md: update the missions table`);
    }
  }

  const prefix = `${norm(cwd)}/.claude/worktrees/`;
  for (const wt of all.slice(1)) {
    if (!wt.branch || !norm(wt.path).startsWith(prefix)) continue;
    if (!state.includes(wt.branch)) reasons.push(`agent branch ${field(wt.branch)} is not in CLAUDE.local.md`);
  }

  if (!reasons.length) return;
  const shown = reasons.slice(0, MAX_LINES);
  if (reasons.length > MAX_LINES) shown[MAX_LINES - 1] = `${reasons.length - MAX_LINES + 1} more reasons`;
  process.stdout.write(JSON.stringify({ decision: "block", reason: shown.join("\n") }));
}

try {
  main();
} catch {}
// Not process.exit: on a pipe stdout is flushed asynchronously and exit cuts it.
process.exitCode = 0;
