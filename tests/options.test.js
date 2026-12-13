"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { readOptions } = require("../scripts/options.js");

const manifest = require("../.claude-plugin/plugin.json");

// A throwaway home and project; `files` maps "home" or "project" paths to content.
function setup(files = {}) {
  const root = mkdtempSync(join(tmpdir(), "microverse-opt-"));
  const home = join(root, "home");
  const project = join(root, "proj");
  mkdirSync(home);
  mkdirSync(project);
  const where = { user: [home, "settings.json"], project: [project, "settings.json"], local: [project, "settings.local.json"] };
  for (const [scope, content] of Object.entries(files)) {
    const [dir, name] = where[scope];
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return { home, project };
}
const cfg = (options, key = "microverse@catalog") => ({ pluginConfigs: { [key]: { options } } });
const read = (files) => readOptions({ ...setup(files), manifest });

test("T1 nothing set: defaults of plugin.json with source default", () => {
  const r = read({});
  for (const [name, o] of Object.entries(r.options)) {
    assert.equal(o.source, "default", name);
    assert.equal(o.value, manifest.userConfig[name]?.default ?? (name === "end_reserve" ? 30 : null), name);
  }
  assert.equal(r.options.week_target.value, manifest.userConfig.week_target.default);
  assert.equal(r.options.week_target.spec.max, manifest.userConfig.week_target.max);
  assert.deepEqual(r.notes, []);
});

test("T2 user file only: values and source user", () => {
  const r = read({ user: cfg({ week_target: 80, max_agents: 4 }) });
  assert.equal(r.options.week_target.value, 80);
  assert.equal(r.options.week_target.source, "user");
  assert.ok(r.options.week_target.file.endsWith("settings.json"));
  assert.equal(r.options.max_agents.value, 4);
  assert.equal(r.options.five_hour_limit.source, "default");
});

test("T3 local beats project beats user; an invalid local value falls to the next file", () => {
  const r = read({ user: cfg({ week_target: 70, max_agents: 3, five_hour_limit: 60 }), project: cfg({ week_target: 75, max_agents: 5 }), local: cfg({ week_target: 85, max_agents: 0 }) });
  assert.equal(r.options.week_target.value, 85);
  assert.equal(r.options.week_target.source, "local");
  assert.equal(r.options.max_agents.value, 5);
  assert.equal(r.options.max_agents.source, "project");
  assert.equal(r.options.five_hour_limit.source, "user");
});

test("T4 unusable values are not set, with one note naming the file", () => {
  const bad = { week_target: 101, five_hour_limit: "abc", end_reserve_days: "${user_config.end_reserve_days}", max_agents: "", board_autoopen: "sometimes", quota_mode: "maybe", trace_dir: "${user_config.trace_dir}" };
  const { home, project } = setup({ user: cfg(bad) });
  const r = readOptions({ home, project, manifest });
  for (const name of Object.keys(bad)) {
    assert.equal(r.options[name].source, "default", name);
    assert.equal(r.notes.filter((n) => n.includes(` ${name} `) && n.includes("settings.json")).length, 1, name);
  }
});

test("T4b numeric strings are accepted, quota_mode ignores case and spaces", () => {
  const r = read({ user: cfg({ week_target: "98", quota_mode: " Off " }) });
  assert.equal(r.options.week_target.value, 98);
  assert.equal(r.options.quota_mode.value, "off");
  assert.deepEqual(r.options.quota_mode.spec.options, ["auto", "off"]);
});

test("T5 end reserve: weekday_reserve alone, end_reserve wins, neither", () => {
  let r = read({ user: cfg({ weekday_reserve: 40 }) });
  assert.equal(r.options.end_reserve.value, 40);
  assert.equal(r.options.end_reserve.source, "weekday_reserve");
  r = read({ user: cfg({ weekday_reserve: 30 }) });
  assert.equal(r.options.end_reserve.value, 30);
  assert.equal(r.options.end_reserve.source, "weekday_reserve");
  r = read({ user: cfg({ weekday_reserve: 40, end_reserve: 20 }) });
  assert.equal(r.options.end_reserve.value, 20);
  assert.equal(r.options.end_reserve.source, "user");
  r = read({});
  assert.equal(r.options.end_reserve.value, 30);
  assert.equal(r.options.end_reserve.source, "default");
});

test("T6 unreadable files: a note each, no exception", () => {
  const r = read({ user: "{ nope", project: "", local: "﻿" + JSON.stringify(cfg({ week_target: 50 })) });
  assert.equal(r.notes.length, 3);
  assert.ok(r.notes.some((n) => n.includes("BOM")));
  assert.equal(r.options.week_target.source, "default");
});

test("T7 compactMismatch when autoCompactWindow differs from compact_window + 33000", () => {
  let r = read({ local: { autoCompactWindow: 183000 } });
  assert.equal(r.project.compactMismatch, false);
  r = read({ local: { autoCompactWindow: 183000, model: "sonnet" }, user: cfg({ compact_window: 200000 }) });
  assert.equal(r.project.compactMismatch, true);
  assert.equal(r.project.model, "sonnet");
  r = read({ user: cfg({ compact_window: 200000 }), project: { autoCompactWindow: 233000 } });
  assert.equal(r.project.compactMismatch, false);
  assert.equal(read({}).project.compactMismatch, false);
});

test("a plugin key from another catalog is read, another plugin's is not", () => {
  const r = read({ user: { pluginConfigs: { "other@x": { options: { week_target: 10 } }, "microverse@local": { options: { max_agents: 6 } } } } });
  assert.equal(r.options.week_target.source, "default");
  assert.equal(r.options.max_agents.value, 6);
});

test("project equal to home reads the file once", () => {
  const { home } = setup({ user: cfg({ week_target: "x" }) });
  const r = readOptions({ home, project: home, manifest });
  assert.equal(r.notes.length, 1);
});

test("groups follow the brief", () => {
  const r = read({});
  assert.deepEqual(r.groups, {
    quota: ["week_target", "end_reserve", "end_reserve_days", "weekday_reserve", "five_hour_limit", "quota_mode", "quota_file", "max_agents"],
    context: ["compact_window"],
    board: ["board_autoopen"],
    trace: ["trace_dir"],
  });
});
