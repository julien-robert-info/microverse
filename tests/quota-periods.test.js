"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const lib = require("../scripts/orch-lib.js");

const LIB = join(__dirname, "..", "scripts", "orch-lib.js");
const HOUR = 3600e3;
const DAY = 24 * HOUR;

// quotaPeriods and quotaState run in a child with TZ set before any Date is
// built (a shell would not pass TZ to Node on Windows). The child reports the
// zone it really used; the test asserts it.
function inZone(tz, expr) {
  const code = `const lib = require(${JSON.stringify(LIB)}); const zone = Intl.DateTimeFormat().resolvedOptions().timeZone; process.stdout.write(JSON.stringify({ zone, value: ${expr} }));`;
  const r = spawnSync(process.execPath, ["-e", code], { env: { ...process.env, TZ: tz }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.zone, tz);
  return out.value;
}

const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
const at = (s) => Date.parse(s);
const PARIS = "Europe/Paris";
const DEFAULT = "target: 98, reserve: 30, days: 5";
const periods = (tz, reset, extra = DEFAULT) => inZone(tz, `lib.quotaPeriods({ resetAt: ${at(reset)}, ${extra} })`);
const reserveStart = (tz, reset, extra) => {
  const p = periods(tz, reset, extra);
  assert.equal(p.length, 2, JSON.stringify(p));
  return iso(p[1].start);
};

test("T1 a Friday evening reset keeps the old split: Monday 00:00 to the reset", () => {
  const p = periods(PARIS, "2026-01-09T16:00:00Z");
  assert.deepEqual(
    p.map((x) => [x.name, iso(x.start), iso(x.end), x.target]),
    [
      ["first days", "2026-01-02T16:00:00Z", "2026-01-04T23:00:00Z", 68],
      ["last days", "2026-01-04T23:00:00Z", "2026-01-09T16:00:00Z", 98],
    ],
  );
  assert.equal((p[0].end - p[0].start) / HOUR, 55);
  assert.equal((p[1].end - p[1].start) / HOUR, 113);
});

test("T2 other reset days get the same shape, shifted", () => {
  assert.equal(reserveStart(PARIS, "2026-01-14T16:00:00Z"), "2026-01-09T23:00:00Z");
  assert.equal(reserveStart(PARIS, "2026-01-12T09:00:00Z"), "2026-01-07T23:00:00Z");
});

test("T3 a reset at midnight sharp belongs to the previous day", () => {
  assert.equal(reserveStart(PARIS, "2026-01-09T23:00:00Z"), "2026-01-04T23:00:00Z");
  assert.equal(reserveStart(PARIS, "2026-01-08T23:00:00Z"), "2026-01-03T23:00:00Z");
});

test("T4 clock changes keep the 00:00 local boundary", () => {
  const cases = [
    [PARIS, "2026-04-03T16:00:00Z", "2026-03-29T22:00:00Z"],
    [PARIS, "2026-10-30T16:00:00Z", "2026-10-25T23:00:00Z"],
    [PARIS, "2026-10-29T22:30:00Z", "2026-10-24T22:00:00Z"],
    ["America/New_York", "2026-03-13T21:00:00Z", "2026-03-09T04:00:00Z"],
    ["America/New_York", "2026-11-06T21:00:00Z", "2026-11-02T05:00:00Z"],
    ["Pacific/Auckland", "2026-04-10T05:00:00Z", "2026-04-05T12:00:00Z"],
    ["UTC", "2026-01-09T17:00:00Z", "2026-01-05T00:00:00Z"],
    ["America/Santiago", "2026-09-06T20:00:00Z", "2026-09-02T04:00:00Z"],
  ];
  for (const [tz, reset, start] of cases) assert.equal(reserveStart(tz, reset), start, `${tz} ${reset}`);
  const spring = periods(PARIS, "2026-04-03T16:00:00Z");
  assert.equal((spring[0].end - spring[0].start) / HOUR, 54);
});

test("T5 limits of the number of days and of the reserve", () => {
  const whole = (extra, reset = "2026-01-09T16:00:00Z") => {
    const p = periods(PARIS, reset, extra);
    assert.equal(p.length, 1, extra);
    assert.equal(p[0].name, "whole window");
    assert.equal(p[0].target, 98);
    assert.equal(p[0].end - p[0].start, 7 * DAY);
  };
  whole("target: 98, reserve: 30, days: 0");
  whole("target: 98, reserve: 0, days: 5");
  whole("target: 98, reserve: -5, days: 5");
  whole("target: 98, reserve: 30, days: -2");
  const mid = "2026-01-08T23:00:00Z";
  const d = (n) => `target: 98, reserve: 30, days: ${n}`;
  assert.equal(reserveStart(PARIS, mid, d(6)), "2026-01-02T23:00:00Z");
  assert.equal(reserveStart(PARIS, mid, d(9)), "2026-01-02T23:00:00Z");
  assert.equal(reserveStart(PARIS, mid, d("4.7")), reserveStart(PARIS, mid, d(4)));
  assert.equal(reserveStart(PARIS, "2026-01-09T16:00:00Z", d(1)), "2026-01-08T23:00:00Z");
  assert.equal(reserveStart(PARIS, mid, d(1)), "2026-01-07T23:00:00Z");
  assert.equal(periods(PARIS, mid, d(6))[0].end - periods(PARIS, mid, d(6))[0].start, 24 * HOUR);
  assert.equal(periods(PARIS, mid, "target: 98, reserve: 120, days: 5")[0].target, 0);
  assert.equal(reserveStart(PARIS, "2026-01-09T16:00:00Z", "target: 98, reserve: 30, days: NaN"), "2026-01-04T23:00:00Z");
  assert.equal(reserveStart(PARIS, "2026-01-09T16:00:00Z", "target: 98, reserve: 30"), "2026-01-04T23:00:00Z");
});

test("T6 quotaState paces linearly inside the period that holds now", () => {
  const resetAt = at("2026-01-09T20:00:00Z");
  const rd = (s, pct) => ({ periodType: "seven-day", usedFraction: pct / 100, resetAt, observedAt: at(s) });
  const week = [rd("2026-01-02T21:00:00Z", 5), rd("2026-01-03T09:00:00Z", 17), rd("2026-01-04T22:00:00Z", 40), rd("2026-01-06T11:00:00Z", 55)];
  const run = (now) =>
    inZone(
      PARIS,
      `(() => { const week = ${JSON.stringify(week)}; const s = lib.quotaState({ week, f: null, w: week.at(-1), now: ${at(now)}, target: 98, reserve: 30, reserveDays: 5 }); return { name: s.period.name, expected: s.expected, n: s.periods.length }; })()`,
    );
  const early = run("2026-01-03T11:00:00Z");
  assert.equal(early.name, "first days");
  assert.ok(Math.abs(early.expected - (68 * 15) / 51) < 1e-9, early.expected);
  assert.equal(early.n, 2);
  const late = run("2026-01-07T11:00:00Z");
  assert.equal(late.name, "last days");
  assert.ok(Math.abs(late.expected - (40 + (58 * 60) / 117)) < 1e-9, late.expected);
  // The end of a period is excluded: at the exact reserve start it is `last days`.
  const edge = run("2026-01-04T23:00:00Z");
  assert.equal(edge.name, "last days");
  assert.equal(edge.expected, 40);
});

test("T7 quotaLimits reads raw option values", () => {
  const L = lib.quotaLimits;
  assert.deepEqual(L({}), { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 });
  assert.deepEqual(lib.QUOTA_DEFAULTS, { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 });
  assert.equal(L({ reserve: "0", weekdayReserve: "20" }).reserve, 0);
  for (const unset of ["", "${user_config.end_reserve}", "abc", true, "  ", undefined]) {
    assert.equal(L({ reserve: unset, weekdayReserve: "20" }).reserve, 20, String(unset));
    assert.equal(L({ reserve: unset }).reserve, 30, String(unset));
  }
  assert.equal(L({ reserve: "25", weekdayReserve: "20" }).reserve, 25);
  assert.equal(L({ reserve: "", weekdayReserve: "abc" }).reserve, 30);
  assert.equal(L({ weekdayReserve: "0" }).reserve, 0);
  const days = (v) => L({ reserveDays: v }).reserveDays;
  assert.equal(days("4.7"), 4);
  assert.equal(days("9"), 6);
  assert.equal(days("-1"), 0);
  assert.equal(days(""), 5);
  assert.equal(days("0"), 0);
  assert.equal(days("${user_config.end_reserve_days}"), 5);
  assert.deepEqual(L({ target: "90", fiveHour: "80" }), { target: 90, reserve: 30, reserveDays: 5, fiveHour: 80 });
  assert.equal(L({ target: "", fiveHour: "${x}" }).target, 98);
});

test("T12 quotaPeriods does not depend on now", () => {
  const args = { resetAt: at("2026-01-09T16:00:00Z"), target: 98, reserve: 30, days: 5 };
  const base = lib.quotaPeriods(args);
  const realNow = Date.now;
  try {
    // A clock before the window, inside it and after it.
    for (const t of [0, args.resetAt - 3 * DAY, args.resetAt + 10 * DAY]) {
      Date.now = () => t;
      assert.deepEqual(lib.quotaPeriods(args), base);
    }
  } finally {
    Date.now = realNow;
  }
});

test("T13 a counter reset drops the earlier readings and restarts the pace line", () => {
  const resetAt = at("2026-01-09T16:00:00Z");
  const now = resetAt - 2 * DAY;
  const o = (daysBefore, used, reset) => ({ periodType: "seven-day", observedAt: resetAt - daysBefore * DAY, usedFraction: used / 100, resetAt, source: "statusline", ...(reset && { reset: true }) });
  const current = (obs) => lib.currentReading(obs, now);
  const pct = (obs) => Math.round(current(obs).usedFraction * 100);
  assert.equal(pct([o(4, 93), o(3, 2, true), o(2.5, 5)]), 5);
  // Without the mark, a lower value is a stale one.
  assert.equal(pct([o(4, 93), o(3, 2)]), 93);
  // A session that sees the same fall later does not make a second reset.
  const late = [o(4, 93), o(3, 2, true), o(2.5, 15), o(2.2, 12, true)];
  assert.equal(pct(late), 15);
  assert.deepEqual(lib.risingOnly(late).map((x) => [Math.round(x.usedFraction * 100), x.reset === true]), [[93, false], [2, true], [15, false]]);
  // Exactly 10 points is a reset; 9 is not.
  assert.equal(pct([o(4, 93), o(3, 83, true)]), 83);
  assert.equal(pct([o(4, 93), o(3, 84, true)]), 93);
  const week = [o(4, 93), o(3, 2, true)];
  const s = lib.quotaState({ week, f: null, w: current(week), now, target: 98, reserve: 30, reserveDays: 5 });
  assert.equal(s.used7, 2);
  const line = 2 + (98 - 2) * (DAY / (s.period.end - (resetAt - 3 * DAY)));
  assert.ok(Math.abs(s.expected - line) < 1e-6, `${s.expected} ${line}`);
});
