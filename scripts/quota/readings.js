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

// The observations that raise a counter: per counter, the first reading of
// each window and every reading strictly above the highest value seen in it.
// A window is a run of readings (by time) whose reset stays within an hour of
// the run's first one. Sessions append to the history independently, so it
// holds duplicates and stale lower values that would fake intervals.
function risingOnly(observations) {
  const out = [];
  for (const type of ["five-hour", "seven-day"]) {
    const obs = observations
      .filter((o) => o.periodType === type)
      .sort((a, b) => a.observedAt - b.observedAt || a.usedFraction - b.usedFraction);
    let first = null;
    let max = -Infinity;
    for (const o of obs) {
      if (!first || !(Math.abs(o.resetAt - first.resetAt) < HOUR)) {
        first = o;
        max = o.usedFraction;
        out.push(o);
      } else if (o.usedFraction > max) {
        max = o.usedFraction;
        out.push(o);
      }
    }
  }
  return out;
}

// The current reading of one counter among observations of any source: group
// them by window (two resets less than an hour apart are one window, the
// extension's jitter), keep the latest window whose reset is still ahead, and
// return its highest value (a counter does not fall inside a window, and an
// idle session may rewrite an old value after a fresher one) with the resetAt,
// time and source of its newest reading. Readings without a reset belong to no
// window. Null when no window is current.
function currentReading(observations, now) {
  const live = observations.filter((o) => Number.isFinite(o.resetAt) && o.resetAt > now).sort((a, b) => a.resetAt - b.resetAt);
  if (!live.length) return null;
  let start = live.length - 1;
  while (start > 0 && live[start].resetAt - live[start - 1].resetAt < HOUR) start--;
  const group = live.slice(start);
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

// The three sources as one list; per counter, the current reading of each.
// Callers read the files (this module cannot require statusline.js) and pass
// `extensionObs` (the extension's observations), `statuslineObs` and
// `historyObs`. `week` and `five` are the merged observations by time.
function mergeReadings({ extensionObs, statuslineObs, historyObs, now }) {
  const ext = extensionObs.filter((o) => (o.provider ?? "claude") === "claude");
  const merged = [...ext.map((o) => ({ ...o, source: "extension" })), ...statuslineObs, ...historyObs];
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

module.exports = { statuslineObservations, risingOnly, currentReading, fmtAge, defaultQuotaFile, setOption, mergeReadings, fmtDate, STALE_FIVE_HOUR, staleFiveHourWarning };
