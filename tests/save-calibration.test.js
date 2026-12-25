"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

// Refuses the next renames with `code`; set up before orch-lib takes its own
// reference to renameSync.
const rename = fs.renameSync;
const refusal = { left: 0, code: "", seen: 0 };
fs.renameSync = (from, to) => {
  if (refusal.left > 0) {
    refusal.left--;
    refusal.seen++;
    throw Object.assign(new Error("rename refused"), { code: refusal.code });
  }
  return rename(from, to);
};
const lib = require("../scripts/orch-lib.js");

const data = fs.mkdtempSync(join(tmpdir(), "microverse-save-"));
process.env.CLAUDE_PLUGIN_DATA = data;
const file = join(data, "calibration.json");
const refuse = (left, code) => Object.assign(refusal, { left, code, seen: 0 });

const CAL = { at: 1000, ratio5: 2.25, ratio7: null, roles: { rick: { n: 5, median: 20 } } };
const OTHER = { at: 2000, ratio5: 3, ratio7: 0.5, roles: {} };

test("a saved calibration has the content it always had and leaves no temporary file", () => {
  assert.equal(lib.saveCalibration(CAL), true);
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(CAL, null, 2));
  assert.equal(lib.saveCalibration(OTHER), true);
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(OTHER, null, 2));
  assert.deepEqual(fs.readdirSync(data), ["calibration.json"]);
});

for (const code of ["EPERM", "EACCES", "EBUSY"]) {
  test(`a rename refused for a moment (${code}) is retried`, () => {
    lib.saveCalibration(CAL);
    refuse(3, code);
    assert.equal(lib.saveCalibration(OTHER), true);
    assert.equal(refusal.seen, 3);
    assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(OTHER, null, 2));
    assert.deepEqual(fs.readdirSync(data), ["calibration.json"]);
  });
}

test("a rename refused for good keeps the old file, removes the temporary one and returns false", () => {
  lib.saveCalibration(CAL);
  refuse(Infinity, "EPERM");
  const start = Date.now();
  try {
    assert.equal(lib.saveCalibration(OTHER), false);
  } finally {
    refusal.left = 0;
  }
  assert.ok(refusal.seen > 1, "retried before giving up");
  assert.ok(Date.now() - start < 30000, "the retries are brief");
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(CAL, null, 2));
  assert.deepEqual(fs.readdirSync(data), ["calibration.json"]);
});

test("another rename failure is thrown at once, the temporary file removed", () => {
  lib.saveCalibration(CAL);
  refuse(1, "EIO");
  assert.throws(() => lib.saveCalibration(OTHER), { code: "EIO" });
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify(CAL, null, 2));
  assert.deepEqual(fs.readdirSync(data), ["calibration.json"]);
});

// Saves its own calibration, large enough to be seen half written, until `stop`
// exists; prints how many saves went through.
const WRITER = `
const { existsSync } = require("node:fs");
const [lib, stop, mark] = process.argv.slice(1);
const { saveCalibration } = require(lib);
const cal = { at: 1, mark, pad: mark.repeat(mark === "a" ? 200000 : 500000) };
const end = Date.now() + 60000;
let saved = 0;
while (!existsSync(stop) && Date.now() < end) if (saveCalibration(cal)) saved++;
process.stdout.write(String(saved));
`;

test("two processes writing while a third reads: the file is always complete", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "microverse-race-"));
  const target = join(dir, "calibration.json");
  const stop = join(dir, "stop");
  fs.writeFileSync(target, JSON.stringify({ at: 0, mark: "start", pad: "" }));
  const lib = resolve(__dirname, "..", "scripts", "orch-lib.js");
  const writers = ["a", "b"].map((mark) => {
    const child = spawn(process.execPath, ["-e", WRITER, lib, stop, mark], { env: { ...process.env, CLAUDE_PLUGIN_DATA: dir } });
    const out = { saved: "", err: "" };
    child.stdout.on("data", (d) => (out.saved += d));
    child.stderr.on("data", (d) => (out.err += d));
    return { child, out, closed: new Promise((done) => child.on("close", done)) };
  });
  try {
    const seen = new Set();
    let reads = 0;
    const end = Date.now() + 30000;
    while ((reads < 300 || !seen.has("a") || !seen.has("b")) && Date.now() < end && writers.every((w) => w.child.exitCode === null)) {
      let text = null;
      try {
        text = fs.readFileSync(target, "utf8");
      } catch (e) {
        // Windows may refuse to open a file while it is being replaced.
        if (!["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      }
      if (text !== null) {
        reads++;
        const cal = JSON.parse(text);
        assert.equal(cal.pad.length, { start: 0, a: 200000, b: 500000 }[cal.mark]);
        seen.add(cal.mark);
      }
      await new Promise(setImmediate);
    }
    fs.writeFileSync(stop, "");
    for (const w of writers) {
      assert.equal(await w.closed, 0, w.out.err);
      assert.ok(Number(w.out.saved) > 0, "each writer saved");
    }
    assert.ok(seen.has("a") && seen.has("b"), `seen: ${[...seen]}`);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["calibration.json", "stop"]);
  } finally {
    for (const w of writers) w.child.kill();
  }
});
