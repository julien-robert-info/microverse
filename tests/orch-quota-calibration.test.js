"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { bin, makeAccount, script } = require("./helpers.js");

const HOUR = 3600e3;
const days = (n) => Date.now() - n * 24 * HOUR;

// Pairs of readings of the 5h counter, one pair per interval, 6 h apart so that
// the pairs differ in window and only the two readings of a pair make an
// interval. Each interval gets `points` and one request of `dollars` in
// `project`; `t0` is the first pair's start.
function accountWith(intervals, t0, week = false) {
  const acc = makeAccount();
  const observations = [];
  // The counter keeps rising between pairs and each gap holds a $2 request: if
  // readings of different windows were paired, the gap would be an interval too.
  let used = 0.05;
  intervals.forEach((iv, i) => {
    const start = iv.start ?? t0 + i * 6 * HOUR;
    const reset = start + 2 * HOUR;
    const types = week ? ["five-hour", "seven-day"] : ["five-hour"];
    for (const periodType of types) observations.push({ periodType, usedFraction: used, resetAt: reset, observedAt: start });
    used += iv.points / 100;
    for (const periodType of types) observations.push({ periodType, usedFraction: used, resetAt: reset, observedAt: start + HOUR });
    used += 0.01;
    acc.conversation(iv.project ?? "proj-a", start + 10 * 60e3, iv.dollars);
    acc.conversation("proj-a", start + 3 * HOUR, 2);
  });
  const now = Date.now();
  observations.push({ periodType: "seven-day", usedFraction: 0.1, resetAt: now + 48 * HOUR, observedAt: now });
  const file = join(acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations }));
  return { acc, file, cwd: acc.project("proj-a") };
}

const run = ({ acc, file, cwd }, extra = []) => script("orch-quota", ["--file", file, ...extra], cwd, acc.env);
const stored = (acc) => JSON.parse(readFileSync(join(acc.data, "calibration.json"), "utf8"));

// Six usable intervals at 1, 4, 2, 6, 3 and 5 points per dollar, in two
// projects, then one under $1 and one without any point gained.
const SIX = [
  { points: 2, dollars: 2, project: "proj-a" },
  { points: 8, dollars: 2, project: "proj-b" },
  { points: 4, dollars: 2, project: "proj-a" },
  { points: 12, dollars: 2, project: "proj-b" },
  { points: 6, dollars: 2, project: "proj-a" },
  { points: 10, dollars: 2, project: "proj-b" },
  { points: 3, dollars: 0.4, project: "proj-a" },
  { points: 0, dollars: 2, project: "proj-b" },
];

test("running agents are counted on the whole account, meeseeks and idle ones left out", () => {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  acc.project("proj-b");
  const t = Date.now();
  acc.agent("proj-a", "a1", "microverse:morty", [{ ts: t, dollars: 1 }]);
  acc.agent("proj-a", "a2", "microverse:rick", [{ ts: t, dollars: 1 }], 60 * 60e3);
  acc.agent("proj-a", "a3", "microverse:meeseeks", [{ ts: t, dollars: 1 }]);
  acc.agent("proj-b", "b1", "microverse:council", [{ ts: t, dollars: 1 }], 5 * 60e3);
  acc.agent("proj-b", "b2", "microverse:rick", [{ ts: t, dollars: 1 }]);
  acc.agent("proj-b", "b3", "microverse:meeseeks", [{ ts: t, dollars: 1 }]);
  const file = join(acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [{ periodType: "seven-day", usedFraction: 0.1, resetAt: t + 48 * HOUR, observedAt: t }] }));
  const r = script("orch-quota", ["--file", file], cwd, acc.env);
  assert.match(r.out, /Running: 3 agents \(~45 points; 2 in other projects\)/);
});

// The "Running:" line of orch-quota run in proj-a of an account where `setup(acc)` added agents.
function runningLine(setup) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  acc.project("proj-b");
  setup(acc, Date.now());
  const file = join(acc.home, "quota.json");
  const t = Date.now();
  writeFileSync(file, JSON.stringify({ observations: [{ periodType: "seven-day", usedFraction: 0.1, resetAt: t + 48 * HOUR, observedAt: t }] }));
  const r = script("orch-quota", ["--file", file], cwd, acc.env);
  return /Running: [^\n]*/.exec(r.out)?.[0];
}

