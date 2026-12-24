"use strict";

// Pins the shapes written in docs/quota-contract.md. A failure here means an
// output of the quota component changed: update the document with it.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT, makeAccount, script } = require("./helpers.js");
const { paceDecision } = require("../scripts/orch-lib.js");

const HOUR = 3600e3;
const DOC = readFileSync(join(ROOT, "docs", "quota-contract.md"), "utf8");
const keys = (o) => Object.keys(o).sort();

// The documented levels of `advice.level`.
const LEVELS = ["stop", "week-limit", "no-resume", "five-hour", "smooth", "no-room", "launch", "off"];

// An account whose only source is an extension file: the weekly counter read
// at 30 then 42 % in the same window, the five-hour one at 17 %.
function metered(args = []) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  const now = Date.now();
  const week = now + 48 * HOUR;
  const file = join(acc.home, "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: 0.3, resetAt: week, observedAt: now - 2 * HOUR },
        { periodType: "seven-day", usedFraction: 0.42, resetAt: week, observedAt: now },
        { periodType: "five-hour", usedFraction: 0.17, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  const r = script("orch-quota", ["--json", "--file", file, "--no-write", ...args], cwd, acc.env);
  const lines = r.out.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, r.out);
  return { code: r.code, out: JSON.parse(lines[0]), now };
}

const isInt = (n) => Number.isInteger(n);

test("T1 metered: exact keys, types and units of the reading", () => {
  const { code, out, now } = metered();
  assert.equal(code, 0);
  assert.deepEqual(keys(out), ["advice", "agentCost", "counters", "event", "history", "limits", "maxAgents", "mode", "optionSources", "pace", "period", "periods", "priority", "project", "running", "v", "warnings"]);
  assert.equal(out.v, 1);
  assert.equal(out.priority, null, "no registry: null");
  assert.equal(out.mode, "metered");
  assert.equal(typeof out.project, "string");
  assert.deepEqual(keys(out.counters), ["five", "week"]);
  for (const c of [out.counters.five, out.counters.week]) {
    assert.deepEqual(keys(c), ["observedAt", "resetsAt", "source", "used"]);
    assert.ok(isInt(c.used) && c.used >= 0 && c.used <= 100, "used is an integer percentage");
    assert.ok(c.resetsAt > 1e12 && c.observedAt > 1e12, "times are ms epoch");
    assert.equal(c.source, "extension");
  }
  assert.equal(out.counters.five.used, 17);
  assert.equal(out.counters.week.used, 42);
  assert.ok(Math.abs(out.counters.week.resetsAt - (now + 48 * HOUR)) < 60e3, "resetsAt in ms");
  assert.deepEqual(out.limits, { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 });
  assert.deepEqual(keys(out.period), ["end", "name", "start", "target"]);
  assert.ok(["first days", "last days", "whole window"].includes(out.period.name));
  assert.ok(out.periods.length >= 1 && out.periods.length <= 2);
  for (const p of out.periods) {
    assert.deepEqual(keys(p), ["end", "name", "start", "target"]);
    assert.ok(["first days", "last days", "whole window"].includes(p.name));
  }
  assert.ok(out.period.start < out.period.end && out.period.end > 1e12);
  assert.deepEqual(keys(out.pace), ["actual", "delta", "expected", "left"]);
  for (const k of ["actual", "delta", "expected"]) assert.ok(isInt(out.pace[k]), k);
  assert.ok(out.pace.left >= 0);
  assert.deepEqual(keys(out.running), ["conversations", "others", "points", "total"]);
  assert.equal(out.running.conversations, 0);
  assert.ok(isInt(out.running.total) && isInt(out.running.others));
  assert.deepEqual(keys(out.agentCost), ["cell", "points", "runs", "source"]);
  assert.equal(out.agentCost.points, 15, "default cost without calibration");
  assert.equal(out.agentCost.runs, null);
  assert.equal(out.agentCost.cell, null);
  assert.equal(out.agentCost.source, "default");
  assert.equal(out.running.points, 0);
  assert.deepEqual(keys(out.advice), ["level", "more", "text"]);
  assert.ok(LEVELS.includes(out.advice.level));
  assert.ok(isInt(out.advice.more) && out.advice.more >= 0);
  assert.equal(typeof out.advice.text, "string");
  assert.ok(Array.isArray(out.warnings));
  assert.ok(out.history.length >= 1);
  for (const h of out.history) {
    assert.deepEqual(keys(h), ["at", "used"]);
    assert.ok(h.at > 1e12 && isInt(h.used));
  }
  assert.ok(!("calibration" in out), "calibration only with --calibrate");
});

