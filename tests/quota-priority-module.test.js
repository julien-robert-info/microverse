"use strict";

// scripts/quota/priority.js: independent of the hub's code, same answers as the
// hub's registry reader, and a registry the hub writes passes its validation.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const lib = require("../scripts/orch-lib.js");
const hub = require("../scripts/hub-lib.js");
const prio = require("../scripts/quota/priority.js");

// The account is the HOME of the process while `fn` runs.
function inHome(home, fn) {
  const saved = [process.env.HOME, process.env.USERPROFILE];
  process.env.HOME = process.env.USERPROFILE = home;
  try {
    return fn();
  } finally {
    for (const [k, v] of [["HOME", saved[0]], ["USERPROFILE", saved[1]]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const newHome = () => mkdtempSync(join(tmpdir(), "microverse-prio-"));
const registryPath = (home) => join(home, ".claude", "microverse", "projects.json");
const putRaw = (home, text) => {
  mkdirSync(join(home, ".claude", "microverse"), { recursive: true });
  writeFileSync(registryPath(home), text);
};

// What `projectPriority` of orch-lib was before the move: the hub's reader and
// `samePath`.
function referencePriority(root, active, worst) {
  const { registry, problem } = hub.readRegistry();
  if (!registry) return { priority: null, problem: `Priorities ignored: registry ${problem}` };
  const me = registry.projects.find((p) => hub.samePath(p.root, root));
  if (!me) return { priority: null, problem: null };
  if (me.paused) return { priority: { rank: me.rank, paused: true, reserve: 0, ahead: [] }, problem: null };
  const ahead = registry.projects
    .filter((p) => p !== me && !p.paused && p.rank < me.rank && active.includes(lib.projectSlug(p.root)))
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .map((p) => p.name);
  return { priority: { rank: me.rank, paused: false, reserve: ahead.length * worst, ahead }, problem: null };
}

test("T2: priority.js loads neither hub-lib.js nor orch-lib.js", () => {
  const file = join(__dirname, "..", "scripts", "quota", "priority.js");
  const script = `require(${JSON.stringify(file)});
    process.stdout.write(JSON.stringify(Object.keys(require.cache).filter((f) => /(hub-lib|orch-lib)\\.js$/.test(f))));`;
  const r = spawnSync(process.execPath, ["-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), []);
});

test("orch-lib re-exports projectPriority and priorityLine from priority.js", () => {
  assert.equal(lib.projectPriority, prio.projectPriority);
  assert.equal(lib.priorityLine, prio.priorityLine);
});

test("the slug of priority.js equals orch-lib's projectSlug", () => {
  for (const dir of ["/home/u/Proj One", "C:\\Dev\\My_App.v2", "x", "/a/b-c/Ünï"]) {
    assert.equal(prio.projectSlug(dir), lib.projectSlug(dir), dir);
  }
});

test("T3: a registry written by hub-lib gives the same priority by the old and the new code", () => {
  const home = newHome();
  const root = (n) => join(home, n);
  const slug = (n) => lib.projectSlug(root(n));
  inHome(home, () => {
    const add = (name, rank, paused) => ({ name, root: root(name), rank, paused, session: null, added: "2026-01-01T00:00:00Z" });
    hub.writeRegistry({ v: 1, hub: null, projects: [add("alpha", 3, false), add("beta", 1, false), add("gamma", 2, false), add("delta", 1, true), add("eps", 4, true)] });
    const active = [slug("beta"), slug("gamma"), slug("delta"), "unrelated"];
    for (const name of ["alpha", "beta", "gamma", "delta", "eps", "absent"]) {
      const args = [root(name), active, 7];
      assert.deepEqual(prio.projectPriority(...args), referencePriority(...args), name);
    }
    assert.deepEqual(prio.projectPriority(root("alpha"), active, 7).priority, { rank: 3, paused: false, reserve: 14, ahead: ["beta", "gamma"] });
  });
});

test("paths compare as the hub does: separators and, on Windows, case", () => {
  assert.equal(prio.samePath("/tmp/Some/Dir", "/tmp/Some/../Some/Dir"), hub.samePath("/tmp/Some/Dir", "/tmp/Some/../Some/Dir"));
  if (process.platform === "win32") {
    assert.equal(prio.samePath("C:\\Dev\\App", "c:/dev/app"), true);
    assert.equal(hub.samePath("C:\\Dev\\App", "c:/dev/app"), true);
  }
  assert.equal(prio.samePath("/a", undefined), false);
  assert.equal(prio.samePath("/a", "/b"), false);
});

test("an absent registry is no priority and no problem", () => {
  inHome(newHome(), () => {
    assert.deepEqual(prio.projectPriority("/x", [], 5), { priority: null, problem: null });
  });
});

test("an unreadable or wrong registry gives the 'Priorities ignored: registry' message", () => {
  const bad = [
    "{ not json",
    "[]",
    "{}",
    JSON.stringify({ projects: [{ name: "a", root: "/a", rank: "1", paused: false }] }),
    JSON.stringify({ projects: [{ name: "a", root: "/a", rank: 1, paused: "no" }] }),
    JSON.stringify({ projects: [{ name: 3, root: "/a", rank: 1, paused: false }] }),
    JSON.stringify({ projects: [{ name: "a", root: 4, rank: 1, paused: false }] }),
  ];
  for (const text of bad) {
    const home = newHome();
    putRaw(home, text);
    inHome(home, () => {
      const r = prio.projectPriority("/a", [], 5);
      assert.equal(r.priority, null, text);
      assert.match(r.problem, /^Priorities ignored: registry /, text);
    });
  }
});

test("priority.js ignores the fields it does not use", () => {
  const home = newHome();
  putRaw(home, JSON.stringify({ v: 9, hub: 3, projects: [{ name: "Any Name", root: join(home, "a"), rank: 2, paused: false }] }));
  inHome(home, () => {
    assert.deepEqual(prio.projectPriority(join(home, "a"), [], 5), { priority: { rank: 2, paused: false, reserve: 0, ahead: [] }, problem: null });
  });
});

test("R4: a registry written by hub-lib's writeRegistry passes the quota's validation", () => {
  const home = newHome();
  inHome(home, () => {
    hub.writeRegistry({ v: 1, hub: join(home, "hub"), projects: [{ name: "alpha", root: join(home, "alpha"), rank: 1, paused: false, session: "local_abc-1", added: "2026-01-01T00:00:00Z" }] });
    const { projects, problem } = prio.readProjects();
    assert.equal(problem, null);
    assert.equal(projects.length, 1);
    assert.equal(projects[0].rank, 1);
  });
});
