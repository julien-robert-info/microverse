"use strict";

// The hub's priorities in the quota: the reserve a better-ranked project with an
// active conversation keeps, the pause, and what orch-quota and the hook say.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, makeAccount, script: runScript } = require("./helpers.js");
const lib = require("../scripts/orch-lib.js");

const MIN = 60e3;
const HOUR = 3600e3;
const emptyAppData = mkdtempSync(join(tmpdir(), "microverse-appdata-"));
const script = (name, args, cwd, env) => runScript(name, args, cwd, { APPDATA: emptyAppData, ...env });

// The dearest launch with no calibration: what the reserve is made of.
const WORST = lib.launchCost(null, null).points;

function quotaFile({ five = 0.1, week = 0.4 } = {}) {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: week, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: five, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

// A registry entry; `root` is the folder of the project in the account.
const entry = (acc, name, rank, paused = false) => ({ name, root: join(acc.home, name), rank, paused, session: null, added: "2026-01-01T00:00:00Z" });
const writeRegistry = (acc, projects) => {
  mkdirSync(join(acc.home, ".claude", "microverse"), { recursive: true });
  writeFileSync(join(acc.home, ".claude", "microverse", "projects.json"), JSON.stringify({ v: 1, hub: null, projects }));
};

// proj-a runs the script; `others` = [[project, age of its last timestamp in ms]]
// have a conversation; `projects` = [[name, rank, paused]] are in the registry
// (null: no registry file).
function setup(others, projects) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  for (const [p, age] of others) {
    acc.project(p);
    acc.conversation(p, Date.now() - age, 1);
  }
  if (projects) writeRegistry(acc, projects.map(([n, r, paused]) => entry(acc, n, r, paused)));
  return { acc, cwd };
}

function quota(others, projects, args = [], file = quotaFile()) {
  const { acc, cwd } = setup(others, projects);
  const r = script("orch-quota", ["--file", file, "--no-write", ...args], cwd, acc.env);
  assert.equal(r.code, 0, r.out);
  return r.out;
}
const quotaJson = (others, projects, args = [], file) => JSON.parse(quota(others, projects, ["--json", ...args], file));

test("T1: rank 2 behind an active rank 1: the reserve is one worst launch, ahead names it", () => {
  const out = quotaJson([["proj-b", 2 * MIN]], [["proj-a", 2], ["proj-b", 1]]);
  assert.deepEqual(out.priority, { rank: 2, paused: false, reserve: WORST, ahead: ["proj-b"] });
  assert.ok(WORST >= 1);
  // The reserve is not a running agent nor a conversation: running does not change.
  assert.equal(out.running.total, 0);
  assert.equal(out.running.points, 6);
});