const req = (t) => [{ ts: t, dollars: 1 }];
// The transcript of an agent of proj-a, as makeAccount().agent writes it.
const agentFile = (acc, id) =>
  join(acc.home, ".claude", "projects", join(acc.home, "proj-a").replace(/[^A-Za-z0-9]/g, "-").toLowerCase(), "main", "subagents", `agent-${id}.jsonl`);
const MIN = 60e3;

test("T3 an agent that has just finished is not running", () => {
  const line = runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 20e3), 20e3, { finished: true }));
  assert.equal(line, "Running: 0 agents (~0 points; 0 in other projects)");
});

test("two agents finished a moment ago in two projects are not running", () => {
  const line = runningLine((acc, t) => {
    acc.agent("proj-a", "a1", "microverse:morty", req(t - 20e3), 20e3, { finished: true });
    acc.agent("proj-b", "b1", "microverse:council", req(t - 40e3), 40e3, { finished: true });
  });
  assert.equal(line, "Running: 0 agents (~0 points; 0 in other projects)");
});

test("a silent agent without the finished mark counts for ten minutes only", () => {
  assert.equal(runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 8 * MIN), 8 * MIN)), "Running: 1 agent (~15 points; 0 in other projects)");
  assert.equal(runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 11 * MIN), 11 * MIN)), "Running: 0 agents (~0 points; 0 in other projects)");
});

test("an interrupted agent keeps the old behaviour: running for ten minutes after its last write", () => {
  assert.equal(runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 3 * MIN), 3 * MIN)), "Running: 1 agent (~15 points; 0 in other projects)");
  assert.equal(runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 12 * MIN), 12 * MIN)), "Running: 0 agents (~0 points; 0 in other projects)");
});

test("T1 a transcript whose file time is recent but whose last timestamp is ten days old is not running", () => {
  // A process rewrote the file times (transcript and meta file alike); the agent did not act.
  const line = runningLine((acc, t) => {
    acc.agent("proj-a", "a1", "microverse:morty", req(t - 10 * 24 * HOUR), 30e3);
    acc.agent("proj-b", "b1", "microverse:rick", req(t - 10 * 24 * HOUR), 30e3, { finished: false });
  });
  assert.equal(line, "Running: 0 agents (~0 points; 0 in other projects)");
});

test("T1 a finished agent whose meta file was touched later is not running either", () => {
  const line = runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 10 * 24 * HOUR), 30e3, { finished: true, metaAgeMs: 0 }));
  assert.equal(line, "Running: 0 agents (~0 points; 0 in other projects)");
});

test("T2 a last timestamp one minute ago is running", () => {
  assert.equal(runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - MIN), 30e3)), "Running: 1 agent (~15 points; 0 in other projects)");
});

test("T5 a partial last line is skipped: the previous line's timestamp is used", () => {
  const stale = (acc, id, tsAgo) => {
    const file = agentFile(acc, id);
    appendFileSync(file, `{"timestamp":"${new Date(Date.now() - tsAgo).toISOString()}","requestId":"r9","message":{"id":"m9","mod`);
    const old = new Date(Date.now() - 30e3);
    utimesSync(file, old, old);
  };
  // The partial line carries a recent timestamp: it must not count.
  assert.equal(runningLine((acc, t) => { acc.agent("proj-a", "a1", "microverse:morty", req(t - 20 * MIN), 30e3); stale(acc, "a1", 0); }), "Running: 0 agents (~0 points; 0 in other projects)");
  assert.equal(runningLine((acc, t) => { acc.agent("proj-a", "a1", "microverse:morty", req(t - MIN), 30e3); stale(acc, "a1", 20 * MIN); }), "Running: 1 agent (~15 points; 0 in other projects)");
});

test("T6 a transcript without any timestamp falls back to its file time", () => {
  const bare = (acc, id, ageMs) => {
    const file = agentFile(acc, id);
    writeFileSync(file, '{"type":"user","message":"hello"}\r\n');
    const t = new Date(Date.now() - ageMs);
    utimesSync(file, t, t);
  };
  assert.equal(runningLine((acc, t) => { acc.agent("proj-a", "a1", "microverse:morty", req(t), 0); bare(acc, "a1", 3 * MIN); }), "Running: 1 agent (~15 points; 0 in other projects)");
  assert.equal(runningLine((acc, t) => { acc.agent("proj-a", "a1", "microverse:morty", req(t), 0); bare(acc, "a1", 30 * MIN); }), "Running: 0 agents (~0 points; 0 in other projects)");
});

