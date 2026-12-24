"use strict";

// Dated promotions (scripts/quota/events.js). Every date here is relative to
// now or fixed by the test: none depends on the shipped events being current.

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, makeAccount, script } = require("./helpers.js");
const lib = require("../scripts/orch-lib.js");

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const BOTH = ["five-hour", "seven-day"];

const iso = (ms) => new Date(ms).toISOString();
const entry = (start, end, over = {}) => ({ id: "promo", start: iso(start), end: iso(end), factor: 2, counters: BOTH, source: "https://example.com/promo", ...over });

function eventsFile(content) {
  const file = join(mkdtempSync(join(tmpdir(), "microverse-events-")), "events.json");
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}
const loaded = (...entries) => lib.loadEvents(eventsFile(entries));

const T = Date.UTC(2030, 0, 10, 12);

test("T1 the factor applies from the start included to the end excluded", () => {
  const events = loaded(entry(T, T + 10 * DAY));
  const at = (t) => lib.eventFactor(events, "five-hour", t);
  assert.equal(at(T - 1), 1);
  assert.equal(at(T), 2);
  assert.equal(at(T + 10 * DAY - 1), 2);
  assert.equal(at(T + 10 * DAY), 1);
  assert.equal(at(T + 11 * DAY), 1);
});

test("T1 simultaneous events give the largest factor, not the product; a lone factor under 1 applies", () => {
  const events = loaded(entry(T, T + DAY, { factor: 2 }), entry(T, T + DAY, { id: "bigger", factor: 3 }));
  assert.equal(lib.eventFactor(events, "seven-day", T + HOUR), 3);
  assert.equal(lib.intervalFactor(events, "seven-day", T + HOUR, T + 2 * HOUR), 3);
  assert.equal(lib.currentEvent(events, T + HOUR).id, "bigger");
  assert.equal(lib.eventFactor(loaded(entry(T, T + DAY, { factor: 0.5 })), "five-hour", T), 0.5);
});

test("T1 the shipped file holds the end-of-year promotion", () => {
  assert.deepEqual(lib.loadEvents(join(ROOT, "scripts", "quota", "events.json")), [
    {
      id: "holiday-2026",
      factor: 2,
      start: Date.UTC(2026, 11, 21, 19),
      end: Date.UTC(2027, 0, 4),
      counters: BOTH,
      source: "https://support.claude.com/en/articles/19096155",
    },
  ]);
});

test("T2 an interval inside takes the factor, outside 1, across a start or an end is unknown", () => {
  const end = T + 10 * DAY;
  const events = loaded(entry(T, end));
  const of = (from, to) => lib.intervalFactor(events, "five-hour", from, to);
  assert.equal(of(T + HOUR, T + 2 * HOUR), 2);
  assert.equal(of(T, T + HOUR), 2);
  assert.equal(of(end - HOUR, end), 2);
  assert.equal(of(T - 2 * HOUR, T - HOUR), 1);
  assert.equal(of(T - HOUR, T), 1);
  assert.equal(of(end, end + HOUR), 1);
  assert.equal(of(T - HOUR, T + HOUR), null);
  assert.equal(of(end - HOUR, end + HOUR), null);
  assert.equal(of(T - HOUR, end + HOUR), null);
});

// Readings of the counters and the transcripts that paid for them: one pair of
// readings per interval, each pair in its own window, `points` for `dollars`.
function series(intervals, types = BOTH) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  const observations = [];
  let used = 0.01;
  for (const { start, points, dollars } of intervals) {
    const resetAt = start + 2 * HOUR;
    for (const periodType of types) observations.push({ periodType, usedFraction: used, resetAt, observedAt: start });
    used += points / 100;
    for (const periodType of types) observations.push({ periodType, usedFraction: used, resetAt, observedAt: start + HOUR });
    used += 0.01;
    acc.conversation("proj-a", start + 10 * 60e3, dollars);
  }
  return { acc, cwd, observations, files: lib.walkTranscripts(join(acc.home, ".claude", "projects")) };
}