test("T1b: the reserve counts once per active better project, not per conversation", () => {
  const { acc } = setup([["proj-b", MIN], ["proj-c", MIN]], null);
  acc.conversation("proj-b", Date.now() - 2 * MIN, 1);
  const files = lib.walkTranscripts(join(acc.home, ".claude", "projects"));
  const counted = lib.countRunning(files, { currentSlug: lib.projectSlug(join(acc.home, "proj-a")) });
  assert.equal(counted.conversations, 2);
  assert.deepEqual(counted.activeProjects.sort(), [lib.projectSlug(join(acc.home, "proj-b")), lib.projectSlug(join(acc.home, "proj-c"))]);
  writeRegistry(acc, [entry(acc, "proj-a", 3), entry(acc, "proj-b", 1), entry(acc, "proj-c", 2), entry(acc, "proj-d", 1)]);
  // The registry is read from the home of the process.
  const saved = [process.env.HOME, process.env.USERPROFILE];
  process.env.HOME = process.env.USERPROFILE = acc.home;
  let priority;
  try {
    ({ priority } = lib.projectPriority(join(acc.home, "proj-a"), counted.activeProjects, 10));
  } finally {
    for (const [k, v] of [["HOME", saved[0]], ["USERPROFILE", saved[1]]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.deepEqual(priority,{ rank: 3, paused: false, reserve: 20, ahead: ["proj-b", "proj-c"] });
});

test("T2: the rank 1 project last wrote 12 min ago: no reserve", () => {
  const out = quotaJson([["proj-b", 12 * MIN]], [["proj-a", 2], ["proj-b", 1]]);
  assert.deepEqual(out.priority, { rank: 2, paused: false, reserve: 0, ahead: [] });
});

test("T3: equal ranks reserve nothing, and a worse rank is no reason to reserve", () => {
  assert.equal(quotaJson([["proj-b", MIN]], [["proj-a", 1], ["proj-b", 1]]).priority.reserve, 0);
  assert.equal(quotaJson([["proj-b", MIN]], [["proj-a", 1], ["proj-b", 2]]).priority.reserve, 0);
});

test("T4: the rank 1 project is paused: no reserve", () => {
  const out = quotaJson([["proj-b", MIN]], [["proj-a", 2], ["proj-b", 1, true]]);
  assert.deepEqual(out.priority, { rank: 2, paused: false, reserve: 0, ahead: [] });
});

test("T5: the current project is paused: level paused; the weekly limit still comes first", () => {
  const registry = [["proj-a", 1, true]];
  const out = quotaJson([], registry);
  assert.deepEqual(out.priority, { rank: 1, paused: true, reserve: 0, ahead: [] });
  assert.equal(out.advice.level, "paused");
  assert.equal(out.advice.more, 0);
  assert.equal(out.advice.text, "Paused by the hub: no new agent; finish the running ones.");
  // Week at 97 % of a 98 % target: within 3 points, `week-limit` wins; at 99 %, `stop`.
  assert.equal(quotaJson([], registry, [], quotaFile({ week: 0.97 })).advice.level, "week-limit");
  assert.equal(quotaJson([], registry, [], quotaFile({ week: 0.99 })).advice.level, "stop");
  // A pause never loosens the advice: 5 points over the 5h limit, resuming is
  // already stopped; between the limit and that, the pause wins over `five-hour`.
  assert.equal(quotaJson([], registry, [], quotaFile({ five: 0.95 })).advice.level, "no-resume");
  assert.equal(quotaJson([], registry, [], quotaFile({ five: 0.92 })).advice.level, "paused");
});

test("T6: paceDecision: room for one agent without the reserve, none with it", () => {
  const state = { used7: 10, used5: 60, delta: 0, target: 98, period: 98, fiveLimit: 90, running: 0, launchCost: 15 };
  assert.equal(lib.paceDecision(state).level, "launch");
  assert.equal(lib.paceDecision(state).more, 2);
  const kept = lib.paceDecision({ ...state, reserve: 20 });
  assert.equal(kept.level, "no-room");
  assert.equal(kept.more, 0);
  assert.match(kept.text, /20 kept for higher-priority projects and about 15 for the next/);
  // The reserve adds to the running points, it does not replace them.
  assert.equal(lib.paceDecision({ ...state, runningPoints: 10, reserve: 4 }).level, "launch");
  assert.equal(lib.paceDecision({ ...state, runningPoints: 10, reserve: 6 }).level, "no-room");
  // The old text is unchanged when nothing is reserved.
  assert.equal(lib.paceDecision({ ...state, used5: 80 }).text, "no new agent: 10 points left before the 5h limit, about 15 for the next");
});

test("T7: no registry, an unreadable one, or a project outside it: priority null, the rest unchanged", () => {
  const cases = [
    [[["proj-b", MIN]], null],
    [[["proj-b", MIN]], [["proj-z", 1]]],
  ];
  const same = quotaFile();
  const base = quotaJson([["proj-b", MIN]], null, [], same);
  assert.equal(base.priority, null);
  assert.deepEqual(base.warnings, []);
  for (const [others, projects] of cases) {
    const out = quotaJson(others, projects, [], same);
    assert.equal(out.priority, null);
    // The folder differs from one account to the next; the time moves the pace.
    assert.deepEqual({ ...out, project: 0, pace: 0, period: 0 }, { ...base, project: 0, pace: 0, period: 0 });
  }
  // Unreadable: a warning, never an error.
  const { acc, cwd } = setup([["proj-b", MIN]], null);
  mkdirSync(join(acc.home, ".claude", "microverse"), { recursive: true });
  writeFileSync(join(acc.home, ".claude", "microverse", "projects.json"), "{ not json");
  const r = script("orch-quota", ["--file", quotaFile(), "--no-write", "--json"], cwd, acc.env);
  assert.equal(r.code, 0, r.out);
  const bad = JSON.parse(r.out);
  assert.equal(bad.priority, null);
  assert.equal(bad.advice.level, base.advice.level);
  assert.match(bad.warnings.join("\n"), /Priorities ignored: registry not JSON/);
});

// The hook, in proj-a with a profile; the 5h counter at `five` %, no calibration.
function guard(five, others, projects) {
  const { acc, cwd: project } = setup(others, projects);
  mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  const payload = { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "microverse:morty", model: "sonnet", description: "x", prompt: "y" }, cwd: project };
  const env = { ...process.env, ...acc.env, APPDATA: acc.home, CLAUDE_PROJECT_DIR: project, CLAUDE_PLUGIN_OPTION_QUOTA_FILE: quotaFile({ five: five / 100 }) };
  for (const k of ["WEEK_TARGET", "END_RESERVE", "END_RESERVE_DAYS", "WEEKDAY_RESERVE", "FIVE_HOUR_LIMIT", "QUOTA_MODE"]) delete env[`CLAUDE_PLUGIN_OPTION_${k}`];
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "quota-guard.js")], { input: JSON.stringify(payload), encoding: "utf8", env });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

