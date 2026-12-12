"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { bin, sh } = require("./helpers.js");

const newHome = () => realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-inbox-")));
const fileOf = (home) => join(home, ".claude", "microverse", "inbox.jsonl");
const envOf = (home) => ({ HOME: home, USERPROFILE: home });
const inbox = (home, ...args) => sh(process.execPath, [bin("orch-inbox"), ...args], home, envOf(home));
const json = (r) => JSON.parse(r.out);
const lines = (home) => readFileSync(fileOf(home), "utf8").split("\n").filter(Boolean);

// Two project roots; they need not exist.
const A = join(tmpdir(), "inbox-demo-a");
const B = join(tmpdir(), "inbox-demo-b");

function answer(home, target, question = "Q205", value = "a") {
  const r = inbox(home, "add", "--kind", "answer", "--target", target, "--question", question, "--value", value, "--via", "board");
  assert.equal(r.code, 0, r.out);
  return r.out.trim();
}

test("T1: add then pending returns the event", () => {
  const home = newHome();
  const id = answer(home, A, "Q205", "b");
  assert.match(id, /^\d+-[0-9a-f]{6}$/);
  const r = inbox(home, "pending", "--target", A, "--json");
  assert.equal(r.code, 0, r.out);
  const { v, events, skipped } = json(r);
  assert.equal(v, 1);
  assert.equal(skipped, 0);
  assert.equal(events.length, 1);
  assert.deepEqual(
    { id: events[0].id, kind: events[0].kind, question: events[0].question, value: events[0].value, via: events[0].via, author: events[0].author },
    { id, kind: "answer", question: "Q205", value: "b", via: "board", author: "user" },
  );
});

test("a rank is stored as a number, pause and resume carry no value", () => {
  const home = newHome();
  assert.equal(inbox(home, "add", "--kind", "rank", "--target", "hub", "--value", "3").code, 0);
  assert.equal(inbox(home, "add", "--kind", "pause", "--target", "hub").code, 0);
  const events = json(inbox(home, "pending", "--target", "hub", "--json")).events;
  assert.equal(events[0].value, 3);
  assert.equal("value" in events[1], false);
  for (const bad of [["rank", "0"], ["rank", "x"], ["rank", "2.5"]]) {
    assert.equal(inbox(home, "add", "--kind", bad[0], "--target", "hub", "--value", bad[1]).code, 2, bad.join(" "));
  }
  assert.equal(inbox(home, "add", "--kind", "pause", "--target", "hub", "--value", "x").code, 2);
});

test("T2: ack removes the event from pending", () => {
  const home = newHome();
  const id = answer(home, A);
  const r = inbox(home, "ack", id, "--target", A);
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(json(inbox(home, "pending", "--target", A, "--json")).events, []);
  const all = json(inbox(home, "list", "--json")).events;
  assert.deepEqual(all.map((e) => e.kind), ["answer", "ack"]);
  assert.equal(all[1].ref, id);
  // Acknowledging twice is refused.
  assert.equal(inbox(home, "ack", id, "--target", A).code, 2);
});

test("T3: two targets stay apart and a foreign id cannot be acknowledged", () => {
  const home = newHome();
  const a = answer(home, A, "Q1", "x");
  const b = answer(home, B, "Q2", "y");
  assert.deepEqual(json(inbox(home, "pending", "--target", A, "--json")).events.map((e) => e.id), [a]);
  assert.deepEqual(json(inbox(home, "pending", "--target", B, "--json")).events.map((e) => e.id), [b]);
  const before = lines(home).length;
  const r = inbox(home, "ack", b, "--target", A);
  assert.equal(r.code, 2);
  assert.match(r.out, /another target/);
  assert.equal(inbox(home, "ack", "1-abcdef", "--target", A).code, 2);
  // One refused id among several: nothing is written.
  assert.equal(inbox(home, "ack", a, b, "--target", A).code, 2);
  assert.equal(lines(home).length, before);
  assert.equal(json(inbox(home, "pending", "--target", B, "--json")).events.length, 1);
});

