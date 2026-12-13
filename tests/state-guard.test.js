"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, realpathSync, utimesSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, git, makeRepo } = require("./helpers.js");

const HOOK = join(ROOT, "scripts", "state-guard.js");

const run = (cwd, input = {}) => {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "Stop", cwd, ...input }),
    cwd,
    encoding: "utf8",
    timeout: 20000,
  });
  return { status: r.status, out: r.stdout, err: r.stderr, json: r.stdout ? JSON.parse(r.stdout) : null };
};

const secondsAgo = (s) => new Date(Date.now() - s * 1000);

// Writes the state file with its mtime `age` seconds in the past.
function writeState(dir, text, age = 3600) {
  const file = join(dir, "CLAUDE.local.md");
  writeFileSync(file, text);
  utimesSync(file, secondsAgo(age), secondsAgo(age));
}

// Merges feat/x into main with a merge commit; returns its short SHA.
function mergeFeature(dir) {
  git(dir, "merge", "--no-ff", "-q", "-m", "merge: feat x", "feat/x");
  return git(dir, "rev-parse", "--short=7", "HEAD").out.trim();
}

test("T1 without a profile nothing is said", () => {
  const { dir } = makeRepo({});
  const noProfile = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-sg-")));
  git(noProfile, "init", "-q", ".");
  writeFileSync(join(noProfile, "CLAUDE.local.md"), "empty\n");
  const r = run(noProfile);
  assert.equal(r.status, 0);
  assert.equal(r.out, "");
  // A profile without a state file is silent too.
  assert.equal(run(dir).out, "");
});

test("T2 a merge newer than the file whose SHA is absent is refused", () => {
  const { dir } = makeRepo({});
  writeState(dir, "## Missions\n- feat/x running\n");
  const sha = mergeFeature(dir);
  const r = run(dir);
  assert.equal(r.status, 0);
  assert.equal(r.json.decision, "block");
  assert.ok(r.json.reason.includes(`merge ${sha} (merge: feat x) is not in CLAUDE.local.md: update the missions table`));
  assert.equal(r.json.reason.split("\n").length, 1);
});

test("T3 a merge whose SHA is in the file is not refused", () => {
  const { dir } = makeRepo({});
  writeState(dir, "x");
  const sha = mergeFeature(dir);
  writeState(dir, `- feat/x merged ${sha}\n`);
  const r = run(dir);
  assert.equal(r.status, 0);
  assert.equal(r.out, "");
});

test("T4 a file modified after the merge is not refused", () => {
  const { dir } = makeRepo({});
  mergeFeature(dir);
  writeState(dir, "- feat/x done, no sha\n", -60);
  assert.equal(run(dir).out, "");
});

test("T5 an agent worktree whose branch is missing from the file is refused", () => {
  const { dir } = makeRepo({});
  writeState(dir, "## Missions\n- nothing\n");
  const r = run(dir);
  assert.equal(r.json.decision, "block");
  assert.equal(r.json.reason, "agent branch feat/x is not in CLAUDE.local.md");
  // A branch named in the file is accepted; a detached worktree is ignored.
  writeState(dir, "- feat/x running\n");
  git(dir, "worktree", "add", "-q", "--detach", join(dir, ".claude", "worktrees", "d"));
  assert.equal(run(dir).out, "");
});

test("T6 stop_hook_active and agent_id give nothing", () => {
  const { dir } = makeRepo({});
  writeState(dir, "nothing\n");
  assert.equal(run(dir).json.decision, "block");
  assert.equal(run(dir, { stop_hook_active: true }).out, "");
  assert.equal(run(dir, { agent_id: "a1" }).out, "");
});

test("T7 two reasons give one refusal with two lines", () => {
  const { dir } = makeRepo({});
  writeState(dir, "nothing\n");
  const sha = mergeFeature(dir);
  const r = run(dir);
  const lines = r.json.reason.split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith(`merge ${sha} `));
  assert.ok(lines[1].startsWith("agent branch feat/x "));
});

test("T8 git failing (outside a repository) exits 0 without output", () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-sg-")));
  writeFileSync(join(dir, "CLAUDE.local.md"), "x\n");
  require("node:fs").mkdirSync(join(dir, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(dir, ".claude", "orchestration", "profile.json"), "{}");
  const r = run(dir);
  assert.equal(r.status, 0);
  assert.equal(r.out, "");
  assert.equal(run(dir, {}).err, "");
});

test("in a subdirectory or an agent worktree nothing is said", () => {
  const { dir, wt } = makeRepo({});
  writeState(dir, "nothing\n");
  writeState(wt, "nothing\n");
  assert.equal(run(wt).out, "");
});
