"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { bin } = require("./helpers.js");
const { boardQuota } = require("../scripts/board-quota.js");
const { quoca } = require("../scripts/quoca-bridge.js");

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

const ASKED = ["--json", "--weeks", "52"];

test("quoca's answer is printed untouched, asked for 52 weeks", () => {
  const answer = run({ MICROVERSE_QUOCA_ROOT: folder() });
  assert.deepEqual(answer.argv, ASKED);
  assert.deepEqual(answer.weeks, []);
  // Byte for byte: not parsed and written again.
  const text = boardQuota({ env: { ...process.env, MICROVERSE_QUOCA_ROOT: folder(), FAKE: "spaced" }, project: temp("microverse-project-") });
  assert.equal(text.trim(), '{ "v": 1,\n  "weeks": [], "figure": 1.50 }');
});

test("an enabled quoca found by its marker answers", () => {
  assert.deepEqual(run({ HOME: account(true, folder()) }).argv, ASKED);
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

// A home with or without quoca's marker, and with what the user's settings say
// about it (undefined: nothing).
function home({ marker, enabled, root }) {
  const dir = temp("microverse-home-");
  if (marker) put(join(dir, ".claude", "quoca", "quota-plugin.json"), { v: 1, root, at: 7 });
  if (enabled !== undefined) put(join(dir, ".claude", "settings.json"), { enabledPlugins: { "quoca@market": enabled } });
  return dir;
}

const CASES = [
  { name: "never installed", marker: false, enabled: undefined, missing: "not installed", setting: "absent" },
  { name: "uninstalled after use", marker: true, enabled: undefined, missing: "not installed", setting: "absent" },
  { name: "disabled", marker: true, enabled: false, missing: "disabled", setting: "off" },
  { name: "installed, not loaded yet", marker: false, enabled: true, missing: "not started", setting: "on" },
  { name: "folder gone", marker: true, enabled: true, gone: true, missing: "broken", setting: "on" },
];

for (const c of CASES) {
  test(`past weeks missing, ${c.name}: ${c.missing}`, () => {
    const root = folder(c.gone ? null : FAKE);
    const dir = home({ ...c, root });
    assert.deepEqual(run({ HOME: dir }), { v: 1, missing: c.missing });

    const { state, root: found, at, enabled, setting } = quoca({ home: dir, project: temp("microverse-project-"), env: {} });
    assert.deepEqual(
      { state, root: found, at, enabled },
      {
        state: c.gone ? "broken" : "off",
        root: c.marker ? root : null,
        at: c.marker ? 7 : null,
        enabled: c.marker ? c.enabled === true : null,
      },
    );
    assert.equal(setting, c.setting);
  });
}

test("the project's settings rank over the user's, and an unreadable file reads as disabled", () => {
  for (const marker of [true, false]) {
    for (const content of [{ enabledPlugins: { "quoca@other": false } }, "{ not json"]) {
      const dir = home({ marker, enabled: true, root: folder() });
      const project = temp("microverse-project-");
      put(join(project, ".claude", "settings.json"), content);
      const env = { ...process.env, MICROVERSE_QUOCA_ROOT: "", HOME: dir, USERPROFILE: dir };
      const r = spawnSync(process.execPath, [bin("orch-board-quota"), "--json"], { cwd: project, encoding: "utf8", env });
      assert.deepEqual(JSON.parse(r.stdout), { v: 1, missing: "disabled" }, r.stderr);
    }
  }
});

test("the override says nothing of the settings", () => {
  assert.equal(quoca({ env: { MICROVERSE_QUOCA_ROOT: folder() } }).setting, null);
});
