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

test("T3 normal and halved intervals give the factor 1 ratio of an all-normal series", () => {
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
  const observed = lib.computeCalibration({ ...mixed, now, events: [] });
  for (const n of ["5", "7"]) {
    assert.ok(Math.abs(b[`ratio${n}`] - 2.25) < 1e-9, `plain ratio${n} ${b[`ratio${n}`]}`);
    assert.ok(Math.abs(a[`base${n}`] - 2.25) < 1e-9, `mixed base${n} ${a[`base${n}`]}`);
    // The observed ratio takes every interval, unfactored.
    assert.equal(a[`ratio${n}`], observed[`ratio${n}`]);
    assert.ok(a[`ratio${n}`] < 2, `mixed ratio${n} ${a[`ratio${n}`]}`);
  }
  assert.equal(a.n5, 7);
});

test("T3 base is null under 5 usable intervals, and the observed ratio is no substitute", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY));
  const fx = series([...intervalsAt(now - 5 * DAY, [3, 3, 3, 3]), { start: now - 3 * DAY - HOUR / 2, dollars: 2, points: 6 }]);
  const cal = lib.computeCalibration({ ...fx, now, events });
  assert.ok(Math.abs(cal.ratio5 - 3) < 1e-9);
  assert.equal(cal.base5, null);
  assert.equal(cal.base7, null);
  assert.equal(lib.calibrationInForce(cal, events, now).ratio5, null);
});

// A calibration of an earlier computation with `events`.
const previousWith = (events, over) => ({ at: Date.now() - DAY, source: "extension", eventsKey: lib.eventsKey(events), ratio5: 9, n5: 8, ratio7: 9, n7: 8, base5: 4, base7: 4, since: null, change: null, roles: {}, ...over });

test("T3 a plan change is detected at factor 1, not on the observed ratios", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY));
  // Observed 1.5 points/$, 3 at factor 1: within x2 of the stored 4.
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3], 2));
  const same = lib.computeCalibration({ ...fx, now, previous: previousWith(events), events });
  assert.equal(same.change, null);
  assert.equal(same.since, null);
  assert.ok(Math.abs(same.ratio5 - 1.5) < 1e-9);
  assert.ok(Math.abs(same.base5 - 3) < 1e-9);
  const moved = lib.computeCalibration({ ...fx, now, previous: previousWith(events, { base5: 12, base7: 12 }), events });
  assert.match(moved.change, /12(\.0+)?→3/);
  assert.equal(moved.since, now - 48 * HOUR);
  assert.ok(Math.abs(moved.ratio5 - 1.5) < 1e-9);
  assert.ok(Math.abs(moved.base5 - 3) < 1e-9);
  // Three recent intervals are too few for a ratio of their own: the change
  // itself puts them in place of the stored ones.
  const few = series(intervalsAt(now - 40 * HOUR, [3, 3, 3], 2));
  const early = lib.computeCalibration({ ...few, now, previous: previousWith(events, { base5: 12, base7: 12 }), events });
  assert.ok(Math.abs(early.ratio5 - 1.5) < 1e-9, `${early.ratio5}`);
  assert.ok(Math.abs(early.base5 - 3) < 1e-9, `${early.base5}`);
  assert.ok(Math.abs(early.base7 - 3) < 1e-9, `${early.base7}`);
});

test("T3 after a plan change both stored ratios stand until enough intervals exist", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY));
  const cal = lib.computeCalibration({ ...series([]), now, previous: previousWith(events, { since: now - DAY }), events });
  assert.equal(cal.ratio5, 9);
  assert.equal(cal.base5, 4);
  assert.equal(cal.ratio7, 9);
  assert.equal(cal.base7, 4);
});

const runs = (n, median) => ({ n, median });
// At factor 1: a morty 5 $ x 4 = 20 points (no council, so no review share), a
// rick 6 $ x 4 = 24. The observed ratios differ, as after a promotion.
const stored = (over = {}) => ({
  at: Date.now(),
  source: "extension",
  ratio5: 3,
  n5: 8,
  ratio7: 0.4,
  n7: 8,
  base5: 4,
  base7: 0.5,
  since: null,
  change: null,
  roles: { rick: runs(9, 6), morty: runs(9, 5), council: runs(0, null) },
  cells: {},
  ...over,
});
const keyOf = (file) => lib.eventsKey(lib.loadEvents(file));

