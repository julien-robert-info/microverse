"use strict";

// microverse writes, prunes and replaces in ~/.claude/microverse alone, and also
// reads the readings, history and mode marker of ~/.claude/quoca.

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");
const { ROOT, bin, sh, script, makeAccount } = require("./helpers.js");
const statusline = require("../scripts/statusline.js");
const lib = require("../scripts/orch-lib.js");

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const STATUSLINE = join(ROOT, "scripts", "statusline.js");

// No option of whoever runs the tests.
const NO_OPTIONS = Object.fromEntries(Object.keys(process.env).filter((k) => k.startsWith("CLAUDE_PLUGIN_OPTION_")).map((k) => [k, undefined]));

function account() {
  const acc = makeAccount();
  acc.microverse = join(acc.home, ".claude", "microverse");
  acc.quoca = join(acc.home, ".claude", "quoca");
  acc.env = { ...acc.env, ...NO_OPTIONS };
  return acc;
}

// Runs `fn` with the home of this process moved to the account's.
function inHome(acc, fn) {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  Object.assign(process.env, { HOME: acc.home, USERPROFILE: acc.home });
  try {
    return fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const put = (file, content) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
};
const dayOf = (at) => new Date(at).toISOString().slice(0, 10);
function putHistory(folder, lines) {
  const days = new Map();
  for (const l of lines) days.set(dayOf(l.at), [...(days.get(dayOf(l.at)) ?? []), l]);
  for (const [day, list] of days) put(join(folder, "statusline-history", `${day}.jsonl`), list.map((l) => JSON.stringify(l) + "\n").join(""));
}
const historyOf = (folder) => {
  const dir = join(folder, "statusline-history");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => readFileSync(join(dir, n), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
};

// Every file and folder under `dir`, by path, with its content and modification time.
function snapshot(dir) {
  const out = {};
  const walk = (d, rel) => {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = join(d, e.name);
      const name = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        out[name] = "folder";
        walk(path, name);
      } else out[name] = `${statSync(path).mtimeMs} ${readFileSync(path, "utf8")}`;
    }
  };
  walk(dir, "");
  return out;
}

const run = (acc, name, args) => {
  const r = script(name, args, acc.project("proj-a"), acc.env);
  assert.equal(r.code, 0, r.out);
  return r.out;
};
const report = (acc) => JSON.parse(run(acc, "orch-quota", ["--json", "--no-write", "--running", "0", "--agent-cost", "15"]).trim());

// A past week, then a running one whose counters are reset in its middle.
function sampleHistory(now) {
  const weekReset = now + 2 * DAY;
  const fiveReset = now + 2 * HOUR;
  const week = (ago, used, extra = {}) => ({ v: 1, at: now - ago, type: "seven-day", used, resetsAt: weekReset, ...extra });
  const five = (ago, used, resetsAt = fiveReset) => ({ v: 1, at: now - ago, type: "five-hour", used, resetsAt });
  return [
    five(8 * DAY, 92, now - 8 * DAY + HOUR),
    { v: 1, at: now - 8 * DAY, type: "seven-day", used: 71, resetsAt: weekReset - 7 * DAY },
    week(4 * DAY, 12),
    week(3 * DAY, 33),
    week(2 * DAY, 4, { reset: true }),
    week(DAY, 19),
    five(2 * HOUR, 38),
    week(HOUR, 27),
    five(HOUR / 2, 57),
  ];
}

test("T1 a history split between the two folders, with overlap and lines 40 ms apart, counts as in a single one", () => {
  const lines = sampleHistory(Date.now());
  const counted = (acc) => {
    const { counters, periods, history } = report(acc);
    // Every window of the history, the past week included.
    const all = inHome(acc, () => lib.risingOnly(statusline.readHistory({ days: Infinity })));
    return { counters, periods, history, all };
  };
  const single = account();
  putHistory(single.microverse, lines);
  const split = account();
  // Both folders hold the lines around the reset, some exactly, some 40 ms
  // later than in the other.
  const shifted = (i) => ({ ...lines[i], at: lines[i].at + 40 });
  putHistory(split.quoca, [lines[0], lines[1], lines[2], lines[3], lines[4], shifted(5), shifted(6)]);
  putHistory(split.microverse, [shifted(3), lines[4], lines[5], lines[6], lines[7], lines[8]]);
  const expected = counted(single);
  assert.equal(expected.counters.week.used, 27);
  assert.equal(expected.counters.five.used, 57);
  assert.deepEqual(expected.history.filter((p) => p.reset).map((p) => p.used), [4]);
  assert.ok(expected.all.some((o) => Math.round(o.usedFraction * 100) === 71));
  assert.deepEqual(counted(split), expected);

  // The reset line recorded by both, 40 ms apart, stays one reset.
  const twice = account();
  putHistory(twice.quoca, lines);
  putHistory(twice.microverse, [shifted(4)]);
  const got = counted(twice);
  assert.deepEqual(got.history.filter((p) => p.reset).map((p) => p.used), [4]);
  assert.deepEqual([got.counters.week.used, got.history.length], [27, expected.history.length]);
});

