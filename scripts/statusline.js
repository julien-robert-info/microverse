#!/usr/bin/env node
"use strict";

// Status line command of the microverse plugin. Claude Code pipes it a JSON
// payload on each update; it records the quota counters (`rate_limits`) so
// that orch-quota can read them without the VS Code extension, and prints one
// line for the status bar. It also appends the rising readings to a 365-day
// history (statusline-history/), which orch-quota reads for the usage at the
// start of a period and for the calibration.
//
//   node statusline.js            read the payload on stdin, record, print
//   node statusline.js --install  copy this file to the data folder, print the
//                                 `statusLine` setting that points at the copy
//
// Self-contained on purpose: a plugin cannot ship `statusLine`, and the
// setting must not hold a plugin path that changes on update, so this file runs
// from a copy in the data folder. Only `node:` modules, no relative require.

const {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

// Raise it at each change of this file: the installed copy is only replaced by
// a version at least as high, and several sources may install it.
const COPY_VERSION = 3;

// The folder written, under ~/.claude, and the one of the quoca plugin, only
// read. Other scripts take both from dataDir() and otherDir().
const OWN = "microverse";
const OTHER = "quoca";

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/;

// Not CLAUDE_PLUGIN_DATA: neither the status line command nor the Bash tool
// receives it, only hooks do. Fixed folders keep them on the same files.
const dataDir = () => join(homedir(), ".claude", OWN);
const otherDir = () => join(homedir(), ".claude", OTHER);
const readingsDir = (base = dataDir()) => join(base, "statusline");
// Its own folder: the pruning of readingsDir() must never reach it.
const historyDir = (base = dataDir()) => join(base, "statusline-history");
// Kept longer than the default read of readHistory: a chart of past windows
// needs months, the pacing needs two weeks.
const HISTORY_KEEP_DAYS = 365;
const HISTORY_FILE = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;

const isNum = (n) => typeof n === "number" && Number.isFinite(n);

// The reading of a payload, or null when it carries no counter. A window that
// is missing or malformed is left out: it is not 0.
function readingOf(input, now = Date.now()) {
  const limits = input && typeof input === "object" ? input.rate_limits : null;
  if (!limits || typeof limits !== "object") return null;
  const window = (w) =>
    w && isNum(w.used_percentage) && isNum(w.resets_at)
      ? { used: w.used_percentage, resetsAt: w.resets_at * 1000 }
      : undefined;
  const five = window(limits.five_hour);
  const week = window(limits.seven_day);
  if (!five && !week) return null;
  return { v: 1, at: now, ...(five && { five }), ...(week && { week }) };
}

const pct = (n) => `${Math.round(n)} %`;

// Five cells for a percent.
function gauge(p) {
  const n = Math.round((Math.min(100, Math.max(0, p)) / 100) * 5);
  return "█".repeat(n) + "░".repeat(5 - n);
}

// Defaults of the plugin options five_hour_limit and week_target: the line
// cannot read the options, so the colour follows the defaults.
const TARGET = { five_hour: 90, seven_day: 98 };
const SPAN = { five_hour: 5 * HOUR, seven_day: 7 * DAY };

// ANSI colour of a counter: green below the expected pace (the target spread
// evenly over the window), yellow up to the target, red above. A window
// without a reset time has no pace and stays uncoloured.
function shade(key, w, now) {
  if (!isNum(w.resets_at)) return null;
  const elapsed = Math.min(1, Math.max(0, 1 - (w.resets_at * 1000 - now) / SPAN[key]));
  if (w.used_percentage < TARGET[key] * elapsed) return 32;
  return w.used_percentage <= TARGET[key] ? 33 : 31;
}

// NO_COLOR (no-color.org) and a dumb terminal get plain text.
const colorWanted = (env = process.env) => !(env.NO_COLOR || env.TERM === "dumb");

function formatLine(input, { now = Date.now(), color = colorWanted() } = {}) {
  if (!input || typeof input !== "object") return "microverse: no data";
  const parts = [];
  const model = input.model && input.model.display_name;
  if (typeof model === "string" && model) parts.push(model);
  const ctx = input.context_window && input.context_window.used_percentage;
  if (isNum(ctx)) parts.push(`ctx ${pct(ctx)}`);
  const limits = input.rate_limits || {};
  for (const [key, label] of [["five_hour", "5h"], ["seven_day", "7d"]]) {
    const w = limits[key];
    if (!w || !isNum(w.used_percentage)) continue;
    const text = `${label} ${gauge(w.used_percentage)} ${pct(w.used_percentage)}`;
    const code = color ? shade(key, w, now) : null;
    parts.push(code ? `\u001b[${code}m${text}\u001b[0m` : text);
  }
  return parts.length ? parts.join(" · ") : "microverse: no data";
}

// Writes the reading of one session; false when the id is not a safe file name
// or the write failed. The temp name carries the pid: Claude Code cancels a
// running script when the next update fires, so two can overlap.
function writeReading(session, reading) {
  if (typeof session !== "string" || !SESSION_ID.test(session)) return false;
  const dir = readingsDir();
  const file = join(dir, `${session}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, JSON.stringify(reading));
    renameSync(tmp, file);
    return true;
  } catch {
    // On Windows the rename throws EPERM/EBUSY when a reader has the file open.
    try {
      unlinkSync(tmp);
    } catch {}
    return false;
  }
}

// The reading a rise is judged against, null when unknown: the own folder's and,
// only when it has no file for the session, the other's.
function previousReading(session) {
  for (const base of [dataDir(), otherDir()]) {
    try {
      return JSON.parse(readFileSync(join(readingsDir(base), `${session}.json`), "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT") return null;
    }
  }
  return null;
}

// The reading a reset is judged against: the newer of the two folders' for the
// session, the own one on a tie, null when there is none. The own folder alone
// would miss a reset when only the other one recorded the session since. A
// reading that is unreadable or dated in the future does not compete.
function latestReading(session, now = Date.now()) {
  let latest = null;
  for (const base of [dataDir(), otherDir()]) {
    try {
      const data = JSON.parse(readFileSync(join(readingsDir(base), `${session}.json`), "utf8"));
      if (data && data.v === 1 && isNum(data.at) && data.at <= now && (!latest || data.at > latest.at)) latest = data;
    } catch {}
  }
  return latest;
}

// The readings of all sessions, those of the own folder then those of the other:
// [{ session, at, five?, week? }]. A session found in both gives two. Truncated,
// foreign-version and temp files are skipped. `prune` deletes the readings and
// temp files older than 8 days (by `at`, else by modification time) from the own
// folder only.
function readReadings({ now = Date.now(), prune = false } = {}) {
  return [...readingsIn(readingsDir(), now, prune), ...readingsIn(readingsDir(otherDir()), now, false)];
}

function readingsIn(dir, now, prune) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const isTmp = name.endsWith(".tmp");
    if (!isTmp && !name.endsWith(".json")) continue;
    const file = join(dir, name);
    let data = null;
    if (!isTmp) {
      try {
        data = JSON.parse(readFileSync(file, "utf8"));
      } catch {}
    }
    const valid = data && typeof data === "object" && data.v === 1 && isNum(data.at);
    if (prune) {
      let at = valid ? data.at : NaN;
      if (!isNum(at)) {
        try {
          at = statSync(file).mtimeMs;
        } catch {}
      }
      if (isNum(at) && now - at > 8 * DAY) {
        try {
          unlinkSync(file);
        } catch {}
        continue;
      }
    }
    if (!valid) continue;
    const window = (w) => (w && isNum(w.used) && isNum(w.resetsAt) ? { used: w.used, resetsAt: w.resetsAt } : undefined);
    const five = window(data.five);
    const week = window(data.week);
    out.push({ session: name.slice(0, -".json".length), at: data.at, ...(five && { five }), ...(week && { week }) });
  }
  return out;
}

// Points a counter must lose inside its window to count as a reset. Kept equal
// to the one of quota/readings.js: this file is installed alone.
const RESET_DROP = 10;

// The counters of `reading` worth a history line given the session's previous
// reading (null when it had none): a counter the previous one lacked, a new
// window (reset moved by an hour or more), a higher value, or a counter reset
// inside the window. The reset is judged against `latest`, which may differ from
// `previous` (see latestReading). Values are compared as the integers stored, so a repeat of
// 64.6 appends nothing.
//
// The values one session receives only move forward in time, so a clear fall
// from the session's latest reading is a reset, not a stale value; its line carries
// `reset: true`. `counted` (same shape as a reading) is the value the pacing
// holds: only a caller whose reading is known to be live may pass it. A value
// above it is written too, even when the session's own previous one was higher.
function historyLines(reading, previous, counted = null, latest = previous) {
  const out = [];
  for (const [type, key] of [["five-hour", "five"], ["seven-day", "week"]]) {
    const cur = reading[key];
    if (!cur) continue;
    const used = Math.min(100, Math.max(0, Math.round(cur.used)));
    const prev = previous && previous.v === 1 ? previous[key] : null;
    const known = prev && isNum(prev.used) && isNum(prev.resetsAt);
    const last = latest && latest.v === 1 ? latest[key] : null;
    const fell = [last && isNum(last.used) && isNum(last.resetsAt) ? last : null, counted && counted[key]].some(
      (w) => w && Math.abs(cur.resetsAt - w.resetsAt) < HOUR && Math.round(w.used) - used >= RESET_DROP,
    );
    const live = counted && counted[key];
    const rose = live && Math.abs(cur.resetsAt - live.resetsAt) < HOUR && used > Math.round(live.used);
    if (!fell && !rose && known && Math.abs(cur.resetsAt - prev.resetsAt) < HOUR && used <= Math.round(prev.used)) continue;
    out.push({ v: 1, at: reading.at, type, used, resetsAt: cur.resetsAt, ...(fell && { reset: true }) });
  }
  return out;
}

// Appends the lines to the file of the UTC day of `at`. One write per line:
// two renders can append at once on Windows, and a torn line is skipped by the
// reader. False when nothing could be written.
function appendHistory(lines) {
  let ok = true;
  for (const line of lines) {
    try {
      const day = new Date(line.at).toISOString().slice(0, 10);
      mkdirSync(historyDir(), { recursive: true });
      appendFileSync(join(historyDir(), `${day}.jsonl`), JSON.stringify(line) + "\n");
    } catch {
      ok = false;
    }
  }
  return ok;
}

// The history as observations, oldest and newest included: the dated files of
// the last `days` days (by the UTC date in the name), those of the own folder
// then those of the other. Torn, foreign-version and non-numeric lines are
// skipped. `prune` deletes the dated files of the own folder older than
// HISTORY_KEEP_DAYS, whatever `days` is, and nothing else.
function readHistory({ now = Date.now(), days = 15, prune = false } = {}) {
  return [...historyIn(historyDir(), now, days, prune), ...historyIn(historyDir(otherDir()), now, days, false)];
}

function historyIn(dir, now, days, prune) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const today = Math.floor(now / DAY);
  const out = [];
  for (const name of names.sort()) {
    const m = HISTORY_FILE.exec(name);
    if (!m) continue;
    const dayNo = Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY);
    if (!Number.isFinite(dayNo)) continue;
    const file = join(dir, name);
    if (prune && today - dayNo > HISTORY_KEEP_DAYS) {
      try {
        unlinkSync(file);
      } catch {}
      continue;
    }
    if (today - dayNo > days) continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split("\n")) {
      let d;
      try {
        d = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!d || d.v !== 1 || !isNum(d.at) || !isNum(d.used) || !isNum(d.resetsAt)) continue;
      if (d.type !== "five-hour" && d.type !== "seven-day") continue;
      out.push({ periodType: d.type, usedFraction: d.used / 100, resetAt: d.resetsAt, observedAt: d.at, source: "statusline", ...(d.reset === true && { reset: true }) });
    }
  }
  return out;
}

const installedPath = () => join(dataDir(), "statusline.js");

const same = (a, b) => {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
};

// The version of a copy, read from its text: running it is not safe. A file
// without the line is older than any version; null when it cannot be read.
function versionOf(file) {
  try {
    const m = /^const COPY_VERSION = (\d+);$/m.exec(readFileSync(file, "utf8"));
    return m ? Number(m[1]) : 0;
  } catch {
    return null;
  }
}

// Copies the running file to the data folder unless the copy there is identical
// or of a higher version, and returns the `statusLine` setting that runs the
// copy. No refreshInterval: it would rerun the script with the same rate_limits
// and make `at` look recent.
function install() {
  const dest = installedPath();
  if (dest !== __filename && !same(__filename, dest)) {
    const installed = versionOf(dest);
    if (installed === null || installed <= COPY_VERSION) {
      mkdirSync(dataDir(), { recursive: true });
      copyFileSync(__filename, dest);
    }
  }
  // Forward slashes and quotes: the command runs through Git Bash or PowerShell.
  return { type: "command", command: `node "${dest.replace(/\\/g, "/")}"` };
}

// Replaces an existing copy of a strictly lower version; true if it wrote. An
// equal version stays: two differing files would otherwise overwrite each other
// in turn.
function refreshInstalled() {
  const dest = installedPath();
  if (dest === __filename) return false;
  const installed = versionOf(dest);
  if (installed === null || installed >= COPY_VERSION) return false;
  try {
    copyFileSync(__filename, dest);
    return true;
  } catch {
    return false;
  }
}

function main() {
  if (process.argv.includes("--install")) {
    process.stdout.write(JSON.stringify(install(), null, 2) + "\n");
    return;
  }
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {}
  try {
    const reading = readingOf(input);
    if (reading) {
      // The previous readings are read before anything is written; the history
      // goes first so that a failing session file does not lose it.
      const previous = previousReading(input.session_id);
      const latest = latestReading(input.session_id);
      if (typeof input.session_id === "string" && SESSION_ID.test(input.session_id)) {
        try {
          appendHistory(historyLines(reading, previous, null, latest));
        } catch {}
      }
      writeReading(input.session_id, reading);
    }
  } catch {}
  process.stdout.write(formatLine(input) + "\n");
}

if (require.main === module) {
  try {
    main();
  } catch {}
  process.exitCode = 0;
}

module.exports = { dataDir, otherDir, readingsDir, historyDir, historyLines, appendHistory, readHistory, readingOf, formatLine, writeReading, previousReading, latestReading, readReadings, install, refreshInstalled };
