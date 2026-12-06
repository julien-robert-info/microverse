"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { utimesSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT, makeAccount } = require("./helpers.js");
const lib = require(join(ROOT, "scripts", "orch-lib.js"));

const MIN = 60e3;
const now = Date.now();
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

// 1 dollar = 1 point. A morty costs 3, a council 10 and 0.28 councils follow a
// morty (14 for 50), so a morty with its review costs 5.8; a rick costs 15.
const cell = (n, median) => ({ n, median });
const CAL = {
  at: now,
  ratio5: 1,
  roles: { rick: cell(10, 15), morty: cell(50, 3), council: cell(14, 10) },
  cells: {
    "rick/opus/high": cell(10, 15),
    "rick/opus": cell(10, 15),
    "morty/sonnet/medium": cell(50, 3),
    "morty/sonnet": cell(50, 3),
    "council/opus/high": cell(14, 10),
    "council/opus": cell(14, 10),
  },
};
const MORTY = { role: "morty", model: "sonnet", effort: "medium" };
const RICK = { role: "rick", model: "opus", effort: "high" };
const COUNCIL = { role: "council", model: "opus", effort: "high" };
const TOTAL = 5.8;

const pace = (o) => lib.paceDecision({ used7: 40, used5: 10, delta: 0, target: 98, period: 98, fiveLimit: 90, ...o });

test("T1: the defaults of paceDecision give the single-cost results", () => {
  // 80 points of room at 20 per agent: the same levels and `more` as before.
  assert.equal(pace({ agentCost: 20 }).more, 2);
  assert.equal(pace({ agentCost: 20, running: 1 }).more, 1);
  assert.equal(pace({ used5: 40, running: 3 }).level, "no-room");
  // Explicit points equal to running * cost change nothing.
  const a = pace({ used5: 50, running: 1, agentCost: 20 });
  const b = pace({ used5: 50, running: 1, agentCost: 20, runningPoints: 20, launchCost: 20 });
  assert.deepEqual(a, b);
  assert.equal(pace({ used5: 50, running: 3 }).text, "no new agent: 40 points left before the 5h limit, 3 running (~45 points) and about 15 for the next");
});

test("T2: a running rick leaves room for a planned morty, not for a rick", () => {
  const running = lib.runningCost([RICK], CAL, 15);
  near(running, 15);
  const state = { used5: 68, running: 1, runningPoints: running };
  const morty = pace({ ...state, launchCost: lib.launchCost(CAL, MORTY).points });
  assert.equal(morty.level, "launch");
  assert.equal(morty.more, 1);
  const rick = pace({ ...state, launchCost: lib.launchCost(CAL, RICK).points });
  assert.equal(rick.level, "no-room");
  assert.match(rick.text, /^no new agent: 22 points left before the 5h limit, 1 running \(~15 points\) and about 15 for the next/);
  // The other way round: a running morty (5.8) leaves room for a rick (22 - 5.8 >= 15).
  const behindMorty = pace({ used5: 68, running: 1, runningPoints: lib.runningCost([MORTY], CAL, 15), launchCost: lib.launchCost(CAL, RICK).points });
  assert.equal(behindMorty.level, "launch");
  // The old single cost, the larger of a rick and a morty with a review, refused the morty too.
  assert.equal(pace({ ...state, agentCost: lib.learnedAgentCost(CAL).points }).level, "no-room");
});

test("T3: no launch is the dearest of a rick and a morty with its review", () => {
  const worst = lib.launchCost(CAL, null);
  assert.equal(worst.cell, "rick/opus/high");
  near(worst.points, 15);
  // A morty dearer than the rick (a cell of 12 plus 0.28 of a council: 14.8).
  const dear = { ...CAL, cells: { ...CAL.cells, "morty/sonnet/medium": cell(50, 12) }, roles: { ...CAL.roles, rick: cell(10, 5) }};
  dear.cells["rick/opus/high"] = cell(10, 5);
  const w = lib.launchCost(dear, null);
  assert.equal(w.cell, "morty/sonnet/medium");
  near(w.points, 12 + 0.28 * 10);
  // Aliases, full names and a missing model or effort resolve to the role's defaults.
  assert.equal(lib.launchCost(CAL, { role: "microverse:morty" }).cell, "morty/sonnet/medium");
  assert.equal(lib.launchCost(CAL, { role: "rick", model: "claude-opus-5-5", effort: "high" }).cell, "rick/opus/high");
  assert.equal(lib.launchCost(CAL, { role: "morty", model: "inherit", effort: "" }).cell, "morty/sonnet/medium");
  // An unknown role is not costed by a cell; no calibration is the default cost.
  assert.deepEqual(lib.launchCost(CAL, { role: "general-purpose" }), { points: 15, source: "default", cell: null, runs: null });
  assert.equal(lib.launchCost(null, null).source, "default");
  assert.equal(lib.launchCost(null, null).points, 15);
});