// A project with a profile, both counters read now, and a stored calibration
// where the guard looks for it.
function account({ five = 20, week = 10, weekReset = 48 * HOUR, cal = stored(), events = NONE } = {}) {
  const acc = makeAccount();
  const project = acc.project("proj-a");
  mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  const data = join(acc.home, ".claude", "microverse");
  mkdirSync(data, { recursive: true });
  const calFile = join(data, "calibration.json");
  writeFileSync(calFile, JSON.stringify({ eventsKey: keyOf(events), ...cal }));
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

test("T4 agents cost half during the event, the whole again after it, and the file is not touched", () => {
  const read = (events) => {
    const fx = account({ events });
    // One running agent without a cell of its own: it counts as the dearest launch.
    fx.acc.agent("proj-a", "x", "general-purpose", [{ ts: Date.now(), dollars: 1 }]);
    const before = readFileSync(fx.calFile, "utf8");
    const out = reading(fx, events, ["--launch", "morty"]);
    assert.equal(readFileSync(fx.calFile, "utf8"), before);
    return [out.agentCost.points, out.running.points];
  };
  assert.deepEqual(read(DURING), [10, 12]);
  assert.deepEqual(read(OVER), [20, 24]);
});

test("T4 a morty already running is counted at the cost in force", () => {
  const read = (events) => {
    const fx = account({ events });
    fx.acc.agent("proj-a", "x", "microverse:morty", [{ ts: Date.now(), dollars: 1 }]);
    return reading(fx, events).running.points;
  };
  assert.equal(read(DURING), 10);
  assert.equal(read(OVER), 20);
});

test("T4 a calibration computed during the event keeps the observed ratios and is halved once", () => {
  const now = Date.now();
  // The counter shows 2 points/$: 4 at factor 1.
  const fx = series(intervalsAt(now - 40 * HOUR, [4, 4, 4, 4, 4, 4], 2), ["five-hour"]);
  for (let i = 0; i < 5; i++) fx.acc.agent("proj-b", `m${i}`, "microverse:morty", [{ ts: now - 2 * DAY, dollars: 5 }], HOUR);
  const file = join(fx.acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [...fx.observations, { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 2 * DAY, observedAt: now }] }));
  const events = eventsFile([entry(now - 3 * DAY, now + DAY)]);
  const run = () => JSON.parse(script("orch-quota", ["--file", file, "--calibrate", "--json", "--launch", "morty"], fx.cwd, { ...fx.acc.env, MICROVERSE_EVENTS_FILE: events }).out);
  const check = (cal) => {
    assert.ok(Math.abs(cal.ratio5 - 2) < 1e-9, `${cal.ratio5}`);
    assert.ok(Math.abs(cal.base5 - 4) < 1e-9, `${cal.base5}`);
    assert.equal(cal.eventsKey, keyOf(events));
  };
  for (const out of [run(), run()]) {
    check(out.calibration);
    assert.equal(out.agentCost.points, 10);
  }
  check(JSON.parse(readFileSync(join(fx.acc.data, "calibration.json"), "utf8")));
  const text = (eventsNow) => script("orch-quota", ["--file", file, "--calibrate", "--no-write"], fx.cwd, { ...fx.acc.env, MICROVERSE_EVENTS_FILE: eventsNow }).out;
  assert.match(text(events), /^5h: 2 points\/\$ \(\d+ intervals\), 4 at factor 1\r?$/m);
  assert.match(text(NONE), /^5h: 2 points\/\$ \(\d+ intervals\)\r?$/m);
});

test("T4 a missing ratio stays null during the event and the default cost is kept", () => {
  const events = loaded(entry(T, T + DAY));
  const copy = lib.calibrationInForce(stored({ eventsKey: lib.eventsKey(events), base5: null, base7: null }), events, T);
  assert.equal(copy.ratio5, null);
  assert.equal(copy.ratio7, null);
  assert.equal(reading(account({ cal: stored({ base5: null }), events: DURING }), DURING, ["--launch", "morty"]).agentCost.points, 15);
});

