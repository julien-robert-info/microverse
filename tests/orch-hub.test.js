"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, approveProfile, bin, makeRepo, sh } = require("./helpers.js");

const newDir = (prefix = "hub") => realpathSync.native(mkdtempSync(join(tmpdir(), `microverse-${prefix}-`)));
const envOf = (home) => ({ HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: "" });
const hub = (home, cwd, ...args) => sh(process.execPath, [bin("orch-hub"), ...args], cwd, envOf(home));
const inbox = (home, ...args) => sh(process.execPath, [bin("orch-inbox"), ...args], home, envOf(home));
const registryOf = (home) => JSON.parse(readFileSync(join(home, ".claude", "microverse", "projects.json"), "utf8"));
const inboxEvents = (home) => JSON.parse(inbox(home, "list", "--json").out).events;
const slugOf = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();

// A home, a hub folder (initialised) and a repository with a profile, which
// belongs to that home: the profile is approved there, not in the default home.
function setup({ init = true } = {}) {
  const home = newDir("hubhome");
  const folder = newDir("hubdir");
  if (init) assert.equal(hub(home, folder, "init").code, 0);
  return { home, folder };
}

function repo(home, { approve = true, name } = {}) {
  const r = makeRepo({ setup: [], checks: [] }, { approve: false });
  if (approve) approveProfile(home, r.dir);
  return { ...r, name };
}

// A conversation transcript of `root` whose last line is stamped `ageMs` ago,
// its file time as fresh as now; `folder` overrides the folder name.
function conversation(home, root, ageMs, { folder = slugOf(root), file = "c.jsonl" } = {}) {
  const dir = join(home, ".claude", "projects", folder);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  writeFileSync(path, `${JSON.stringify({ timestamp: new Date(Date.now() - ageMs).toISOString(), type: "user" })}\n`);
  utimesSync(path, new Date(), new Date());
}

function agent(home, root, id, type) {
  const dir = join(home, ".claude", "projects", slugOf(root), "main", "subagents");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `agent-${id}.jsonl`), `${JSON.stringify({ timestamp: new Date().toISOString() })}\n`);
  writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, description: "task" }));
}

test("T1: init writes the marker and the registry; a second folder needs --move", () => {
  const { home, folder } = setup();
  assert.deepEqual(JSON.parse(readFileSync(join(folder, ".claude", "orchestration", "hub.json"), "utf8")), { v: 1 });
  assert.deepEqual(registryOf(home), { v: 1, hub: folder, projects: [] });
  assert.equal(hub(home, folder, "init").code, 0, "the same folder again is fine");

  const other = newDir("hubdir");
  const refused = hub(home, other, "init");
  assert.equal(refused.code, 2);
  assert.match(refused.out, /already/);
  assert.equal(existsSync(join(other, ".claude", "orchestration", "hub.json")), false);
  assert.equal(registryOf(home).hub, folder);

  assert.equal(hub(home, other, "init", "--move").code, 0);
  assert.equal(registryOf(home).hub, other);
  assert.equal(existsSync(join(folder, ".claude", "orchestration", "hub.json")), false, "the old marker is removed");
  // The old folder is no longer the hub, marker or not.
  assert.equal(hub(home, folder, "status", "--json").code, 1);
  assert.equal(hub(home, other, "status", "--json").code, 0);
});

test("T2: init refuses a folder with a profile and a folder inside a project", () => {
  const home = newDir("hubhome");
  const { dir } = repo(home);
  const direct = hub(home, dir, "init");
  assert.equal(direct.code, 2);
  assert.match(direct.out, /profile/);
  const sub = join(dir, "sub");
  mkdirSync(sub);
  const inside = hub(home, sub, "init");
  assert.equal(inside.code, 2);
  assert.match(inside.out, /inside the project/);
  assert.equal(existsSync(join(home, ".claude", "microverse", "projects.json")), false);
  assert.equal(existsSync(join(sub, ".claude", "orchestration", "hub.json")), false);
});