// `ratios[i]` points per dollar as the counter would show them without any
// promotion, six hours apart from `t0`; `factor` is what a promotion divides.
const intervalsAt = (t0, ratios, factor = 1, dollars = 2) => ratios.map((r, i) => ({ start: t0 + i * 6 * HOUR, dollars: dollars + i * 0.5, points: ((dollars + i * 0.5) * r) / factor }));

const RATIOS = [1, 4, 2, 6, 3, 5];

test("T3 normal and halved intervals give the ratio of an all-normal series", () => {
  const now = Date.now();
  const promo = now - 4 * DAY;
  const events = loaded(entry(promo, now + DAY));
  // Three before, three inside at half the points and at other costs, and one
  // across the start with a ratio that would pull the quartile down.
  const mixed = series([
    ...intervalsAt(promo - 3 * DAY, RATIOS.slice(0, 3)),
    { start: promo - HOUR / 2, dollars: 40, points: 2 },
    ...intervalsAt(promo + DAY, RATIOS.slice(3), 2, 3),
  ]);
  const plain = series(intervalsAt(now - 7 * DAY, RATIOS, 1, 1.5));
  const a = lib.computeCalibration({ ...mixed, now, events });
  const b = lib.computeCalibration({ ...plain, now, events: [] });
  for (const key of ["ratio5", "ratio7"]) {
    assert.ok(Math.abs(b[key] - 2.25) < 1e-9, `${key} plain ${b[key]}`);
    assert.ok(Math.abs(a[key] - b[key]) < 1e-9, `${key} mixed ${a[key]}`);
  }
  assert.equal(a.n5, 6);
  assert.equal(a.normalized, true);
  const ignored = lib.computeCalibration({ ...mixed, now, events: [] });
  assert.ok(ignored.ratio5 < 2, `without the event the series reads low: ${ignored.ratio5}`);
});

test("T3 the recent intervals that detect a plan change are normalized too", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY));
  // Observed 1.5 points/$, 3 at factor 1: within x2 of the stored 4.
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3], 2));
  const previous = { at: now - DAY, normalized: true, source: "extension", ratio5: 4, n5: 8, ratio7: 4, n7: 8, since: null, change: null, roles: {} };
  const cal = lib.computeCalibration({ ...fx, now, previous, events });
  assert.equal(cal.change, null);
  assert.equal(cal.since, null);
  assert.ok(Math.abs(cal.ratio5 - 3) < 1e-9);
});

const runs = (n, median) => ({ n, median });
// At factor 1: a morty 5 $ x 4 = 20 points (no council, so no review share), a
// rick 6 $ x 4 = 24.
const stored = (over = {}) => ({
  at: Date.now(),
  normalized: true,
  source: "extension",
  ratio5: 4,
  n5: 8,
  ratio7: 0.5,
  n7: 8,
  since: null,
  change: null,
  roles: { rick: runs(9, 6), morty: runs(9, 5), council: runs(0, null) },
  cells: {},
  ...over,
});