test("T4 the ratios in force are a copy, divided once", () => {
  const events = loaded(entry(T, T + DAY));
  const cal = stored({ eventsKey: lib.eventsKey(events) });
  const copy = lib.calibrationInForce(cal, events, T);
  assert.equal(copy.ratio5, 2);
  assert.equal(copy.ratio7, 0.25);
  assert.equal(cal.ratio5, 3);
  assert.equal(cal.base5, 4);
  assert.equal(lib.calibrationInForce(copy, events, T).ratio5, 2);
  assert.equal(lib.calibrationInForce(stored(), events, T).ratio5, 3);
});

test("T5 a calibration computed with other events is recomputed and compared with nothing", () => {
  const now = Date.now();
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3]), ["five-hour"]);
  const file = join(fx.acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: [...fx.observations, { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 2 * DAY, observedAt: now }] }));
  // Fresh, ten times the current ratio, with a plan change three days ago.
  const old = { at: now, ratio5: 30, n5: 8, ratio7: null, n7: 0, base5: 30, base7: null, since: now - 3 * DAY, change: null, roles: {} };
  const key = lib.eventsKey([]);
  assert.equal(lib.calibrationStale({ ...old, eventsKey: key }, now, []), false);
  assert.equal(lib.calibrationStale(old, now, []), true);
  assert.equal(lib.calibrationStale({ ...old, eventsKey: "other" }, now, []), true);
  assert.equal(lib.calibrationStale({ ...old, eventsKey: key, base5: undefined }, now, []), true);
  assert.equal(lib.calibrationStale({ ...old, eventsKey: key, base7: undefined }, now, []), true);
  mkdirSync(fx.acc.data, { recursive: true });
  writeFileSync(join(fx.acc.data, "calibration.json"), JSON.stringify({ ...old, eventsKey: "other" }));
  const r = script("orch-quota", ["--file", file], fx.cwd, fx.acc.env);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /Calibration changed/);
  const saved = JSON.parse(readFileSync(join(fx.acc.data, "calibration.json"), "utf8"));
  assert.equal(saved.eventsKey, key);
  assert.equal(saved.since, null);
  assert.ok(Math.abs(saved.ratio5 - 3) < 1e-9);
});

test("T5 the events fingerprint ignores order and follows every field", () => {
  const a = entry(T, T + DAY);
  const b = entry(T + 2 * DAY, T + 3 * DAY, { id: "next" });
  const key = (...entries) => lib.eventsKey(loaded(...entries));
  assert.equal(key(a, b), key(b, a));
  assert.equal(key(a), key({ ...a, counters: [...BOTH].reverse() }));
  for (const over of [{ id: "x" }, { start: iso(T + HOUR) }, { end: iso(T + 2 * DAY) }, { factor: 3 }, { counters: ["five-hour"] }]) {
    assert.notEqual(key({ ...a, ...over }), key(a), JSON.stringify(over));
  }
  assert.equal(lib.eventsKey([]), lib.eventsKey(lib.loadEvents(join(tmpdir(), "microverse-no-such-events.json"))));
  assert.notEqual(lib.eventsKey([]), key(a));
});

test("T5 the hook does not divide a calibration computed with other events", () => {
  // 10 points left, a morty at 16: halved to 8 it fits.
  const cal = stored({ ratio5: 4, roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } });
  assert.equal(guard(account({ five: 80, cal, events: DURING }), DURING), null);
  assert.equal(guard(account({ five: 80, cal, events: NONE }), DURING).permissionDecision, "ask");
});

