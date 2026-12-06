"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync, utimesSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT, makeAccount } = require("./helpers.js");
const lib = require(join(ROOT, "scripts", "orch-lib.js"));

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const now = Date.now();

// Input price per million tokens, to turn a dollar amount into a request.
const INPUT = { "claude-opus-5-5": 4, "claude-sonnet-5-5": 2, "claude-unknown-9": 1 };

let seq = 0;
// One assistant line costing `dollars` at the model's input price.
function assistant({ ts, model = "claude-sonnet-5-5", effort, dollars = 1 }) {
  const o = {
    type: "assistant",
    timestamp: new Date(ts).toISOString(),
    requestId: `r${++seq}`,
    message: { id: `m${seq}`, model, usage: { input_tokens: Math.round((dollars / INPUT[model]) * 1e6), output_tokens: 0 } },
  };
  if (effort) o.effort = effort;
  return JSON.stringify(o) + "\n";
}

// An agent transcript with its meta file; `lines` replaces the transcript body.
function agent(acc, id, type, { lines, metaModel, ageMs = DAY, ...request }) {
  acc.agent("proj-a", id, type, [{ ts: now - ageMs, dollars: 1 }], ageMs);
  const dir = join(acc.home, ".claude", "projects");
  const file = lib.walkTranscripts(dir).find((f) => f.path.endsWith(`agent-${id}.jsonl`)).path;
  writeFileSync(file, lines ?? assistant({ ts: now - ageMs, ...request }));
  const meta = file.replace(/\.jsonl$/, ".meta.json");
  writeFileSync(meta, JSON.stringify({ agentType: type, description: "task", ...(metaModel ? { model: metaModel } : {}) }));
  const t = new Date(now - ageMs);
  utimesSync(file, t, t);
  utimesSync(meta, t, t);
  return file;
}

const calibrate = (acc) => lib.computeCalibration({ files: lib.walkTranscripts(join(acc.home, ".claude", "projects")), observations: [], now });

test("T1: agentCell reads the family and the effort, from the tail or the defaults", () => {
  const acc = makeAccount();
  // The family comes from message.model; a trailing <synthetic> line is ignored.
  const a = agent(acc, "a1", "microverse:morty", {
    lines: assistant({ ts: now - DAY, model: "claude-opus-5-5", effort: "xhigh" }) + JSON.stringify({ type: "assistant", effort: "low", message: { model: "<synthetic>" } }) + "\n",
    metaModel: "sonnet",
  });
  assert.deepEqual(lib.agentCell(a, lib.agentInfo(a)), { role: "morty", model: "opus", effort: "xhigh" });
  // No request: the alias of the meta file, and the role's default effort.
  const b = agent(acc, "a2", "council", { lines: JSON.stringify({ type: "user", timestamp: new Date(now).toISOString() }) + "\n", metaModel: "opus" });
  assert.deepEqual(lib.agentCell(b, lib.agentInfo(b)), { role: "council", model: "opus", effort: "high" });
  // An assistant line without effort: the default of the role.
  const c = agent(acc, "a3", "morty", { effort: undefined });
  assert.deepEqual(lib.agentCell(c, lib.agentInfo(c)), { role: "morty", model: "sonnet", effort: "medium" });
  // No request and no meta alias: `other`; an unknown role has no default effort.
  const d = agent(acc, "a4", "general-purpose", { lines: "\n" });
  assert.deepEqual(lib.agentCell(d, lib.agentInfo(d)), { role: "general-purpose", model: "other", effort: null });
  // A last line longer than the tail never parses: its effort is found by
  // pattern in the part read; with none there, the default applies.
  const e = agent(acc, "a5", "rick", { lines: `{"type":"assistant","pad":"${"x".repeat(70 * 1024)}","effort":"max","tail":"y"` });
  assert.equal(lib.agentCell(e, lib.agentInfo(e)).effort, "max");
  const f = agent(acc, "a6", "morty", { lines: `{"type":"assistant","effort":"max","pad":"${"x".repeat(70 * 1024)}"` });
  assert.equal(lib.agentCell(f, lib.agentInfo(f)).effort, "medium");
});