const reading = (now, used) => ({ v: 1, at: now - 60e3, five: { used: used / 2, resetsAt: now + 2 * HOUR }, week: { used, resetsAt: now + 2 * DAY } });

test("T2 readings and history of the quoca folder only, of the own one only, or of none", () => {
  const now = Date.now();
  for (const [folder, used] of [["quoca", 42], ["microverse", 24]]) {
    const acc = account();
    put(join(acc[folder], "statusline", "s1.json"), reading(now, used));
    const { counters } = report(acc);
    assert.deepEqual([counters.week.used, counters.five.used], [used, used / 2], folder);

    const past = account();
    putHistory(past[folder], [{ v: 1, at: now - HOUR, type: "seven-day", used: used + 1, resetsAt: now + 2 * DAY }]);
    assert.equal(report(past).counters.week.used, used + 1, `${folder} history`);
  }

  // A reading in one folder and the history in the other, neither holding the
  // other's subfolder.
  const mixed = account();
  put(join(mixed.microverse, "statusline", "s1.json"), reading(now, 31));
  putHistory(mixed.quoca, [{ v: 1, at: now - HOUR, type: "seven-day", used: 64, resetsAt: now + 2 * DAY }]);
  assert.equal(report(mixed).counters.week.used, 64);

  const none = account();
  assert.equal(report(none).mode, "off");
  assert.equal(existsSync(none.quoca), false);
});

// A stale reading, a torn temp file and a history day past every retention.
function putStale(folder, now) {
  put(join(folder, "statusline", "old.json"), { v: 1, at: now - 9 * DAY, five: { used: 7, resetsAt: now - 8 * DAY } });
  const tmp = put(join(folder, "statusline", "torn.json.1.tmp"), "{");
  utimesSync(tmp, new Date(now - 9 * DAY), new Date(now - 9 * DAY));
  putHistory(folder, [{ v: 1, at: now - 400 * DAY, type: "seven-day", used: 7, resetsAt: now - 395 * DAY }]);
}

test("T3 pruning leaves the old reading, temp file and history day of the quoca folder", () => {
  const now = Date.now();
  const acc = account();
  putStale(acc.microverse, now);
  putStale(acc.quoca, now);
  put(join(acc.microverse, "statusline", "live.json"), reading(now, 30));
  const before = snapshot(acc.quoca);
  run(acc, "orch-quota", ["--running", "0", "--agent-cost", "15"]);
  // The same files are due in the own folder.
  assert.deepEqual(readdirSync(join(acc.microverse, "statusline")), ["live.json"]);
  assert.equal(existsSync(join(acc.microverse, "statusline-history", `${dayOf(now - 400 * DAY)}.jsonl`)), false);
  assert.deepEqual(snapshot(acc.quoca), before);
});

const epoch = (ms) => Math.round((Date.now() + ms) / 1000);

// One answer of a terminal session, as the status line receives it.
function render(acc, session, used, resets) {
  const { spawnSync } = require("node:child_process");
  const input = { session_id: session, rate_limits: { seven_day: { used_percentage: used, resets_at: resets } } };
  const r = spawnSync(process.execPath, [STATUSLINE], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...acc.env } });
  assert.equal(r.status, 0, r.stderr);
}

const record = (acc, used, resets) => run(acc, "orch-reading", ["--week", String(used), "--week-resets", new Date(resets * 1000).toISOString()]);

function everyWriter(acc) {
  const cwd = acc.project("proj-a");
  render(acc, "desktop-2", 22, epoch(DAY));
  assert.equal(sh(process.execPath, [STATUSLINE, "--install"], cwd, acc.env).code, 0);
  run(acc, "orch-reading", ["--none"]);
  record(acc, 24, epoch(DAY));
  run(acc, "orch-quota", ["--running", "0", "--agent-cost", "15"]);
  run(acc, "orch-quota", ["--calibrate", "--running", "0"]);
}