test("T1 metered: a given count leaves the other projects unknown, null and not 0", () => {
  const { out } = metered(["--running", "2", "--agent-cost", "7"]);
  assert.deepEqual(out.running, { total: 2, others: null, conversations: null, points: null });
  assert.deepEqual(out.agentCost, { points: 7, runs: null, cell: null, source: "given" });
});

test("T1 metered: no current five-hour window gives counters.five null", () => {
  const acc = makeAccount();
  const now = Date.now();
  const file = join(acc.home, "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: 0.42, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: 0.9, resetAt: now - HOUR, observedAt: now - 3 * HOUR },
      ],
    }),
  );
  const r = script("orch-quota", ["--json", "--file", file, "--no-write"], acc.project("proj-a"), acc.env);
  const out = JSON.parse(r.out.trim());
  assert.equal(out.counters.five, null);
  assert.equal(out.counters.week.used, 42);
});

test("T2 off: exact keys, no error, exit 0", () => {
  const acc = makeAccount();
  const r = script("orch-quota", ["--json", "--mode", "off", "--no-write"], acc.project("proj-a"), acc.env);
  assert.equal(r.code, 0);
  const out = JSON.parse(r.out.trim());
  assert.deepEqual(keys(out), ["advice", "maxAgents", "mode", "optionSources", "reason", "running", "v"]);
  assert.ok(!("error" in out));
  assert.equal(out.v, 1);
  assert.equal(out.mode, "off");
  assert.equal(out.reason, "quota_mode=off");
  assert.deepEqual(out.advice, { level: "off", more: 2, text: "no quota: at most 2 agents (0 running)" });
  assert.equal(out.maxAgents, 2);
  assert.equal(out.running.total, 0);
});

test("T2 off: the quota_mode option gives the same form as --mode", () => {
  const acc = makeAccount();
  const r = script("orch-quota", ["--json", "--no-write"], acc.project("proj-a"), { ...acc.env, CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "off" });
  assert.equal(r.code, 0);
  assert.deepEqual(keys(JSON.parse(r.out.trim())), ["advice", "maxAgents", "mode", "optionSources", "reason", "running", "v"]);
});

test("T3 error: no source gives { v, error } and exit 1", () => {
  const acc = makeAccount();
  const r = script("orch-quota", ["--json", "--no-write", "--file", join(acc.home, "missing.json")], acc.project("proj-a"), acc.env);
  assert.equal(r.code, 1);
  const out = JSON.parse(r.out.trim());
  assert.deepEqual(keys(out), ["error", "v"]);
  assert.equal(out.v, 1);
  assert.equal(typeof out.error, "string");
});

// Runs the status line command on `input` in the home of `acc`.
function statusline(acc, input) {
  const env = { ...process.env, HOME: acc.home, USERPROFILE: acc.home, NO_COLOR: "1" };
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "statusline.js")], { input: JSON.stringify(input), encoding: "utf8", env });
  assert.equal(r.status, 0, "the status line always exits 0");
  return r;
}
const dataDir = (acc) => join(acc.home, ".claude", "microverse");
const readingOf = (acc, session) => JSON.parse(readFileSync(join(dataDir(acc), "statusline", `${session}.json`), "utf8"));
const readdirOrEmpty = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