// A project with a profile, both counters read now, and a stored calibration
// where the guard looks for it.
function account({ five = 20, week = 10, weekReset = 48 * HOUR, cal = stored() } = {}) {
  const acc = makeAccount();
  const project = acc.project("proj-a");
  mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  const data = join(acc.home, ".claude", "microverse");
  mkdirSync(data, { recursive: true });
  const calFile = join(data, "calibration.json");
  writeFileSync(calFile, JSON.stringify(cal));
  const now = Date.now();
  const file = join(acc.home, "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: week / 100, resetAt: now + weekReset, observedAt: now },
        { periodType: "five-hour", usedFraction: five / 100, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return { acc, project, file, calFile, env: { ...acc.env, CLAUDE_PLUGIN_DATA: "", APPDATA: acc.home } };
}

const now0 = Date.now();
const DURING = eventsFile([entry(now0 - DAY, now0 + DAY)]);
const OVER = eventsFile([entry(now0 - 2 * DAY, now0 - 1000)]);
const NONE = eventsFile([]);

const quota = (fx, events, extra = []) => script("orch-quota", ["--file", fx.file, "--no-write", ...extra], fx.project, { ...fx.env, MICROVERSE_EVENTS_FILE: events });
const reading = (fx, events, extra = []) => {
  const r = quota(fx, events, ["--json", ...extra]);
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out);
};

function guard(fx, events) {
  const payload = { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "microverse:morty", description: "x", prompt: "y" }, cwd: fx.project };
  const env = { ...process.env, ...fx.env, CLAUDE_PROJECT_DIR: fx.project, CLAUDE_PLUGIN_OPTION_QUOTA_FILE: fx.file, MICROVERSE_EVENTS_FILE: events };
  const r = spawnSync(process.execPath, [join(ROOT, "scripts", "quota-guard.js")], { input: JSON.stringify(payload), encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

test("T4 agents cost half during the event, the whole again right after, and the file is not touched", () => {
  const fx = account();
  // One running agent without a cell of its own: it counts as the dearest launch.
  fx.acc.agent("proj-a", "x", "general-purpose", [{ ts: Date.now(), dollars: 1 }]);
  const before = readFileSync(fx.calFile, "utf8");
  const during = reading(fx, DURING, ["--launch", "morty"]);
  const after = reading(fx, OVER, ["--launch", "morty"]);
  assert.equal(during.agentCost.points, 10);
  assert.equal(after.agentCost.points, 20);
  assert.equal(during.running.points, 12);
  assert.equal(after.running.points, 24);
  assert.equal(readFileSync(fx.calFile, "utf8"), before);
});

test("T4 a calibration computed during the event is stored at factor 1 and halved once", () => {
  const now = Date.now();
  // The counter shows 2 points/$: 4 at factor 1.
  const fx = series(intervalsAt(now - 40 * HOUR, [4, 4, 4, 4, 4, 4], 2), ["five-hour"]);
  for (let i = 0; i < 5; i++) fx.acc.agent("proj-b", `m${i}`, "microverse:morty", [{ ts: now - 2 * DAY, dollars: 5 }], HOUR);
  const file = join(fx.acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [...fx.observations, { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 2 * DAY, observedAt: now }] }));
  const events = eventsFile([entry(now - 3 * DAY, now + DAY)]);
  const run = () => JSON.parse(script("orch-quota", ["--file", file, "--calibrate", "--json", "--launch", "morty"], fx.cwd, { ...fx.acc.env, MICROVERSE_EVENTS_FILE: events }).out);
  for (const out of [run(), run()]) {
    assert.ok(Math.abs(out.calibration.ratio5 - 4) < 1e-9, `${out.calibration.ratio5}`);
    assert.equal(out.agentCost.points, 10);
  }
  const saved = JSON.parse(readFileSync(join(fx.acc.data, "calibration.json"), "utf8"));
  assert.ok(Math.abs(saved.ratio5 - 4) < 1e-9);
  assert.equal(saved.normalized, true);
});

test("T4 a missing ratio stays null during the event and the default cost is kept", () => {
  const cal = stored({ ratio5: null, ratio7: null });
  const copy = lib.calibrationInForce(cal, loaded(entry(T, T + DAY)), T);
  assert.equal(copy.ratio5, null);
  assert.equal(copy.ratio7, null);
  assert.equal(reading(account({ cal }), DURING, ["--launch", "morty"]).agentCost.points, 15);
});

test("T4 the ratios in force are a copy, divided once", () => {
  const events = loaded(entry(T, T + DAY));
  const cal = stored();
  const copy = lib.calibrationInForce(cal, events, T);
  assert.equal(copy.ratio5, 2);
  assert.equal(copy.ratio7, 0.25);
  assert.equal(cal.ratio5, 4);
  assert.equal(lib.calibrationInForce(copy, events, T).ratio5, 2);
  const unmarked = stored({ normalized: undefined });
  assert.equal(lib.calibrationInForce(unmarked, events, T).ratio5, 4);
});

test("T5 a calibration without the mark is recomputed and compared with nothing", () => {
  const now = Date.now();
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3]), ["five-hour"]);
  const file = join(fx.acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [...fx.observations, { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 2 * DAY, observedAt: now }] }));
  // Fresh, ten times the current ratio, with a plan change three days ago.
  const old = { at: now, ratio5: 30, n5: 8, ratio7: null, n7: 0, since: now - 3 * DAY, change: null, roles: {} };
  assert.equal(lib.calibrationStale(old, now), true);
  assert.equal(lib.calibrationStale({ ...old, normalized: true }, now), false);
  mkdirSync(fx.acc.data, { recursive: true });
  writeFileSync(join(fx.acc.data, "calibration.json"), JSON.stringify(old));
  const r = script("orch-quota", ["--file", file], fx.cwd, fx.acc.env);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Calibration changed/);
  const saved = JSON.parse(readFileSync(join(fx.acc.data, "calibration.json"), "utf8"));
  assert.equal(saved.normalized, true);
  assert.equal(saved.since, null);
  assert.ok(Math.abs(saved.ratio5 - 3) < 1e-9);
});