test("T7 a recent meeseeks is not counted, a recent morty beside it is", () => {
  const line = runningLine((acc, t) => {
    acc.agent("proj-a", "a1", "microverse:meeseeks", req(t - MIN), 30e3);
    acc.agent("proj-a", "a2", "microverse:morty", req(t - MIN), 30e3);
  });
  assert.equal(line, "Running: 1 agent (~15 points; 0 in other projects)");
});

test("T4 an agent resumed after it finished is running again", () => {
  const line = runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t), 20e3, { finished: true, metaAgeMs: 5 * MIN }));
  assert.equal(line, "Running: 1 agent (~15 points; 0 in other projects)");
});

test("a transcript written within the slack after the finished mark is still finished", () => {
  // The last activity is 1.5 s newer than the meta file, inside FINISH_SLACK.
  const line = runningLine((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t - 20e3), 20e3, { finished: true, metaAgeMs: 21.5e3 }));
  assert.equal(line, "Running: 0 agents (~0 points; 0 in other projects)");
});

test("mixed account: finished, running, meeseeks and another project's agent", () => {
  const line = runningLine((acc, t) => {
    acc.agent("proj-a", "a1", "microverse:morty", req(t), 0, { finished: true });
    acc.agent("proj-a", "a2", "microverse:morty", req(t), 30e3);
    acc.agent("proj-a", "a3", "microverse:meeseeks", req(t), 30e3);
    acc.agent("proj-b", "b1", "microverse:rick", req(t), 30e3);
  });
  assert.equal(line, "Running: 2 agents (~30 points; 1 in other projects)");
});

test("finished: false and an unreadable meta file count as running", () => {
  const line = runningLine((acc, t) => {
    acc.agent("proj-a", "a1", "microverse:morty", req(t), 20e3, { finished: false });
    acc.agent("proj-a", "a2", "microverse:morty", req(t), 20e3, { raw: "{not json" });
    acc.agent("proj-a", "a3", "microverse:morty", req(t), 20e3, { raw: JSON.stringify({ agentType: "microverse:morty", finished: "true" }) });
  });
  assert.equal(line, "Running: 3 agents (~45 points; 0 in other projects)");
});

test("an explicit --running overrides the detection", () => {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  const t = Date.now();
  acc.agent("proj-b", "b1", "microverse:morty", [{ ts: t, dollars: 1 }]);
  const file = join(acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [{ periodType: "seven-day", usedFraction: 0.1, resetAt: t + 48 * HOUR, observedAt: t }] }));
  const r = script("orch-quota", ["--file", file, "--running", "1"], cwd, acc.env);
  assert.match(r.out, /Running: 1 agent \(given\)/);
  assert.doesNotMatch(r.out, /other projects/);
});

test("the ratio is the 25th percentile of the usable intervals of all projects", () => {
  const fx = accountWith(SIX, days(6));
  const r = run(fx, ["--calibrate"]);
  assert.equal(r.code, 0, r.out);
  // Ratios 1, 4, 2, 6, 3, 5: sorted, the quantile sits a quarter of the way from 2 to 3.
  assert.match(r.out, /5h: 2\.25 points\/\$ \(6 intervals\)/);
  assert.match(r.out, /Week: none/);
  assert.ok(Math.abs(stored(fx.acc).ratio5 - 2.25) < 1e-9);
});

