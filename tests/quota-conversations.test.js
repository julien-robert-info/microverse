"use strict";

// Active conversations of other projects count in the room `orch-quota` and the
// quota guard keep: countRunning, the cost, the JSON, the text line, the hook.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, git, makeAccount, script: runScript } = require("./helpers.js");
const lib = require("../scripts/orch-lib.js");

const MIN = 60e3;
const HOUR = 3600e3;
// An empty APPDATA keeps the real extension readings out of the tests.
const emptyAppData = mkdtempSync(join(tmpdir(), "microverse-appdata-"));
const script = (name, args, cwd, env) => runScript(name, args, cwd, { APPDATA: emptyAppData, ...env });

const transcripts = (acc) => lib.walkTranscripts(join(acc.home, ".claude", "projects"));
const slugOf = (acc, name) => lib.projectSlug(join(acc.home, name));

// A conversation of `project` whose last written timestamp is `ageMs` old; its
// file time stays fresh (it is written now).
function talk(acc, project, ageMs, now = Date.now()) {
  acc.project(project);
  acc.conversation(project, now - ageMs, 1);
}

test("T1: a conversation of another project, last timestamp 2 min ago, counts", () => {
  const acc = makeAccount();
  acc.project("proj-a");
  talk(acc, "proj-b", 2 * MIN);
  const r = lib.countRunning(transcripts(acc), { currentSlug: slugOf(acc, "proj-a") });
  assert.equal(r.conversations, 1);
  assert.equal(r.total, 0, "a conversation is not an agent");
  assert.equal(r.others, 0);
});

test("T2: the same conversation in the current project never counts", () => {
  const acc = makeAccount();
  talk(acc, "proj-a", 2 * MIN);
  assert.equal(lib.countRunning(transcripts(acc), { currentSlug: slugOf(acc, "proj-a") }).conversations, 0);
});

test("T3: a timestamp 12 min old does not count, whatever the file time", () => {
  const acc = makeAccount();
  talk(acc, "proj-b", 12 * MIN);
  assert.equal(lib.countRunning(transcripts(acc), { currentSlug: slugOf(acc, "proj-a") }).conversations, 0);
});

test("T4: a tail with no readable timestamp does not count, though the file is fresh", () => {
  const acc = makeAccount();
  acc.project("proj-b");
  acc.conversation("proj-b", Date.now() - MIN, 1);
  const file = transcripts(acc)[0].path;
  writeFileSync(file, '{"type":"queue-operation","operation":"enqueue"}\nnot json at all\n');
  const [f] = transcripts(acc);
  assert.ok(f.mtime > Date.now() - MIN, "the prefilter lets it through");
  assert.equal(lib.countRunning([f], { currentSlug: "other-slug" }).conversations, 0);
  // The default of lastActivity is unchanged: the file time, which agents rely on.
  assert.equal(lib.lastActivity(file, 1234), 1234);
  assert.equal(lib.lastActivity(file, 1234, null, { exact: true }), null);
});

test("T5: a conversation and an agent of the same session of another project: others 1, conversations 1", () => {
  const acc = makeAccount();
  acc.project("proj-a");
  const now = Date.now();
  talk(acc, "proj-b", 2 * MIN, now);
  acc.agent("proj-b", "a1", "microverse:morty", [{ ts: now - MIN, dollars: 1 }], MIN, {}, "main");
  const r = lib.countRunning(transcripts(acc), { now, currentSlug: slugOf(acc, "proj-a") });
  assert.equal(r.others, 1);
  assert.equal(r.conversations, 1);
  assert.equal(r.total, 1);
});

test("T6: one conversation (6 points) takes the room of the only agent that fitted", () => {
  const state = { used7: 10, delta: 0, target: 98, period: 98, fiveLimit: 90, running: 0, launchCost: 20 };
  const none = lib.runningTotalCost({ agents: [], conversations: 0 }, null, 15);
  const one = lib.runningTotalCost({ agents: [], conversations: 1 }, null, 15);
  assert.equal(one - none, lib.CONVERSATION_COST);
  assert.equal(lib.CONVERSATION_COST, 6);
  // 25 points of room, an agent of 20: one fits; under 20 after the 6 points of the conversation.
  const without = lib.paceDecision({ ...state, used5: 65, runningPoints: none });
  assert.equal(without.level, "launch");
  assert.equal(without.more, 1);
  const withConversation = lib.paceDecision({ ...state, used5: 65, runningPoints: one });
  assert.equal(withConversation.level, "no-room");
  assert.equal(withConversation.more, 0);
  // The agents' own cost is added to it once, not replaced.
  assert.equal(lib.runningTotalCost({ agents: [{ role: "general-purpose" }, {}], conversations: 2 }, null, 7), 7 + 7 + 12);
});

