"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, makeAccount, makeRepo, script } = require("./helpers.js");
const lib = require("../scripts/orch-lib.js");

const OPTIONS_LINE = /^Options: .*\n/m;
const HOUR = 3600e3;
const MIN = 60e3;
const now = Date.now();

// An account whose home holds what the sources would: status line readings
// (session -> { at, week?, five? }), extension observations, a marker.
function account({ readings = {}, extension = null, marker = null } = {}) {
  const acc = makeAccount();
  const sdir = join(acc.home, ".claude", "microverse", "statusline");
  mkdirSync(sdir, { recursive: true });
  for (const [session, r] of Object.entries(readings)) writeFileSync(join(sdir, `${session}.json`), JSON.stringify({ v: 1, ...r }));
  const file = join(acc.home, "quota.json");
  if (extension) writeFileSync(file, JSON.stringify({ observations: extension }));
  if (marker) writeFileSync(join(acc.home, ".claude", "microverse", "quota-mode.json"), JSON.stringify({ v: 1, mode: "off", ...marker }));
  // APPDATA: the extension file is searched there under Windows.
  const env = { ...acc.env, APPDATA: acc.home, CLAUDE_PLUGIN_OPTION_QUOTA_MODE: undefined };
  return { acc, file, env, cwd: acc.project("proj-a"), extension };
}

const current = (at) => ({ s1: { at, five: { used: 20, resetsAt: now + 2 * HOUR }, week: { used: 52, resetsAt: now + 48 * HOUR } } });
const stale = () => [{ periodType: "seven-day", usedFraction: 0.5, resetAt: now - 2 * HOUR, observedAt: now - 3 * 24 * HOUR }];

// Pass --file only when the fixture wrote one: without it the default location
// (under the temporary APPDATA / HOME) is used.
const quota = (fx, extra = [], env = {}) =>
  script("orch-quota", [...(fx.extension ? ["--file", fx.file] : []), "--no-write", "--running", "0", "--agent-cost", "15", ...extra], fx.cwd, { ...fx.env, ...env });
const asJson = (fx, extra = [], env = {}) => {
  const r = quota(fx, ["--json", ...extra], env);
  const lines = r.out.split("\n").filter(Boolean);
  assert.equal(lines.length, 1, r.out);
  return { code: r.code, out: JSON.parse(lines[0]) };
};

test("T1: quota_mode=off is off whatever the readings, in text and JSON", () => {
  const fx = account({ readings: current(now - MIN) });
  const t = quota(fx, ["--mode", "off"]);
  assert.equal(t.code, 0, t.out);
  assert.equal(t.out.replace(OPTIONS_LINE, "").trim(), "Quota: off (quota_mode=off)\nMax agents: 2\nAdvice: no quota: at most 2 agents (0 running)");
  const { code, out } = asJson(fx, ["--mode", "off"]);
  assert.equal(code, 0);
  assert.deepEqual(out, {
    v: 1,
    mode: "off",
    reason: "quota_mode=off",
    running: { total: 0, others: null, conversations: null, points: null },
    maxAgents: 2,
    optionSources: { week_target: "default", end_reserve: "default", end_reserve_days: "default", five_hour_limit: "default", quota_file: "default", max_agents: "default", quota_mode: "flag" },
    advice: { level: "off", text: "no quota: at most 2 agents (0 running)", more: 2 },
  });
  // The option also arrives through the environment when --mode is empty or unexpanded.
  for (const flag of ["", "${user_config.quota_mode}"]) assert.match(quota(fx, ["--mode", flag], { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "off" }).out, /^Quota: off \(quota_mode=off\)$/m);
});

test("T2: a marker newer than every reading is off, with the source it names", () => {
  for (const [source, text] of [["get_usage", "from get_usage"], ["user", "said by the user"]]) {
    const fx = account({ readings: current(now - 10 * MIN), extension: stale(), marker: { at: now - MIN, source } });
    const t = quota(fx);
    assert.equal(t.code, 0, t.out);
    assert.equal(t.out.replace(OPTIONS_LINE, "").trim(), `Quota: off (no quota windows, ${text})\nMax agents: 2\nAdvice: no quota: at most 2 agents (0 running)`);
    const { out } = asJson(fx);
    assert.equal(out.mode, "off");
    assert.equal(out.reason, `no quota windows, ${text}`);
    assert.ok(!("error" in out) && !("counters" in out));
  }
});

