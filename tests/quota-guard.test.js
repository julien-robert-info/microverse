"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT, makeAccount } = require("./helpers.js");

const HOOK = join(ROOT, "scripts", "quota-guard.js");
const HOUR = 3600e3;
const MIN = 60e3;

const OPTIONS = ["WEEK_TARGET", "END_RESERVE", "END_RESERVE_DAYS", "WEEKDAY_RESERVE", "FIVE_HOUR_LIMIT", "QUOTA_FILE", "QUOTA_MODE"].map((k) => `CLAUDE_PLUGIN_OPTION_${k}`);

// Calibration whose learned cost is `points` per agent: 1 dollar costs 1 point
// of 5h, and the larger of a rick and a morty with its council review is `points`.
function calibration(acc, points, at = Date.now()) {
  const dir = join(acc.home, ".claude", "microverse");
  mkdirSync(dir, { recursive: true });
  const role = (median) => ({ n: 5, median });
  const cal = { at, ratio5: 1, roles: { rick: role(points), morty: role(points - 1), council: role(1) } };
  writeFileSync(join(dir, "calibration.json"), JSON.stringify(cal));
}

// A throwaway account with a project that has a profile and a readings file.
// `five` and `week` are percentages; `fiveAge` the age of the 5h reading.
function setup({ five = 20, week = 10, fiveAge = 0, weekReset = 48 * HOUR, extra = [], profile = true } = {}) {
  const acc = makeAccount();
  const project = acc.project("proj");
  if (profile) {
    mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
    writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  }
  const now = Date.now();
  const obs = [...extra];
  if (week !== null) obs.push({ periodType: "seven-day", usedFraction: week / 100, resetAt: now + weekReset, observedAt: now });
  if (five !== null) obs.push({ periodType: "five-hour", usedFraction: five / 100, resetAt: now + 2 * HOUR, observedAt: now - fiveAge });
  const file = join(acc.home, "quota.json");
  writeFileSync(file, JSON.stringify({ observations: obs }));
  return { acc, project, file };
}

function guard(fx, { type = "microverse:morty", tool = "Agent", env = {}, cwd = fx.project, projectDir = fx.project, input = { model: "sonnet" } } = {}) {
  const payload = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: { subagent_type: type, ...input, description: "x", prompt: "y" }, cwd };
  const full = { ...process.env, ...fx.acc.env, APPDATA: fx.acc.home, CLAUDE_PROJECT_DIR: projectDir, CLAUDE_PLUGIN_OPTION_QUOTA_FILE: fx.file, ...env };
  for (const k of OPTIONS) if (!(k in env) && k !== "CLAUDE_PLUGIN_OPTION_QUOTA_FILE") delete full[k];
  for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: "utf8", env: full });
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
}

// A limit level: the user is asked to confirm; nothing else is attached.
const asked = (out) => {
  assert.ok(out, "expected an output");
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "ask");
  assert.ok(!("additionalContext" in out));
  assert.ok(out.permissionDecisionReason.startsWith("Quota: "));
  assert.ok(out.permissionDecisionReason.endsWith(" Confirm to launch anyway."));
  assert.ok(out.permissionDecisionReason.length < 400);
  assert.ok(!out.permissionDecisionReason.includes("\n"));
  return out.permissionDecisionReason;
};

test("a morty at the 5h limit asks for confirmation with both counters", () => {
  const reason = asked(guard(setup({ five: 91, week: 33 })));
  assert.match(reason, /^Quota: no new agent/);
  assert.match(reason, /5h 91 % \(reading \d+ min old\), week 33 %/);
  assert.match(reason, /0 running/);
  assert.match(reason, /resets \(/);
  assert.doesNotMatch(reason, /five_hour_limit|week_target|thresholds/);
});

test("no room left: five_hour_limit 100 still asks for confirmation", () => {
  const fx = setup({ five: 87, week: 10 });
  const reason = asked(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_FIVE_HOUR_LIMIT: "100" } }));
  assert.match(reason, /^Quota: no new agent: 13 points left before the 5h limit/);
  assert.match(reason, /resets \(/);
});

