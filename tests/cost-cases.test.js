"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { readRequests, requestCost, launchCost } = require("../scripts/orch-lib.js");
const { transcripts, calibrations, launches } = require("./cost-cases.json");

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} instead of ${expected}`);
const dir = mkdtempSync(join(tmpdir(), "microverse-cost-"));

test("the transcript cases cost what they say", () => {
  assert.ok(transcripts.length);
  for (const [i, c] of transcripts.entries()) {
    const file = join(dir, `agent-${i}.jsonl`);
    writeFileSync(file, c.lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
    const requests = new Map();
    readRequests(file, "agent", null, requests);
    const costs = [...requests.values()].map(requestCost);
    assert.equal(requests.size, c.expected.requests, c.name);
    assert.equal(costs.every((r) => r.priced), c.expected.priced, c.name);
    const total = costs.reduce((a, r) => a + r.cost, 0);
    assert.ok(Math.abs(total - c.expected.cost) < 1e-9, `${c.name}: ${total} instead of ${c.expected.cost}`);
  }
});

test("the launch cases cost what they say", () => {
  assert.ok(launches.length);
  for (const c of launches) {
    const cal = calibrations[c.calibration];
    assert.ok(cal, c.name);
    const { points, ...rest } = launchCost(cal, c.launch);
    const { points: expected, ...wanted } = c.expected;
    near(points, expected);
    assert.deepEqual(rest, wanted, c.name);
  }
});