test("T3: a marker older than a current weekly reading is metered", () => {
  const fx = account({ readings: current(now - 10 * MIN), marker: { at: now - HOUR, source: "get_usage" } });
  const t = quota(fx);
  assert.equal(t.code, 0, t.out);
  assert.match(t.out, /^Counters: 5h 20 %.*week 52 %/m);
  assert.doesNotMatch(t.out, /Quota: off/);
  assert.equal(asJson(fx).out.mode, "metered");
});

test("T4: no marker and a current reading is metered, with the figures of before plus mode", () => {
  const fx = account({ readings: current(now - MIN) });
  const t = quota(fx);
  assert.match(t.out, /^Counters: 5h 20 %.*week 52 %/m);
  assert.match(t.out, /^Advice: /m);
  const { code, out } = asJson(fx);
  assert.equal(code, 0);
  assert.equal(out.mode, "metered");
  assert.equal(out.counters.week.used, 52);
  assert.ok(out.pace && out.advice && out.limits && !("error" in out));
});

test("T5: readings that are all old ask for the counters, or for orch-reading --none", () => {
  const fx = account({ extension: stale() });
  const t = quota(fx);
  assert.equal(t.code, 1);
  assert.equal(t.out.trim(), "No current weekly reading: ask the user for the counters, or run orch-reading --none if the plan has no limits.");
  const { code, out } = asJson(fx);
  assert.equal(code, 1);
  assert.match(out.error, /orch-reading --none/);
  // An older marker does not lift the question.
  const withMarker = account({ extension: stale(), marker: { at: now - 10 * 24 * HOUR, source: "user" } });
  assert.equal(quota(withMarker).code, 1);
});

test("T5b: an expired old status line reading still asks, and is not pruned before the question", () => {
  const fx = account({ readings: { s1: { at: now - 20 * 24 * HOUR, week: { used: 40, resetsAt: now - 14 * 24 * HOUR } } } });
  const readingFile = join(fx.acc.home, ".claude", "microverse", "statusline", "s1.json");
  // No --no-write: this is the run that prunes.
  const run = (extra = []) => script("orch-quota", ["--running", "0", "--agent-cost", "15", ...extra], fx.cwd, fx.env);
  for (const extra of [[], [], ["--no-write"]]) {
    const r = run(extra);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /ask the user for the counters/);
    assert.doesNotMatch(r.out, /Quota: off/);
    assert.ok(existsSync(readingFile));
  }
});

// A history file dated `days` days ago holding one rising week reading.
function oldHistory(fx, days) {
  const day = new Date(now - days * 24 * HOUR).toISOString().slice(0, 10);
  const dir = join(fx.acc.home, ".claude", "microverse", "statusline-history");
  mkdirSync(dir, { recursive: true });
  const at = now - days * 24 * HOUR;
  writeFileSync(join(dir, `${day}.jsonl`), JSON.stringify({ v: 1, type: "seven-day", at, used: 40, resetsAt: at + 24 * HOUR }) + "\n");
  return join(dir, `${day}.jsonl`);
}

test("T5c: a history file older than 15 days with no current reading asks, it is not 'no source'", () => {
  const fx = account();
  oldHistory(fx, 30);
  const t = quota(fx);
  assert.equal(t.code, 1, t.out);
  assert.doesNotMatch(t.out, /Quota: off/);
  assert.equal(asJson(fx).code, 1);
  assert.equal(lib.quotaMode({ now, option: "auto", marker: null, readings: { historyObs: [] } }).mode, "off");
});