test("T4 input with five_hour, seven_day and spend_limit: the stored reading keeps five and week only", () => {
  const acc = makeAccount();
  const resets5 = 1900007200; // seconds
  const resets7 = 1900172800;
  statusline(acc, {
    session_id: "s-one",
    rate_limits: {
      five_hour: { used_percentage: 17.4, resets_at: resets5 },
      seven_day: { used_percentage: 42, resets_at: resets7 },
      spend_limit: { used_usd: 12.5, limit_usd: 50, resets_at: resets7 },
    },
  });
  const reading = readingOf(acc, "s-one");
  assert.deepEqual(keys(reading), ["at", "five", "v", "week"]);
  assert.equal(reading.v, 1);
  assert.ok(reading.at > 1e12);
  assert.deepEqual(reading.five, { used: 17.4, resetsAt: resets5 * 1000 }, "% kept as given, seconds turned to ms");
  assert.deepEqual(reading.week, { used: 42, resetsAt: resets7 * 1000 });
  assert.ok(!JSON.stringify(reading).includes("spend"), "spend_limit is ignored");
});

test("T5 input without rate_limits writes no reading", () => {
  const acc = makeAccount();
  statusline(acc, { session_id: "s-none", model: { display_name: "M" } });
  assert.deepEqual(readdirOrEmpty(join(dataDir(acc), "statusline")), []);
  assert.deepEqual(readdirOrEmpty(join(dataDir(acc), "statusline-history")), []);
});

test("T5 a malformed window is absent from the reading, never 0", () => {
  const acc = makeAccount();
  statusline(acc, {
    session_id: "s-bad",
    rate_limits: {
      five_hour: { used_percentage: "12", resets_at: 1900007200 }, // not a number
      seven_day: { used_percentage: 42, resets_at: 1900172800 },
    },
  });
  const reading = readingOf(acc, "s-bad");
  assert.deepEqual(keys(reading), ["at", "v", "week"]);
  assert.ok(!("five" in reading));

  statusline(acc, {
    session_id: "s-bad2",
    rate_limits: { five_hour: { used_percentage: 12 }, seven_day: { resets_at: 1900172800 } }, // each lacks one field
  });
  assert.deepEqual(readdirOrEmpty(join(dataDir(acc), "statusline")).sort(), ["s-bad.json"], "no usable window: no file");
});

test("T5 a payload without a safe session id writes nothing", () => {
  const acc = makeAccount();
  statusline(acc, { session_id: "../x", rate_limits: { five_hour: { used_percentage: 12, resets_at: 1900007200 } } });
  assert.deepEqual(readdirOrEmpty(join(dataDir(acc), "statusline")), []);
  assert.deepEqual(readdirOrEmpty(join(dataDir(acc), "statusline-history")), []);
});

test("T6 history line: keys v, at, type, used, resetsAt, and only rising values", () => {
  const acc = makeAccount();
  const payload = (five, week) => ({
    session_id: "s-hist",
    rate_limits: { five_hour: { used_percentage: five, resets_at: 1900007200 }, seven_day: { used_percentage: week, resets_at: 1900172800 } },
  });
  statusline(acc, payload(17.4, 42));
  statusline(acc, payload(17.4, 42)); // a repeat appends nothing
  statusline(acc, payload(16, 43)); // five falls, week rises
  const dir = join(dataDir(acc), "statusline-history");
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
  assert.match(files[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/);
  const lines = readFileSync(join(dir, files[0]), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 3, "two first values, then the week rising");
  for (const l of lines) {
    assert.deepEqual(keys(l), ["at", "resetsAt", "type", "used", "v"]);
    assert.equal(l.v, 1);
    assert.ok(isInt(l.used), "history stores integers");
  }
  assert.deepEqual(lines.map((l) => [l.type, l.used]), [["five-hour", 17], ["seven-day", 42], ["seven-day", 43]]);
  assert.equal(lines[0].resetsAt, 1900007200 * 1000);
  assert.equal(new Date(lines[0].at).toISOString().slice(0, 10), files[0].slice(0, 10), "the file is the UTC day of at");
});

// Six usable 5 h intervals (one request each), so that a ratio exists.
function calibratable() {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  const t0 = Date.now() - 3 * 24 * HOUR;
  const observations = [];
  let used = 0.05;
  for (let i = 0; i < 6; i++) {
    const start = t0 + i * 6 * HOUR;
    const reset = start + 2 * HOUR;
    observations.push({ periodType: "five-hour", usedFraction: used, resetAt: reset, observedAt: start });
    used += (2 + i) / 100;
    observations.push({ periodType: "five-hour", usedFraction: used, resetAt: reset, observedAt: start + HOUR });
    used += 0.01;
    acc.conversation("proj-a", start + 10 * 60e3, 2);
  }
  const now = Date.now();
  observations.push({ periodType: "seven-day", usedFraction: 0.1, resetAt: now + 48 * HOUR, observedAt: now });
  const file = join(acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations }));
  return { acc, cwd, file };
}

