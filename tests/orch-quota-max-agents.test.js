"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { makeAccount, script } = require("./helpers.js");

const HOUR = 3600e3;

// Both counters read now, in a weekly window that resets in two days.
function quotaFile(week, five) {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: week, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: five, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

// JSON answer of orch-quota on a throwaway account; the environment option is
// cleared unless given.
function run(args, env = {}, file = null) {
  const acc = makeAccount();
  const r = script("orch-quota", [...(file ? ["--file", file] : []), "--json", "--no-write", ...args], acc.project("proj-a"), {
    ...acc.env,
    CLAUDE_PLUGIN_OPTION_MAX_AGENTS: undefined,
    CLAUDE_PLUGIN_OPTION_QUOTA_MODE: undefined,
    ...env,
  });
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out.trim().split("\n").at(-1));
}

test("T1 off: 0, 1 and 2 running agents leave room for 2, 1 and 0", () => {
  for (const [running, more] of [[0, 2], [1, 1], [2, 0]]) {
    const out = run(["--mode", "off", "--running", String(running)]);
    assert.equal(out.mode, "off");
    assert.equal(out.maxAgents, 2);
    assert.equal(out.running.total, running);
    assert.equal(out.advice.more, more);
    assert.equal(out.advice.text, `no quota: at most 2 agents (${running} running)`);
  }
});

test("T2 off: --max-agents 3 raises the ceiling, more than the ceiling running leaves 0", () => {
  assert.equal(run(["--mode", "off", "--running", "1", "--max-agents", "3"]).advice.more, 2);
  assert.equal(run(["--mode", "off", "--running", "5"]).advice.more, 0);
});

test("T3 auto: pacing that allows 3 agents is cut to the ceiling of 2", () => {
  const file = quotaFile(0.1, 0.1);
  const free = run(["--running", "0", "--agent-cost", "2", "--max-agents", "5"], {}, file);
  assert.equal(free.advice.more, 3, "without the ceiling the pace allows 3");
  const capped = run(["--running", "0", "--agent-cost", "2"], {}, file);
  assert.equal(capped.maxAgents, 2);
  assert.equal(capped.advice.level, free.advice.level);
  assert.equal(capped.advice.more, 2);
  const one = run(["--running", "1", "--agent-cost", "2"], {}, file);
  assert.equal(one.advice.more, 1);
});

test("T4 auto: a ceiling reached keeps the level and says so", () => {
  const file = quotaFile(0.1, 0.1);
  const free = run(["--running", "2", "--agent-cost", "2", "--max-agents", "5"], {}, file);
  assert.ok(free.advice.more > 0);
  const out = run(["--running", "2", "--agent-cost", "2"], {}, file);
  assert.equal(out.advice.more, 0);
  assert.equal(out.advice.level, free.advice.level);
  assert.equal(out.advice.text, "at most 2 agents, 2 running");
});

test("T5 auto: smooth out stays 0 with its own text", () => {
  const out = run(["--running", "0", "--agent-cost", "2", "--reserve", "0", "--reserve-days", "0"], {}, quotaFile(0.9, 0.1));
  assert.equal(out.advice.level, "smooth");
  assert.equal(out.advice.more, 0);
  assert.match(out.advice.text, /^smooth out/);
});

test("T6 an invalid --max-agents (0, abc, 1.5, -2) reads as 2 with a warning, in both modes", () => {
  for (const bad of ["0", "abc", "1.5", "-2"]) {
    const off = run(["--mode", "off", "--running", "0", "--max-agents", bad]);
    assert.equal(off.maxAgents, 2, bad);
    assert.equal(off.advice.more, 2, bad);
    assert.match(off.warnings.join("\n"), /max_agents/, bad);
    const auto = run(["--running", "0", "--agent-cost", "2", "--max-agents", bad], {}, quotaFile(0.1, 0.1));
    assert.equal(auto.maxAgents, 2, bad);
    assert.match(auto.warnings.join("\n"), /max_agents/, bad);
  }
});

test("T7 the environment option is used when --max-agents is missing, empty or unexpanded; the flag wins", () => {
  const env = { CLAUDE_PLUGIN_OPTION_MAX_AGENTS: "4" };
  for (const args of [[], ["--max-agents", ""], ["--max-agents", "${user_config.max_agents}"]]) {
    const out = run(["--mode", "off", "--running", "1", ...args], env);
    assert.equal(out.maxAgents, 4);
    assert.equal(out.advice.more, 3);
    assert.equal(out.warnings, undefined);
  }
  assert.equal(run(["--mode", "off", "--running", "0", "--max-agents", "3"], env).maxAgents, 3);
  assert.equal(run(["--mode", "off", "--running", "0"], { CLAUDE_PLUGIN_OPTION_MAX_AGENTS: "zero" }).maxAgents, 2);
});

test("T8 the text shows a Max agents line in both modes", () => {
  const acc = makeAccount();
  const off = script("orch-quota", ["--mode", "off", "--running", "1", "--max-agents", "3", "--no-write"], acc.project("proj-a"), acc.env);
  assert.match(off.out, /^Max agents: 3$/m);
  assert.match(off.out, /^Advice: no quota: at most 3 agents \(1 running\)$/m);
  const auto = script("orch-quota", ["--file", quotaFile(0.1, 0.1), "--running", "0", "--agent-cost", "2", "--no-write"], acc.project("proj-a"), acc.env);
  assert.match(auto.out, /^Max agents: 2$/m);
});
