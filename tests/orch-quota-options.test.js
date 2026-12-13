"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { makeAccount, makeRepo, script: runScript } = require("./helpers.js");

const HOUR = 3600e3;
// APPDATA (Windows) is where orch-quota looks for the extension's readings.
const emptyAppData = mkdtempSync(join(tmpdir(), "microverse-appdata-"));
const CLEAN = {
  APPDATA: emptyAppData,
  CLAUDE_PLUGIN_OPTION_WEEK_TARGET: undefined,
  CLAUDE_PLUGIN_OPTION_END_RESERVE: undefined,
  CLAUDE_PLUGIN_OPTION_WEEKDAY_RESERVE: undefined,
  CLAUDE_PLUGIN_OPTION_END_RESERVE_DAYS: undefined,
  CLAUDE_PLUGIN_OPTION_FIVE_HOUR_LIMIT: undefined,
  CLAUDE_PLUGIN_OPTION_QUOTA_MODE: undefined,
  CLAUDE_PLUGIN_OPTION_QUOTA_FILE: undefined,
  CLAUDE_PLUGIN_OPTION_MAX_AGENTS: undefined,
};

function quotaFile() {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: 0.1, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: 0.1, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

// An account whose user settings set the given options.
function accountWith(options) {
  const acc = makeAccount();
  mkdirSync(join(acc.home, ".claude"), { recursive: true });
  writeFileSync(join(acc.home, ".claude", "settings.json"), JSON.stringify({ pluginConfigs: { "microverse@test": { options } } }));
  return acc;
}

// The JSON of orch-quota run in a project of `acc`, no option flag unless given.
function quota(acc, args = [], env = {}) {
  const r = runScript("orch-quota", ["--json", "--no-write", "--file", quotaFile(), "--running", "0", "--agent-cost", "2", ...args], acc.project("proj-a"), {
    ...acc.env,
    ...CLEAN,
    ...env,
  });
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out.trim().split("\n").at(-1));
}

test("T1 no flag and no variable: the settings file gives the target, source user", () => {
  const out = quota(accountWith({ week_target: 90, five_hour_limit: 80, end_reserve: 20 }));
  assert.equal(out.limits.target, 90);
  assert.equal(out.limits.fiveHour, 80);
  assert.equal(out.limits.reserve, 20);
  assert.equal(out.optionSources.week_target, "user");
  assert.equal(out.optionSources.end_reserve, "user");
  assert.equal(out.optionSources.end_reserve_days, "default");
});

test("T1b the old reserve name in the file is the reserve, and says so", () => {
  const out = quota(accountWith({ weekday_reserve: 12 }));
  assert.equal(out.limits.reserve, 12);
  assert.equal(out.optionSources.end_reserve, "weekday_reserve");
});

test("T2 a flag beats the file and a variable", () => {
  const out = quota(accountWith({ week_target: 90 }), ["--target", "80"], { CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "70" });
  assert.equal(out.limits.target, 80);
  assert.equal(out.optionSources.week_target, "flag");
});

test("T2b a variable beats the file; a template or empty flag counts as not given", () => {
  const acc = accountWith({ week_target: 90, five_hour_limit: 75 });
  const out = quota(acc, ["--five-hour", "${user_config.five_hour_limit}", "--reserve", ""], { CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "70" });
  assert.equal(out.limits.target, 70);
  assert.equal(out.optionSources.week_target, "env");
  assert.equal(out.limits.fiveHour, 75);
  assert.equal(out.optionSources.five_hour_limit, "user");
  assert.equal(out.optionSources.end_reserve, "default");
});

test("T3 CLAUDE_PLUGIN_OPTION_MAX_AGENTS=3 beats max_agents 4 in the file", () => {
  const out = quota(accountWith({ max_agents: 4 }), [], { CLAUDE_PLUGIN_OPTION_MAX_AGENTS: "3" });
  assert.equal(out.maxAgents, 3);
  assert.equal(out.optionSources.max_agents, "env");
});

test("T4 max_agents 4 in the file and nothing else gives 4", () => {
  const out = quota(accountWith({ max_agents: 4 }));
  assert.equal(out.maxAgents, 4);
  assert.equal(out.optionSources.max_agents, "user");
});

test("a non-numeric flag is ignored with a warning and the file applies", () => {
  const out = quota(accountWith({ week_target: 90 }), ["--target", "abc"]);
  assert.equal(out.limits.target, 90);
  assert.equal(out.optionSources.week_target, "user");
  assert.match(out.warnings.join("\n"), /week_target "abc" is not a number/);
});

test("the quota mode of the file applies when neither flag nor variable gives one", () => {
  const acc = accountWith({ quota_mode: " Off " });
  const r = runScript("orch-quota", ["--json", "--no-write", "--running", "0"], acc.project("proj-a"), { ...acc.env, ...CLEAN });
  const out = JSON.parse(r.out.trim().split("\n").at(-1));
  assert.equal(out.mode, "off");
  assert.equal(out.optionSources.quota_mode, "user");
});

test("the text output has an Options line", () => {
  const acc = accountWith({ week_target: 90 });
  const r = runScript("orch-quota", ["--no-write", "--file", quotaFile(), "--running", "0", "--agent-cost", "2"], acc.project("proj-a"), { ...acc.env, ...CLEAN });
  assert.match(r.out, /^Options: week_target user, end_reserve default,/m);
});

test("T5 orch-status --json shows the limits and sources of orch-quota --json for the same HOME", () => {
  const acc = accountWith({ week_target: 91, end_reserve: 17, five_hour_limit: 83, end_reserve_days: 3 });
  const repo = makeRepo({ checks: [] }).dir;
  const file = quotaFile();
  const env = { ...acc.env, ...CLEAN };
  const q = JSON.parse(runScript("orch-quota", ["--json", "--no-write", "--file", file, "--running", "0"], repo, env).out.trim().split("\n").at(-1));
  const s = JSON.parse(runScript("orch-status", ["--json", "--file", file], repo, env).out.trim().split("\n").at(-1));
  assert.deepEqual(s.quota.limits, q.limits);
  assert.deepEqual(q.limits, { target: 91, reserve: 17, reserveDays: 3, fiveHour: 83 });
  assert.equal(s.quota.optionSources.week_target, "user");
  assert.equal(s.quota.optionSources.quota_file, "flag");
});
