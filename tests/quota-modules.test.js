"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");

const quotaDir = join(__dirname, "..", "scripts", "quota");
const MODULES = ["readings", "mode", "pace", "events"];

test("each quota module loads alone without loading orch-lib.js", () => {
  for (const name of MODULES) {
    const script = `require(${JSON.stringify(join(quotaDir, name + ".js"))});
      const loaded = Object.keys(require.cache).filter((f) => /orch-lib\\.js$/.test(f));
      process.stdout.write(JSON.stringify(loaded));`;
    const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
    assert.strictEqual(r.status, 0, `${name}: ${r.stderr}`);
    assert.deepStrictEqual(JSON.parse(r.stdout), [], `${name} loaded orch-lib.js`);
  }
});

test("orch-lib re-exports every moved name as the module's own value", () => {
  const lib = require("../scripts/orch-lib.js");
  for (const name of MODULES) {
    const mod = require(join(quotaDir, name + ".js"));
    assert.ok(Object.keys(mod).length > 0, name);
    for (const [key, value] of Object.entries(mod)) {
      assert.ok(key in lib, `${name}.${key} is not exported by orch-lib`);
      assert.strictEqual(lib[key], value, `${name}.${key}`);
    }
  }
});
