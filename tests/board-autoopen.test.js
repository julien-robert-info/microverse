"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("plugin.json declares board_autoopen as a three-value selector", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(__dirname, "..", ".claude-plugin", "plugin.json"), "utf8"),
  );
  const field = manifest.userConfig.board_autoopen;
  assert.equal(field.type, "string");
  assert.equal(field.default, "desktop");
  assert.deepEqual(field.options, ["desktop", "always", "off"]);
});
