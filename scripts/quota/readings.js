// Quota readings: the status line and extension observations as one current
// reading per counter. No dependency on orch-lib.js (it re-exports this file).
"use strict";

const { homedir } = require("node:os");
const { join } = require("node:path");

const HOUR = 3600e3;

// Status line readings ([{ at, five?, week? }] from scripts/statusline.js) as
// observations of the extension's shape. `used` is 0-100, `usedFraction` 0-1.
// An absent window yields no observation: it is not a reading of 0.
function statuslineObservations(readings) {
  const out = [];
  for (const r of readings) {
    for (const [periodType, w] of [["five-hour", r.five], ["seven-day", r.week]]) {
      if (w) out.push({ periodType, usedFraction: w.used / 100, resetAt: w.resetsAt, observedAt: r.at, source: "statusline" });
    }
  }
  return out;
}

// Points a counter must lose inside its window to count as a reset (also in
// statusline.js, which is installed alone).
const RESET_DROP = 10;
const isReset = (o, max) => o.reset === true && Math.round((max - o.usedFraction) * 100) >= RESET_DROP;

// The observations of one window by time, from its last counter reset on, and
// that reset (null without one). A flagged reading counts only when it is
// clearly under the highest value since the previous reset: a session that wakes
// up long after the reset sees the same fall again.
function sinceReset(observations) {
  const obs = [...observations].sort((a, b) => a.observedAt - b.observedAt);
  let reset = null;
  let max = -Infinity;
  for (const o of obs) {
    if (isReset(o, max)) {
      reset = o;
      max = o.usedFraction;
    } else max = Math.max(max, o.usedFraction);
  }
  return { observations: reset ? obs.filter((o) => o.observedAt >= reset.observedAt) : obs, reset };
}

// The observations that raise a counter: per counter, the first reading of
// each window, every reading strictly above the highest value seen in it, and
// the counter resets, which restart that highest value.
// A reading belongs to the window whose first reading (by time) has a reset less
// than an hour from its own, the nearest one if several do; each window keeps
// its own highest value, as an idle session can write a line of an old window
// between two of the current one. A reading without a finite reset shares a
// window only with the reading just before it. Sessions append to the history
// independently, so it holds duplicates and stale lower values that would fake
// intervals.
function risingOnly(observations) {
  const out = [];
  for (const type of ["five-hour", "seven-day"]) {
    const obs = observations
      .filter((o) => o.periodType === type)
      .sort((a, b) => a.observedAt - b.observedAt || a.usedFraction - b.usedFraction);
    // The windows with a finite reset, by the hour of their first reset: those
    // within an hour of a reading are in its hour or a neighbouring one, which
    // spares a scan of every window of a long history. `rank`, the order of
    // creation, gives an equal distance to the older window across hours.
    const byHour = new Map(); // hour -> [{ first, max, rank }]
    let rank = 0;
    let last = null; // the window of the previous reading
    for (const o of obs) {
      const gap = (w) => Math.abs(o.resetAt - w.first.resetAt);
      const hour = Math.floor(o.resetAt / HOUR);
      let window = null;
      if (Number.isFinite(o.resetAt)) {
        for (const h of [hour - 1, hour, hour + 1]) {
          for (const w of byHour.get(h) ?? []) {
            if (gap(w) >= HOUR) continue;
            if (!window || gap(w) < gap(window) || (gap(w) === gap(window) && w.rank < window.rank)) window = w;
          }
        }
      } else if (last && gap(last) < HOUR) window = last;
      if (window) last = window;
      const reset = window !== null && isReset(o, window.max);
      if (window && !reset && o.usedFraction <= window.max) continue;
      if (!window) {
        last = window = { first: o, rank: rank++ };
        if (Number.isFinite(o.resetAt)) {
          if (!byHour.has(hour)) byHour.set(hour, []);
          byHour.get(hour).push(window);
        }
      }
      window.max = o.usedFraction;
      // The mark stays only on a reset that counts.
      const { reset: _, ...rest } = o;
      out.push(reset ? o : rest);
    }
  }
  return out;
}