test("fewer than five usable intervals give no calibration and the default agent cost", () => {
  const fx = accountWith(SIX.slice(0, 4), days(6));
  const r = run(fx, ["--calibrate"]);
  assert.match(r.out, /5h: none \(4 intervals/);
  assert.match(r.out, /Agent cost: 15 points of 5h \(default\)/);
  assert.equal(stored(fx.acc).ratio5, null);
});

// Five runs per role at the given costs, finished an hour ago, two days back.
function addRuns(acc, role, costs) {
  costs.forEach((c, i) => acc.agent("proj-b", `${role}${i}`, `microverse:${role}`, [{ ts: days(2), dollars: c }], HOUR));
}

test("the agent cost is the 5h ratio times the larger of rick and morty plus council", () => {
  // rick above morty + council: 2.25 x 20 = 45.
  let fx = accountWith(SIX, days(6));
  addRuns(fx.acc, "rick", [16, 18, 20, 22, 30]);
  addRuns(fx.acc, "morty", [4, 6, 6, 8, 10]);
  addRuns(fx.acc, "council", [1, 2, 2, 3, 4]);
  let r = run(fx, ["--calibrate"]);
  assert.match(r.out, /rick: median \$20\.00 \(5 runs\)/);
  assert.match(r.out, /Agent cost: ~45 points of 5h for rick \(role, 5 runs\)/);
  // morty + council above rick: 2.25 x (10 + 5) = 33.75.
  fx = accountWith(SIX, days(6));
  addRuns(fx.acc, "rick", [1, 2, 2, 3, 4]);
  addRuns(fx.acc, "morty", [8, 9, 10, 11, 12]);
  addRuns(fx.acc, "council", [3, 4, 5, 6, 7]);
  r = run(fx, ["--calibrate"]);
  assert.match(r.out, /Agent cost: ~34 points of 5h for morty \(role, 5 runs\)/);
  // An explicit --agent-cost wins.
  r = run(fx, ["--agent-cost", "7"]);
  assert.match(r.out, /Agent cost: 7 points of 5h \(given\)/);
});

test("a role with fewer than five runs is not used, and a running agent is not a finished run", () => {
  const fx = accountWith(SIX, days(6));
  addRuns(fx.acc, "morty", [4, 6, 6, 8, 10]);
  addRuns(fx.acc, "council", [1, 2, 2, 3]);
  // T8: file time and last timestamp agree (now), so it is still excluded.
  fx.acc.agent("proj-b", "council-live", "microverse:council", [{ ts: Date.now(), dollars: 2 }]);
  const r = run(fx, ["--calibrate"]);
  assert.match(r.out, /council: no median \(4 runs/);
  // The council has no median: its review is reserved at the default cost, by its share of the morty runs (4 of 5).
  assert.match(r.out, /Agent cost: ~26 points of 5h for morty \(role, 5 runs\)/);
});

test("a ratio three times the stored one is reported and used, one and a half times is not", () => {
  // The old plan (2 points/$, 5 to 10 days back) keeps the 14-day ratio at 2, so
  // only the change branch can produce the 6 of the last 48 h.
  const oldPlan = SIX.slice(0, 6).map((iv, i) => ({ ...iv, points: iv.dollars * 2, start: Date.now() - 10 * 24 * HOUR + i * 6 * HOUR }));
  const recent = SIX.slice(0, 6).map((iv, i) => ({ ...iv, points: iv.dollars * 6, start: Date.now() - 40 * HOUR + i * 6 * HOUR }));
  const intervals = [...oldPlan, ...recent];
  const old = { at: Date.now() - 24 * HOUR, eventsKey: "[]", ratio5: 2, n5: 8, ratio7: null, n7: 0, base5: 2, base7: null, since: null, change: null, roles: {} };
  let fx = accountWith(intervals, 0);
  mkdirSync(fx.acc.data, { recursive: true });
  writeFileSync(join(fx.acc.data, "calibration.json"), JSON.stringify(old));
  let r = run(fx, ["--calibrate"]);
  assert.match(r.out, /Calibration changed \(subscription\?\): 5h 2→6 points\/\$/);
  assert.ok(Math.abs(stored(fx.acc).ratio5 - 6) < 1e-9);
  assert.ok(stored(fx.acc).since > Date.now() - 49 * HOUR);
  // The header names the narrowed window, not the 14 days.
  const header = new Date(stored(fx.acc).since).toISOString().slice(0, 16);
  assert.ok(r.out.includes(`intervals since ${header}Z`), r.out);
  // The message stays with the stored calibration until it is recomputed.
  assert.match(run(fx).out, /Calibration changed/);

  fx = accountWith(intervals, 0);
  mkdirSync(fx.acc.data, { recursive: true });
  writeFileSync(join(fx.acc.data, "calibration.json"), JSON.stringify({ ...old, ratio5: 4, base5: 4 }));
  r = run(fx, ["--calibrate"]);
  assert.doesNotMatch(r.out, /Calibration changed/);
  assert.ok(Math.abs(stored(fx.acc).ratio5 - 2) < 1e-9);
  assert.equal(stored(fx.acc).since, null);
  const start = new Date(stored(fx.acc).at - 14 * 24 * HOUR).toISOString().slice(0, 16);
  assert.ok(r.out.includes(`intervals since ${start}Z`), r.out);
});

const plans = () => [
  ...SIX.slice(0, 6).map((iv, i) => ({ ...iv, points: iv.dollars * 2, start: Date.now() - 10 * 24 * HOUR + i * 6 * HOUR })),
  ...SIX.slice(0, 6).map((iv, i) => ({ ...iv, points: iv.dollars * 6, start: Date.now() - 40 * HOUR + i * 6 * HOUR })),
];
const withStored = (fx, cal) => {
  mkdirSync(fx.acc.data, { recursive: true });
  writeFileSync(join(fx.acc.data, "calibration.json"), JSON.stringify({ at: 0, eventsKey: "[]", n5: 8, n7: 8, base5: cal.ratio5, base7: cal.ratio7, since: null, change: null, roles: {}, ...cal }));
};

test("a plan change seen on only three recent intervals stores the recent ratio", () => {
  // Fewer than five intervals since the change: the narrowed window alone gives
  // no ratio, so only the change itself can put the recent 6 in place of the 2.
  const intervals = plans().filter((iv, i) => i < 6 || i >= 9);
  const fx = accountWith(intervals, 0);
  withStored(fx, { ratio5: 2, ratio7: null });
  const r = run(fx, ["--calibrate"]);
  assert.match(r.out, /Calibration changed \(subscription\?\): 5h 2→6 points\/\$/);
  assert.ok(Math.abs(stored(fx.acc).ratio5 - 6) < 1e-9);
  assert.equal(stored(fx.acc).n5, 3);
  assert.ok(stored(fx.acc).since > Date.now() - 49 * HOUR);
});

test("a plan change narrows both counters to the same window", () => {
  const fx = accountWith(plans(), 0, true);
  // The week ratio is within x2 of the recent 6: only the 5h counter changed.
  withStored(fx, { ratio5: 2, ratio7: 5 });
  const r = run(fx, ["--calibrate"]);
  assert.match(r.out, /Calibration changed \(subscription\?\): 5h 2→6 points\/\$/);
  assert.doesNotMatch(r.out, /changed.*week \d+(\.\d+)?→/);
  assert.ok(Math.abs(stored(fx.acc).ratio7 - 6) < 1e-9);
});

test("a window narrowed more than 14 days ago is dropped, with the ratio it kept", () => {
  const fx = accountWith(SIX.slice(0, 3), days(6));
  withStored(fx, { ratio5: 2, ratio7: null, since: Date.now() - 20 * 24 * HOUR });
  run(fx, ["--calibrate"]);
  assert.equal(stored(fx.acc).ratio5, null);
  assert.equal(stored(fx.acc).base5, null);
  assert.equal(stored(fx.acc).since, null);
});

test("a calibration that cannot be saved is still used and reported as not saved", () => {
  const fx = accountWith(SIX, days(6));
  // A file where the data folder should be: the save fails, the computation does not.
  writeFileSync(join(fx.acc.home, "blocked"), "");
  const r = script("orch-quota", ["--file", fx.file, "--calibrate"], fx.cwd, { ...fx.acc.env, CLAUDE_PLUGIN_DATA: join(fx.acc.home, "blocked", "data") });
  assert.match(r.out, /5h: 2\.25 points\/\$/);
  assert.match(r.out, /Calibration not saved: /);
  assert.doesNotMatch(r.out, /Calibration unavailable/);
});

test("a calibration the file is held against: the command answers, and --calibrate says so on stderr", () => {
  const fx = accountWith(SIX, days(6));
  withStored(fx, { at: Date.now() - 24 * HOUR, ratio5: 3, ratio7: null });
  const calFile = join(fx.acc.data, "calibration.json");
  const before = readFileSync(calFile, "utf8");
  // Loaded in the command before it: every rename onto the calibration is refused.
  const preload = join(fx.acc.home, "refuse.js");
  writeFileSync(
    preload,
    `const fs = require("node:fs");
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(to).endsWith("calibration.json")) throw Object.assign(new Error("held"), { code: "EPERM" });
  return rename(from, to);
};
`,
  );
  const go = (...args) =>
    spawnSync(process.execPath, ["--require", preload, bin("orch-quota"), "--file", fx.file, ...args], {
      cwd: fx.cwd,
      encoding: "utf8",
      env: { ...process.env, ...fx.acc.env },
    });

  const forced = go("--calibrate");
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /5h: 2\.25 points\/\$/);
  assert.match(forced.stderr, /Calibration not saved: /);
  const stale = go();
  assert.equal(stale.status, 0, stale.stderr);
  assert.match(stale.stdout, /^Advice: /m);
  assert.doesNotMatch(stale.stdout + stale.stderr, /not saved/);
  assert.equal(readFileSync(calFile, "utf8"), before);
  assert.deepEqual(
    readdirSync(fx.acc.data).filter((f) => f.startsWith("calibration")),
    ["calibration.json"],
  );
});

// The lines that must not depend on whether the run writes.
const verdict = (out) => out.split("\n").filter((l) => /^(Agent cost|Advice):/.test(l));

test("--no-write leaves the calibration, the expired reading and the installed status line copy as found", () => {
  const fx = accountWith(SIX, days(6));
  addRuns(fx.acc, "rick", [16, 18, 20, 22, 30]);
  addRuns(fx.acc, "morty", [4, 6, 6, 8, 10]);
  addRuns(fx.acc, "council", [1, 2, 2, 3, 4]);
  withStored(fx, { at: Date.now() - 24 * HOUR, ratio5: 3, ratio7: null });
  const dir = join(fx.acc.home, ".claude", "microverse");
  mkdirSync(join(dir, "statusline"), { recursive: true });
  const expired = JSON.stringify({ v: 1, at: Date.now() - 10 * 24 * HOUR, five: { used: 50, resetsAt: 1 }, week: { used: 10, resetsAt: 2 } });
  const readingFile = join(dir, "statusline", "old-session.json");
  const copy = join(dir, "statusline.js");
  writeFileSync(readingFile, expired);
  writeFileSync(copy, "// an older copy\n");
  const calFile = join(fx.acc.data, "calibration.json");
  const before = { cal: readFileSync(calFile, "utf8"), reading: readFileSync(readingFile, "utf8"), copy: readFileSync(copy, "utf8") };

  const read = run(fx, ["--no-write"]);
  const forced = run(fx, ["--calibrate", "--no-write"]);
  assert.equal(read.code, 0, read.out);
  assert.equal(readFileSync(calFile, "utf8"), before.cal);
  assert.equal(readFileSync(readingFile, "utf8"), before.reading);
  assert.equal(readFileSync(copy, "utf8"), before.copy);
  // Recomputed in memory (the stored 3 is replaced by the 2.25 of the intervals), and printed.
  assert.match(forced.out, /5h: 2\.25 points\/\$ \(6 intervals\)/);
  assert.match(read.out, /Agent cost: ~45 points of 5h for rick \(role, 5 runs\)/);

  const writing = run(fx);
  assert.deepEqual(verdict(read.out), verdict(writing.out));
  assert.notEqual(readFileSync(calFile, "utf8"), before.cal, "without the flag the calibration is saved");
  assert.notEqual(readFileSync(copy, "utf8"), before.copy, "without the flag the installed copy is refreshed");
  assert.equal(existsSync(readingFile), false, "without the flag the expired reading is deleted");
});

test("--no-write does not create a calibration where none exists", () => {
  const fx = accountWith(SIX, days(6));
  const r = run(fx, ["--calibrate", "--no-write"]);
  assert.equal(r.code, 0, r.out);
  assert.equal(existsSync(join(fx.acc.data, "calibration.json")), false);
  assert.doesNotMatch(r.out, /Calibration not saved/);
});

test("a fresh calibration is reused without reading the transcripts, --calibrate recomputes", () => {
  const fx = accountWith(SIX, days(6));
  addRuns(fx.acc, "rick", [16, 18, 20, 22, 30]);
  // A rick alone is costed: a morty and its review stay below it.
  assert.match(run(fx, ["--calibrate"]).out, /Agent cost: ~45 points of 5h for rick \(role, 5 runs\)/);
  addRuns(fx.acc, "morty", [4, 6, 6, 8, 10]);
  addRuns(fx.acc, "council", [1, 2, 2, 3, 4]);
  const first = run(fx, ["--calibrate"]).out;
  assert.match(first, /Agent cost: ~45 points of 5h for rick \(role, 5 runs\)/);
  rmSync(join(fx.acc.home, ".claude"), { recursive: true });
  assert.match(run(fx).out, /Agent cost: ~45 points of 5h for rick \(role, 5 runs\)/);
  // Recomputed without the transcripts: nothing left to calibrate on.
  assert.match(run(fx, ["--calibrate"]).out, /5h: none/);
  assert.match(run(fx).out, /Agent cost: 15 points of 5h \(default\)/);
});

// --live-session / --live-count: the registry of the board's session replaces
// the transcripts of that session. `setup(acc, t)` adds agents to proj-a / proj-b;
// readings: 60 % of 5h, 10 % of the week, so two running agents leave no room.
function liveRun(setup, args = [], { json = false } = {}) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  acc.project("proj-b");
  const t = Date.now();
  setup(acc, t);
  const file = join(acc.home, "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: 0.1, resetAt: t + 48 * HOUR, observedAt: t },
        { periodType: "five-hour", usedFraction: 0.6, resetAt: t + 2 * HOUR, observedAt: t },
      ],
    }),
  );
  const r = script("orch-quota", ["--file", file, "--agent-cost", "15", ...(json ? ["--json"] : []), ...args], cwd, acc.env);
  return json ? JSON.parse(r.out) : /Running: [^\n]*/.exec(r.out)?.[0];
}

