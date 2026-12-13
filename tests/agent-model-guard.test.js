"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

const HOOK = join(ROOT, "scripts", "agent-model-guard.js");

const runRaw = (input) => spawnSync(process.execPath, [HOOK], { input, encoding: "utf8" });
const launch = (subagent_type, model, tool_name = "Agent") => {
  const tool_input = { subagent_type, description: "x", prompt: "y" };
  if (model !== undefined) tool_input.model = model;
  const r = runRaw(JSON.stringify({ hook_event_name: "PreToolUse", tool_name, tool_input }));
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};

test("every allowed combination passes", () => {
  const allowed = [
    ["rick", "opus"],
    ["rick", "sonnet"],
    ["morty", "sonnet"],
    ["council", "opus"],
    ["meeseeks", "haiku"],
    ["meeseeks", "sonnet"],
  ];
  for (const [role, model] of allowed) assert.equal(launch(`microverse:${role}`, model), null, `${role} ${model}`);
});

test("a combination outside the table is denied with the allowed models", () => {
  const out = launch("microverse:morty", "haiku");
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason, /sonnet/);
  assert.doesNotMatch(out.permissionDecisionReason, /opus/);

  assert.equal(launch("microverse:council", "sonnet").permissionDecision, "deny");
  assert.equal(launch("microverse:meeseeks", "opus").permissionDecision, "deny");
});

test("a missing model is denied", () => {
  const out = launch("microverse:rick", undefined);
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason, /opus, sonnet/);
});

test("other agent types and unknown microverse roles pass", () => {
  assert.equal(launch("general-purpose", undefined), null);
  assert.equal(launch("general-purpose", "haiku"), null);
  assert.equal(launch("Explore", "opus"), null);
  assert.equal(launch("microverse:unknown", undefined), null);
  assert.equal(launch(undefined, undefined), null);
});

test("malformed or empty input passes with exit 0", () => {
  for (const input of ["", "not json", "null", "[]", '{"tool_name":"Agent"}', '{"tool_name":"Agent","tool_input":"x"}']) {
    const r = runRaw(input);
    assert.equal(r.status, 0, input);
    assert.equal(r.stdout, "", input);
  }
});

test("the Task tool name behaves as Agent", () => {
  assert.equal(launch("microverse:morty", "haiku", "Task").permissionDecision, "deny");
  assert.equal(launch("microverse:morty", "sonnet", "Task"), null);
  assert.equal(launch("microverse:morty", "haiku", "Bash"), null);
});

// Organisation file (.claude/orchestration/organisation.json).
const { mkdirSync, writeFileSync } = require("node:fs");
const { makeRepo } = require("./helpers.js");

const ROLES = { rick: ["opus", "sonnet"], morty: ["sonnet"], council: ["opus"], meeseeks: ["haiku", "sonnet"] };
const MODELS = ["haiku", "sonnet", "opus"];

function withOrganisation(content) {
  const { dir, wt } = makeRepo({});
  writeFileSync(join(dir, ".claude", "orchestration", "organisation.json"), typeof content === "string" ? content : JSON.stringify(content));
  return { dir, wt };
}
const launchIn = (cwd, role, model) => {
  const payload = { hook_event_name: "PreToolUse", tool_name: "Agent", cwd, tool_input: { subagent_type: `microverse:${role}`, description: "x", prompt: "y", model } };
  const r = runRaw(JSON.stringify(payload));
  assert.equal(r.status, 0);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : null;
};

test("T1: without an organisation file the four roles decide as the defaults", () => {
  const { dir } = makeRepo({});
  for (const [role, ok] of Object.entries(ROLES)) {
    for (const m of MODELS) assert.equal(launchIn(dir, role, m)?.permissionDecision ?? "allow", ok.includes(m) ? "allow" : "deny", `${role} ${m}`);
  }
});

test("T2: council [] is refused with the organisation's name, other roles unchanged", () => {
  const { dir } = withOrganisation({ name: "O2", models: { council: [] } });
  const out = launchIn(dir, "council", "opus");
  assert.equal(out.permissionDecision, "deny");
  assert.match(out.permissionDecisionReason, /"O2"/);
  assert.match(out.permissionDecisionReason, /council/);
  assert.equal(launchIn(dir, "morty", "sonnet"), null);
  assert.equal(launchIn(dir, "morty", "haiku").permissionDecision, "deny");
  assert.equal(launchIn(dir, "meeseeks", "haiku"), null);
});

test("a models list replaces the role's defaults", () => {
  const { dir } = withOrganisation({ name: "Wide", models: { morty: ["opus", "haiku"], council: ["sonnet"] } });
  assert.equal(launchIn(dir, "morty", "opus"), null);
  assert.equal(launchIn(dir, "morty", "haiku"), null);
  assert.equal(launchIn(dir, "morty", "sonnet").permissionDecision, "deny");
  assert.equal(launchIn(dir, "council", "sonnet"), null);
  assert.equal(launchIn(dir, "council", "opus").permissionDecision, "deny");
  assert.match(launchIn(dir, "council", "opus").permissionDecisionReason, /"Wide"/);
});

test("T3: an invalid organisation file never blocks: the defaults apply", () => {
  for (const bad of ["{ not json", "[]", JSON.stringify({ models: { council: "opus" } }), JSON.stringify({ models: { council: ["gpt"] } }), JSON.stringify({ models: { boss: [] } }), JSON.stringify({ review: "sometimes" }), JSON.stringify({ models: { council: [] }, extra: 1 })]) {
    const { dir } = withOrganisation(bad);
    assert.equal(launchIn(dir, "council", "opus"), null, bad);
    assert.equal(launchIn(dir, "council", "sonnet").permissionDecision, "deny", bad);
  }
  const { dir } = makeRepo({});
  mkdirSync(join(dir, ".claude", "orchestration", "organisation.json"));
  assert.equal(launchIn(dir, "council", "opus"), null, "a directory in place of the file");
});

test("T4: from a worktree the file of the main worktree is read", () => {
  const { dir, wt } = withOrganisation({ name: "Main", models: { council: [] } });
  assert.equal(launchIn(wt, "council", "opus").permissionDecision, "deny");
  // A file only in the worktree is not read.
  const other = makeRepo({});
  writeFileSync(join(other.wt, ".claude", "orchestration", "organisation.json"), JSON.stringify({ models: { council: [] } }));
  assert.equal(launchIn(other.wt, "council", "opus"), null);
  assert.ok(dir);
});
