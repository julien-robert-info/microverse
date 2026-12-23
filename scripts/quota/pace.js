// Quota limits, periods, pacing line and launch advice. No dependency on
// orch-lib.js (it re-exports this file).
"use strict";

const { fmtDate, setOption, sinceReset } = require("./readings.js");

const HOUR = 3600e3;
const DAY = 24 * HOUR;

// Pacing advice for launching agents: the first rule that applies. `delta`
// is the weekly counter minus the pacing line, in points; `period` is the
// current period's target. An agent here is a morty (with its council review)
// or a rick; `running` of them are already working. `running` counts the
// places, `runningPoints` (not rounded) what they may still use of the 5h
// counter and `launchCost` what the next one may use; they default to
// `running * agentCost` and `agentCost`. `reserve` (points, from
// `projectPriority`) is kept on top of `runningPoints` for the projects of a
// better rank; `paused` is the hub's pause of this project.
const AHEAD = 5; // points above the pacing line before advising to slow down
const BEHIND = 10; // points below it before advising to speed up
const AGENT_COST = 3; // weekly points an agent may still use once launched
const FIVE_HOUR_RESUME = 5; // points above the five-hour limit where resuming stops too
const FIVE_HOUR_COST = 15; // points of the five-hour counter one agent may use

// The level names the branch taken, so that callers decide from it and never
// from the text.
function paceDecision({ used7, used5, delta, target, period, fiveLimit, reset5 = "", running = 0, agentCost = FIVE_HOUR_COST, runningPoints = running * agentCost, launchCost = agentCost, reserve = 0, paused = false }) {
  if (used7 >= target) return { level: "stop", more: 0, text: `stop: no more resuming agents (≥ ${target} %); keep the rest for end-of-week questions` };
  if (used7 >= target - AGENT_COST) return { level: "week-limit", more: 0, text: `no new agent (≥ ${target - AGENT_COST} %): finish, review and merge the running ones` };
  if (used5 >= fiveLimit + FIVE_HOUR_RESUME) return { level: "no-resume", more: 0, text: `no more resuming agents${reset5}` };
  if (paused) return { level: "paused", more: 0, text: "Paused by the hub: no new agent; finish the running ones." };
  if (used5 >= fiveLimit) return { level: "five-hour", more: 0, text: `no new agent${reset5}` };
  if (used7 >= period || delta > AHEAD) return { level: "smooth", more: 0, text: "smooth out: no new agent until the counter drops back under the line" };
  // Each running agent keeps its share of the room left under the five-hour
  // limit: a launch that does not fit would hit the limit and stop them all.
  const next = Math.max(1, launchCost);
  const fits = Math.floor((fiveLimit - used5 - runningPoints - reserve) / next);
  if (fits < 1)
    return {
      level: "no-room",
      more: 0,
      text: `no new agent: ${fiveLimit - used5} points left before the 5h limit, ${running ? `${running} running (~${Math.round(runningPoints)} points) and ` : runningPoints > 0 ? `~${Math.round(runningPoints)} points kept for conversations in other projects and ` : ""}${reserve > 0 ? `${Math.round(reserve)} kept for higher-priority projects and ` : ""}about ${Math.round(next)} for the next${reset5}`,
    };
  const total = Math.min(delta < -BEHIND ? 3 : 2, running + fits);
  const more = Math.max(0, total - running);
  const where = "(morty on distinct zones, one per shared resource)";
  if (delta < -BEHIND) return { level: "launch", more, text: `speed up: up to ${total} agents at once ${where}` };
  if (total >= 2) return { level: "launch", more, text: `normal: up to ${total} agents at once ${where}` };
  return { level: "launch", more, text: "normal: one agent at a time" };
}

const paceAdvice = (o) => paceDecision(o).text;

const QUOTA_DEFAULTS = { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 };