test("T4 orch-quota, orch-reading, the status line and --install leave the quoca folder as found", () => {
  const now = Date.now();
  const acc = account();
  putStale(acc.quoca, now);
  for (const session of ["desktop", "desktop-2"]) put(join(acc.quoca, "statusline", `${session}.json`), reading(now, 55));
  putHistory(acc.quoca, [{ v: 1, at: now - HOUR, type: "seven-day", used: 55, resetsAt: now + 2 * DAY }]);
  put(join(acc.quoca, "statusline.js"), "// an older copy\n");
  put(join(acc.quoca, "quota-mode.json"), { v: 1, mode: "off", at: now - DAY, source: "user" });
  const before = snapshot(acc.quoca);
  everyWriter(acc);
  assert.deepEqual(snapshot(acc.quoca), before);
  for (const name of ["statusline.js", "quota-mode.json", "statusline/desktop.json", "statusline/desktop-2.json"]) assert.ok(existsSync(join(acc.microverse, name)), name);

  const fresh = account();
  everyWriter(fresh);
  assert.equal(existsSync(fresh.quoca), false);
});

const COPY_VERSION = Number(/^const COPY_VERSION = (\d+);$/m.exec(readFileSync(STATUSLINE, "utf8"))[1]);

test("an older copy of the status line is replaced, the quoca plugin's is not", () => {
  assert.equal(COPY_VERSION, 3);
  const acc = account();
  const older = "const COPY_VERSION = 2;\n// a copy\n";
  const mine = put(join(acc.microverse, "statusline.js"), older);
  const theirs = put(join(acc.quoca, "statusline.js"), older);
  assert.equal(inHome(acc, () => statusline.refreshInstalled()), true);
  assert.equal(readFileSync(mine, "utf8"), readFileSync(STATUSLINE, "utf8"));
  assert.equal(readFileSync(theirs, "utf8"), older);
});

// The whole report on one synthetic account, at a fixed time, as printed before
// the quoca folder was read.
const NOW = Date.UTC(2030, 0, 9, 12);
const FROZEN = `const Real = Date;
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length) super(...args); else super(${NOW}); }
  static now() { return ${NOW}; }
};
`;
const EXPECTED = {
  v: 1,
  mode: "metered",
  project: "proj-a",
  counters: {
    five: { used: 57, resetsAt: 1894197600000, observedAt: 1894190340000, source: "statusline" },
    week: { used: 27, resetsAt: 1894363200000, observedAt: 1894190340000, source: "statusline" },
  },
  event: null,
  nextEvent: null,
  limits: { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 },
  period: { name: "last days", start: 1893974400000, end: 1894363200000, target: 98 },
  periods: [
    { name: "first days", start: 1893758400000, end: 1893974400000, target: 68 },
    { name: "last days", start: 1893974400000, end: 1894363200000, target: 98 },
  ],
  pace: { expected: 51, actual: 27, delta: -24, left: 71 },
  running: { total: 0, others: null, conversations: null, points: null },
  agentCost: { points: 15, runs: null, cell: null, source: "given" },
  priority: null,
  maxAgents: 2,
  optionSources: {
    week_target: "default",
    end_reserve: "default",
    end_reserve_days: "default",
    five_hour_limit: "default",
    quota_file: "default",
    max_agents: "default",
    quota_mode: "default",
  },
  advice: { level: "launch", more: 2, text: "speed up: up to 2 agents at once (morty on distinct zones, one per shared resource)" },
  warnings: [],
  history: [
    { at: 1893844800000, used: 12 },
    { at: 1893931200000, used: 33 },
    { at: 1894017600000, used: 4, reset: true },
    { at: 1894104000000, used: 19 },
    { at: 1894186800000, used: 27 },
  ],
};

function frozenReport(acc) {
  const freeze = put(join(acc.home, "freeze.js"), FROZEN);
  const cwd = acc.project("proj-a");
  const r = sh(process.execPath, ["--require", freeze, bin("orch-quota"), "--json", "--no-write", "--running", "0", "--agent-cost", "15"], cwd, { ...acc.env, TZ: "UTC" });
  assert.equal(r.code, 0, r.out);
  const out = JSON.parse(r.out);
  // The one value that names the throwaway folder.
  assert.ok(out.project.endsWith("proj-a"), out.project);
  return { ...out, project: "proj-a" };
}

test("T5 without a quoca folder, orch-quota --json prints what it printed before", () => {
  const acc = account();
  putHistory(acc.microverse, sampleHistory(NOW));
  put(join(acc.microverse, "statusline", "s1.json"), reading(NOW, 27));
  assert.deepEqual(frozenReport(acc), EXPECTED);
  assert.equal(existsSync(acc.quoca), false);
});