test("T5d: off mode still prunes old files, except with --no-write", () => {
  const fx = account({ readings: { s1: { at: now - 20 * 24 * HOUR, week: { used: 40, resetsAt: now - 14 * 24 * HOUR } } } });
  const reading = join(fx.acc.home, ".claude", "microverse", "statusline", "s1.json");
  const hist = oldHistory(fx, 400);
  const run = (extra) => script("orch-quota", ["--mode", "off", "--running", "0", "--agent-cost", "15", ...extra], fx.cwd, fx.env);
  const kept = run(["--no-write"]);
  assert.match(kept.out, /^Quota: off \(quota_mode=off\)$/m);
  assert.ok(existsSync(reading) && existsSync(hist));
  const r = run([]);
  assert.match(r.out, /^Quota: off \(quota_mode=off\)$/m);
  assert.ok(!existsSync(reading), "old reading pruned");
  assert.ok(!existsSync(hist), "old history pruned");
});

test("T6: no source at all is off (no counter source), nothing written", () => {
  const fx = account();
  const t = quota(fx);
  assert.equal(t.code, 0, t.out);
  assert.equal(t.out.replace(OPTIONS_LINE, "").trim(), "Quota: off (no counter source)\nMax agents: 2\nAdvice: no quota: at most 2 agents (0 running)");
  const { out } = asJson(fx);
  assert.equal(out.mode, "off");
  assert.equal(out.reason, "no counter source");
  assert.ok(!existsSync(join(fx.acc.home, ".claude", "microverse", "quota-mode.json")));
});

test("T6b: a counters file with no Claude observation asks, naming the file", () => {
  for (const extension of [[], [{ provider: "other", periodType: "seven-day", usedFraction: 0.3, resetAt: now + 48 * HOUR, observedAt: now }]]) {
    const fx = account({ extension });
    const t = quota(fx);
    assert.equal(t.code, 1, t.out);
    assert.doesNotMatch(t.out, /Quota: off/);
    assert.match(t.out, /Counters not found: .*quota\.json has no reading/);
    assert.match(t.out, /Ask the user for both counters/);
    const { code, out } = asJson(fx);
    assert.equal(code, 1);
    assert.match(out.error, /quota\.json has no reading/);
    assert.ok(!("mode" in out));
  }
});

test("T6c: an explicit --file that is absent asks, naming the file; the default location absent stays off", () => {
  const fx = account();
  const missing = join(fx.acc.home, "gone", "q.json");
  const t = quota(fx, ["--file", missing]);
  assert.equal(t.code, 1, t.out);
  assert.doesNotMatch(t.out, /Quota: off/);
  assert.ok(t.out.includes(`Counters not found: ${missing} is missing`), t.out);
  const { code, out } = asJson(fx, ["--file", missing]);
  assert.equal(code, 1);
  assert.ok(out.error.includes(`${missing} is missing`));
  // An unexpanded option is no path: the default location, absent, is off.
  assert.match(quota(fx, ["--file", "${user_config.quota_file}"]).out, /^Quota: off \(no counter source\)$/m);
});

test("T7: an unknown value is read as auto with a warning", () => {
  const fx = account({ readings: current(now - MIN) });
  const t = quota(fx, ["--mode", "banana"]);
  assert.equal(t.code, 0, t.out);
  assert.equal(t.out.split("\n")[0], 'Warning: quota_mode "banana" unknown, read as auto.');
  assert.match(t.out, /^Counters: /m);
  const { out } = asJson(fx, ["--mode", "banana"]);
  assert.equal(out.mode, "metered");
  assert.ok(out.warnings.includes('Warning: quota_mode "banana" unknown, read as auto.'));
  // The same through the environment.
  assert.match(quota(fx, [], { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "banana" }).out, /^Warning: quota_mode "banana" unknown/);
});

test("T8: a marker written by orch-reading is lifted by a later status line reading", () => {
  const fx = account();
  const w = script("orch-reading", ["--none"], fx.cwd, fx.env);
  assert.equal(w.code, 0, w.out);
  assert.match(quota(fx).out, /^Quota: off \(no quota windows, from get_usage\)$/m);
  const marker = JSON.parse(readFileSync(join(fx.acc.home, ".claude", "microverse", "quota-mode.json"), "utf8"));
  // A reading taken after the marker is the new subscription.
  const sdir = join(fx.acc.home, ".claude", "microverse", "statusline");
  const at = marker.at + 5000;
  writeFileSync(join(sdir, "s9.json"), JSON.stringify({ v: 1, at, week: { used: 30, resetsAt: Math.max(now, at) + 48 * HOUR } }));
  const r = quota(fx);
  assert.match(r.out, /^Counters: .*week 30 %/m, r.out);
  assert.doesNotMatch(r.out, /Quota: off/);
});