// The event starts, and its entry only reaches the file two days later.
for (const factor of [2, 3]) {
  test(`T5 a calibration stored before the entry of a x${factor} event is never divided`, () => {
    const now = Date.now();
    const fx = series(intervalsAt(now - 40 * HOUR, [4, 4, 4, 4, 4, 4], factor), ["five-hour"]);
    for (let i = 0; i < 5; i++) fx.acc.agent("proj-b", `m${i}`, "microverse:morty", [{ ts: now - 3 * DAY, dollars: 5 }], HOUR);
    const project = fx.cwd;
    mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
    writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
    const file = join(fx.acc.home, "quota.json");
    const five = factor === 2 ? 83 : 85;
    writeFileSync(
      file,
      JSON.stringify({
        observations: [
          ...fx.observations,
          { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 2 * DAY, observedAt: now },
          { periodType: "five-hour", usedFraction: five / 100, resetAt: now + 2 * HOUR, observedAt: now },
        ],
      }),
    );
    const env = { ...fx.acc.env, CLAUDE_PLUGIN_DATA: "", APPDATA: fx.acc.home };
    const calFile = join(fx.acc.home, ".claude", "microverse", "calibration.json");
    const events = eventsFile([entry(now - 2 * DAY, now + DAY, { factor })]);
    const run = (eventsNow) => {
      const r = script("orch-quota", ["--file", file, "--json", "--launch", "morty"], project, { ...env, MICROVERSE_EVENTS_FILE: eventsNow });
      assert.equal(r.code, 0, r.out);
      return JSON.parse(r.out);
    };
    const cost = 20 / factor;
    assert.equal(run(NONE).agentCost.points, Math.round(cost));
    const between = readFileSync(calFile, "utf8");
    const reason = guard({ project, file, env }, events).permissionDecisionReason;
    assert.match(reason, new RegExp(`${90 - five} points left before the 5h limit, about ${Math.round(cost)}\\b`));
    assert.equal(readFileSync(calFile, "utf8"), between);
    const out = run(events);
    assert.equal(out.agentCost.points, Math.round(cost));
    const saved = JSON.parse(readFileSync(calFile, "utf8"));
    assert.equal(saved.eventsKey, keyOf(events));
    assert.equal(saved.change, null);
    assert.equal(saved.since, null);
    assert.ok(Math.abs(saved.base5 - 4) < 1e-9);
  });
}

test("T6 an event covering the whole window leaves the reserve and the periods alone", () => {
  const fx = account();
  const reset = Date.now() + 48 * HOUR;
  const covered = reading(fx, eventsFile([entry(reset - 8 * DAY, reset + DAY)]));
  const without = reading(fx, NONE);
  assert.equal(covered.limits.reserve, 30);
  assert.equal(covered.limits.reserve, without.limits.reserve);
  assert.equal(covered.periods.length, 2);
  assert.deepEqual(covered.periods, without.periods);
});

test("T7 orch-quota and the hook give the same level: the cost decides", () => {
  // 10 points of 5h left: a morty is 16 points, 8 during the event.
  const cal = stored({ roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } });
  const without = account({ five: 80, cal });
  assert.equal(reading(without, NONE, ["--launch", "morty"]).advice.level, "no-room");
  assert.match(guard(without, NONE).permissionDecisionReason, /10 points left before the 5h limit, about 16/);
  const during = account({ five: 80, cal, events: DURING });
  assert.equal(reading(during, DURING, ["--launch", "morty"]).advice.level, "launch");
  assert.equal(guard(during, DURING), null);
});

test("T7 orch-quota and the hook count a running morty at the cost in force", () => {
  // 18 points of 5h left: one running and one to launch take 16 during the
  // event, 24 if the running one were counted at factor 1.
  const fx = account({ five: 72, events: DURING, cal: stored({ ratio5: 4, roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } }) });
  fx.acc.agent("proj-a", "x", "microverse:morty", [{ ts: Date.now(), dollars: 1 }]);
  const out = reading(fx, DURING, ["--launch", "morty"]);
  assert.equal(out.running.points, 8);
  assert.equal(out.advice.level, "launch");
  assert.equal(guard(fx, DURING), null);
});

