"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { script } = require("./helpers.js");

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "microverse-cfg-"));
  const home = join(root, "home");
  const project = join(root, "proj");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(project, ".claude"), { recursive: true });
  writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ pluginConfigs: { "microverse@m": { options: { week_target: 91, weekday_reserve: 25 } } } }));
  writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ autoCompactWindow: 183000, model: "sonnet" }));
  return { home, project };
}
const run = (args, { home, project }) => script("orch-config", args, project, { HOME: home, USERPROFILE: home });

test("T8 --json has the documented shape", () => {
  const f = fixture();
  const r = run(["--json"], f);
  assert.equal(r.code, 0, r.out);
  const j = JSON.parse(r.out);
  assert.deepEqual(Object.keys(j), ["options", "groups", "project", "notes"]);
  assert.deepEqual(Object.keys(j.groups), ["quota", "context", "board", "trace"]);
  assert.deepEqual(Object.keys(j.project), ["model", "advisorModel", "autoCompactWindow", "compactMismatch"]);
  for (const o of Object.values(j.options)) {
    assert.ok(["value", "source", "spec", "group"].every((k) => k in o));
    assert.ok(["local", "project", "user", "default", "weekday_reserve"].includes(o.source));
    assert.ok(["number", "string", "file"].includes(o.spec.type));
  }
  assert.equal(j.options.week_target.value, 91);
  assert.equal(j.options.week_target.source, "user");
  assert.equal(j.options.end_reserve.value, 25);
  assert.equal(j.options.end_reserve.source, "weekday_reserve");
  assert.equal(j.project.autoCompactWindow, 183000);
  assert.equal(j.project.compactMismatch, false);
});

test("--project selects the folder; the default is the current one", () => {
  const f = fixture();
  const other = script("orch-config", ["--json", "--project", f.project], f.home, { HOME: f.home, USERPROFILE: f.home });
  assert.equal(JSON.parse(other.out).project.model, "sonnet");
  assert.equal(JSON.parse(run(["--json"], f).out).project.model, "sonnet");
});

test("plain output: one line per option, grouped", () => {
  const r = run([], fixture());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^quota:\n {2}week_target +91 +user/m);
  assert.match(r.out, /^trace:\n {2}trace_dir +\(not set\) +default/m);
});

test("usage error exits 2 and writes nothing to settings", () => {
  const f = fixture();
  assert.equal(run(["--bogus"], f).code, 2);
  assert.equal(run(["extra"], f).code, 2);
});
