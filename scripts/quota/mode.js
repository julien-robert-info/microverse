// Quota mode: whether the plan has quota windows to pace against. No
// dependency on orch-lib.js (it re-exports this file).
"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { dataDir, otherDir } = require("../statusline.js");
const { mergeReadings, setOption } = require("./readings.js");

// Marker left by `orch-reading --none`: the plan has no quota windows. In
// statusline.js's dataDir(), but outside statusline/, which readReadings()
// parses as readings.
const quotaModeFile = (base = dataDir()) => join(base, "quota-mode.json");

// The marker of one folder, or null when absent or not
// { v: 1, mode: "off", at, source }.
function markerIn(base) {
  try {
    const m = JSON.parse(readFileSync(quotaModeFile(base), "utf8"));
    if (m && m.v === 1 && m.mode === "off" && Number.isFinite(m.at)) return { at: m.at, source: m.source === "user" ? "user" : "get_usage" };
  } catch {}
  return null;
}

// The newer of the own marker and the quoca plugin's, the own one on a tie, or
// null. A quoca marker dated in the future is ignored: it would outrank every
// reading.
function readQuotaMarker(now = Date.now()) {
  const own = markerIn(dataDir());
  const other = markerIn(otherDir());
  if (other && other.at <= now && (!own || other.at > own.at)) return other;
  return own;
}

// How to pace: { mode: "off" | "metered" | "ask", reason, warning? }.
// `option` is the quota_mode setting (auto or off; any other non-empty value is
// read as auto, with a warning). `marker` is readQuotaMarker(). `readings` is
// { extensionObs, statuslineObs, historyObs } as read by the caller, without
// pruning and, for the history, of any age (readHistory({ days: Infinity })):
// an old file proves a subscription existed. The latest reading of any source
// wins over the marker, so a plan change needs no command back: a fresh reading
// cancels the marker.
// Reasons: option, get_usage, user, no-source (off); reading (metered); stale (ask).
function quotaMode({ option, marker, readings, now }) {
  const raw = setOption(option) ? option.trim().toLowerCase() : "auto";
  const warning = raw !== "auto" && raw !== "off" ? `Warning: quota_mode ${JSON.stringify(option.trim())} unknown, read as auto.` : undefined;
  const done = (mode, reason) => ({ mode, reason, ...(warning && { warning }) });
  if (raw === "off") return done("off", "option");

  const { extensionObs = [], statuslineObs = [], historyObs = [] } = readings ?? {};
  const all = [...extensionObs.filter((o) => (o.provider ?? "claude") === "claude"), ...statuslineObs, ...historyObs];
  // A loop, not Math.max(...): a spread of a large file overflows the stack.
  const latest = all.reduce((m, o) => (Number.isFinite(o.observedAt) && o.observedAt > m ? o.observedAt : m), -Infinity);
  if (marker && marker.at > latest) return done("off", marker.source);
  if (mergeReadings({ extensionObs, statuslineObs, historyObs, now }).w) return done("metered", "reading");
  return all.length ? done("ask", "stale") : done("off", "no-source");
}

module.exports = { quotaModeFile, readQuotaMarker, quotaMode };
