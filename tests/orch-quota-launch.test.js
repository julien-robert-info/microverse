"use strict";

// The cost of the launch to come in orch-quota and orch-status: --launch, the
// JSON keys, the text lines and the cells of --calibrate.
const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { makeAccount, makeRepo, script: runScript } = require("./helpers.js");

const HOUR = 3600e3;
// An empty APPDATA keeps the real extension readings out of the tests.
const emptyAppData = mkdtempSync(join(tmpdir(), "microverse-appdata-"));
const script = (name, args, cwd, env) => runScript(name, args, cwd, { APPDATA: emptyAppData, ...env });

function quotaFile(week = 0.4, five = 0.1) {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: week, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: five, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

// A fresh stored calibration, 2 points of 5h per dollar:
//   morty/sonnet/medium 2.0 $ (12 runs) = 4 points, plus its review (8 councils
//   for 20 morty = 0.4 of a council at 4 $ = 8 points): 7.2 points
//   morty/sonnet 2.5 $ (14 runs), rick/opus/high 10 $ (10 runs) = 20 points.
const CAL = {
  at: Date.now(),
  eventsKey: "[]",
  base5: 2,
  base7: null,
  ratio5: 2,
  n5: 8,
  ratio7: null,
  n7: 0,
  since: null,
  change: null,
  roles: { rick: { n: 10, median: 10 }, morty: { n: 20, median: 3 }, council: { n: 8, median: 4 } },
  cells: {
    "morty/sonnet/medium": { n: 12, median: 2 },
    "morty/sonnet": { n: 14, median: 2.5 },
    "rick/opus/high": { n: 10, median: 10 },
    "rick/opus": { n: 10, median: 10 },
    "council/opus/high": { n: 8, median: 4 },
    "council/opus": { n: 8, median: 4 },
  },
};

function fixture(cal = CAL) {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  mkdirSync(acc.data, { recursive: true });
  writeFileSync(join(acc.data, "calibration.json"), JSON.stringify(cal));
  return { acc, cwd, file: quotaFile() };
}

const quota = (fx, args) => {
  const r = script("orch-quota", ["--file", fx.file, "--no-write", "--json", ...args], fx.cwd, fx.acc.env);
  assert.equal(r.code, 0, r.out);
  return JSON.parse(r.out);
};

test("T1: --launch names the cell, and the level of the calibration that prices it", () => {
  const fx = fixture();
  let { agentCost } = quota(fx, ["--launch", "morty/sonnet"]);
  assert.equal(agentCost.cell, "morty/sonnet/medium");
  assert.equal(agentCost.source, "cell");
  assert.equal(agentCost.runs, 12);
  assert.equal(agentCost.points, 7);
  // An effort without runs falls to the model.
  ({ agentCost } = quota(fx, ["--launch", "morty/sonnet/xhigh"]));
  assert.equal(agentCost.cell, "morty/sonnet");
  assert.equal(agentCost.source, "model");
  assert.equal(agentCost.runs, 14);
  assert.equal(agentCost.points, 8);
  // A model without runs falls to the role.
  ({ agentCost } = quota(fx, ["--launch", "rick/haiku"]));
  assert.equal(agentCost.cell, "rick");
  assert.equal(agentCost.source, "role");
  assert.equal(agentCost.points, 20);
  // The role alone takes the defaults of the role, and the plugin prefix is ignored.
  assert.equal(quota(fx, ["--launch", "microverse:morty"]).agentCost.cell, "morty/sonnet/medium");
});

test("T2: --agent-cost wins over --launch, for the launch and for each agent", () => {
  const fx = fixture();
  const out = quota(fx, ["--launch", "rick", "--agent-cost", "15", "--running", "1"]);
  assert.deepEqual(out.agentCost, { points: 15, runs: null, cell: null, source: "given" });
  const text = script("orch-quota", ["--file", fx.file, "--no-write", "--launch", "rick", "--agent-cost", "15"], fx.cwd, fx.acc.env);
  assert.match(text.out, /Agent cost: 15 points of 5h \(given\)/);
});

test("T3: without --launch the cost is the dearest of a rick and a morty with its review", () => {
  const fx = fixture();
  const out = quota(fx, []);
  assert.equal(out.agentCost.cell, "rick/opus/high");
  assert.equal(out.agentCost.points, 20);
  // A morty dearer than the rick takes over: 12 $ cell = 24 points, plus 8 x 0.4.
  const dear = { ...CAL, cells: { ...CAL.cells, "morty/sonnet/medium": { n: 12, median: 12 } } };
  const dearer = quota(fixture(dear), []);
  assert.equal(dearer.agentCost.cell, "morty/sonnet/medium");
  assert.equal(dearer.agentCost.points, 27);
});

test("T4: a launch that names no guarded role is the dearest launch, with no error", () => {
  const fx = fixture();
  const worst = quota(fx, []).agentCost;
  for (const bad of ["dragon", "dragon/sonnet/high", "morty/sonnet/medium/extra", "meeseeks", "", "/sonnet"]) {
    const r = script("orch-quota", ["--file", fx.file, "--no-write", "--json", "--launch", bad], fx.cwd, fx.acc.env);
    assert.equal(r.code, 0, `${bad}: ${r.out}`);
    assert.deepEqual(JSON.parse(r.out).agentCost, worst, bad);
  }
  // A flag without a value too.
  const bare = script("orch-quota", ["--file", fx.file, "--no-write", "--json", "--launch"], fx.cwd, fx.acc.env);
  assert.deepEqual(JSON.parse(bare.out).agentCost, worst);
});

test("T5: --running counts each agent at the cost of the launch and gives no points of its own", () => {
  const fx = fixture();
  fx.file = quotaFile(0.4, 0.5);
  const out = quota(fx, ["--running", "2", "--launch", "rick"]);
  assert.equal(out.running.points, null);
  assert.equal(out.running.total, 2);
  // 2 x 20 = 40 points running, 90 - 50 used: 40 left, a third rick does not fit.
  assert.equal(out.advice.level, "no-room");
  const morty = quota(fx, ["--running", "2", "--launch", "morty/sonnet"]);
  assert.equal(morty.advice.level, "launch");
  assert.match(script("orch-quota", ["--file", fx.file, "--no-write", "--running", "2", "--launch", "rick"], fx.cwd, fx.acc.env).out, /Running: 2 agents \(given\)/);
});

test("R3: the agents counted from the transcripts are priced by their cell in running.points", () => {
  const fx = fixture();
  fx.acc.agent("proj-a", "r1", "microverse:rick", [{ ts: Date.now() - 60e3, dollars: 1 }], 60e3);
  const out = quota(fx, ["--launch", "morty/sonnet"]);
  assert.equal(out.running.total, 1);
  assert.equal(out.running.points, 20);
  const text = script("orch-quota", ["--file", fx.file, "--no-write", "--launch", "morty/sonnet"], fx.cwd, fx.acc.env).out;
  assert.match(text, /^Running: 1 agent \(~20 points; 0 in other projects\)$/m);
  assert.match(text, /^Agent cost: ~7 points of 5h for morty\/sonnet\/medium \(cell, 12 runs\)$/m);
});

test("T7: --calibrate lists the cells with five runs, after the roles", () => {
  const acc = makeAccount();
  const cwd = acc.project("proj-a");
  const day = 24 * HOUR;
  [4, 6, 6, 8, 10].forEach((c, i) => acc.agent("proj-b", `m${i}`, "microverse:morty", [{ ts: Date.now() - 2 * day, dollars: c }], HOUR));
  [1, 2, 2, 3].forEach((c, i) => acc.agent("proj-b", `c${i}`, "microverse:council", [{ ts: Date.now() - 2 * day, dollars: c }], HOUR));
  const r = script("orch-quota", ["--file", quotaFile(), "--no-write", "--calibrate"], cwd, acc.env);
  assert.equal(r.code, 0, r.out);
  const lines = r.out.split("\n");
  const role = lines.findIndex((l) => l.startsWith("morty: median"));
  const cell = lines.findIndex((l) => l.startsWith("morty/other/medium: median $6.00 (5 runs)"));
  assert.ok(role >= 0 && cell > role, r.out);
  assert.ok(lines.some((l) => l.startsWith("morty/other: median $6.00 (5 runs)")), r.out);
  // Four council runs: neither the role nor a cell is listed as a median.
  assert.ok(!lines.some((l) => /^council\/\S+: median/.test(l)), r.out);
});

test("T8: orch-status forwards --launch and prints the cost line of orch-quota", () => {
  const { dir } = makeRepo({});
  const fx = fixture();
  const status = (launch) => script("orch-status", ["--verbose", "--file", fx.file, ...launch], dir, fx.acc.env).out;
  assert.match(status(["--launch", "rick"]), /^ *Agent cost: ~20 points of 5h for rick\/opus\/high \(cell, 10 runs\)$/m);
  assert.match(status(["--launch", "morty/sonnet"]), /^ *Agent cost: ~7 points of 5h for morty\/sonnet\/medium \(cell, 12 runs\)$/m);
  // No launch: the dearest one.
  assert.match(status([]), /^ *Agent cost: ~20 points of 5h for rick\/opus\/high \(cell, 10 runs\)$/m);
  assert.match(status(["--launch", "dragon"]), /^ *Agent cost: ~20 points of 5h for rick\/opus\/high/m);
});

test("--launch is validated against LAUNCH_ROLES, which keeps the guarded roles", () => {
  const fx = fixture();
  const none = quota(fx, []).agentCost;
  assert.deepEqual(quota(fx, ["--launch", "pilot"]).agentCost, none);
  assert.deepEqual(quota(fx, ["--launch", "microverse:pilot/opus"]).agentCost, none);
  assert.deepEqual(require("../scripts/orch-lib.js").LAUNCH_ROLES, ["rick", "morty", "council"]);
});