test("a rick with no room for one more agent given the running ones asks for confirmation", () => {
  const fx = setup({ five: 60, week: 10 });
  for (const id of ["a1", "a2"]) fx.acc.agent("proj", id, "microverse:morty", [{ ts: Date.now(), dollars: 1 }], 0);
  const reason = asked(guard(fx, { type: "microverse:rick" }));
  assert.match(reason, /no new agent: 30 points left before the 5h limit, 2 running \(~30 points\) and about 15 for the next/);
  assert.match(reason, /2 running/);
  // The same counters without the running agents leave room.
  assert.equal(guard(setup({ five: 60, week: 10 }), { type: "microverse:rick" }), null);
});

test("T8 the guard counts the agents of any session by transcripts, no live registry", () => {
  const fx = setup({ five: 60, week: 10 });
  for (const id of ["a1", "a2"]) fx.acc.agent("proj", id, "microverse:morty", [{ ts: Date.now(), dollars: 1 }], 60e3, {}, "s1");
  assert.match(asked(guard(fx, { type: "microverse:rick" })), /2 running/);
});

test("5h five points over the limit asks as no more resuming", () => {
  const reason = asked(guard(setup({ five: 96, week: 10 })));
  assert.match(reason, /^Quota: no more resuming agents/);
  assert.doesNotMatch(reason, /no new agent/);
});

test("the week at the target, or three points under it, asks for confirmation", () => {
  assert.match(asked(guard(setup({ five: 10, week: 98 }))), /^Quota: stop/);
  assert.match(asked(guard(setup({ five: 10, week: 95 }))), /^Quota: no new agent \(≥ 95 %\)/);
});

test("council, meeseeks and other agents are not guarded", () => {
  const fx = setup({ five: 96, week: 99 });
  for (const type of ["microverse:council", "microverse:meeseeks", "general-purpose", "Explore"]) assert.equal(guard(fx, { type }), null, type);
});

test("other tools are not guarded; the Task name is", () => {
  const fx = setup({ five: 96, week: 99 });
  assert.equal(guard(fx, { tool: "Bash" }), null);
  assert.equal(guard(fx, { tool: "Read" }), null);
  asked(guard(fx, { tool: "Task" }));
});

test("under every limit with a fresh reading there is no output", () => {
  assert.equal(guard(setup({ five: 20, week: 10 })), null);
});

test("a week above the pacing line allows with the advice as context", () => {
  // Usage was 0 a day before the window began and is 94 % a few hours into it.
  const now = Date.now();
  const reset = now + 6.9 * 24 * HOUR;
  const fx = setup({ five: 20, week: 94, weekReset: 6.9 * 24 * HOUR, extra: [{ periodType: "seven-day", usedFraction: 0, resetAt: reset, observedAt: now - 24 * HOUR }] });
  const out = guard(fx);
  assert.equal(out.permissionDecision, undefined);
  assert.match(out.additionalContext, /^Quota: smooth out: no new agent until the counter drops back under the line\.$/);
});

test("no profile: no output, even at a limit", () => {
  assert.equal(guard(setup({ five: 96, profile: false })), null);
});

test("the payload cwd stands in for CLAUDE_PROJECT_DIR", () => {
  const fx = setup({ five: 96 });
  asked(guard(fx, { projectDir: "" }));
  assert.equal(guard(fx, { projectDir: "", cwd: join(fx.acc.home, "nowhere") }), null);
});

test("no counters file, an unreadable one, or no weekly reading: no output", () => {
  const fx = setup({ five: 96 });
  assert.equal(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_FILE: join(fx.acc.home, "missing.json") } }), null);
  const junk = join(fx.acc.home, "junk.json");
  writeFileSync(junk, "{not json");
  assert.equal(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_FILE: junk } }), null);
  assert.equal(guard(setup({ five: 96, week: null })), null);
});