test("T7 orch-quota and the hook give the same level: the event leaves the reserve alone", () => {
  // Two days left at 80 %: on pace with the reserve (about 85 % expected),
  // ahead of a single line without it (70 %).
  const events = eventsFile([entry(Date.now() - 8 * DAY, Date.now() + 4 * DAY)]);
  for (const [fx, file] of [[account({ week: 80 }), NONE], [account({ week: 80, events }), events]]) {
    assert.equal(reading(fx, file, ["--launch", "morty"]).advice.level, "launch");
    assert.equal(guard(fx, file), null);
  }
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
  const read = (counter) => {
    const events = eventsFile([entry(reset - 8 * DAY, reset + DAY, { counters: [counter] })]);
    return reading(account({ events }), events, ["--launch", "morty"]);
  };
  const five = read("five-hour");
  assert.equal(five.agentCost.points, 10);
  assert.equal(five.periods.length, 2);
  const week = read("seven-day");
  assert.equal(week.agentCost.points, 20);
  assert.equal(week.periods.length, 2);
});

test("T10 only the counter of the event is brought to factor 1 and divided", () => {
  const now = Date.now();
  const events = loaded(entry(now - 3 * DAY, now + DAY, { counters: ["seven-day"] }));
  const fx = series(intervalsAt(now - 40 * HOUR, [3, 3, 3, 3, 3, 3]));
  const cal = lib.computeCalibration({ ...fx, now, events });
  assert.ok(Math.abs(cal.ratio5 - 3) < 1e-9);
  assert.ok(Math.abs(cal.ratio7 - 3) < 1e-9);
  assert.ok(Math.abs(cal.base5 - 3) < 1e-9);
  assert.ok(Math.abs(cal.base7 - 6) < 1e-9);
  const copy = lib.calibrationInForce(cal, events, now);
  assert.equal(copy.ratio5, cal.base5);
  assert.ok(Math.abs(copy.ratio7 - 3) < 1e-9);
});

// The user's declarations, beside the shipped list.
const declarations = (events, over = {}) => eventsFile({ v: 1, events, ends: {}, refused: [], ...over });
function withDeclarations(user, run) {
  const before = process.env.MICROVERSE_USER_EVENTS_FILE;
  process.env.MICROVERSE_USER_EVENTS_FILE = user;
  try {
    return run();
  } finally {
    process.env.MICROVERSE_USER_EVENTS_FILE = before;
  }
}
// The list in force with `shipped` and `user`.
function merged(shipped, user) {
  const before = process.env.MICROVERSE_EVENTS_FILE;
  process.env.MICROVERSE_EVENTS_FILE = shipped;
  try {
    return withDeclarations(user, () => lib.loadEvents());
  } finally {
    process.env.MICROVERSE_EVENTS_FILE = before;
  }
}

// 10 points of 5h left: a morty is 16 points at factor 1, 8 at factor 2.
const TIGHT = () => ({ five: 80, cal: stored({ roles: { rick: runs(9, 4), morty: runs(9, 4), council: runs(0, null) } }) });

// The hook divides only with a calibration computed with the very list it loads.
function assertDivided(fx, events) {
  writeFileSync(fx.calFile, JSON.stringify({ ...JSON.parse(readFileSync(fx.calFile, "utf8")), eventsKey: lib.eventsKey(events) }));
  const out = reading(fx, NONE, ["--launch", "morty"]);
  assert.equal(out.event.id, "mine");
  assert.equal(out.event.factor, 2);
  assert.equal(out.agentCost.points, 8);
  assert.equal(out.advice.level, "launch");
  assert.equal(guard(fx, NONE), null);
}

test("E49d3a T1 a declaration alone divides the costs in orch-quota and in the hook", () => {
  const mine = entry(now0 - HOUR, now0 + DAY, { id: "mine" });
  const fx = account(TIGHT());
  assert.equal(reading(fx, NONE, ["--launch", "morty"]).advice.level, "no-room");
  assert.match(guard(fx, NONE).permissionDecisionReason, /about 16/);
  fx.env.MICROVERSE_USER_EVENTS_FILE = declarations([mine]);
  assertDivided(fx, loaded(mine));
});