test("T4: a torn line and a v:2 line are skipped and counted", () => {
  const home = newHome();
  const id = answer(home, A);
  // Valid in every field but the version.
  appendFileSync(fileOf(home), `${JSON.stringify({ v: 2, id: "1765015200000-a1b2c3", at: "2026-12-06T10:00:00.000Z", author: "user", via: "cli", kind: "note", target: A, value: "x" })}\n`);
  appendFileSync(fileOf(home), '{"v":1,"id":"1765015200001-a1b2');
  const r = json(inbox(home, "pending", "--target", A, "--json"));
  assert.equal(r.skipped, 2);
  assert.deepEqual(r.events.map((e) => e.id), [id]);
  // The next add does not get glued to the torn line.
  const next = answer(home, A, "Q2", "z");
  const after = json(inbox(home, "pending", "--target", A, "--json"));
  assert.deepEqual(after.events.map((e) => e.id), [id, next]);
  assert.equal(after.skipped, 2);
});

test("T5: invalid input exits 2 and leaves the file unchanged", () => {
  const home = newHome();
  answer(home, A);
  const before = readFileSync(fileOf(home), "utf8");
  const base = ["add", "--kind", "answer", "--target", A, "--question", "Q1", "--value", "a"];
  const swap = (flag, value) => {
    const args = [...base];
    args[args.indexOf(flag) + 1] = value;
    return args;
  };
  const cases = {
    "value of 2001 characters": swap("--value", "x".repeat(2001)),
    "unknown kind": swap("--kind", "shout"),
    "question Q12a": swap("--question", "Q12a"),
    "relative target": swap("--target", "relative/dir"),
    "unknown option": [...base, "--color", "red"],
    "unknown author": [...base, "--author", "root"],
    "unknown via": [...base, "--via", "web"],
    "kind ack": swap("--kind", "ack"),
    "answer without question": ["add", "--kind", "answer", "--target", A, "--value", "a"],
    "line over 4 KiB": swap("--value", "é".repeat(2000)),
  };
  for (const [name, args] of Object.entries(cases)) {
    const r = inbox(home, ...args);
    assert.equal(r.code, 2, `${name}: ${r.out}`);
    assert.equal(readFileSync(fileOf(home), "utf8"), before, name);
  }
  // 2000 characters is accepted.
  assert.equal(inbox(home, ...swap("--value", "x".repeat(2000))).code, 0);
});

test("T5 bis: a refusal on an empty account creates no file", () => {
  const home = newHome();
  assert.equal(inbox(home, "add", "--kind", "shout", "--target", A).code, 2);
  assert.equal(existsSync(fileOf(home)), false);
  assert.deepEqual(json(inbox(home, "pending", "--target", A, "--json")), { v: 1, events: [], skipped: 0 });
});

test("T6: two hundred parallel adds give 200 readable lines with distinct ids", async () => {
  const home = newHome();
  mkdirSync(join(home, ".claude", "microverse"), { recursive: true });
  const env = { ...process.env, ...envOf(home) };
  const one = (n) =>
    new Promise((resolve) => {
      const c = spawn(process.execPath, [bin("orch-inbox"), "add", "--kind", "note", "--target", A, "--value", `note ${n}`], { env, cwd: home });
      c.on("close", resolve);
    });
  const codes = await Promise.all(Array.from({ length: 200 }, (_, n) => one(n)));
  assert.ok(codes.every((c) => c === 0));
  const all = lines(home);
  assert.equal(all.length, 200);
  const ids = new Set(all.map((l) => JSON.parse(l).id));
  assert.equal(ids.size, 200);
  const r = json(inbox(home, "list", "--json"));
  assert.equal(r.events.length, 200);
  assert.equal(r.skipped, 0);
});