test("quotaMode: the latest of the three sources wins, reasons and option handling", () => {
  const week = (observedAt, resetAt = now + 48 * HOUR) => ({ periodType: "seven-day", usedFraction: 0.3, resetAt, observedAt });
  const sl = (observedAt) => [{ ...week(observedAt), source: "statusline" }];
  const marker = { at: now - 5 * MIN, source: "user" };
  const m = (o) => lib.quotaMode({ now, ...o });
  // Each source, alone, newer than the marker, lifts it.
  assert.equal(m({ option: "auto", marker, readings: { extensionObs: [week(now - MIN)] } }).mode, "metered");
  assert.equal(m({ option: "auto", marker, readings: { statuslineObs: sl(now - MIN) } }).mode, "metered");
  assert.equal(m({ option: "auto", marker, readings: { historyObs: sl(now - MIN) } }).mode, "metered");
  // Older than the marker: off, even with a current reading.
  assert.deepEqual(m({ option: "auto", marker, readings: { extensionObs: [week(now - HOUR)] } }), { mode: "off", reason: "user" });
  // A newer but expired reading still lifts the marker, and asks.
  assert.deepEqual(m({ option: "auto", marker, readings: { extensionObs: [week(now - MIN, now - MIN)] } }), { mode: "ask", reason: "stale" });
  assert.deepEqual(m({ option: undefined, marker: null, readings: {} }), { mode: "off", reason: "no-source" });
  assert.equal(m({ option: "OFF", marker: null, readings: { extensionObs: [week(now)] } }).reason, "option");
  assert.match(m({ option: "on", marker: null, readings: {} }).warning, /"on" unknown/);
  assert.equal(m({ option: "${user_config.quota_mode}", marker: null, readings: {} }).warning, undefined);
});

test("quotaMode: a very large extension file does not overflow the stack", () => {
  const n = 200000;
  const extensionObs = Array.from({ length: n }, (_, i) => ({ periodType: "seven-day", usedFraction: 0.3, resetAt: now + 48 * HOUR, observedAt: now - (n - i) * 1000 }));
  const m = (at) => lib.quotaMode({ now, option: "auto", marker: at === null ? null : { at, source: "user" }, readings: { extensionObs } }).mode;
  assert.equal(m(null), "metered");
  // The newest of the 200000 readings (one second old) is the one compared with the marker.
  assert.equal(m(now), "off");
  assert.equal(m(now - 2000), "metered");
});

test("T11: orch-status next to an off orch-quota exits 0 and reports off", () => {
  const { dir } = makeRepo({ checks: [] });
  // The scripts' default home is an empty temporary one; the profile approval lives there.
  const env = { APPDATA: mkdtempSync(join(tmpdir(), "microverse-appdata-")), CLAUDE_PLUGIN_OPTION_QUOTA_MODE: undefined };
  const r = script("orch-status", [], dir, env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /off/);
  assert.doesNotMatch(r.out, /TypeError|at .*\.js:\d+|Cannot read/);
  const j = script("orch-status", ["--json"], dir, env);
  assert.equal(j.code, 0, j.out);
  assert.doesNotMatch(j.out, /TypeError|Cannot read/);
});

test("T12: the Budget step runs get_usage, then orch-reading, then orch-quota", () => {
  const skill = readFileSync(join(ROOT, "skills", "orchestration", "SKILL.md"), "utf8");
  assert.ok(skill.includes("`orch-quota` (it reads the plugin options itself"));
  const budget = skill.slice(skill.indexOf("- **Budget**"));
  const at = (s) => budget.indexOf(s);
  assert.ok(at("get_usage") >= 0 && at("get_usage") < at("orch-reading --five-hour"));
  assert.ok(at("orch-reading --five-hour") < at("orch-reading --none`"));
  assert.ok(at("orch-reading --none`") < at("`orch-quota`"));
  assert.ok(at("orch-reading --none --source user") > at("`orch-quota`"));
});