test("E49d3a T2 a shipped entry wins over a declaration of another name, until it is refused", () => {
  const ours = entry(T + HOUR, T + 10 * DAY + 2 * HOUR, { id: "mine", factor: 3 });
  const shipped = eventsFile([entry(T, T + 10 * DAY, { id: "shipped" })]);
  const events = merged(shipped, declarations([ours]));
  assert.deepEqual(events.map((e) => e.id), ["shipped"]);
  for (const t of [T + DAY, T + 10 * DAY + HOUR]) assert.equal(lib.eventFactor(events, "five-hour", t), t < T + 10 * DAY ? 2 : 1);
  assert.equal(lib.eventsKey(events), keyOf(shipped));
  const back = merged(shipped, declarations([ours], { refused: ["shipped"] }));
  assert.deepEqual(back.map((e) => e.id), ["mine"]);
  assert.equal(lib.eventFactor(back, "five-hour", T + DAY), 3);
});

test("E49d3a T2 the corrected end of the shipped entry decides what it hides", () => {
  const shipped = eventsFile([entry(T, T + 10 * DAY, { id: "shipped" })]);
  const later = entry(T + 5 * DAY, T + 8 * DAY, { id: "mine" });
  assert.deepEqual(merged(shipped, declarations([later])).map((e) => e.id), ["shipped"]);
  const events = merged(shipped, declarations([later], { ends: { shipped: iso(T + 5 * DAY) } }));
  assert.deepEqual(events.map((e) => [e.id, e.end]), [["shipped", T + 5 * DAY], ["mine", T + 8 * DAY]]);
  // Ended before it started: it holds at no time and hides nothing.
  const never = merged(shipped, declarations([later], { ends: { shipped: iso(T - HOUR) } }));
  assert.deepEqual(never.map((e) => e.id), ["mine"]);
});

test("E49d3a T3 overlapping in time on other counters, both hold", () => {
  const shipped = eventsFile([entry(T, T + 10 * DAY, { id: "shipped", counters: ["seven-day"] })]);
  const events = merged(shipped, declarations([entry(T, T + 10 * DAY, { id: "mine", counters: ["five-hour"], factor: 3 })]));
  assert.equal(events.length, 2);
  assert.equal(lib.eventFactor(events, "five-hour", T + DAY), 3);
  assert.equal(lib.eventFactor(events, "seven-day", T + DAY), 2);
  // One shared counter is enough to hide the declaration.
  assert.equal(merged(shipped, declarations([entry(T, T + DAY, { id: "mine" })])).length, 1);
});

test("E49d3a T8 an unreadable declarations file leaves the shipped list", () => {
  const shipped = eventsFile([entry(T, T + DAY, { id: "shipped" })]);
  for (const content of ["{broken", "7", JSON.stringify({ events: [] })])
    assert.deepEqual(merged(shipped, eventsFile(content)).map((e) => e.id), ["shipped"], content);
  assert.deepEqual(merged(shipped, join(tmpdir(), "microverse-no-such-declarations.json")).map((e) => e.id), ["shipped"]);
  // With a file named, that list alone.
  assert.deepEqual(withDeclarations(declarations([entry(T, T + DAY, { id: "mine" })]), () => lib.loadEvents(shipped)).map((e) => e.id), ["shipped"]);
});

test("E49d3a T10 with the variable empty, the declaration goes to the home folder and both readers see it", () => {
  const fx = account(TIGHT());
  fx.env.MICROVERSE_USER_EVENTS_FILE = "";
  // The hook drops CLAUDE_PLUGIN_DATA and the Bash tool never gets it: a path
  // built on it would split the readers.
  fx.env.CLAUDE_PLUGIN_DATA = mkdtempSync(join(tmpdir(), "microverse-plugin-data-"));
  const r = script("orch-event", ["add", "--start", "now", "--end", iso(Date.now() + DAY), "--id", "mine"], fx.project, { ...fx.env, MICROVERSE_EVENTS_FILE: NONE });
  assert.equal(r.code, 0, r.out);
  const written = JSON.parse(readFileSync(join(fx.acc.home, ".claude", "microverse", "quota-events.json"), "utf8"));
  const list = lib.loadEvents(eventsFile(written.events));
  // orch-quota looks for its calibration there, the hook in the home folder.
  writeFileSync(join(fx.env.CLAUDE_PLUGIN_DATA, "calibration.json"), JSON.stringify({ ...JSON.parse(readFileSync(fx.calFile, "utf8")), eventsKey: lib.eventsKey(list) }));
  assertDivided(fx, list);
});