test("T7 --calibrate writes calibration.json with the documented keys and adds calibration to the JSON", () => {
  const { acc, cwd, file } = calibratable();
  const r = script("orch-quota", ["--json", "--calibrate", "--file", file], cwd, acc.env);
  assert.equal(r.code, 0, r.out);
  const out = JSON.parse(r.out.trim().split("\n").at(-1));
  const stored = JSON.parse(readFileSync(join(acc.data, "calibration.json"), "utf8"));
  assert.deepEqual(keys(stored), ["at", "base5", "base7", "cells", "change", "eventsKey", "n5", "n7", "ratio5", "ratio7", "roles", "since", "source"]);
  assert.equal(stored.source, "extension");
  assert.ok(stored.at > 1e12);
  assert.equal(typeof stored.ratio5, "number", "six intervals give a ratio");
  assert.equal(stored.n5, 6);
  assert.equal(stored.ratio7, null, "no weekly interval: null, not 0");
  assert.equal(stored.n7, 0);
  assert.equal(stored.since, null);
  assert.equal(stored.change, null);
  assert.deepEqual(keys(stored.roles), ["council", "morty", "rick"]);
  for (const role of Object.values(stored.roles)) {
    assert.deepEqual(keys(role), ["median", "n"]);
    assert.equal(role.median, null, "fewer than 5 runs: no median");
  }
  assert.deepEqual(out.calibration, stored, "the JSON reading carries the same object");
});

test("T7 --calibrate with --no-write adds calibration to the JSON and stores nothing", () => {
  const { acc, cwd, file } = calibratable();
  const r = script("orch-quota", ["--json", "--calibrate", "--no-write", "--file", file], cwd, acc.env);
  const out = JSON.parse(r.out.trim().split("\n").at(-1));
  assert.deepEqual(keys(out.calibration), ["at", "base5", "base7", "cells", "change", "eventsKey", "n5", "n7", "ratio5", "ratio7", "roles", "since", "source"]);
  assert.deepEqual(readdirOrEmpty(acc.data), []);
});

test("T8 every level paceDecision produces is a documented level, in the document too", () => {
  const base = { used7: 40, used5: 10, delta: 0, target: 98, period: 98, fiveLimit: 90 };
  // The cases of tests/lib.test.js.
  const cases = [
    { used7: 98 },
    { used7: 95 },
    { used5: 95 },
    { used5: 90 },
    { delta: 6 },
    { used7: 70, period: 68 },
    { used5: 76 },
    { used5: 40, running: 3 },
    { delta: -11 },
    {},
    { used5: 70 },
    { used7: 98, used5: 95, delta: 9 },
    { used5: 95, delta: 9 },
    { used5: 90, delta: 9 },
    { used5: 76, delta: 9 },
  ];
  const seen = new Set();
  for (const c of cases) {
    const a = paceDecision({ ...base, ...c });
    assert.ok(LEVELS.includes(a.level), `${JSON.stringify(c)} gave ${a.level}`);
    assert.ok(isInt(a.more) && a.more >= 0);
    if (a.level !== "launch") assert.equal(a.more, 0);
    seen.add(a.level);
  }
  assert.deepEqual([...seen].sort(), LEVELS.filter((l) => l !== "off").sort(), "the cases reach every level but off");
  for (const l of LEVELS) assert.ok(DOC.includes(`| \`${l}\` |`), `${l} is in the table of the document`);
});

test("T10 conversations: the field is documented, and typed as the output has it", () => {
  assert.match(DOC, /\| `running\.conversations` \| integer[^|]*\| `null`: the count was given with `--running` \| `countRunning` \|/);
  assert.match(DOC, /"running": \{ "total": 2, "others": 1, "conversations": 0, "points": 18 \}/);
  const { out } = metered();
  assert.ok(isInt(out.running.conversations));
});