const twoInS1 = (acc, t) => {
  acc.agent("proj-a", "a1", "microverse:morty", req(t), MIN, {}, "s1");
  acc.agent("proj-a", "a2", "microverse:rick", req(t), MIN, {}, "s1");
};

test("T1 live count 0 drops the unfinished agents of that session; without options they count", () => {
  assert.equal(liveRun(twoInS1, ["--live-session", "s1", "--live-count", "0"]), "Running: 0 agents (~0 points; 0 in other projects)");
  assert.equal(liveRun(twoInS1), "Running: 2 agents (~30 points; 0 in other projects)");
});

test("T2 live count 1 with no transcript in the session counts one", () => {
  assert.match(liveRun(() => {}, ["--live-session", "s1", "--live-count", "1"]), /^Running: 1 agent /);
});

test("T3 mixed: the session's agent dropped, another session and another project kept", () => {
  const line = liveRun(
    (acc, t) => {
      acc.agent("proj-a", "a1", "microverse:morty", req(t), MIN, {}, "s1");
      acc.agent("proj-a", "a2", "microverse:morty", req(t), MIN, {}, "s2");
      acc.agent("proj-b", "b1", "microverse:morty", req(t), MIN, {}, "s3");
    },
    ["--live-session", "s1", "--live-count", "1"],
  );
  assert.equal(line, "Running: 3 agents (~45 points; 1 in other projects)");
});