test("T3: add refuses a folder without profile; a subfolder registers the main worktree", () => {
  const { home, folder } = setup();
  const bare = newDir("noprofile");
  const refused = hub(home, folder, "add", bare);
  assert.equal(refused.code, 2);
  assert.equal(registryOf(home).projects.length, 0);

  const missing = hub(home, folder, "add", join(bare, "nope"));
  assert.equal(missing.code, 2);

  const { dir, wt } = repo(home);
  mkdirSync(join(dir, "pkg"));
  // From a subfolder, and from an agent worktree: the root is the main worktree.
  assert.equal(hub(home, folder, "add", join(dir, "pkg"), "--name", "first").code, 0);
  const [p] = registryOf(home).projects;
  assert.equal(p.root, dir);
  assert.deepEqual({ name: p.name, rank: p.rank, paused: p.paused, session: p.session }, { name: "first", rank: 1, paused: false, session: null });
  assert.match(p.added, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

  const viaWorktree = hub(home, folder, "add", wt, "--name", "second");
  assert.equal(viaWorktree.code, 2, "the same root again");
  assert.match(viaWorktree.out, /already registered as first/);
});

test("add: default name from the folder, rank after the largest, remove touches no file", () => {
  const { home, folder } = setup();
  const a = repo(home).dir;
  const b = repo(home).dir;
  assert.equal(hub(home, folder, "add", a).code, 0);
  assert.equal(hub(home, folder, "add", b).code, 0);
  const [pa, pb] = registryOf(home).projects;
  assert.match(pa.name, /^[a-z0-9-]{1,24}$/);
  assert.match(pa.name, /^microverse-/);
  assert.deepEqual([pa.rank, pb.rank], [1, 2]);
  assert.equal(hub(home, folder, "rank", pb.name, "7").code, 0);
  const c = repo(home).dir;
  assert.equal(hub(home, folder, "add", c, "--name", "third").code, 0);
  assert.equal(registryOf(home).projects.at(-1).rank, 8);

  assert.equal(hub(home, folder, "remove", "third").code, 0);
  assert.equal(registryOf(home).projects.length, 2);
  assert.equal(existsSync(join(c, ".claude", "orchestration", "profile.json")), true);
  assert.equal(hub(home, folder, "remove", "third").code, 2);
});

test("T4: a duplicate name and a duplicate root are refused", () => {
  const { home, folder } = setup();
  const a = repo(home).dir;
  const b = repo(home).dir;
  assert.equal(hub(home, folder, "add", a, "--name", "alpha").code, 0);
  const sameName = hub(home, folder, "add", b, "--name", "alpha");
  assert.equal(sameName.code, 2);
  assert.match(sameName.out, /already used/);
  const sameRoot = hub(home, folder, "add", a, "--name", "beta");
  assert.equal(sameRoot.code, 2);
  assert.match(sameRoot.out, /already registered as alpha/);
  assert.equal(hub(home, folder, "add", b, "--name", "Bad Name").code, 2);
  assert.equal(hub(home, folder, "add", b, "--name", "x".repeat(25)).code, 2);
  assert.equal(registryOf(home).projects.length, 1);
});

test("T5: rank, pause and resume write the registry and one event for the hub", () => {
  const { home, folder } = setup();
  assert.equal(hub(home, folder, "add", repo(home).dir, "--name", "alpha").code, 0);

  assert.equal(hub(home, folder, "rank", "alpha", "3", "--via", "board", "--author", "hub").code, 0);
  assert.equal(registryOf(home).projects[0].rank, 3);
  assert.equal(hub(home, folder, "pause", "alpha").code, 0);
  assert.equal(registryOf(home).projects[0].paused, true);
  assert.equal(hub(home, folder, "resume", "alpha", "--via", "board").code, 0);
  assert.equal(registryOf(home).projects[0].paused, false);

  const events = inboxEvents(home);
  assert.deepEqual(
    events.map((e) => [e.kind, e.target, e.via, e.author, e.value]),
    [
      ["rank", "hub", "board", "hub", 3],
      ["pause", "hub", "cli", "user", undefined],
      ["resume", "hub", "board", "user", undefined],
    ],
  );

  for (const bad of [["rank", "alpha", "0"], ["rank", "alpha", "x"], ["rank", "alpha", "1.5"], ["rank", "nobody", "2"], ["pause", "nobody"], ["rank", "alpha", "2", "--via", "web"], ["rank", "alpha", "2", "--author", "bot"]]) {
    assert.equal(hub(home, folder, ...bad).code, 2, bad.join(" "));
  }
  assert.equal(registryOf(home).projects[0].rank, 3);
  assert.equal(inboxEvents(home).length, 3, "a refusal leaves no event");
});

test("T6: status outside the hub is an error with code 1", () => {
  const { home, folder } = setup();
  const elsewhere = newDir("elsewhere");
  const json = hub(home, elsewhere, "status", "--json");
  assert.equal(json.code, 1);
  assert.match(JSON.parse(json.out).error, /not the hub/);
  assert.equal(hub(home, elsewhere, "status").code, 1);

  // A marker alone does not make a hub: the registry must name the folder.
  mkdirSync(join(elsewhere, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(elsewhere, ".claude", "orchestration", "hub.json"), '{"v":1}');
  assert.equal(hub(home, elsewhere, "status", "--json").code, 1);
  // The registry alone does not either.
  const { home: home2 } = setup();
  assert.equal(hub(home2, newDir("elsewhere"), "status", "--json").code, 1);
  assert.equal(hub(home, folder, "status", "--json").code, 0);
  // No registry at all.
  assert.equal(hub(newDir("hubhome"), elsewhere, "status", "--json").code, 1);
});

test("T7: status --json gives the contract: sections, trust, activity, agents, inbox", () => {
  const { home, folder } = setup();
  const a = repo(home).dir;
  const b = repo(home, { approve: false }).dir;
  assert.equal(hub(home, folder, "add", a, "--name", "alpha").code, 0);
  assert.equal(hub(home, folder, "add", b, "--name", "beta").code, 0);

  writeFileSync(
    join(a, "CLAUDE.local.md"),
    ["# State", "", "## Missions", "| Id | Branch | State |", "|---|---|---|", "| M1 | feat/x | running |", "", "## Questions", "", "- Q7 (notes/x.md) : pick one", "- Answered: Q1 a (2026-01-01)", "", "## Resume", "free text", "", "Last report: abc1234 merged x", ""].join("\n"),
  );
  writeFileSync(join(b, "CLAUDE.local.md"), "## Questions\n- Q1 (notes/y.md) : secret\n");

  // alpha: a conversation 2 min old in a folder named in capitals (and a root
  // with a lowercase drive letter on Windows); beta: 12 min old with a fresh file time.
  if (process.platform === "win32") {
    const reg = registryOf(home);
    reg.projects[0].root = reg.projects[0].root[0].toLowerCase() + reg.projects[0].root.slice(1);
    writeFileSync(join(home, ".claude", "microverse", "projects.json"), JSON.stringify(reg));
  }
  conversation(home, a, 2 * 60e3, { folder: slugOf(a).toUpperCase() });
  conversation(home, a, 30 * 60e3, { folder: slugOf(a).toUpperCase(), file: "old.jsonl" });
  conversation(home, b, 12 * 60e3);
  agent(home, a, "one", "microverse:morty");
  agent(home, a, "two", "microverse:meeseeks");
  assert.equal(inbox(home, "add", "--kind", "answer", "--target", a, "--question", "Q7", "--value", "b").code, 0);
  assert.equal(inbox(home, "add", "--kind", "note", "--target", "hub", "--value", "hello").code, 0);

  const r = hub(home, folder, "status", "--json");
  assert.equal(r.code, 0, r.out);
  const s = JSON.parse(r.out);
  assert.equal(s.v, 1);
  assert.equal(s.hub, folder);
  assert.deepEqual(s.inbox, { pending: { hub: 1 } });
  assert.deepEqual(s.warnings, []);
  const [pa, pb] = s.projects;
  assert.deepEqual([pa.name, pa.rank, pa.paused, pa.session, pa.trust], ["alpha", 1, false, null, "approved"]);
  assert.ok(Math.abs(Date.now() - pa.lastActivity - 2 * 60e3) < 30e3, `lastActivity ${pa.lastActivity}`);
  assert.equal(pa.agents, 1, "the meeseeks is not counted");
  assert.deepEqual(pa.inbox, { pending: 1, answers: ["Q7"] });
  assert.deepEqual(pa.state, {
    exists: true,
    missions: "| Id | Branch | State |\n|---|---|---|\n| M1 | feat/x | running |",
    questions: "- Q7 (notes/x.md) : pick one\n- Answered: Q1 a (2026-01-01)",
    lastReport: "Last report: abc1234 merged x",
  });

  assert.deepEqual([pb.name, pb.rank, pb.trust, pb.state, pb.agents], ["beta", 2, "unapproved", null, 0]);
  assert.ok(Math.abs(Date.now() - pb.lastActivity - 12 * 60e3) < 30e3, "the stamp, not the file time");
  assert.deepEqual(pb.inbox, { pending: 0, answers: [] });

  const t = hub(home, folder, "status");
  assert.equal(t.code, 0);
  const lines = t.out.split("\n");
  assert.match(lines[1], /^1\. alpha — approved, active, 1 agent\(s\), 1 question\(s\), inbox 1$/);
  assert.match(lines[2], /^2\. beta — unapproved, idle 12m, 0 agent\(s\), 0 question\(s\), inbox 0$/);
});

test("status: a section is cut at 8 KiB, a project without state file or transcripts is shown", () => {
  const { home, folder } = setup();
  const a = repo(home).dir;
  assert.equal(hub(home, folder, "add", a, "--name", "alpha").code, 0);
  let s = JSON.parse(hub(home, folder, "status", "--json").out);
  assert.deepEqual(s.projects[0].state, { exists: false, missions: "", questions: "", lastReport: null });
  assert.equal(s.projects[0].lastActivity, null);

  writeFileSync(join(a, "CLAUDE.local.md"), `## Missions\n${"é".repeat(6000)}\n`);
  s = JSON.parse(hub(home, folder, "status", "--json").out);
  const m = s.projects[0].state.missions;
  assert.ok(Buffer.byteLength(m) <= 8192 && Buffer.byteLength(m) > 8000);
  assert.doesNotMatch(m, /\ufffd/);
});

const QUESTION_NOTES = ["# Notes", "", "### Q7. Pick one", "Context line.", "", "- **a.** Keep : stays", "- **b.** Drop : goes", "", "```", "# not a heading", "```", "", "### Q70. Other", "text"].join("\n");

function questionSetup() {
  const { home, folder } = setup();
  const a = repo(home).dir;
  assert.equal(hub(home, folder, "add", a, "--name", "alpha").code, 0);
  mkdirSync(join(a, "notes"), { recursive: true });
  writeFileSync(join(a, "notes", "x.md"), QUESTION_NOTES);
  return { home, folder, a };
}

test("B5-T5: question gives the raw block cited by the bullet, up to the next heading", () => {
  const { home, folder, a } = questionSetup();
  writeFileSync(join(a, "CLAUDE.local.md"), "## Questions\n- Q7 (notes/x.md) : pick one\n- Answered: Q1 a\n");
  const r = hub(home, folder, "question", "alpha", "Q7", "--json");
  assert.equal(r.code, 0, r.out);
  const out = JSON.parse(r.out);
  assert.equal(out.v, 1);
  assert.equal(out.block, ["### Q7. Pick one", "Context line.", "", "- **a.** Keep : stays", "- **b.** Drop : goes", "", "```", "# not a heading", "```", ""].join("\n"));
  // Not pending, not in the file, bad id: refused.
  for (const bad of [["alpha", "Q1"], ["alpha", "Q8"], ["alpha", "7"], ["nobody", "Q7"]]) {
    const b = hub(home, folder, "question", ...bad, "--json");
    assert.equal(b.code, 2, bad.join(" "));
    assert.ok(JSON.parse(b.out).error);
  }
});

test("B5-T5: question refuses a path that leaves the project, even to a real file", () => {
  const { home, folder, a } = questionSetup();
  writeFileSync(join(a, "..", "x.md"), QUESTION_NOTES);
  writeFileSync(join(a, "CLAUDE.local.md"), "## Questions\n- Q7 (../x.md) : pick one\n");
  const r = hub(home, folder, "question", "alpha", "Q7", "--json");
  assert.equal(r.code, 2);
  assert.match(JSON.parse(r.out).error, /outside/);
  writeFileSync(join(a, "CLAUDE.local.md"), `## Questions\n- Q7 (${join(a, "notes", "x.md").replace(/\\/g, "/")}) : pick one\n`);
  const abs = hub(home, folder, "question", "alpha", "Q7", "--json");
  assert.equal(abs.code, 2);
  assert.match(JSON.parse(abs.out).error, /outside/);
});

test("B5-T5: question is refused outside the hub and for an unapproved project", () => {
  const { home, folder, a } = questionSetup();
  writeFileSync(join(a, "CLAUDE.local.md"), "## Questions\n- Q7 (notes/x.md) : pick one\n");
  assert.equal(hub(home, a, "question", "alpha", "Q7", "--json").code, 2);
  const other = repo(home, { approve: false }).dir;
  assert.equal(hub(home, folder, "add", other, "--name", "beta").code, 0);
  mkdirSync(join(other, "notes"), { recursive: true });
  writeFileSync(join(other, "notes", "x.md"), QUESTION_NOTES);
  writeFileSync(join(other, "CLAUDE.local.md"), "## Questions\n- Q7 (notes/x.md) : pick one\n");
  assert.equal(hub(home, folder, "question", "beta", "Q7", "--json").code, 2);
});

test("B5: status lists the questions that have an answer waiting in the inbox, per project", () => {
  const { home, folder, a } = questionSetup();
  assert.equal(inbox(home, "add", "--kind", "answer", "--target", a, "--question", "Q7", "--value", "a").code, 0);
  assert.equal(inbox(home, "add", "--kind", "answer", "--target", "hub", "--question", "Q9", "--value", "a").code, 0);
  let s = JSON.parse(hub(home, folder, "status", "--json").out);
  assert.deepEqual(s.projects[0].inbox, { pending: 1, answers: ["Q7"] });
  const [event] = inboxEvents(home).filter((e) => e.question === "Q7");
  assert.equal(inbox(home, "ack", event.id, "--target", a).code, 0);
  s = JSON.parse(hub(home, folder, "status", "--json").out);
  assert.deepEqual(s.projects[0].inbox, { pending: 0, answers: [] });
});

test("T8: session validates the id", () => {
  const { home, folder } = setup();
  assert.equal(hub(home, folder, "add", repo(home).dir, "--name", "alpha").code, 0);
  for (const bad of ["abc", "local_", "local_a b", "local_../x", `local_${"a".repeat(81)}`, "LOCAL_x"]) {
    assert.equal(hub(home, folder, "session", "alpha", bad).code, 2, bad);
  }
  assert.equal(registryOf(home).projects[0].session, null);
  assert.equal(hub(home, folder, "session", "alpha", "local_0a1b-2C").code, 0);
  assert.equal(registryOf(home).projects[0].session, "local_0a1b-2C");
  assert.equal(hub(home, folder, "session", "alpha", "none").code, 0);
  assert.equal(registryOf(home).projects[0].session, null);
  assert.equal(hub(home, folder, "session", "nobody", "none").code, 2);
});

test("an unreadable registry is reported and never overwritten", () => {
  const { home, folder } = setup();
  const file = join(home, ".claude", "microverse", "projects.json");
  writeFileSync(file, "{ not json");
  assert.equal(hub(home, folder, "add", repo(home).dir).code, 2);
  assert.equal(hub(home, folder, "init", "--move").code, 2);
  assert.equal(hub(home, folder, "status", "--json").code, 1);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
});

test("T9: the registry stays readable while 100 ranks rewrite it", async () => {
  const { home, folder } = setup();
  assert.equal(hub(home, folder, "add", repo(home).dir, "--name", "alpha").code, 0);
  const code = `
    const { readRegistry } = require(${JSON.stringify(join(ROOT, "scripts", "hub-lib.js"))});
    let ok = 0, bad = 0, stop = false;
    process.stdin.on("data", () => {}).on("end", () => { stop = true; });
    // A reader that never lets go of the file starves the rename on Windows:
    // read once every few milliseconds, still far more often than real readers.
    (function tick() {
      const r = readRegistry(); if (r.registry && r.registry.projects.length === 1) ok++; else bad++;
      if (stop) { console.log(JSON.stringify({ ok, bad })); return; }
      setTimeout(tick, 5);
    })();`;
  const reader = spawn(process.execPath, ["-e", code], { env: { ...process.env, ...envOf(home) }, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  reader.stdout.on("data", (d) => (out += d));
  const done = new Promise((res) => reader.on("close", res));
  // The reader loops until its stdin closes: close it even when a rank fails,
  // or the child keeps the test runner alive forever.
  try {
    for (let i = 1; i <= 100; i++) {
      const r = hub(home, folder, "rank", "alpha", String(i));
      assert.equal(r.code, 0, `rank ${i}: ${r.out}`);
    }
  } finally {
    reader.stdin.end();
    const kill = setTimeout(() => reader.kill(), 10000);
    await done;
    clearTimeout(kill);
  }
  const { ok, bad } = JSON.parse(out);
  assert.equal(bad, 0);
  assert.ok(ok > 0);
  assert.equal(registryOf(home).projects[0].rank, 100);
});
