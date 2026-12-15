"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { makeRepo, script } = require("./helpers.js");

// A bare folder with notes and, optionally, a state file.
function folder(notes, state) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-open-")));
  if (notes) {
    mkdirSync(join(dir, "notes"));
    for (const [name, text] of Object.entries(notes)) writeFileSync(join(dir, "notes", name), text);
  }
  if (state !== undefined) writeFileSync(join(dir, "CLAUDE.local.md"), state);
  return dir;
}

const run = (dir, ...args) => script("orch-open", [...args, "--root", dir], dir);
const json = (dir, ...args) => JSON.parse(run(dir, "--all", "--json", ...args).out);

test("T1 the five statuses, bullets and indentation", () => {
  const dir = folder({
    "a.md": ["- [ ] A1: open one", "- [x] A2: done one", "* [-] A3: dropped one", "+ [>] A4: parked one", "   - [?] A5: user one", "- [X] A6: done too"].join("\n"),
  });
  const { items } = json(dir);
  assert.deepEqual(items.map((i) => [i.id, i.status, i.line]), [
    ["A1", "open", 1], ["A2", "done", 2], ["A3", "dropped", 3], ["A4", "parked", 4], ["A5", "user", 5], ["A6", "done", 6],
  ]);
  assert.equal(items[0].file, "notes/a.md");
  assert.equal(items[0].text, "open one");
  // default listing: open and user only
  const out = run(dir).out;
  assert.match(out, /A1 \(notes\/a\.md:1\)/);
  assert.match(out, /A5 .*\[user\]/);
  assert.doesNotMatch(out, /A2|A3|A4/);
});

test("T2 fenced lines are not boxes, and boxes resume after the fence", () => {
  const dir = folder({
    "a.md": ["- [ ] F1: before", "```", "- [ ] F2: in backticks", "```", "- [ ] F3: between", "~~~", "- [ ] F4: in tildes", "- [ ] bad box", "~~~", "- [ ] F5: after"].join("\n"),
  });
  const r = json(dir);
  assert.deepEqual(r.items.map((i) => i.id), ["F1", "F3", "F5"]);
  assert.equal(r.malformed.length, 0);
});

test("T3 malformed boxes; an unknown marker is neither", () => {
  const dir = folder({ "a.md": ["- [ ] no id here", "- [x] E1 no colon", "- [~] E1 : x", "- [ ] E2 : fine"].join("\n") });
  const r = json(dir);
  assert.deepEqual(r.malformed.map((m) => m.line), [1, 2]);
  assert.deepEqual(r.items.map((i) => i.id), ["E2"]);
  assert.equal(run(dir, "--check").code, 1);
});

test("T4 the state cites whole ids only", () => {
  const dir = folder(
    { "a.md": ["- [ ] E33l-M1: one", "- [ ] E33l-M13: thirteen", "- [ ] E45: forty-five", "- [ ] E50: fifty", "- [ ] E51: fifty-one"].join("\n") },
    "Doing E33l-M13 and E45d now. Last is E50.\nE51-x elsewhere\n",
  );
  const r = json(dir);
  assert.deepEqual(r.missing.map((i) => i.id), ["E33l-M1", "E45", "E51"]);
});

test("T5 a user box is followed by a pending question; an answered one is reported", () => {
  const state = ["# State", "## Questions", "- Q220-Q222 (notes/E41.md) : which layout", "- Answered: Q300, Q301-Q302", "## Other", "- Q400 elsewhere"].join("\n");
  const dir = folder({ "a.md": ["- [?] U1: ask Q221", "- [?] U2: ask Q301", "- [?] U3: ask Q300 and Q9", "- [?] U4: ask Q400"].join("\n") }, state);
  const r = json(dir);
  assert.deepEqual(r.missing.map((i) => i.id), ["U2", "U3", "U4"]);
  assert.deepEqual(r.answered.map((i) => i.id), ["U2"]);
  const check = run(dir, "--check");
  assert.equal(check.code, 0);
  assert.match(check.out, /answer received U2/);
});

test("T6 duplicate ids across files: first one kept, check exits 1 with both places", () => {
  const dir = folder({ "a.md": "- [ ] D1: first\n", "b.md": "intro\n- [x] D1: second\n" });
  const r = json(dir);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].file, "notes/a.md");
  const check = run(dir, "--check");
  assert.equal(check.code, 1);
  assert.match(check.out, /duplicate D1: notes\/a\.md:1 and notes\/b\.md:2/);
});

test("T7 carrier: final arrow, else the id prefix", () => {
  const dir = folder({ "a.md": ["- [ ] E33l-M13: rerun it → E49b4", "- [ ] E33l-M14: rerun -> E49b5.", "- [ ] E33l-M15: no arrow", "- [ ] E60: no dash"].join("\n") });
  assert.deepEqual(json(dir).items.map((i) => i.carrier), ["E49b4", "E49b5", "E33l", null]);
});

test("T8 CRLF and BOM", () => {
  const dir = folder({ "a.md": "﻿- [ ] C1: first\r\n- [?] C2: second Q5\r\n" }, "﻿C1 is here\r\n## Questions\r\n- Q5 asked\r\n");
  const r = json(dir);
  assert.deepEqual(r.items.map((i) => [i.id, i.text]), [["C1", "first"], ["C2", "second Q5"]]);
  assert.equal(r.missing.length, 0);
});

test("T9 from a worktree the notes of the main root are read", () => {
  const { dir, wt } = makeRepo({});
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes", "n.md"), "- [ ] W1: from main\n");
  const out = script("orch-open", ["--all", "--json"], wt).out;
  assert.deepEqual(JSON.parse(out).items.map((i) => i.id), ["W1"]);
});

test("T10 no notes and no state: empty and stable", () => {
  const dir = folder(null);
  const r = run(dir);
  assert.equal(r.code, 0);
  assert.equal(r.out.trim(), "");
  assert.deepEqual(JSON.parse(run(dir, "--json").out), { items: [], missing: [], malformed: [], duplicates: [], answered: [], skipped: 0 });
  assert.equal(run(dir, "--check").code, 0);
});