test("malformed input passes with exit 0", () => {
  const r = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("five_hour_limit option: 95 lets 92 % through, empty or unexpanded means 90", () => {
  // A cost of 2 points per agent leaves room under the raised limit.
  const run = (value) => {
    const fx = setup({ five: 92, week: 10 });
    calibration(fx.acc, 2);
    return guard(fx, { env: { CLAUDE_PLUGIN_OPTION_FIVE_HOUR_LIMIT: value } });
  };
  assert.equal(run("95"), null);
  assert.match(asked(run("")), /^Quota: no new agent/);
  assert.match(asked(run("${user_config.five_hour_limit}")), /^Quota: no new agent/);
  assert.match(asked(run("abc")), /^Quota: no new agent/);
  assert.match(asked(run(undefined)), /^Quota: no new agent/);
});

test("empty week options never become 0", () => {
  const out = guard(setup({ five: 20, week: 10 }), { env: { CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "", CLAUDE_PLUGIN_OPTION_WEEKDAY_RESERVE: "" } });
  assert.equal(out, null);
  asked(guard(setup({ five: 20, week: 60 }), { env: { CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "60" } }));
});

test("the learned cost is used although CLAUDE_PLUGIN_DATA points at a folder without calibration", () => {
  const fx = setup({ five: 91, week: 10 });
  calibration(fx.acc, 11);
  const data = join(fx.acc.home, "empty-data");
  mkdirSync(data);
  assert.match(asked(guard(fx, { env: { CLAUDE_PLUGIN_DATA: data } })), /~11 points for this launch/);
  // Without a calibration the default applies.
  assert.match(asked(guard(setup({ five: 91, week: 10 }))), /~15 points for this launch/);
});

// Every file under `dir` with its size and modification time.
function snapshot(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        const s = statSync(p);
        out.push(`${p} ${s.size} ${s.mtimeMs}`);
      }
    }
  };
  walk(dir);
  return out.sort();
}

test("a stale calibration and status line readings are used and nothing is written", () => {
  const fx = setup({ five: null, week: null });
  const now = Date.now();
  calibration(fx.acc, 11, now - 10 * 24 * HOUR);
  const dir = join(fx.acc.home, ".claude", "microverse", "statusline");
  mkdirSync(dir, { recursive: true });
  const reading = (at, five, week) => ({ v: 1, at, five: { used: five, resetsAt: at + 2 * HOUR }, week: { used: week, resetsAt: at + 48 * HOUR } });
  writeFileSync(join(dir, "live.json"), JSON.stringify(reading(now - MIN, 93, 20)));
  // Expired: orch-quota would prune it, the guard must not.
  writeFileSync(join(dir, "old.json"), JSON.stringify(reading(now - 30 * 24 * HOUR, 10, 10)));
  // An installed status line script that differs from the plugin's, and a
  // history file past its retention: refreshing or pruning would change them.
  const mdir = join(fx.acc.home, ".claude", "microverse");
  writeFileSync(join(mdir, "statusline.js"), "// older copy\n");
  mkdirSync(join(mdir, "statusline-history"), { recursive: true });
  writeFileSync(join(mdir, "statusline-history", "2000-01-01.jsonl"), "");
  const before = snapshot(fx.acc.home);
  const reason = asked(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_FILE: join(fx.acc.home, "missing.json") } }));
  assert.match(reason, /5h 93 %.*week 20 %.*~11 points for this launch/);
  assert.deepEqual(snapshot(fx.acc.home), before);
});

test("a 5h reading 20 minutes old allows with the warning as context; 10 minutes old, nothing", () => {
  const out = guard(setup({ five: 20, week: 10, fiveAge: 20 * MIN }));
  assert.equal(out.permissionDecision, undefined);
  assert.equal(out.additionalContext, "Warning: 5h reading 20 min old; the 5h counter can rise quickly: ask the user for it before launching more than one agent.");
  assert.equal(guard(setup({ five: 20, week: 10, fiveAge: 10 * MIN })), null);
});

test("a stale 5h reading alone does not ask", () => {
  const out = guard(setup({ five: 20, week: 10, fiveAge: 4 * HOUR }));
  assert.equal(out.permissionDecision, undefined);
});

