"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { bin } = require("./helpers.js");
const { boardQuota } = require("../scripts/board-quota.js");

// Stands in for quoca: does what FAKE says.
const FAKE = `
const mode = process.env.FAKE ?? "ok";
if (mode === "crash") throw new Error("boom \\u001b[31mred");
if (mode === "garbage") { console.log("not json"); process.exit(0); }
if (mode === "list") { console.log("[1]"); process.exit(0); }
if (mode === "silent") process.exit(3);
if (mode === "spaced") { process.stdout.write('{ "v": 1,\\n  "weeks": [], "figure": 1.50 }\\n'); process.exit(0); }
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "error") { console.log(JSON.stringify({ v: 1, error: "no reading" })); process.exit(1); }
else {
  const options = Object.keys(process.env).filter((k) => k.startsWith("CLAUDE_PLUGIN_OPTION_"));
  console.log(JSON.stringify({ v: 1, weeks: [], argv: process.argv.slice(2), options, flags: process.env.MICROVERSE_OPTION_FLAGS ?? null, relayed: process.env.MICROVERSE_QUOCA_RELAYED ?? null }));
}
`;

const temp = (name) => realpathSync.native(mkdtempSync(join(tmpdir(), name)));
function put(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}
function folder(source = FAKE) {
  const root = join(temp("microverse-board-quoca-"), "fake quoca");
  if (source === null) mkdirSync(root, { recursive: true });
  else put(join(root, "bin", "quoca"), source);
  return root;
}

function run(env) {
  const home = env.HOME ?? temp("microverse-home-");
  const r = spawnSync(process.execPath, [bin("orch-board-quota"), "--json"], {
    cwd: temp("microverse-project-"),
    encoding: "utf8",
    env: { ...process.env, MICROVERSE_QUOCA_ROOT: "", ...env, HOME: home, USERPROFILE: home },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// A throwaway home with quoca's marker.
function account(enabled, root) {
  const home = temp("microverse-home-");
  put(join(home, ".claude", "quoca", "quota-plugin.json"), { v: 1, root, at: 1 });
  put(join(home, ".claude", "settings.json"), { enabledPlugins: { "quoca@market": enabled } });
  return home;
}

test("quoca's answer is printed untouched, asked with --json only", () => {
  const answer = run({ MICROVERSE_QUOCA_ROOT: folder() });
  assert.deepEqual(answer.argv, ["--json"]);
  assert.deepEqual(answer.weeks, []);
  // Byte for byte: not parsed and written again.
  const text = boardQuota({ env: { ...process.env, MICROVERSE_QUOCA_ROOT: folder(), FAKE: "spaced" }, project: temp("microverse-project-") });
  assert.equal(text.trim(), '{ "v": 1,\n  "weeks": [], "figure": 1.50 }');
});

test("an enabled quoca found by its marker answers", () => {
  assert.deepEqual(run({ HOME: account(true, folder()) }).argv, ["--json"]);
});

test("the child gets the environment the relay builds", () => {
  const answer = run({
    MICROVERSE_QUOCA_ROOT: folder(),
    CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "50",
    CLAUDE_PLUGIN_OPTION_UNRELATED: "kept",
    MICROVERSE_OPTION_FLAGS: "1",
  });
  assert.deepEqual(answer.options, ["CLAUDE_PLUGIN_OPTION_UNRELATED"]);
  assert.equal(answer.flags, null);
  assert.equal(answer.relayed, "1");
});

test("exit 1 with the error form is an answer", () => {
  assert.deepEqual(run({ MICROVERSE_QUOCA_ROOT: folder(), FAKE: "error" }), { v: 1, error: "no reading" });
});

test("missing: not installed, disabled, broken", () => {
  assert.deepEqual(run({}), { v: 1, missing: "not installed" });
  assert.deepEqual(run({ HOME: account(false, folder()) }), { v: 1, missing: "disabled" });
  assert.deepEqual(run({ HOME: account(true, folder(null)) }), { v: 1, missing: "broken" });
});

test("nothing readable gives the first error line, sanitized", () => {
  const root = folder();
  const failed = (mode) => run({ MICROVERSE_QUOCA_ROOT: root, FAKE: mode }).failed;
  assert.equal(failed("crash"), "Error: boom [31mred");
  assert.equal(failed("garbage"), "unreadable output");
  assert.equal(failed("list"), "unreadable output");
  assert.equal(failed("silent"), "exit 3");
});

test("a quoca that hangs is a timeout", () => {
  const env = { ...process.env, MICROVERSE_QUOCA_ROOT: folder(), FAKE: "hang" };
  assert.deepEqual(JSON.parse(boardQuota({ env, project: temp("microverse-project-"), timeoutMs: 500 })), { v: 1, failed: "timeout" });
});