const markerOf = (folder) => join(folder, "quota-mode.json");

test("T6 orch-reading --none and a reading of quoca, in both orders", () => {
  const off = account();
  put(join(off.quoca, "statusline", "s1.json"), reading(Date.now(), 42));
  putHistory(off.quoca, [{ v: 1, at: Date.now() - HOUR, type: "seven-day", used: 41, resetsAt: Date.now() + 2 * DAY }]);
  run(off, "orch-reading", ["--none"]);
  assert.deepEqual([report(off).mode, report(off).reason], ["off", "no quota windows, from get_usage"]);

  const back = account();
  run(back, "orch-reading", ["--none"]);
  const { at } = JSON.parse(readFileSync(markerOf(back.microverse), "utf8"));
  put(join(back.quoca, "statusline", "s1.json"), { ...reading(at, 42), at: at + 1 });
  assert.deepEqual([report(back).mode, report(back).counters.week.used], ["metered", 42]);
});

test("the newer mode marker wins, the own one on a tie, a future quoca one is ignored", () => {
  const now = Date.now();
  const marker = (at, source) => ({ v: 1, mode: "off", at, source });
  const read = (own, other) => {
    const acc = account();
    if (own) put(markerOf(acc.microverse), own);
    if (other) put(markerOf(acc.quoca), other);
    return inHome(acc, () => lib.readQuotaMarker(now));
  };
  const got = (at, source) => ({ at, source });
  assert.deepEqual(read(marker(now - 2, "user"), marker(now - 1, "get_usage")), got(now - 1, "get_usage"));
  assert.deepEqual(read(marker(now - 1, "user"), marker(now - 2, "get_usage")), got(now - 1, "user"));
  assert.deepEqual(read(marker(now - 1, "user"), marker(now - 1, "get_usage")), got(now - 1, "user"));
  assert.deepEqual(read(null, marker(now, "user")), got(now, "user"));
  assert.deepEqual(read("{", marker(now - 1, "user")), got(now - 1, "user"));
  assert.equal(read(null, marker(now + 1, "user")), null);
  assert.deepEqual(read(marker(now - DAY, "get_usage"), marker(now + HOUR, "user")), got(now - DAY, "get_usage"));
  // The own marker is read as it was, whatever its date.
  assert.deepEqual(read(marker(now + HOUR, "user"), marker(now - 1, "get_usage")), got(now + HOUR, "user"));

  // Seen by the report, which names the source of the marker it used.
  const acc = account();
  put(markerOf(acc.quoca), marker(now - 1, "user"));
  assert.equal(report(acc).reason, "no quota windows, said by the user");
});

const weekResets = () => epoch(25 * HOUR);
const weekReading = (used, resets, ago = 2 * HOUR) => ({ v: 1, at: Date.now() - ago, week: { used, resetsAt: resets * 1000 } });
const ownLines = (acc) => historyOf(acc.microverse).map((l) => [l.used, l.reset]);

test("T7 the first reading of a session known to quoca alone is judged against quoca's", () => {
  const resets = weekResets();
  const line = (ago, used, extra) => ({ v: 1, at: Date.now() - ago, type: "seven-day", used, resetsAt: resets * 1000, ...extra });
  const known = (session, used) => {
    const acc = account();
    put(join(acc.quoca, "statusline", `${session}.json`), weekReading(used, resets));
    return acc;
  };
  for (const [session, say] of [["s1", (acc, used) => render(acc, "s1", used, resets)], ["desktop", (acc, used) => record(acc, used, resets)]]) {
    const same = known(session, 46);
    say(same, 46);
    assert.deepEqual(ownLines(same), [], `${session}: already said`);

    const reset = known(session, 93);
    putHistory(reset.quoca, [line(3 * HOUR, 60), line(2 * HOUR, 93)]);
    say(reset, 4);
    assert.deepEqual(ownLines(reset), [[4, true]], `${session}: reset`);
  }

  // An idle session redrawn after a reset adds nothing of its old value.
  const idle = known("idle", 93);
  putHistory(idle.quoca, [line(4 * HOUR, 60), line(3 * HOUR, 93), line(2 * HOUR, 4, { reset: true }), line(HOUR, 12)]);
  render(idle, "idle", 93, resets);
  assert.deepEqual(ownLines(idle), []);
});

