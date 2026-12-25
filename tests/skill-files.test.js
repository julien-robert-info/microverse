"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

const dir = join(ROOT, "skills", "orchestration");
const skill = readFileSync(join(dir, "SKILL.md"), "utf8");
const others = readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "SKILL.md");

// The sub-files are read with the Read tool: only SKILL.md gets its
// ${CLAUDE_PLUGIN_ROOT} and ${user_config.*} substituted, so a pointer to a
// missing file, or a file nobody points to, silently loses its text.
test("every sub-file named in SKILL.md exists", () => {
  const named = [...skill.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/orchestration\/([\w.-]+\.md)/g)];
  assert.ok(named.length > 0);
  for (const [, name] of named) assert.ok(existsSync(join(dir, name)), name);
});

test("every sub-file is named in SKILL.md", () => {
  assert.ok(others.length > 0);
  for (const name of others) {
    assert.ok(skill.includes(`\${CLAUDE_PLUGIN_ROOT}/skills/orchestration/${name}`), name);
  }
});

test("sub-files hold no substituted placeholder", () => {
  for (const name of others) {
    const text = readFileSync(join(dir, name), "utf8");
    assert.ok(!text.includes("${CLAUDE_PLUGIN_ROOT}"), name);
    assert.ok(!text.includes("${user_config."), name);
  }
});

// Guard against a rewrite of sessions.md that loses what the tool refuses or
// what the parent cannot read back.
test("sessions.md names the parameters and limits that matter", () => {
  const text = readFileSync(join(dir, "sessions.md"), "utf8");
  for (const word of ["mcp__ccd_session__start_session", "ToolSearch", "user_asked", "use_worktree", "model", "400 characters", "SendMessage", "list_sessions", "stop_session"]) {
    assert.ok(text.includes(word), word);
  }
});

test("inbox.md exists, is named in SKILL.md and says how to acknowledge", () => {
  assert.ok(existsSync(join(dir, "inbox.md")));
  assert.ok(skill.includes("${CLAUDE_PLUGIN_ROOT}/skills/orchestration/inbox.md"));
  const text = readFileSync(join(dir, "inbox.md"), "utf8");
  for (const word of ["orch-inbox ack", "answer", "answered-questions.md", "never an agreement"]) assert.ok(text.includes(word), word);
});

test("T7: the hub skill exists, names what it must and launches no agent", () => {
  const file = join(ROOT, "skills", "hub", "SKILL.md");
  assert.ok(existsSync(file));
  const text = readFileSync(file, "utf8");
  assert.match(text, /^---\nname: hub\n/);
  for (const word of ["user_asked", "list_sessions", "orch-inbox", "orch-hub", "mcp__ccd_session_mgmt__detach_session", "ToolSearch", "SendMessage"]) {
    assert.ok(text.includes(word), word);
  }
  assert.ok(!text.includes("Agent("), "no Agent( call");
  assert.ok(!/[A-Za-z]:[\\/]Users|\/home\//.test(text), "no personal path");
});

test("sessions.md has a short section for sessions opened by a hub, pointing at the hub skill", () => {
  const text = readFileSync(join(dir, "sessions.md"), "utf8");
  const section = text.split(/^## 10\. Opened by a hub\n/m)[1];
  assert.ok(section, "## 10. Opened by a hub");
  assert.ok(section.trim().split("\n").length <= 5);
  assert.ok(section.includes("skills/hub/SKILL.md"));
  for (let n = 1; n <= 9; n++) assert.match(text, new RegExp(`^## ${n}\\. `, "m"));
});

test("SKILL.md keeps its numbered sections 1 to 8", () => {
  for (let n = 1; n <= 8; n++) {
    assert.match(skill, new RegExp(`^## ${n}\\. `, "m"), `## ${n}.`);
  }
});

const shortCircuit = () => readFileSync(join(dir, "short-circuit.md"), "utf8");

test("T1: SKILL.md points to short-circuit.md and the file exists", () => {
  assert.ok(skill.includes("${CLAUDE_PLUGIN_ROOT}/skills/orchestration/short-circuit.md"));
  assert.ok(existsSync(join(dir, "short-circuit.md")));
});

test("T2: short-circuit.md states the five entry conditions and the switch limits", () => {
  const text = shortCircuit();
  const entry = text.split(/^## Entry\n/m)[1]?.split(/^## /m)[0] ?? "";
  assert.equal([...entry.matchAll(/^\d\. /gm)].length, 5);
  for (const word of [/at most 4 rules/i, /risky zone/i, /at most 3 code files/i, /git revert/, /mission in progress/i]) assert.match(entry, word);
  const switching = text.split(/^## Switching to the full circuit\n/m)[1] ?? "";
  for (const limit of [/100 lines/, /3 code\s+files/, /60 tool calls/, /second send-back/]) assert.match(switching, limit);
});

test("T3: morty stops only on the marker the orchestrator writes", () => {
  const morty = readFileSync(join(ROOT, "agents", "morty.md"), "utf8");
  const marker = shortCircuit().match(/first line is `([^`]+)`/)?.[1];
  assert.equal(marker, "Short circuit");
  const paragraph = morty.split("\n\n").find((p) => p.includes(`first line is \`${marker}\``));
  assert.ok(paragraph, "paragraph tied to the marker");
  for (const limit of [/100 lines/, /3 code files/, /60 tool calls/, /Any other\s+brief/]) assert.match(paragraph, limit);
});
