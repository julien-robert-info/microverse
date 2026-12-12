// PreToolUse hook (matcher Agent|Task): asks the user to confirm the launch of a
// morty or a rick when the quota advice (the one of bin/orch-quota) is at a
// limit, whether or not the orchestrator ran orch-quota. Costs no token: it is
// computed here.
//
// A launch at a limit is the user's call: a prompt costs one click, while a
// hard refusal could block work that no option can unblock. Without anyone to
// answer (claude -p) Claude Code denies the call and returns the reason.
//
// Read only and in process: the readings are read without pruning, the stored
// calibration is used even when stale (recomputing it takes longer than the
// hook's timeout), and nothing is written. Council, meeseeks and other agents
// pass, as does anything it cannot compute (no profile, no weekly reading, any
// error): a false prompt interrupts the user's work, a false pass costs no more
// than not having the guard.
//
// Launches sent in one message do not see each other as running: none of them
// has a transcript yet when the guard runs.
"use strict";

// The Bash tool does not get it, so orch-quota run there stores the calibration
// under ~/.claude/microverse/: look there too, before calibrationFile() is called.
delete process.env.CLAUDE_PLUGIN_DATA;

const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const lib = require("./orch-lib.js");
const statusline = require("./statusline.js");

const GUARDED = ["microverse:morty", "microverse:rick"];
const AT_LIMIT = ["stop", "week-limit", "paused", "no-resume", "five-hour", "no-room"];

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (payload.tool_name !== "Agent" && payload.tool_name !== "Task") return;
  const type = payload.tool_input && payload.tool_input.subagent_type;
  if (!GUARDED.includes(type)) return;
  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd;
  if (!projectDir || !existsSync(join(projectDir, ".claude", "orchestration", "profile.json"))) return;

  // quota_mode=off settles it: no source is read. Same reading of the value as
  // lib.quotaMode.
  const modeOption = process.env.CLAUDE_PLUGIN_OPTION_QUOTA_MODE;
  if (lib.setOption(modeOption) && modeOption.trim().toLowerCase() === "off") return;

  const env = process.env;
  const { target, reserve, reserveDays, fiveHour: fiveLimit } = lib.quotaLimits({
    target: env.CLAUDE_PLUGIN_OPTION_WEEK_TARGET,
    reserve: env.CLAUDE_PLUGIN_OPTION_END_RESERVE,
    weekdayReserve: env.CLAUDE_PLUGIN_OPTION_WEEKDAY_RESERVE,
    reserveDays: env.CLAUDE_PLUGIN_OPTION_END_RESERVE_DAYS,
    fiveHour: env.CLAUDE_PLUGIN_OPTION_FIVE_HOUR_LIMIT,
  });
  const rawFile = process.env.CLAUDE_PLUGIN_OPTION_QUOTA_FILE;
  const file = lib.setOption(rawFile) ? rawFile : lib.defaultQuotaFile();

  const now = Date.now();
  let extensionObs = [];
  try {
    extensionObs = JSON.parse(readFileSync(file, "utf8")).observations ?? [];
  } catch {
    // absent or unreadable: the status line readings may be enough
  }
  const statuslineObs = lib.statuslineObservations(statusline.readReadings({ now, prune: false }));
  const historyObs = lib.risingOnly(statusline.readHistory({ now, prune: false }));
  const decided = lib.quotaMode({
    option: modeOption,
    marker: lib.readQuotaMarker(),
    // The history of any age: an old file proves a subscription.
    readings: { extensionObs, statuslineObs, historyObs: lib.risingOnly(statusline.readHistory({ now, days: Infinity, prune: false })) },
    now,
  });
  if (decided.mode !== "metered") return;
  const { week, f, w } = lib.mergeReadings({ extensionObs, statuslineObs, historyObs, now });
  const state = lib.quotaState({ week, f, w, now, target, reserve, reserveDays });
  if (!state) return;

  const counted = lib.countRunning(lib.walkTranscripts(), { now, currentSlug: lib.projectSlug(projectDir) });
  const running = counted.total;
  const cal = lib.loadCalibration();
  // The launch to come is the one the call describes; `model` and `effort` the
  // caller left out are the role's defaults.
  const { model, effort } = payload.tool_input;
  const launch = lib.launchCost(cal, { role: type, model, effort });
  // An agent without a cell of its own (another type)
  // costs the dearest launch, whatever this one is.
  const worst = lib.launchCost(cal, null).points;
  const runningPoints = lib.runningTotalCost(counted, cal, worst);
  // The hub's priorities, as in orch-quota; a registry that cannot be read
  // changes nothing here.
  const { priority } = lib.projectPriority(lib.mainRoot(projectDir) ?? projectDir, counted.activeProjects, worst);
  const { level, text } = lib.paceDecision({
    reserve: priority?.reserve ?? 0,
    paused: priority?.paused ?? false,
    used7: state.used7,
    used5: state.used5,
    delta: state.delta,
    target,
    period: state.period.target,
    fiveLimit,
    reset5: state.reset5,
    running,
    runningPoints,
    launchCost: launch.points,
  });

  const out = (fields) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...fields } }));
  const stale5 = lib.staleFiveHourWarning(f, now);

  if (AT_LIMIT.includes(level)) {
    const reading = f ? `reading ${Math.round((now - f.observedAt) / 60e3)} min old` : "no current reading";
    const reason =
      `Quota: ${text.replace(/\.$/, "")}. 5h ${state.used5} % (${reading}), week ${state.used7} %, ${running} running (~${Math.round(runningPoints)} points), ~${Math.round(launch.points)} points for this launch. ` +
      "Confirm to launch anyway.";
    out({ permissionDecision: "ask", permissionDecisionReason: reason.replace(/\s+/g, " ") });
    return;
  }
  const notes = [];
  if (level === "smooth") notes.push(`Quota: ${text}.`);
  if (stale5) notes.push(stale5);
  if (notes.length) out({ additionalContext: notes.join("\n") });
}

try {
  main();
} catch {}
// Not process.exit: on a pipe stdout is flushed asynchronously and exit cuts it.
process.exitCode = 0;
