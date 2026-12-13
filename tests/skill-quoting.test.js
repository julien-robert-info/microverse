"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

const skill = (name) => readFileSync(join(ROOT, "skills", name, "SKILL.md"), "utf8");

// A plugin option or the command's arguments are substituted into the text
// before the model writes the command: with single quotes around the value, an
// apostrophe in it closes the quote early unless the model is told to escape it.
test("every skill that quotes a substituted value tells how to write an apostrophe", () => {
  const status = skill("status");
  assert.ok(status.includes("'$ARGUMENTS'"));
  assert.ok(status.includes("`'\\''`"), "status: no apostrophe rule");
  // The scripts read the options themselves: no skill quotes one.
  for (const name of ["status", "orchestration"]) assert.equal(/'\$\{user_config\./.test(skill(name)), false, name);
});