test("E49d3b T5 the next promotion is the soonest to begin; at its start it is in force instead", () => {
  const events = loaded(entry(T + 5 * DAY, T + 6 * DAY, { id: "later", factor: 3 }), entry(T, T + DAY, { id: "soon" }));
  assert.equal(lib.nextEvent(events, T - 1).id, "soon");
  assert.equal(lib.currentEvent(events, T - 1), null);
  assert.equal(lib.currentEvent(events, T).id, "soon");
  assert.equal(lib.nextEvent(events, T).id, "later");
  assert.equal(lib.nextEvent(events, T + 5 * DAY), null);
});

test("E49d3b the reading names the next promotion, never one refused or covered", () => {
  const now = Date.now();
  const shipped = eventsFile([entry(now + 5 * DAY, now + 6 * DAY, { id: "shipped" })]);
  const user = declarations([entry(now + DAY, now + 2 * DAY, { id: "refused" }), entry(now + 4 * DAY, now + 6 * DAY, { id: "covered" })], { refused: ["refused"] });
  const fx = account();
  fx.env.MICROVERSE_USER_EVENTS_FILE = user;
  const out = reading(fx, shipped);
  assert.equal(out.event, null);
  assert.deepEqual(out.nextEvent, { id: "shipped", factor: 2, start: now + 5 * DAY, end: now + 6 * DAY, counters: BOTH, source: "https://example.com/promo" });
});

const DUE = /^Promotion check due: follow "Watch for promotions" in budget\.md$/m;

// An account whose watch switch and last check are the given ones.
function watched({ watch, at, raw } = {}) {
  const fx = account();
  const user = declarations([], watch === undefined ? {} : { watch });
  fx.env.MICROVERSE_USER_EVENTS_FILE = user;
  const content = raw ?? (at === undefined ? undefined : JSON.stringify({ v: 1, at: iso(at) }));
  if (content !== undefined) writeFileSync(join(user, "..", "quota-events-checked.json"), content);
  return fx;
}

test("E49d3b T1 with the watch off or absent, or quota off, orch-quota never reminds", () => {
  for (const watch of [undefined, false, "true"]) assert.doesNotMatch(quota(watched({ watch }), NONE).out, DUE, String(watch));
  const off = quota(watched({ watch: true }), NONE, ["--mode", "off"]);
  assert.match(off.out, /^Quota: off/m);
  assert.doesNotMatch(off.out, DUE);
  const option = watched({ watch: true });
  option.env.CLAUDE_PLUGIN_OPTION_QUOTA_MODE = "off";
  assert.doesNotMatch(quota(option, NONE).out, DUE);
});

test("E49d3b T2 with the watch on, a check older than 2 days, or none, is reminded in the text only", () => {
  const now = Date.now();
  const due = (over) => DUE.test(quota(watched({ watch: true, ...over }), NONE).out);
  assert.equal(due({}), true, "never checked");
  assert.equal(due({ at: now - 2 * DAY - 60e3 }), true);
  assert.equal(due({ at: now - DAY }), false);
  assert.equal(due({ at: now + DAY }), true, "a date in the future is no check");
  for (const raw of ["{broken", "7", "null", JSON.stringify({ v: 1, at: "yesterday" })]) assert.equal(due({ raw }), true, raw);
  const fx = watched({ watch: true });
  assert.doesNotMatch(JSON.stringify(reading(fx, NONE)), /Promotion check/);
  script("orch-event", ["checked"], fx.project, fx.env);
  assert.doesNotMatch(quota(fx, NONE).out, DUE);
  const blind = watched({ watch: true });
  writeFileSync(blind.file, "{}");
  const none = quota(blind, NONE);
  assert.match(none.out, /Counters not found/);
  assert.doesNotMatch(none.out, DUE, "no counters, nothing to check for");
});