// The quota limits from raw option values (string, `true` for a flag without
// value, undefined). A value is set when it is a usable string and a finite
// number: "0" is set (an even pace), "" or "${user_config.KEY}" are not. The
// reserve falls back to the old `weekday_reserve` option while it is unset.
function quotaLimits({ target, reserve, weekdayReserve, reserveDays, fiveHour }) {
  const read = (v) => (setOption(v) && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const days = read(reserveDays) ?? QUOTA_DEFAULTS.reserveDays;
  return {
    target: read(target) ?? QUOTA_DEFAULTS.target,
    reserve: read(reserve) ?? read(weekdayReserve) ?? QUOTA_DEFAULTS.reserve,
    reserveDays: Math.min(6, Math.max(0, Math.floor(days))),
    fiveHour: read(fiveHour) ?? QUOTA_DEFAULTS.fiveHour,
  };
}

// The weekly window as contiguous periods: `reserve` points are kept for the
// last `days` calendar days before the reset (the reset day included), from
// 00:00 local time. Before them the target is lowered by the reserve. One
// period when there is no reserve to keep. Pure: nothing depends on the time.
function quotaPeriods({ resetAt, target, reserve, days }) {
  const windowStart = resetAt - 7 * DAY;
  const d = Math.min(6, Math.max(0, Math.floor(Number.isFinite(days) ? days : QUOTA_DEFAULTS.reserveDays)));
  const whole = [{ name: "whole window", start: windowStart, end: resetAt, target }];
  if (d === 0 || !(reserve > 0)) return whole;
  // Calendar days, not 24 h steps: a clock change keeps the 00:00 boundary.
  const day = new Date(resetAt - 1);
  // setDate first: on the day a zone skips 00:00 (clock change at midnight),
  // setHours would land on 01:00 and setDate would keep it on the target day.
  day.setDate(day.getDate() - (d - 1));
  day.setHours(0, 0, 0, 0);
  const reserveStart = day.getTime();
  if (reserveStart <= windowStart || reserveStart >= resetAt) return whole;
  return [
    { name: "first days", start: windowStart, end: reserveStart, target: Math.max(0, target - reserve) },
    { name: "last days", start: reserveStart, end: resetAt, target },
  ];
}

// Counters and pacing line from the merged readings; null without a current
// weekly reading. The window is split by quotaPeriods; the pace line is
// linear inside the period that holds `now`.
function quotaState({ week, f, w, now, target, reserve, reserveDays }) {
  if (!w) return null;
  const used7 = Math.round(w.usedFraction * 100);
  // Without a current five-hour window the counter is back to 0.
  const used5 = f ? Math.round(f.usedFraction * 100) : 0;

  const windowStart = w.resetAt - 7 * DAY;
  const periods = quotaPeriods({ resetAt: w.resetAt, target, reserve, days: reserveDays });
  const period = periods.find((p) => p.end > now) ?? periods.at(-1);

  // Usage when the period began: the last reading of this window taken before
  // it, else 0 at the window start, else the first reading inside the period.
  // A counter reset inside the period restarts the line from there.
  const { observations: sameWindow, reset } = sinceReset(week.filter((o) => Number.isFinite(o.resetAt) && Math.abs(o.resetAt - w.resetAt) < HOUR));
  const restart = reset && reset.observedAt > period.start ? reset : null;
  const start = restart ? restart.observedAt : period.start;
  const before = sameWindow.filter((o) => o.observedAt <= period.start).at(-1);
  let startUsed;
  if (restart) startUsed = restart.usedFraction * 100;
  else if (before) startUsed = before.usedFraction * 100;
  else if (period.start === windowStart) startUsed = 0;
  else startUsed = (sameWindow.find((o) => o.observedAt >= period.start) ?? w).usedFraction * 100;

  const elapsed = Math.min(1, Math.max(0, (now - start) / (period.end - start)));
  const expected = startUsed + (period.target - startUsed) * elapsed;
  const delta = used7 - expected;
  const reset5 = f ? ` until the 5h counter resets (${fmtDate(f.resetAt)})` : "";
  return { used5, used7, f, w, period, periods, expected, delta, reset5 };
}

module.exports = { AHEAD, BEHIND, AGENT_COST, FIVE_HOUR_RESUME, FIVE_HOUR_COST, paceDecision, paceAdvice, QUOTA_DEFAULTS, quotaLimits, quotaPeriods, quotaState };