test("T5 the hook does not divide a calibration without the mark", () => {
  // 10 points left, a morty at 20: halved it would still not fit at 16.
  const cal = stored({ roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } });
  assert.equal(guard(account({ five: 80, cal }), DURING), null);
  assert.equal(guard(account({ five: 80, cal: { ...cal, normalized: undefined } }), DURING).permissionDecision, "ask");
});

test("T6 the reserve drops only when one weekly event covers the whole window", () => {
  const events = loaded(entry(T, T + 10 * DAY));
  const at = (reset) => lib.eventReserve(events, 30, reset);
  assert.equal(at(T + 7 * DAY), 0);
  assert.equal(at(T + 10 * DAY), 0);
  assert.equal(at(T + 10 * DAY + HOUR), 30);
  assert.equal(at(T + 7 * DAY - HOUR), 30);
  const halves = loaded(entry(T, T + 4 * DAY), entry(T + 4 * DAY, T + 10 * DAY, { id: "next" }));
  assert.equal(lib.eventReserve(halves, 30, T + 8 * DAY), 30);
});

test("T6 orch-quota keeps the reserve option and shows its effect in the periods", () => {
  const fx = account();
  const reset = Date.now() + 48 * HOUR;
  const covered = reading(fx, eventsFile([entry(reset - 8 * DAY, reset + DAY)]));
  assert.equal(covered.limits.reserve, 30);
  assert.deepEqual(covered.periods.map((p) => [p.name, p.target]), [["whole window", 98]]);
  const short = reading(fx, eventsFile([entry(reset - 8 * DAY, reset - HOUR)]));
  assert.equal(short.periods.length, 2);
  assert.equal(short.periods[0].target, 68);
});

test("T7 orch-quota and the hook give the same level: the cost decides", () => {
  // 10 points of 5h left: a morty is 16 points, 8 during the event.
  const cal = stored({ roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } });
  const fx = account({ five: 80, cal });
  assert.equal(reading(fx, NONE, ["--launch", "morty"]).advice.level, "no-room");
  assert.match(guard(fx, NONE).permissionDecisionReason, /10 points left before the 5h limit, about 16/);
  assert.equal(reading(fx, DURING, ["--launch", "morty"]).advice.level, "launch");
  assert.equal(guard(fx, DURING), null);
});