// The current reading of one counter among observations of any source: group
// them by window (two resets less than an hour apart are one window, the
// extension's jitter), keep the latest window whose reset is still ahead, and
// return its highest value since the last counter reset (an idle session may
// rewrite an old value after a fresher one) with the resetAt, time and source of
// its newest reading. Readings without a reset belong to no
// window. Null when no window is current.
function currentReading(observations, now) {
  const live = observations.filter((o) => Number.isFinite(o.resetAt) && o.resetAt > now).sort((a, b) => a.resetAt - b.resetAt);
  if (!live.length) return null;
  let start = live.length - 1;
  while (start > 0 && live[start].resetAt - live[start - 1].resetAt < HOUR) start--;
  const group = sinceReset(live.slice(start)).observations;
  const newest = group.reduce((a, b) => (b.observedAt >= a.observedAt ? b : a));
  return {
    usedFraction: group.reduce((m, o) => Math.max(m, o.usedFraction), -Infinity),
    resetAt: newest.resetAt,
    observedAt: newest.observedAt,
    source: newest.source,
  };
}

function fmtAge(ms) {
  if (ms < 60e3) return "under 1 min";
  if (ms < HOUR) return `${Math.floor(ms / 60e3)} min`;
  return `${Math.floor(ms / HOUR)} h`;
}

// Where the "Claude Code Usage" VS Code extension stores its readings.
function defaultQuotaFile() {
  const rel = ["Code", "User", "globalStorage", "growthjack.claude-code-usage", "quota-observations-v2.json"];
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), ...rel);
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", ...rel);
  return join(homedir(), ".config", ...rel);
}

// An unset plugin option can reach us as an empty string or as the literal
// `${user_config.KEY}`: neither is a value.
const setOption = (v) => typeof v === "string" && v.trim() !== "" && !v.includes("${");

// Drops the status line readings an idle session rewrote after a counter reset
// with its old value. Every rise a session sees also appends a history line, so
// after a reset a reading clearly above the history of its time is stale.
function withoutStale(statuslineObs, historyObs) {
  const near = (a, b) => a.periodType === b.periodType && Math.abs(a.resetAt - b.resetAt) < HOUR;
  return statuslineObs.filter((o) => {
    const known = historyObs.filter((h) => near(h, o) && h.observedAt <= o.observedAt);
    const { observations, reset } = sinceReset(known);
    if (!reset) return true;
    const max = observations.reduce((m, h) => Math.max(m, h.usedFraction), 0);
    return Math.round((o.usedFraction - max) * 100) < RESET_DROP;
  });
}

// The three sources as one list; per counter, the current reading of each.
// Callers read the files (this module cannot require statusline.js) and pass
// `extensionObs` (the extension's observations), `statuslineObs` and
// `historyObs`. `week` and `five` are the merged observations by time.
function mergeReadings({ extensionObs, statuslineObs, historyObs, now }) {
  const ext = extensionObs.filter((o) => (o.provider ?? "claude") === "claude");
  const merged = [...ext.map((o) => ({ ...o, source: "extension" })), ...withoutStale(statuslineObs, historyObs), ...historyObs];
  const byType = (type) => merged.filter((o) => o.periodType === type).sort((a, b) => a.observedAt - b.observedAt);
  const five = byType("five-hour");
  const week = byType("seven-day");
  return { extensionObs: ext, week, f: currentReading(five, now), w: currentReading(week, now) };
}

const fmtDate = (ms) =>
  new Date(ms).toLocaleString("en-GB", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

// The 5h counter can rise fast: a reading older than this may be far off.
const STALE_FIVE_HOUR = 15 * 60e3;

function staleFiveHourWarning(f, now) {
  if (!f || now - f.observedAt <= STALE_FIVE_HOUR) return null;
  return `Warning: 5h reading ${Math.round((now - f.observedAt) / 60e3)} min old; the 5h counter can rise quickly: ask the user for it before launching more than one agent.`;
}

module.exports = { statuslineObservations, sinceReset, risingOnly, currentReading, fmtAge, defaultQuotaFile, setOption, mergeReadings, fmtDate, STALE_FIVE_HOUR, staleFiveHourWarning };