test("T8 the own reading of a session is its previous one, even unreadable", () => {
  const resets = weekResets();
  for (const [session, say] of [["s1", (acc, used) => render(acc, "s1", used, resets)], ["desktop", (acc, used) => record(acc, used, resets)]]) {
    const both = (own) => {
      const acc = account();
      put(join(acc.microverse, "statusline", `${session}.json`), own);
      put(join(acc.quoca, "statusline", `${session}.json`), weekReading(48, resets));
      return acc;
    };
    const higher = both(weekReading(46, resets));
    say(higher, 47);
    assert.deepEqual(ownLines(higher), [[47, undefined]], session);
    // No fallback: the value quoca already holds is written.
    const torn = both("{");
    say(torn, 48);
    assert.deepEqual(ownLines(torn), [[48, undefined]], `${session}: torn own file`);
  }
});

// A history of one window and the reading files of one session, per folder.
const weekLine = (resets, ago, used, extra) => ({ v: 1, at: Date.now() - ago, type: "seven-day", used, resetsAt: resets * 1000, ...extra });
const sessionFile = (folder, session) => join(folder, "statusline", `${session}.json`);

test("a reset only quoca has recorded since is seen by an idle microverse session", () => {
  const resets = weekResets();
  const acc = account();
  put(sessionFile(acc.microverse, "s1"), weekReading(50, resets, 20 * HOUR));
  putHistory(acc.microverse, [weekLine(resets, 20 * HOUR, 50)]);
  put(sessionFile(acc.quoca, "s1"), weekReading(93, resets, 5 * HOUR));
  putHistory(acc.quoca, [weekLine(resets, 5 * HOUR, 93)]);
  render(acc, "s1", 45, resets);
  assert.deepEqual(ownLines(acc), [[50, undefined], [45, true]]);
  assert.equal(report(acc).counters.week.used, 45);
});

test("a reset quoca already saw is not written again over a fresher value", () => {
  const resets = weekResets();
  const acc = account();
  put(sessionFile(acc.microverse, "s1"), weekReading(93, resets, 30 * HOUR));
  putHistory(acc.microverse, [weekLine(resets, 30 * HOUR, 93)]);
  put(sessionFile(acc.quoca, "s1"), weekReading(45, resets, 8 * HOUR));
  putHistory(acc.quoca, [weekLine(resets, 8 * HOUR, 45, { reset: true })]);
  put(sessionFile(acc.quoca, "s2"), weekReading(60, resets));
  putHistory(acc.quoca, [weekLine(resets, 8 * HOUR, 45, { reset: true }), weekLine(resets, 2 * HOUR, 60)]);
  render(acc, "s1", 45, resets);
  assert.deepEqual(ownLines(acc), [[93, undefined]]);
  assert.equal(report(acc).counters.week.used, 60);
});

test("orch-reading judges a reset against the newer reading too", () => {
  const resets = weekResets();
  const acc = account();
  put(sessionFile(acc.microverse, "desktop"), weekReading(93, resets, 30 * HOUR));
  put(sessionFile(acc.quoca, "desktop"), weekReading(45, resets, 8 * HOUR));
  putHistory(acc.quoca, [weekLine(resets, 30 * HOUR, 93), weekLine(resets, 8 * HOUR, 45, { reset: true })]);
  record(acc, 47, resets);
  assert.deepEqual(ownLines(acc), [[47, undefined]]);
});

test("a reading that is older, tied, future-dated or unreadable does not judge a reset", () => {
  const resets = weekResets();
  const at = Date.now() - 2 * HOUR;
  const said = (used, when) => ({ v: 1, at: when, week: { used, resetsAt: resets * 1000 } });
  const after = (own, other) => {
    const acc = account();
    put(sessionFile(acc.microverse, "s1"), own);
    put(sessionFile(acc.quoca, "s1"), other);
    render(acc, "s1", 45, resets);
    return ownLines(acc);
  };
  assert.deepEqual(after(said(50, at), said(93, at - HOUR)), [], "older");
  assert.deepEqual(after(said(50, at), said(93, at)), [], "tie");
  assert.deepEqual(after(said(50, at), said(93, Date.now() + HOUR)), [], "future");
  assert.deepEqual(after(said(50, at), "{"), [], "other unreadable");
  assert.deepEqual(after("{", said(93, at)), [[45, true]], "own unreadable");
  assert.deepEqual(after(said(93, Date.now() + HOUR), said(50, at)), [], "own future");
});

test("the status line names the two folders, the marker is written in the own one", () => {
  assert.equal(statusline.dataDir(), join(homedir(), ".claude", "microverse"));
  assert.equal(statusline.otherDir(), join(homedir(), ".claude", "quoca"));
  assert.equal(lib.quotaModeFile(), join(statusline.dataDir(), "quota-mode.json"));
});