test("T7 orch-quota and the hook give the same level: the reserve decides", () => {
  // Two days left at 80 %: on pace with the reserve (about 85 % expected),
  // ahead of the single line without it (70 %).
  const fx = account({ week: 80 });
  const covered = eventsFile([entry(Date.now() - 8 * DAY, Date.now() + 4 * DAY)]);
  assert.equal(reading(fx, NONE, ["--launch", "morty"]).advice.level, "launch");
  assert.equal(guard(fx, NONE), null);
  assert.equal(reading(fx, covered, ["--launch", "morty"]).advice.level, "smooth");
  assert.match(guard(fx, covered).additionalContext, /Quota: /);
});

test("T8 no file, broken JSON or another shape give no promotion and no error", () => {
  assert.deepEqual(lib.loadEvents(join(tmpdir(), "microverse-no-such-events.json")), []);
  for (const content of ["{broken", "{}", "null", "7"]) assert.deepEqual(lib.loadEvents(eventsFile(content)), []);
  const out = reading(account(), eventsFile("{broken"), ["--launch", "morty"]);
  assert.equal(out.event, null);
  assert.equal(out.agentCost.points, 20);
});

test("T8 an invalid entry is left out, the valid one beside it stays", () => {
  const good = entry(T, T + DAY, { id: "good" });
  const bad = [
    null,
    { ...good, start: "soon" },
    { ...good, start: "2030-01-10T12:00:00" },
    { ...good, factor: 0 },
    { ...good, factor: -2 },
    { ...good, factor: "2" },
    { ...good, end: good.start },
    { ...good, start: good.end, end: good.start },
    { ...good, counters: [] },
    { ...good, counters: ["monthly"] },
    { ...good, counters: "five-hour" },
    { ...good, id: "" },
    { ...good, source: undefined },
  ];
  for (const e of bad) assert.deepEqual(loaded(e), [], JSON.stringify(e));
  assert.deepEqual(loaded(...bad, good).map((e) => e.id), ["good"]);
  // A number too large for JSON reads as Infinity.
  assert.deepEqual(lib.loadEvents(eventsFile(JSON.stringify([good]).replace('"factor":2', '"factor":1e999'))), []);
});

test("T9 the JSON and the text name the event in force, and nothing without one", () => {
  const fx = account();
  const start = Date.now() - DAY;
  const end = start + 3 * DAY;
  const events = eventsFile([entry(start, end)]);
  assert.deepEqual(reading(fx, events).event, { id: "promo", factor: 2, start, end, counters: BOTH, source: "https://example.com/promo" });
  const lines = quota(fx, events).out.split("\n");
  const i = lines.findIndex((l) => l.startsWith("Counters:"));
  assert.equal(lines[i + 1], `Event: promo, usage counts 1/2 until ${lib.fmtDate(end)}`);
  assert.equal(reading(fx, OVER).event, null);
  assert.doesNotMatch(quota(fx, OVER).out, /^Event:/m);
});

test("T10 an event on one counter leaves the other alone", () => {
  const reset = Date.now() + 48 * HOUR;
  const only = (counter) => eventsFile([entry(reset - 8 * DAY, reset + DAY, { counters: [counter] })]);
  const fx = account();
  const five = reading(fx, only("five-hour"), ["--launch", "morty"]);
  assert.equal(five.agentCost.points, 10);
  assert.equal(five.periods.length, 2);
  const week = reading(fx, only("seven-day"), ["--launch", "morty"]);
  assert.equal(week.agentCost.points, 20);
  assert.equal(week.periods.length, 1);
});

test("T10 only the counter of the event is normalized and divided", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY, { counters: ["seven-day"] }));
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3]));
  const cal = lib.computeCalibration({ ...fx, now, events });
  assert.ok(Math.abs(cal.ratio5 - 3) < 1e-9);
  assert.ok(Math.abs(cal.ratio7 - 6) < 1e-9);
  const copy = lib.calibrationInForce(cal, events, now);
  assert.equal(copy.ratio5, cal.ratio5);
  assert.ok(Math.abs(copy.ratio7 - 3) < 1e-9);
});