test("T3b session names are compared as written, not lowercased", () => {
  assert.equal(liveRun((acc, t) => acc.agent("proj-a", "a1", "microverse:morty", req(t), MIN, {}, "Ab1"), ["--live-session", "ab1", "--live-count", "0"]), "Running: 1 agent (~15 points; 0 in other projects)");
});

test("T4 an incomplete or invalid pair is ignored", () => {
  const same = "Running: 2 agents (~30 points; 0 in other projects)";
  for (const args of [
    ["--live-session", "s1"],
    ["--live-count", "0"],
    ["--live-session", "s1", "--live-count", "-1"],
    ["--live-session", "s1", "--live-count", "x"],
    ["--live-session", "s1", "--live-count", "1.5"],
    ["--live-session", "s1", "--live-count", "101"],
    ["--live-session", "s1", "--live-count", "--x"],
    ["--live-session", "../x", "--live-count", "0"],
  ]) {
    assert.equal(liveRun(twoInS1, args), same, args.join(" "));
  }
});

test("T5 --running wins over the live options", () => {
  assert.equal(liveRun(twoInS1, ["--running", "4", "--live-session", "s1", "--live-count", "0"]), "Running: 4 agents (given)");
});

test("T6 --json: running.total and advice.more follow the live count", () => {
  const stale = liveRun(twoInS1, [], { json: true });
  assert.equal(stale.running.total, 2);
  assert.equal(stale.advice.more, 0);
  const live = liveRun(twoInS1, ["--live-session", "s1", "--live-count", "0"], { json: true });
  assert.equal(live.running.total, 0);
  assert.ok(live.advice.more > 0, JSON.stringify(live.advice));
  assert.equal(live.running.others, 0);
});
