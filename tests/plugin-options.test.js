"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { readGroups, resolveOption } = require("../scripts/plugin-options.js");

const manifest = { userConfig: { alpha: { type: "number", default: 1, min: 0 }, beta: { type: "string", default: "b" } } };
const groups = { g: ["alpha", "beta"] };

function home(configs) {
  const dir = mkdtempSync(join(tmpdir(), "plugin-options-"));
  mkdirSync(join(dir, ".claude"), { recursive: true });
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ pluginConfigs: configs }));
  return dir;
}

test("T2 the prefix is a parameter: autre@ reads autre@x and ignores microverse@x", () => {
  const dir = home({ "microverse@x": { options: { alpha: 5 } }, "autre@x": { options: { alpha: 7, beta: "z" } } });
  const other = readGroups({ home: dir, project: join(dir, "p"), manifest, prefix: "autre@", groups });
  assert.equal(other.options.alpha.value, 7);
  assert.equal(other.options.beta.value, "z");
  assert.equal(other.options.alpha.source, "user");
  const mine = readGroups({ home: dir, project: join(dir, "p"), manifest, prefix: "microverse@", groups });
  assert.equal(mine.options.alpha.value, 5);
  assert.equal(mine.options.beta.source, "default");
});

test("resolveOption: flag, then environment, then the read value", () => {
  const dir = home({ "autre@x": { options: { alpha: 7 } } });
  const read = readGroups({ home: dir, project: join(dir, "p"), manifest, prefix: "autre@", groups });
  assert.deepEqual(resolveOption("alpha", { flag: 3, env: "4", read }), { value: 3, source: "flag", notes: [] });
  assert.equal(resolveOption("alpha", { env: ["", "${user_config.alpha}", "4"], read }).value, 4);
  assert.equal(resolveOption("alpha", { read }).source, "user");
});

test("T6 no module of scripts/quota requires orch-lib.js or scripts/options.js", () => {
  for (const f of ["readings.js", "mode.js", "pace.js", "options.js"]) {
    const text = readFileSync(join(__dirname, "..", "scripts", "quota", f), "utf8");
    const required = [...text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    for (const r of required) {
      assert.ok(r.startsWith("node:") || /^\.\/(readings|mode|pace)\.js$/.test(r) || (f === "options.js" && r === "../plugin-options.js") || (f === "mode.js" && r === "../statusline.js"), `${f} requires ${r}`);
    }
  }
});

test("plugin-options.js names no option and no plugin", () => {
  const text = readFileSync(join(__dirname, "..", "scripts", "plugin-options.js"), "utf8");
  assert.doesNotMatch(text, /microverse|quota|week_target|end_reserve|max_agents/);
});