function quotaFile(five = 0.1) {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: 0.4, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: five, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

// proj-a is where orch-quota runs; `others` lists the projects with a conversation 2 min old.
function quota(others, args = []) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  for (const p of others) talk(acc, p, 2 * MIN);
  const r = script("orch-quota", ["--file", quotaFile(), "--no-write", ...args], cwd, acc.env);
  assert.equal(r.code, 0, r.out);
  return r.out;
}

test("T7: --json gives running.conversations, null with --running, and counts them in running.points", () => {
  const out = JSON.parse(quota(["proj-b"], ["--json"]));
  assert.equal(out.v, 1);
  assert.equal(out.running.conversations, 1);
  assert.equal(out.running.total, 0);
  assert.equal(out.running.points, 6);
  const given = JSON.parse(quota(["proj-b"], ["--json", "--running", "2"]));
  assert.equal(given.running.conversations, null);
  assert.equal(given.running.total, 2);
  assert.equal(given.running.points, null);
});

test("T8: the Running line is the old one without conversation, and ends with them otherwise", () => {
  assert.match(quota([]), /^Running: 0 agents \(~0 points; 0 in other projects\)$/m);
  assert.match(quota(["proj-b"]), /^Running: 0 agents \(~6 points; 0 in other projects, 1 conversation in other projects\)$/m);
  assert.match(quota(["proj-b", "proj-c"]), /^Running: 0 agents \(~12 points; 0 in other projects, 2 conversations in other projects\)$/m);
  assert.match(quota(["proj-b"], ["--running", "1"]), /^Running: 1 agent \(given\)$/m);
});

// The hook, in proj-a with a profile; the 5h counter at `five` %, no calibration (an agent costs 15).
function guard(five, others) {
  const acc = makeAccount();
  const project = acc.project("proj-a");
  mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  for (const p of others) talk(acc, p, 2 * MIN);
  const payload = { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "microverse:morty", model: "sonnet", description: "x", prompt: "y" }, cwd: project };
  const env = { ...process.env, ...acc.env, APPDATA: acc.home, CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_OPTION_QUOTA_FILE: quotaFile(five / 100) };
  for (const k of ["WEEK_TARGET", "END_RESERVE", "END_RESERVE_DAYS", "WEEKDAY_RESERVE", "FIVE_HOUR_LIMIT", "QUOTA_MODE"]) delete env[`CLAUDE_PLUGIN_OPTION_${k}`];
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "quota-guard.js")], { input: JSON.stringify(payload), encoding: "utf8", env });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

test("T9: the guard asks when a conversation of another project leaves less than one agent of room", () => {
  // 5h at 70 %, limit 90: 20 points of room, an agent costs 15.
  assert.equal(guard(70, []), null);
  const out = guard(70, ["proj-b"]);
  assert.equal(out.permissionDecision, "ask");
  assert.match(out.permissionDecisionReason, /no new agent: 20 points left before the 5h limit, ~6 points kept for conversations in other projects and about 15 for the next/);
  assert.match(out.permissionDecisionReason, /0 running \(~6 points\)/);
  // A conversation of the current project is not counted.
  assert.equal(guard(70, ["proj-a"]), null);
});

test("D1: run from an agent worktree, the conversation of the main project is not another project", () => {
  const acc = makeAccount();
  const main = acc.project("proj-a");
  git(main, "init", "-q", "-b", "main", ".");
  git(main, "config", "user.name", "Test");
  git(main, "config", "user.email", "test@example.com");
  writeFileSync(join(main, "f.txt"), "x\n");
  git(main, "add", "-A");
  git(main, "commit", "-qm", "chore: init");
  const wt = join(main, ".claude", "worktrees", "w");
  git(main, "worktree", "add", "-q", "-b", "feat/x", wt);
  talk(acc, "proj-a", 2 * MIN);
  for (const cwd of [wt, join(wt, ".claude")]) {
    mkdirSync(cwd, { recursive: true });
    const r = script("orch-quota", ["--file", quotaFile(), "--no-write", "--json"], cwd, acc.env);
    assert.equal(r.code, 0, r.out);
    assert.equal(JSON.parse(r.out).running.conversations, 0, cwd);
  }
  // A sibling project whose name starts with the main one's still counts.
  talk(acc, "proj-a-speak", 2 * MIN);
  const r = script("orch-quota", ["--file", quotaFile(), "--no-write", "--json"], wt, acc.env);
  assert.equal(JSON.parse(r.out).running.conversations, 1);
});

test("D3: --agent-cost without --running still reserves the conversations", () => {
  const out = JSON.parse(quota(["proj-b"], ["--json", "--agent-cost", "7"]));
  assert.equal(out.running.conversations, 1);
  assert.equal(out.running.points, 6);
  assert.equal(out.running.total, 0);
  assert.equal(JSON.parse(quota([], ["--json", "--agent-cost", "7"])).running.points, 0);
});
