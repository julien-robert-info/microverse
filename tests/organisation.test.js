"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { allowedModels, loadOrganisation, organisationLine } = require("../scripts/orch-lib.js");

function project(content) {
  const dir = mkdtempSync(join(tmpdir(), "microverse-org-"));
  if (content !== undefined) {
    mkdirSync(join(dir, ".claude", "orchestration"), { recursive: true });
    writeFileSync(join(dir, ".claude", "orchestration", "organisation.json"), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}

test("no file: no organisation and no error", () => {
  assert.deepEqual(loadOrganisation(project()), { organisation: null, error: null });
});

test("a valid file is returned with its defaults filled in", () => {
  const { organisation, error } = loadOrganisation(project({ name: "O2", models: { council: [], morty: ["sonnet", "sonnet", "opus"] }, review: "never" }));
  assert.equal(error, null);
  assert.deepEqual(organisation, { name: "O2", models: { council: [], morty: ["sonnet", "opus"] }, review: "never" });
  assert.deepEqual(loadOrganisation(project({})).organisation, { name: "organisation", models: {}, review: "risky" });
});

test("an invalid file gives an error and no organisation", () => {
  for (const bad of ["", "{", "null", '"x"', "[]", { name: "" }, { name: 3 }, { review: "often" }, { models: [] }, { models: { rick: ["gpt"] } }, { models: { rick: "opus" } }, { models: { cto: [] } }, { effort: "high" }]) {
    const r = loadOrganisation(project(bad));
    assert.equal(r.organisation, null, JSON.stringify(bad));
    assert.match(r.error, /organisation file/, JSON.stringify(bad));
  }
});

test("allowedModels: a role cited replaces, a role not cited keeps its defaults", () => {
  const { organisation } = loadOrganisation(project({ models: { rick: ["haiku"], morty: [] } }));
  assert.deepEqual(allowedModels("rick", organisation), ["haiku"]);
  assert.deepEqual(allowedModels("morty", organisation), []);
  assert.deepEqual(allowedModels("council", organisation), ["opus"]);
  assert.deepEqual(allowedModels("meeseeks", null), ["haiku", "sonnet"]);
});

test("organisationLine names the policy and what changes", () => {
  const line = (c) => organisationLine(loadOrganisation(project(c)));
  assert.equal(line(undefined), null);
  assert.equal(line({ name: "O2", review: "never", models: { council: [] } }), "organisation O2: review never, council disabled");
  assert.equal(line({ name: "W", models: { morty: ["opus"], rick: ["opus", "sonnet"] } }), "organisation W: review risky, morty opus");
  assert.match(line("{"), /^organisation file invalid, defaults apply/);
});