test("T4, T5: countRunning lists the running agents with their cell, not meeseeks nor finished ones", () => {
  const acc = makeAccount();
  const line = (ts, model, effort) =>
    JSON.stringify({ type: "assistant", timestamp: new Date(ts).toISOString(), effort, message: { id: "m", model, usage: { input_tokens: 1, output_tokens: 0 } } }) + "\n";
  const add = (id, type, model, effort, ageMs, meta = {}, session = "main") => {
    acc.agent("proj-a", id, type, [{ ts: now - ageMs, dollars: 1 }], ageMs, meta, session);
    const file = lib.walkTranscripts(join(acc.home, ".claude", "projects")).find((f) => f.path.endsWith(`agent-${id}.jsonl`)).path;
    writeFileSync(file, line(now - ageMs, model, effort));
    const t = new Date(now - ageMs);
    utimesSync(file, t, t);
  };
  add("r1", "microverse:rick", "claude-opus-5-5", "high", MIN);
  add("m1", "microverse:morty", "claude-sonnet-5-5", "medium", MIN);
  add("s1", "microverse:meeseeks", "claude-haiku-5", "low", MIN);
  add("m2", "microverse:morty", "claude-sonnet-5-5", "medium", MIN, { finished: true });
  const files = lib.walkTranscripts(join(acc.home, ".claude", "projects"));
  const r = lib.countRunning(files, { now, currentSlug: "other-slug" });
  assert.equal(r.total, 2);
  assert.equal(r.agents.length, 2);
  assert.deepEqual(r.agents.map((a) => `${a.role}/${a.model}/${a.effort}`).sort(), ["morty/sonnet/medium", "rick/opus/high"]);
  assert.ok(r.agents.every((a) => a.others === true));
  assert.equal(lib.countRunning(files, { now, currentSlug: files[0].project.toLowerCase() }).others, 0);

  // T5: live. count 3 with 2 transcripts: two by cell, one anonymous at the launch cost.
  add("l1", "microverse:morty", "claude-sonnet-5-5", "medium", 90 * MIN, {}, "S1");
  add("l2", "microverse:rick", "claude-opus-5-5", "high", 120 * MIN, {}, "S1");
  add("l3", "microverse:council", "claude-opus-5-5", "high", 30 * MIN, { finished: true }, "S1");
  const all = lib.walkTranscripts(join(acc.home, ".claude", "projects"));
  const live3 = lib.countRunning(all, { now, currentSlug: files[0].project.toLowerCase(), live: { session: "S1", count: 3 } });
  assert.equal(live3.total, 2 + 3, "the registry count is added, the session's transcripts are not");
  const liveAgents = live3.agents.slice(2);
  assert.deepEqual(liveAgents.map((a) => a.role), ["morty", "rick", null]);
  assert.deepEqual(liveAgents[2], { role: null, model: null, effort: null, others: false });
  near(lib.runningCost(liveAgents, CAL, 7), TOTAL + 15 + 7);
  // count 1 with 2 transcripts: the most recently active one.
  const live1 = lib.countRunning(all, { now, currentSlug: files[0].project.toLowerCase(), live: { session: "S1", count: 1 } });
  assert.deepEqual(live1.agents.slice(2).map((a) => a.role), ["morty"]);
  // count 0: nothing from the session.
  assert.equal(lib.countRunning(all, { now, currentSlug: files[0].project.toLowerCase(), live: { session: "S1", count: 0 } }).agents.length, 2);
});

test("T6: a running morty includes its share of review, a council counts alone", () => {
  near(lib.runningCost([MORTY], CAL, 99), TOTAL);
  near(lib.runningCost([COUNCIL], CAL, 99), 10);
  near(lib.runningCost([MORTY, COUNCIL, RICK], CAL, 99), TOTAL + 10 + 15);
  // The share is capped at one council per morty.
  const many = { ...CAL, roles: { ...CAL.roles, council: cell(80, 10) } };
  near(lib.runningCost([MORTY], many, 99), 3 + 10);
  // A role outside the costed ones, and an anonymous agent, count the launch cost.
  near(lib.runningCost([{ role: "general-purpose", model: "other", effort: null }, { role: null, model: null, effort: null }], CAL, 7), 14);
  // A morty at the default cost already stands for its council: nothing is added.
  near(lib.runningCost([MORTY], null, 99), 15);
  // The sum is not rounded before adding: three mortys at 5.8.
  near(lib.runningCost([MORTY, MORTY, MORTY], CAL, 99), 17.4);
});

test("T8: a launch cost under one point is one point", () => {
  const cheap = { ...CAL, ratio5: 1, cells: { ...CAL.cells, "morty/sonnet/medium": cell(50, 0.2) }, roles: { ...CAL.roles, council: cell(0, null) } };
  const c = lib.launchCost(cheap, MORTY);
  assert.equal(c.source, "cell");
  assert.equal(c.points, 1);
  // It divides the room: 5 points left fit five launches, the divisor is 1, not 0.2.
  assert.equal(pace({ used5: 85, launchCost: 0.2 }).more, 2);
  assert.equal(pace({ used5: 89.5, launchCost: 0.2 }).level, "no-room", "half a point left does not fit one point");
});