test("T8: the hook asks when the reserve takes the room, and when the project is paused", () => {
  const ranks = [["proj-a", 2], ["proj-b", 1]];
  // 5h at 60 %, limit 90: 30 points of room. One launch fits alone; with the
  // 6 points of the conversation and the reserve it does not.
  const room = 90 - 60;
  assert.ok(room >= WORST + 6 && room < 2 * WORST + 6, "the fixture leaves room for one launch, not for two");
  assert.equal(guard(60, [["proj-b", MIN]], null), null);
  assert.equal(guard(60, [["proj-b", 12 * MIN]], ranks), null, "an idle better project reserves nothing");
  assert.equal(guard(60, [["proj-b", MIN]], [["proj-a", 1], ["proj-b", 1]]), null, "an equal rank reserves nothing");
  const asked = guard(60, [["proj-b", MIN]], ranks);
  assert.equal(asked.permissionDecision, "ask");
  assert.match(asked.permissionDecisionReason, new RegExp(`${Math.round(WORST)} kept for higher-priority projects`));
  // A text that ends without a period keeps its last character.
  assert.match(asked.permissionDecisionReason, /for the next(?! 5h)/);
  assert.doesNotMatch(asked.permissionDecisionReason, /for the nex\b/);
  const paused = guard(10, [], [["proj-a", 1, true]]);
  assert.equal(paused.permissionDecision, "ask");
  assert.match(paused.permissionDecisionReason, /Paused by the hub: no new agent; finish the running ones\. 5h/);
});

test("T8b: orch-quota passes the reserve to the advice: same fixture as the hook", () => {
  const file = () => quotaFile({ five: 0.6 });
  const kept = quotaJson([["proj-b", MIN]], [["proj-a", 2], ["proj-b", 1]], [], file());
  assert.equal(kept.advice.level, "no-room");
  assert.equal(kept.priority.reserve, Math.round(WORST));
  const free = quotaJson([["proj-b", MIN]], [["proj-a", 1], ["proj-b", 1]], [], file());
  assert.equal(free.advice.level, "launch");
});

test("T9: the Priority line shows only with a reserve or a pause", () => {
  const ranks = [["proj-a", 2], ["proj-b", 1]];
  assert.match(quota([["proj-b", MIN]], ranks), new RegExp(`^Priority: rank 2; ${Math.round(WORST)} points kept for proj-b$`, "m"));
  assert.match(quota([], [["proj-a", 1, true]]), /^Priority: rank 1; paused by the hub$/m);
  for (const [others, projects] of [
    [[["proj-b", 12 * MIN]], ranks],
    [[["proj-b", MIN]], [["proj-a", 1], ["proj-b", 1]]],
    [[["proj-b", MIN]], null],
  ]) {
    assert.doesNotMatch(quota(others, projects), /Priority:/);
  }
  // The Running line is the old one, word for word, with a reserve in place.
  assert.match(quota([["proj-b", MIN]], ranks), /^Running: 0 agents \(~6 points; 0 in other projects, 1 conversation in other projects\)$/m);
});
