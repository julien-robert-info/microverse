"use strict";

// Dated promotions during which usage counts less against the quota: a factor
// of 2 means the same usage takes half the points. `start` is included, `end`
// excluded, times are ms epoch once loaded. No dependency on orch-lib.js.

const { readFileSync } = require("node:fs");
const { join } = require("node:path");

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

// The valid entries of the events file; none, and never an error, when it
// cannot be read. MICROVERSE_EVENTS_FILE lets the tests name their own.
function loadEvents(file = process.env.MICROVERSE_EVENTS_FILE || join(__dirname, "events.json")) {
  try {
    const list = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(list) ? list.map(readEvent).filter(Boolean) : [];
  } catch {
    return [];
  }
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

module.exports = { loadEvents, eventFactor, intervalFactor, currentEvent, eventsKey, calibrationCurrent, calibrationInForce };