test("quota_mode=off returns before reading any source, even an unreadable counters file", () => {
  const fx = setup({ five: 95, week: 33 });
  // A folder where the counters file should be: reading it fails.
  const bad = join(fx.acc.home, "folder.json");
  mkdirSync(bad);
  // Preload that logs every readFileSync of that path.
  const log = join(fx.acc.home, "reads.log");
  const preload = join(fx.acc.home, "spy.js");
  writeFileSync(
    preload,
    `const fs = require("node:fs"); const real = fs.readFileSync;
fs.readFileSync = function (p, ...a) { if (p === ${JSON.stringify(bad)}) fs.appendFileSync(${JSON.stringify(log)}, "read\\n"); return real.call(this, p, ...a); };`,
  );
  const env = { CLAUDE_PLUGIN_OPTION_QUOTA_FILE: bad, NODE_OPTIONS: `--require ${JSON.stringify(preload.replace(/\\/g, "/"))}` };
  const reads = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  // Control: in auto mode the spy sees the read.
  assert.equal(guard(fx, { env }), null);
  assert.equal(reads(), 1);
  for (const value of ["off", " OFF "]) {
    assert.equal(guard(fx, { env: { ...env, CLAUDE_PLUGIN_OPTION_QUOTA_MODE: value } }), null);
    assert.equal(reads(), 1, `quota_mode ${JSON.stringify(value)} read the file`);
  }
});

test("T10: with quota off (setting, or a marker newer than the readings) a morty passes silently", () => {
  assert.equal(guard(setup({ five: 95, week: 33 }), { env: { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "off" } }), null);
  const fx = setup({ five: 95, week: 33 });
  asked(guard(fx));
  const dir = join(fx.acc.home, ".claude", "microverse");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "quota-mode.json"), JSON.stringify({ v: 1, mode: "off", at: Date.now() + MIN, source: "get_usage" }));
  assert.equal(guard(fx), null);
  // An unknown value is read as auto: the limit still asks.
  asked(guard(setup({ five: 95, week: 33 }), { env: { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "banana" } }));
});

test("empty, unexpanded or unreadable reserve options give the decision of the defaults", () => {
  const withDefaults = (week) => guard(setup({ five: 20, week }));
  for (const week of [10, 76, 99]) {
    const expected = withDefaults(week);
    for (const v of ["", "${user_config.end_reserve}", "abc"]) {
      const env = { CLAUDE_PLUGIN_OPTION_END_RESERVE: v, CLAUDE_PLUGIN_OPTION_END_RESERVE_DAYS: v, CLAUDE_PLUGIN_OPTION_WEEKDAY_RESERVE: v };
      assert.deepEqual(guard(setup({ five: 20, week }), { env }), expected, `${week} ${v}`);
    }
  }
  assert.equal(withDefaults(10), null);
  asked(withDefaults(99));
});

// Calibration with cells: a morty costs 3 points, a council 10 (14 councils for
// 50 mortys), a rick 15.
function cellCalibration(acc) {
  const dir = join(acc.home, ".claude", "microverse");
  mkdirSync(dir, { recursive: true });
  const c = (n, median) => ({ n, median });
  const cal = {
    at: Date.now(),
    ratio5: 1,
    roles: { rick: c(10, 15), morty: c(50, 3), council: c(14, 10) },
    cells: { "rick/opus/high": c(10, 15), "morty/sonnet/medium": c(50, 3), "council/opus/high": c(14, 10) },
  };
  writeFileSync(join(dir, "calibration.json"), JSON.stringify(cal));
}

test("T7 near the limit a morty passes and a rick asks, by the cost of the launch in tool_input", () => {
  // 10 points left: a morty with its review (~6) fits, a rick (15) does not.
  const morty = setup({ five: 80, week: 10 });
  cellCalibration(morty.acc);
  assert.equal(guard(morty, { type: "microverse:morty", input: { model: "sonnet" } }), null);
  // Without model nor effort the role's defaults apply.
  assert.equal(guard(morty, { type: "microverse:morty", input: {} }), null);
  const rick = setup({ five: 80, week: 10 });
  cellCalibration(rick.acc);
  const reason = asked(guard(rick, { type: "microverse:rick", input: { model: "opus" } }));
  assert.match(reason, /no new agent: 10 points left before the 5h limit, about 15 for the next/);
  assert.match(reason, /0 running \(~0 points\), ~15 points for this launch\. Confirm/);
});