test("T2: computeCalibration stores cells; roles keep their values", () => {
  const acc = makeAccount();
  [1, 2, 3, 4, 5].forEach((d, i) => agent(acc, `m${i}`, "microverse:morty", { effort: "medium", dollars: d }));
  [10, 20].forEach((d, i) => agent(acc, `x${i}`, "morty", { effort: "xhigh", dollars: d }));
  const cal = calibrate(acc);
  assert.equal(cal.cells["morty/sonnet/medium"].n, 5);
  assert.ok(Math.abs(cal.cells["morty/sonnet/medium"].median - 3) < 1e-6);
  assert.equal(cal.cells["morty/sonnet/xhigh"].n, 2);
  assert.equal(cal.cells["morty/sonnet/xhigh"].median, null);
  assert.equal(cal.cells["morty/sonnet"].n, 7);
  assert.ok(Math.abs(cal.cells["morty/sonnet"].median - 4) < 1e-6);
  // `roles` is what it was before the cells: the same runs, the same median.
  assert.deepEqual(Object.keys(cal.roles).sort(), ["council", "morty", "rick"]);
  assert.equal(cal.roles.morty.n, 7);
  assert.ok(Math.abs(cal.roles.morty.median - 4) < 1e-6);
  assert.deepEqual(cal.roles.rick, { n: 0, median: null });
  assert.equal(Object.keys(cal.cells).some((k) => k.startsWith("rick") || k.startsWith("council")), false);
});

test("T3: agentCostOf falls back from the cell to the model, then the role, then the default", () => {
  const cal = {
    ratio5: 2,
    roles: { morty: { n: 7, median: 4 }, rick: { n: 6, median: 5 }, council: { n: 0, median: null } },
    cells: {
      "morty/sonnet/medium": { n: 5, median: 3 },
      "morty/sonnet/xhigh": { n: 2, median: null },
      "morty/sonnet": { n: 7, median: 4 },
      "rick/opus/high": { n: 6, median: 5 },
      "rick/opus": { n: 6, median: 5 },
    },
  };
  assert.deepEqual(lib.agentCostOf(cal, { role: "morty", model: "sonnet", effort: "medium" }), { points: 6, source: "cell", cell: "morty/sonnet/medium", runs: 5 });
  assert.deepEqual(lib.agentCostOf(cal, { role: "morty", model: "sonnet", effort: "xhigh" }), { points: 8, source: "model", cell: "morty/sonnet", runs: 7 });
  assert.deepEqual(lib.agentCostOf(cal, { role: "rick", model: "sonnet", effort: "high" }), { points: 10, source: "role", cell: "rick", runs: 6 });
  assert.deepEqual(lib.agentCostOf(cal, { role: "council", model: "opus", effort: "high" }), { points: 15, source: "default", cell: null, runs: null });
  assert.deepEqual(lib.agentCostOf(cal, { role: "general-purpose", model: "opus", effort: null }), { points: 15, source: "default", cell: null, runs: null });
  // Without ratio5 nothing converts the medians.
  assert.equal(lib.agentCostOf({ ...cal, ratio5: null }, { role: "morty", model: "sonnet", effort: "medium" }).source, "default");
  assert.equal(lib.agentCostOf(null, { role: "morty", model: "sonnet", effort: "medium" }).points, 15);
});

test("T4: a calibration without cells starts at the role", () => {
  const old = { ratio5: 3, roles: { morty: { n: 6, median: 1.5 }, rick: { n: 0, median: null }, council: { n: 0, median: null } } };
  assert.deepEqual(lib.agentCostOf(old, { role: "morty", model: "sonnet", effort: "medium" }), { points: 4.5, source: "role", cell: "morty", runs: 6 });
  assert.equal(lib.agentCostOf(old, { role: "rick", model: "opus", effort: "high" }).source, "default");
});

test("T5: ROLE_DEFAULTS equals the frontmatter of agents/*.md", () => {
  for (const name of readdirSync(join(ROOT, "agents"))) {
    const text = readFileSync(join(ROOT, "agents", name), "utf8");
    const role = name.replace(/\.md$/, "");
    assert.deepEqual(
      { model: /^model:\s*(\S+)/m.exec(text)?.[1], effort: /^effort:\s*(\S+)/m.exec(text)?.[1] },
      lib.ROLE_DEFAULTS[role],
      role,
    );
  }
  assert.deepEqual(Object.keys(lib.ROLE_DEFAULTS).sort(), readdirSync(join(ROOT, "agents")).map((n) => n.replace(/\.md$/, "")).sort());
});

test("T6: an unpriced, running or expired run enters no cell", () => {
  const acc = makeAccount();
  [1, 2, 3, 4, 5].forEach((d, i) => agent(acc, `k${i}`, "morty", { effort: "medium", dollars: d }));
  agent(acc, "unpriced", "morty", { effort: "medium", model: "claude-unknown-9", dollars: 1 });
  agent(acc, "running", "morty", { effort: "medium", dollars: 1, ageMs: 60e3 });
  agent(acc, "old", "morty", { effort: "medium", dollars: 1, ageMs: 20 * DAY });
  const cal = calibrate(acc);
  assert.equal(cal.cells["morty/sonnet/medium"].n, 5);
  assert.equal(cal.cells["morty/sonnet"].n, 5);
  assert.equal(cal.roles.morty.n, 5);
  assert.equal(Object.keys(cal.cells).some((k) => k.includes("unknown") || k.includes("other")), false);
});
