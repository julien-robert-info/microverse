"use strict";

// Dated promotions during which usage counts less against the quota: a factor
// of 2 means the same usage takes half the points. `start` is included, `end`
// excluded, times are ms epoch once loaded. No dependency on orch-lib.js.

const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { dirname, join } = require("node:path");

const COUNTERS = ["five-hour", "seven-day"];
// A date without a zone would be read as local time.
const UTC_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/;

const utcTime = (s) => (typeof s === "string" && UTC_DATE.test(s) ? Date.parse(s) : NaN);

function readEvent(e) {
  const { id, factor, counters, source } = e ?? {};
  const start = utcTime(e?.start);
  const end = utcTime(e?.end);
  if (typeof id !== "string" || !id || typeof source !== "string") return null;
  if (!Number.isFinite(factor) || factor <= 0 || !(end > start)) return null;
  if (!Array.isArray(counters) || !counters.length || !counters.every((c) => COUNTERS.includes(c))) return null;
  return { id, factor, start, end, counters: [...counters], source };
}

// The valid entries of a list file; none, and never an error, when it cannot
// be read.
function readList(file) {
  try {
    const list = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.map(readEvent).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// The user's declarations (`orch-event`), in the home folder rather than the
// plugin's: an update keeps them, and `quota-guard` and the Bash tool resolve
// the same path, which `CLAUDE_PLUGIN_DATA` would not give. The variable lets
// the tests name their own.
const userEventsFile = () => process.env.MICROVERSE_USER_EVENTS_FILE || join(homedir(), ".claude", "microverse", "quota-events.json");

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// { state: "absent" | "invalid" | "ok", data }. `data` is the parsed object as
// it is, so that a writer keeps what it does not know; empty unless "ok". Only
// a missing file is "absent": anything else unreadable must not be overwritten.
function readDeclarations(file = userEventsFile()) {
  const empty = { v: 1, events: [], ends: {}, refused: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (data?.v === 1 && Array.isArray(data.events) && isObject(data.ends) && Array.isArray(data.refused)) return { state: "ok", data };
  } catch (e) {
    if (e.code === "ENOENT") return { state: "absent", data: empty };
  }
  return { state: "invalid", data: empty };
}

// When the watch for new promotions last looked, beside the declarations
// rather than in them: a check must not rewrite those.
const checkedFile = () => join(dirname(userEventsFile()), "quota-events-checked.json");
const CHECK_EVERY = 2 * 24 * 3600e3;

// Whether the watch is on and due. A date that is missing, unreadable or in the
// future is no check at all.
function checkDue(now) {
  if (readDeclarations().data.watch !== true) return false;
  let at = NaN;
  try {
    at = utcTime(JSON.parse(readFileSync(checkedFile(), "utf8"))?.at);
  } catch {}
  return !(at <= now && now - at <= CHECK_EVERY);
}

// Whether two entries share an instant on a same counter.
const overlaps = (a, b) => a.start < b.end && b.start < a.end && a.counters.some((c) => b.counters.includes(c));

// An entry refused, covered, or ended before it started holds at no time.
const inForce = (e) => !e.refused && !e.coveredBy && e.end > e.start;

// Every shipped and declared entry, with its corrected end, its `origin`,
// whether it is `refused`, `badEnd` for a correction that is no UTC date and
// leaves the end as it was, and `coveredBy`: the shipped entry that hides a
// declaration of what is likely the same promotion. MICROVERSE_EVENTS_FILE
// names another shipped list (tests).
function resolveEvents({ events, ends, refused }) {
  const shipped = readList(process.env.MICROVERSE_EVENTS_FILE || join(__dirname, "events.json"));
  const all = [...shipped.map((e) => ({ ...e, origin: "shipped" })), ...events.map(readEvent).filter(Boolean).map((e) => ({ ...e, origin: "declared" }))];
  for (const e of all) {
    const corrected = Object.hasOwn(ends, e.id) ? utcTime(ends[e.id]) : NaN;
    if (Number.isFinite(corrected)) e.end = corrected;
    e.badEnd = Object.hasOwn(ends, e.id) && !Number.isFinite(corrected);
    e.refused = refused.includes(e.id);
    e.coveredBy = null;
  }
  const kept = all.filter((e) => e.origin === "shipped" && inForce(e));
  for (const e of all) if (e.origin === "declared" && !e.refused) e.coveredBy = kept.find((s) => overlaps(s, e))?.id ?? null;
  return all;
}

// The entries in force: shipped and declared. With `file`, that list alone.
function loadEvents(file) {
  if (file !== undefined) return readList(file);
  return resolveEvents(readDeclarations().data)
    .filter(inForce)
    .map(({ origin, refused, coveredBy, badEnd, ...e }) => e);
}

const activeAt = (events, t) => events.filter((e) => e.start <= t && t < e.end);
// Simultaneous events do not multiply: the largest factor applies.
const largest = (events) => (events.length ? Math.max(...events.map((e) => e.factor)) : 1);

const eventFactor = (events, counter, t) => largest(activeAt(events, t).filter((e) => e.counters.includes(counter)));

// The factor of the usage between two readings at `from` and `to`, or null when
// an event of the counter starts or ends in between: the share of the usage on
// each side is unknown.
function intervalFactor(events, counter, from, to) {
  const overlapping = events.filter((e) => e.counters.includes(counter) && from < e.end && to > e.start);
  if (overlapping.some((e) => from < e.start || to > e.end)) return null;
  return largest(overlapping);
}

// The one event to show: the largest factor, then the one that ends last.
const currentEvent = (events, now) => activeAt(events, now).sort((a, b) => b.factor - a.factor || b.end - a.end || a.id.localeCompare(b.id))[0] ?? null;

// The next promotion to begin: the soonest start, ties broken like the one in
// force.
const nextEvent = (events, now) => events.filter((e) => e.start > now).sort((a, b) => a.start - b.start || b.factor - a.factor || b.end - a.end || a.id.localeCompare(b.id))[0] ?? null;

// What a calibration records of the events it was computed with, whatever
// their order in the file.
const eventsKey = (events) => JSON.stringify(events.map((e) => JSON.stringify([e.id, e.start, e.end, e.factor, [...e.counters].sort()])).sort());

// Whether `cal` has ratios at factor 1 computed with these very events. One
// computed before an entry reached the file holds promotion usage as ordinary.
const calibrationCurrent = (cal, events) => !!cal && cal.base5 !== undefined && cal.base7 !== undefined && cal.eventsKey === eventsKey(events);

// The calibration to cost agents with: a copy whose ratios are those at factor
// 1 divided by the factor of the moment. The copy loses `base*`, so it cannot
// be divided twice, and a missing ratio stays null (`null / 2` is 0). One that
// is not current is returned as it is, its observed ratios undivided.
function calibrationInForce(cal, events, now) {
  if (!calibrationCurrent(cal, events)) return cal;
  const { base5, base7, eventsKey: _, ...copy } = cal;
  copy.ratio5 = base5 === null ? null : base5 / eventFactor(events, "five-hour", now);
  copy.ratio7 = base7 === null ? null : base7 / eventFactor(events, "seven-day", now);
  return copy;
}

module.exports = { COUNTERS, loadEvents, userEventsFile, readDeclarations, resolveEvents, overlaps, inForce, eventFactor, intervalFactor, currentEvent, nextEvent, eventsKey, calibrationCurrent, calibrationInForce, checkedFile, checkDue };