test("running agents are counted at their own cost in the hook text", () => {
  const fx = setup({ five: 70, week: 10 });
  cellCalibration(fx.acc);
  fx.acc.agent("proj", "a1", "microverse:rick", [{ ts: Date.now(), dollars: 1 }], 0);
  // One running rick (15) leaves 5 points: a morty (~6) does not fit either.
  const reason = asked(guard(fx, { type: "microverse:morty", input: { model: "sonnet" } }));
  assert.match(reason, /1 running \(~15 points\) and about 6 for the next/);
  assert.match(reason, /1 running \(~15 points\), ~6 points for this launch\./);
  // An agent of another type has no cell: it costs the dearest launch (15), not the morty's.
  const other = setup({ five: 70, week: 10 });
  cellCalibration(other.acc);
  other.acc.agent("proj", "g1", "general-purpose", [{ ts: Date.now(), dollars: 1 }], 0);
  assert.match(asked(guard(other, { type: "microverse:morty", input: { model: "sonnet" } })), /1 running \(~15 points\) and about 6 for the next/);
  // At 60 % the same morty fits next to the rick.
  const ok = setup({ five: 60, week: 10 });
  cellCalibration(ok.acc);
  ok.acc.agent("proj", "a1", "microverse:rick", [{ ts: Date.now(), dollars: 1 }], 0);
  assert.equal(guard(ok, { type: "microverse:morty", input: { model: "sonnet" } }), null);
});

// The same options as bin/orch-quota reads: the settings files when the
// environment gives nothing.
const settingsFile = (fx, options, key = "microverse@test") => {
  mkdirSync(join(fx.acc.home, ".claude"), { recursive: true });
  writeFileSync(join(fx.acc.home, ".claude", "settings.json"), JSON.stringify({ pluginConfigs: { [key]: { options } } }));
};

test("T3 an option only in settings.json is read; the environment beats the file", () => {
  const fx = setup({ five: 91, week: 33 });
  asked(guard(fx));
  settingsFile(fx, { quota_mode: "off" });
  assert.equal(guard(fx), null);
  asked(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "auto" } }));
});

test("T3 a template left by the host counts as not given, so the file is read", () => {
  const fx = setup({ five: 91, week: 33 });
  settingsFile(fx, { quota_mode: "off" });
  assert.equal(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "${user_config.quota_mode}" } }), null);
});

test("T3 a number only in settings.json is read, and the environment beats it", () => {
  const fx = setup({ five: 10, week: 58 });
  assert.equal(guard(fx), null);
  settingsFile(fx, { week_target: 60 });
  assert.match(asked(guard(fx)), /^Quota: no new agent/);
  assert.equal(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "90" } }), null);
});

test("T4 QUOTA_GUARDED_AGENTS replaces the guarded types", () => {
  const fx = setup({ five: 96, week: 99 });
  const env = { QUOTA_GUARDED_AGENTS: "x:y" };
  asked(guard(fx, { type: "x:y", env }));
  assert.equal(guard(fx, { type: "microverse:morty", env }), null);
  asked(guard(fx, { type: "microverse:morty", env: { QUOTA_GUARDED_AGENTS: " a:b , microverse:morty " } }));
});

test("T5 an empty QUOTA_GUARD_REQUIRES guards a project without a profile", () => {
  const fx = setup({ five: 96, week: 99, profile: false });
  assert.equal(guard(fx), null);
  asked(guard(fx, { env: { QUOTA_GUARD_REQUIRES: "" } }));
  const other = setup({ five: 96, week: 99, profile: false });
  writeFileSync(join(other.project, "marker.txt"), "");
  assert.equal(guard(other, { env: { QUOTA_GUARD_REQUIRES: "nope.txt" } }), null);
  asked(guard(other, { env: { QUOTA_GUARD_REQUIRES: "marker.txt" } }));
});

test("settings files that cannot be parsed leave the hook working on the environment", () => {
  const fx = setup({ five: 91, week: 33 });
  mkdirSync(join(fx.acc.home, ".claude"), { recursive: true });
  writeFileSync(join(fx.acc.home, ".claude", "settings.json"), "{ not json");
  asked(guard(fx));
  assert.equal(guard(fx, { env: { CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "off" } }), null);
});