test("a path target matches without case on Windows and across separators", { skip: process.platform !== "win32" }, () => {
  const home = newHome();
  answer(home, "C:\\Work\\Demo");
  assert.equal(json(inbox(home, "pending", "--target", "c:/work/demo", "--json")).events.length, 1);
});

test("D3: a target given through a junction or symlink matches the real folder", () => {
  const home = newHome();
  const real = join(home, "real-project");
  const link = join(home, "link-project");
  mkdirSync(real);
  symlinkSync(real, link, "junction");
  const id = answer(home, real);
  assert.deepEqual(json(inbox(home, "pending", "--target", link, "--json")).events.map((e) => e.id), [id]);
  assert.equal(inbox(home, "ack", id, "--target", link).code, 0);
  assert.deepEqual(json(inbox(home, "pending", "--target", real, "--json")).events, []);
});

test("D4: the reader skips a line whose target is relative", () => {
  const home = newHome();
  mkdirSync(join(home, ".claude", "microverse"), { recursive: true });
  const base = { v: 1, id: "1765015200000-a1b2c3", at: "2026-12-06T10:00:00.000Z", author: "user", via: "cli", kind: "note", value: "x" };
  const bad = [".", "relative/dir", ...(process.platform === "win32" ? ["/work/demo"] : [])];
  for (const target of bad) appendFileSync(fileOf(home), `${JSON.stringify({ ...base, target })}\n`);
  const r = json(inbox(home, "list", "--json"));
  assert.equal(r.events.length, 0);
  assert.equal(r.skipped, bad.length);
});

test("D5: a value that starts with -- is added with --value=<text>", () => {
  const home = newHome();
  const r = inbox(home, "add", "--kind", "note", "--target", A, "--value=--> after B2");
  assert.equal(r.code, 0, r.out);
  assert.equal(json(inbox(home, "pending", "--target", A, "--json")).events[0].value, "--> after B2");
  assert.equal(inbox(home, "add", "--kind", "note", "--target", A, "--value", "--> x").code, 2);
});

test("the real inbox is not touched by these tests", () => {
  const home = newHome();
  writeFileSync(join(home, "marker"), "x");
  answer(home, A);
  assert.ok(existsSync(fileOf(home)));
});

// A task agent's cwd: a worktree folder of some repository.
const worktreeCwd = () => {
  const d = join(realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-wt-"))), ".claude", "worktrees", "x");
  mkdirSync(d, { recursive: true });
  return d;
};
const inboxIn = (home, cwd, ...args) => sh(process.execPath, [bin("orch-inbox"), ...args], cwd, envOf(home));

test("T1 (writers): add from a worktree folder exits 2 and appends nothing", () => {
  const home = newHome();
  const r = inboxIn(home, worktreeCwd(), "add", "--kind", "answer", "--target", A, "--question", "Q1", "--value", "a");
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /worktrees/);
  assert.equal(existsSync(fileOf(home)), false);
});

test("T2 (writers): ack from a worktree folder exits 2 and writes no ack", () => {
  const home = newHome();
  const id = answer(home, A);
  const r = inboxIn(home, worktreeCwd(), "ack", id, "--target", A);
  assert.equal(r.code, 2, r.out);
  assert.equal(lines(home).length, 1);
});

test("T3 (writers): pending and list from a worktree folder stay allowed", () => {
  const home = newHome();
  answer(home, A);
  const cwd = worktreeCwd();
  assert.equal(inboxIn(home, cwd, "pending", "--target", A).code, 0);
  assert.equal(inboxIn(home, cwd, "list").code, 0);
});

test("T4 (writers): add and ack from a plain folder still work", () => {
  const home = newHome();
  const cwd = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-root-")));
  const add = inboxIn(home, cwd, "add", "--kind", "note", "--target", A, "--value", "n");
  assert.equal(add.code, 0, add.out);
  assert.equal(inboxIn(home, cwd, "ack", add.out.trim(), "--target", A).code, 0);
});
