"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT, git, commitFile, emptyHome, approveProfile } = require("./helpers.js");
const { projectSlug } = require("../scripts/orch-lib.js");

const HOOK = join(ROOT, "scripts", "after-compact.js");
const HEADER =
  "Conversation compacted: CLAUDE.local.md is reloaded and is the state of reference; agents still running keep reporting here; continue with the orchestration skill.";

const LOAD_SKILL =
  "This project is orchestrated with microverse: before replying, call the Skill tool with `microverse:orchestration`, unless its text is already in this conversation.";

const tmp = () => realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-compact-")));

function withProfile(dir, { approve = true } = {}) {
  mkdirSync(join(dir, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(dir, ".claude", "orchestration", "profile.json"), "{}");
  if (approve) approveProfile(emptyHome, dir);
}

// Never the real plugin data: the hook writes its snapshot there.
const DATA = tmp();

const run = (dir, input, { env = {}, preload } = {}) =>
  spawnSync(process.execPath, [...(preload ? ["--require", preload] : []), HOOK], {
    input: typeof input === "string" ? input : JSON.stringify({ session_id: "s1", cwd: dir, source: "compact", ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, HOME: emptyHome, USERPROFILE: emptyHome, CLAUDE_PLUGIN_DATA: DATA, ...env },
  });

const message = (r) => JSON.parse(r.stdout).hookSpecificOutput.additionalContext;

test("without a profile, with another source, or on bad input the hook is silent", () => {
  const bare = tmp();
  for (const source of ["startup", "resume", "clear", "compact"]) {
    const r = run(bare, { source });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  const dir = tmp();
  withProfile(dir);
  for (const r of [run(dir, { source: "toString" }), run(dir, { source: "other" }), run(dir, "not json"), run(dir, "")]) {
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
});

test("outside a git repository only the orientation line is given", () => {
  const dir = tmp();
  withProfile(dir);
  const r = run(dir, {});
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.hookEventName, "SessionStart");
  assert.equal(message(r), [LOAD_SKILL, HEADER].join("\n"));
});

test("agent worktrees are listed with their merge status, others are left out", () => {
  const dir = tmp();
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "core.autocrlf", "false");
  withProfile(dir);
  commitFile(dir, "base.txt", "base\n");

  const done = join(dir, ".claude", "worktrees", "agent-done");
  git(dir, "worktree", "add", "-q", "-b", "feat/done", done);
  commitFile(done, "done.txt", "done\n");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge: done", "feat/done");

  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n");

  const detached = join(dir, ".claude", "worktrees", "agent-detached");
  git(dir, "worktree", "add", "-q", "--detach", detached);
  commitFile(detached, "detached.txt", "detached\n");

  const outside = join(tmp(), "elsewhere");
  git(dir, "worktree", "add", "-q", "-b", "feat/outside", outside);

  // Drive letter in lower case: git prints it the other way on Windows.
  const r = run(dir.replace(/^[A-Z]:/, (d) => d.toLowerCase()), {});
  assert.equal(r.status, 0);
  const out = message(r);
  assert.equal(
    out,
    [
      LOAD_SKILL,
      HEADER,
      "Agent worktrees:",
      "- (detached) (.claude/worktrees/agent-detached): not merged",
      "- feat/done (.claude/worktrees/agent-done): merged",
      "- feat/open (.claude/worktrees/agent-open): not merged",
    ].join("\n"),
  );
});

function repoWith(dir) {
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "core.autocrlf", "false");
  withProfile(dir);
  commitFile(dir, "base.txt", "base\n");
}

test("on startup and resume, worktrees are listed with last commit and uncommitted changes", () => {
  const dir = tmp();
  repoWith(dir);

  const done = join(dir, ".claude", "worktrees", "agent-done");
  git(dir, "worktree", "add", "-q", "-b", "feat/done", done);
  commitFile(done, "done.txt", "done\n", "feat: finish the import");
  git(dir, "merge", "-q", "--no-ff", "-m", "merge: done", "feat/done");

  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n", "wip: first step of the export");
  writeFileSync(join(open, "open.txt"), "edited\n");

  const clean = join(dir, ".claude", "worktrees", "agent-clean");
  git(dir, "worktree", "add", "-q", "-b", "feat/clean", clean);
  commitFile(clean, "clean.txt", "clean\n", "feat: clean step");

  const rows = (m) => m.split("\n").filter((l) => l.startsWith("- "));
  const expected = [
    "- feat/clean (.claude/worktrees/agent-clean): not merged, last commit <sha> feat: clean step, no uncommitted changes",
    "- feat/done (.claude/worktrees/agent-done): merged, last commit <sha> feat: finish the import, no uncommitted changes",
    "- feat/open (.claude/worktrees/agent-open): not merged, last commit <sha> wip: first step of the export, UNCOMMITTED CHANGES",
  ];
  for (const source of ["startup", "clear"]) {
    const m = message(run(dir, { source }));
    const lines = m.split("\n");
    assert.equal(lines[0], LOAD_SKILL);
    assert.match(lines[1], /^New conversation: /);
    assert.deepEqual(rows(m).map((l) => l.replace(/ [0-9a-f]{7,} /, " <sha> ")), expected);
  }
  const resumed = message(run(dir, { source: "resume" }));
  assert.equal(resumed.split("\n")[0], LOAD_SKILL);
  assert.match(resumed.split("\n")[1], /^Conversation resumed: /);
  assert.equal(rows(resumed).length, 3);
});

test("compact keeps its orientation line and rows without commit details", () => {
  const dir = tmp();
  repoWith(dir);
  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n");
  writeFileSync(join(open, "open.txt"), "edited\n");
  assert.equal(
    message(run(dir, {})),
    [LOAD_SKILL, HEADER, "Agent worktrees:", "- feat/open (.claude/worktrees/agent-open): not merged"].join("\n"),
  );
});

test("every source with a profile gives the skill instruction first, alone when there is no agent worktree", () => {
  const dir = tmp();
  repoWith(dir);
  for (const source of ["startup", "resume", "clear"]) {
    const r = run(dir, { source });
    assert.equal(r.status, 0);
    assert.equal(message(r), LOAD_SKILL);
  }
  assert.equal(message(run(dir, { source: "compact" })), [LOAD_SKILL, HEADER].join("\n"));
  // Not a profile-less repository: no profile, no output, even in a git repo.
  const bare = tmp();
  git(bare, "init", "-q", "-b", "main", ".");
  for (const source of ["startup", "clear"]) assert.equal(run(bare, { source }).stdout, "");
});

test("clear, resume and compact give the instruction before the orientation and the rows", () => {
  const dir = tmp();
  repoWith(dir);
  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n");
  const cleared = message(run(dir, { source: "clear" })).split("\n");
  assert.deepEqual(cleared.slice(0, 2).map((l) => l.slice(0, 16)), [LOAD_SKILL.slice(0, 16), "New conversation"]);
  assert.ok(cleared.some((l) => l.startsWith("- feat/open")));
  const compacted = message(run(dir, { source: "compact" })).split("\n");
  assert.deepEqual(compacted.slice(0, 2), [LOAD_SKILL, HEADER]);
  const resumed = message(run(dir, { source: "resume" })).split("\n");
  assert.equal(resumed[0], LOAD_SKILL);
});

test("when listing worktrees fails, startup still gives the instruction and the transcript", () => {
  const dir = tmp();
  withProfile(dir); // not a git repository: nothing to list
  const transcript_path = join(tmp(), "s.jsonl");
  assert.equal(
    message(run(dir, { source: "startup", transcript_path })),
    [LOAD_SKILL, `Transcript of this conversation: ${transcript_path}`].join("\n"),
  );
});

test("the transcript path is given on every source, alone when nothing else is to say", () => {
  const dir = tmp();
  repoWith(dir);
  const transcript_path = join(tmp(), "session-1.jsonl");
  const line = `Transcript of this conversation: ${transcript_path}`;
  // No agent worktree: startup, clear and resume give the instruction and the transcript line.
  for (const source of ["startup", "clear", "resume"]) assert.equal(message(run(dir, { source, transcript_path })), [LOAD_SKILL, line].join("\n"));
  assert.equal(message(run(dir, { transcript_path })), [LOAD_SKILL, HEADER, line].join("\n"));

  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n");
  for (const source of ["startup", "clear", "resume", "compact"]) {
    const lines = message(run(dir, { source, transcript_path })).split("\n");
    assert.equal(lines.at(-1), line);
    assert.ok(lines.some((l) => l.startsWith("- feat/open")));
  }
});

test("without a transcript_path in the payload no transcript line is given", () => {
  const dir = tmp();
  repoWith(dir);
  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  commitFile(open, "open.txt", "open\n");
  for (const source of ["startup", "resume", "compact"]) {
    assert.ok(!message(run(dir, { source })).includes("Transcript"));
  }
  assert.ok(!message(run(dir, { source: "compact", transcript_path: "" })).includes("Transcript"));
});

test("a hostile commit subject and branch name reach the context cleaned and bounded", () => {
  const dir = tmp();
  repoWith(dir);
  const open = join(dir, ".claude", "worktrees", "agent-open");
  // Git refuses ASCII controls in a ref name but accepts C1, U+2028 and tag characters.
  git(dir, "worktree", "add", "-q", "-b", "feat/a\u009bb\u2028c\u{e0041}d", open);
  const subject = `fix: x\r\u001b]0;PWNED\u0007\u001b[31m\u2028\u{e0049}${"y".repeat(300)}`;
  commitFile(open, "open.txt", "open\n", subject);
  for (const source of ["startup", "resume"]) {
    const m = message(run(dir, { source }));
    assert.doesNotMatch(m, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u{e0000}-\u{e007f}]/u, source);
    const row = m.split("\n").find((l) => l.startsWith("- (invalid name)"));
    assert.ok(row.startsWith("- (invalid name) (.claude/worktrees/agent-open): not merged, last commit "), row);
    assert.match(row, /fix: x\]0;PWNED\[31m/);
    assert.ok(row.length < 100 + 100 + 120, `row too long: ${row.length}`);
    assert.ok(row.includes("…"));
  }
});

// A hub folder: its marker, and a registry in `home` that names it (or another
// folder). No profile, no git.
function hubIn(home, { registered = true } = {}) {
  const dir = tmp();
  mkdirSync(join(dir, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(dir, ".claude", "orchestration", "hub.json"), '{"v":1}');
  mkdirSync(join(home, ".claude", "microverse"), { recursive: true });
  const hub = registered ? dir : join(tmp(), "elsewhere");
  writeFileSync(join(home, ".claude", "microverse", "projects.json"), JSON.stringify({ v: 1, hub, projects: [] }));
  return dir;
}

const runIn = (home, dir, source = "startup") =>
  spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: dir, source }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: DATA },
  });

const HUB_LINE =
  "This folder is the microverse hub: before replying, call the Skill tool with microverse:hub. CLAUDE.local.md is its state; run orch-hub status.";

test("T1: a registered hub without git or profile gets the hub message on every source", () => {
  const home = tmp();
  const dir = hubIn(home);
  for (const source of ["startup", "resume", "clear", "compact"]) {
    const r = runIn(home, dir, source);
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.hookEventName, "SessionStart");
    assert.equal(message(r), HUB_LINE);
  }
});

test("T2: pending events of the hub add the Inbox line, those of a project do not", () => {
  const home = tmp();
  const dir = hubIn(home);
  const add = (target) => {
    const r = spawnSync(process.execPath, [join(ROOT, "bin", "orch-inbox"), "add", "--target", target, "--kind", "pause"], { encoding: "utf8", cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: "" } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  };
  add("hub");
  add("hub");
  add(join(tmp(), "project"));
  assert.equal(message(runIn(home, dir)), `${HUB_LINE}\nInbox: 2 pending event(s) for the hub`);
});

test("T3: a marker without a registry naming the folder is silent", () => {
  const home = tmp();
  const dir = hubIn(home, { registered: false });
  assert.equal(runIn(home, dir).stdout, "");
  // No registry at all, and an unreadable one: silent too.
  assert.equal(runIn(tmp(), dir).stdout, "");
  writeFileSync(join(home, ".claude", "microverse", "projects.json"), "{broken");
  assert.equal(runIn(home, dir).stdout, "");
});

test("T4: an ordinary project is told the same whether or not a hub is registered", () => {
  const dir = tmp();
  withProfile(dir);
  const alone = run(dir, { source: "startup" });
  const home = tmp();
  hubIn(home);
  approveProfile(home, dir);
  const withHub = runIn(home, dir);
  assert.equal(message(withHub), message(alone));
  assert.ok(message(alone).startsWith(LOAD_SKILL));
});

// Open boxes of the notes. `E59 T<n>` tests run outside git, where the folder is
// its own main worktree.
const notes = (dir, name, lines, ageDays = 0) => {
  mkdirSync(join(dir, "notes"), { recursive: true });
  const file = join(dir, "notes", name);
  writeFileSync(file, `${lines.join("\n")}\n`);
  const at = new Date(Date.now() - ageDays * 86400e3);
  utimesSync(file, at, at);
};
const state = (dir, lines) => writeFileSync(join(dir, "CLAUDE.local.md"), `${lines.join("\n")}\n`);
const project = () => {
  const dir = tmp();
  withProfile(dir);
  return dir;
};
const head = (missing, open, waiting) =>
  `Open items not in CLAUDE.local.md: ${missing} (of ${open} open, ${waiting} waiting on the user; orch-open --missing lists all). Name the Id in the state file, or mark [x]/[-]/[>]:`;
// What the hook adds after the skill instruction and the compaction line.
const block = (r) => {
  assert.equal(r.status, 0, r.stderr);
  const lines = message(r).split("\n");
  assert.deepEqual(lines.slice(0, 2), [LOAD_SKILL, HEADER]);
  return lines.slice(2);
};
const snapshotOf = (data, dir) => join(data, "open-items", `${projectSlug(dir)}.json`);
const vanishedLine = (names) => `Vanished since last start: ${names} (open before, absent from every note now)`;

test("E59 T1: with every box followed the output is what it was without boxes", () => {
  const dir = project();
  notes(dir, "E1.md", ["- [ ] E1-A: cited", "- [?] E1-B: asked (Q7)", "- [x] E1-C: done", "- [-] E1-D: dropped", "- [>] E1-E: parked"]);
  state(dir, ["E1-A is running.", "", "## Questions", "", "- Q7: which layout?"]);
  assert.equal(message(run(dir, {})), [LOAD_SKILL, HEADER].join("\n"));
  assert.equal(message(run(dir, { source: "startup" })), LOAD_SKILL);
});

test("E59 T2: five cases at most, newest file then highest line first", () => {
  const dir = project();
  const filler = Array.from({ length: 19 }, () => "text");
  // Alphabetical order and line numbers both point at the older file.
  notes(dir, "a-old.md", [...filler, "- [ ] E1-A: one", "- [ ] E1-B: two", "- [?] E1-C: three (Q9)", "- [ ] E1-D: four"], 10);
  notes(dir, "z-new.md", ["title", "- [ ] E2-A: five", "- [ ] E2-B: six", "- [ ] E2-C: seven", "- [ ] E2-D: cited", "- [x] E2-E: done"]);
  state(dir, ["E2-D is running."]);
  assert.deepEqual(block(run(dir, {})), [
    head(7, 7, 1),
    "- E2-C (notes/z-new.md:4): seven",
    "- E2-B (notes/z-new.md:3): six",
    "- E2-A (notes/z-new.md:2): five",
    "- E1-D (notes/a-old.md:23): four",
    "- E1-C (notes/a-old.md:22): three (Q9)",
    "+2 more",
  ]);
  const transcript_path = join(tmp(), "s.jsonl");
  const lines = message(run(dir, { source: "startup", transcript_path })).split("\n");
  assert.equal(lines[1], head(7, 7, 1));
  assert.equal(lines.at(-1), `Transcript of this conversation: ${transcript_path}`);
});

test("E59: the block stays under 1 KB with long multibyte texts, dropping cases into +k more", () => {
  const dir = project();
  const long = (i) => `- [ ] E${i}-${"x".repeat(80)}: ${"é".repeat(200)}`;
  notes(dir, `${"n".repeat(90)}.md`, [...Array.from({ length: 7 }, (_, i) => long(i)), "- [ ] broken", "- [ ] E9-Z: short"]);
  const lines = block(run(dir, {}));
  assert.ok(Buffer.byteLength(lines.join("\n")) < 1024, String(Buffer.byteLength(lines.join("\n"))));
  const cases = lines.filter((l) => l.startsWith("- "));
  assert.ok(cases.length >= 1 && cases.length < 5, String(cases.length));
  assert.ok(lines.includes(`+${8 - cases.length} more`), lines.join("\n"));
  assert.equal(lines.at(-1), "Malformed boxes: 1 (orch-open --check)");
  const long1 = cases.find((l) => !l.startsWith("- E9-Z"));
  const [, id, path, text] = /^- (\S+) \((.*):\d+\): (.*)$/.exec(long1);
  assert.deepEqual([id.length, path.length, text.length], [40, 60, 100]);
});

test("E59 T3: a case text is cleaned and cut, a lone carriage return makes the box malformed", () => {
  const dir = project();
  const hostile = `fix \u001b]0;PWNED\u0007\u001b[31m \u009b\u{e0049}${"y".repeat(300)}`;
  notes(dir, "E1.md", [`- [ ] E1-A: ${hostile}`, "- [ ] E1-B: before\rINJECTED"]);
  const r = run(dir, {});
  const out = message(r);
  assert.doesNotMatch(out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u{e0000}-\u{e007f}]/u);
  assert.doesNotMatch(out, /INJECTED/);
  const lines = block(r);
  const text = lines[1].slice("- E1-A (notes/E1.md:1): ".length);
  assert.ok(text.startsWith("fix ]0;PWNED[31m yyy"), text);
  assert.equal([...text].length, 100);
  assert.ok(text.endsWith("…"));
  assert.equal(lines[2], "Malformed boxes: 1 (orch-open --check)");
});

test("E59 T4: a box gone from every note is reported once", () => {
  const dir = project();
  const data = tmp();
  const env = { CLAUDE_PLUGIN_DATA: data };
  notes(dir, "E1.md", ["- [ ] E1-A: a", "- [?] E1-B: b", "- [>] E1-C: c"]);
  state(dir, ["E1-A E1-B"]);
  // First pass: nothing to compare with.
  assert.deepEqual(message(run(dir, {}, { env })), [LOAD_SKILL, HEADER].join("\n"));
  assert.deepEqual(JSON.parse(readFileSync(snapshotOf(data, dir), "utf8")).ids, ["E1-A", "E1-B", "E1-C"]);
  notes(dir, "E1.md", ["nothing left"]);
  assert.deepEqual(block(run(dir, {}, { env })), [vanishedLine("E1-A, E1-B, E1-C")]);
  assert.equal(message(run(dir, {}, { env })), [LOAD_SKILL, HEADER].join("\n"));
});

test("E59 T4: a box marked done, moved to another note or broken has not vanished", () => {
  const dir = project();
  const data = tmp();
  const env = { CLAUDE_PLUGIN_DATA: data };
  notes(dir, "E1.md", ["- [ ] E1-A: a", "- [ ] E1-B: b", "- [ ] E1-C: c"]);
  state(dir, ["E1-A E1-B E1-C"]);
  run(dir, {}, { env });
  notes(dir, "E1.md", ["- [x] E1-A: a", "- [ ] E1-C without colon"]);
  notes(dir, "E2.md", ["- [-] E1-B: b"]);
  assert.deepEqual(block(run(dir, {}, { env })), ["Malformed boxes: 1 (orch-open --check)"]);
  // A done box was not waiting: deleting it later says nothing.
  notes(dir, "E1.md", ["empty"]);
  notes(dir, "E2.md", ["empty"]);
  // E1-C was broken before it was deleted: it was still waiting.
  assert.deepEqual(block(run(dir, {}, { env })), [vanishedLine("E1-C")]);
});

test("E59 T4: at most five vanished ids are named", () => {
  const dir = project();
  const env = { CLAUDE_PLUGIN_DATA: tmp() };
  const ids = Array.from({ length: 7 }, (_, i) => `E1-V${i}`);
  notes(dir, "E1.md", ids.map((id) => `- [ ] ${id}: a`));
  run(dir, {}, { env });
  rmSync(join(dir, "notes"), { recursive: true });
  assert.deepEqual(block(run(dir, {}, { env })), [vanishedLine("E1-V0, E1-V1, E1-V2, E1-V3, E1-V4, +2 more")]);
});

test("E59 T5: an unusable data folder or snapshot gives the block without Vanished", () => {
  const dir = project();
  notes(dir, "E1.md", ["- [ ] E1-B: still there"]);
  const expected = [head(1, 1, 0), "- E1-B (notes/E1.md:1): still there"];

  // A file where the data folder should be: nothing can be read or written.
  const notAFolder = join(tmp(), "data");
  writeFileSync(notAFolder, "x");
  for (let pass = 0; pass < 2; pass++) assert.deepEqual(block(run(dir, {}, { env: { CLAUDE_PLUGIN_DATA: notAFolder } })), expected);

  const data = tmp();
  const env = { CLAUDE_PLUGIN_DATA: data };
  mkdirSync(join(data, "open-items"), { recursive: true });
  for (const content of ["{broken", "null", '{"ids":"E1-A"}', '{"ids":[1,null,"not an id","E1-A\\nx"]}']) {
    writeFileSync(snapshotOf(data, dir), content);
    assert.deepEqual(block(run(dir, {}, { env })), expected, content);
    // Replaced by a sound one.
    assert.deepEqual(JSON.parse(readFileSync(snapshotOf(data, dir), "utf8")).ids, ["E1-B"]);
  }
  rmSync(snapshotOf(data, dir));
  mkdirSync(snapshotOf(data, dir));
  assert.deepEqual(block(run(dir, {}, { env })), expected);
  assert.deepEqual(readdirSync(join(data, "open-items")).filter((n) => n.endsWith(".tmp")), []);
});

test("E59: an unread note claims nothing vanished and keeps the previous ids", () => {
  const dir = project();
  const env = { CLAUDE_PLUGIN_DATA: tmp() };
  notes(dir, "E1.md", ["- [ ] E1-A: a"]);
  state(dir, ["E1-A"]);
  run(dir, {}, { env });
  notes(dir, "E1.md", ["x".repeat(4 * 1024 * 1024 + 1)]);
  assert.deepEqual(block(run(dir, {}, { env })), ["Notes not read: 1 file(s), open items may be missing (orch-open --check)"]);
  rmSync(join(dir, "notes"), { recursive: true });
  writeFileSync(join(dir, "notes"), "not a folder");
  assert.deepEqual(block(run(dir, {}, { env })), ["Notes not read, open items may be missing"]);
  rmSync(join(dir, "notes"));
  assert.deepEqual(block(run(dir, {}, { env })), [vanishedLine("E1-A")]);
});

test("E59 T6: no box line without an approved profile, nor in the hub", () => {
  const data = tmp();
  const env = { CLAUDE_PLUGIN_DATA: data };
  const uncited = (dir) => notes(dir, "E1.md", ["- [ ] E1-A: secret box", "- [ ] broken"]);

  for (const content of ["{}", "{not json"]) {
    const dir = tmp();
    withProfile(dir, { approve: false });
    writeFileSync(join(dir, ".claude", "orchestration", "profile.json"), content);
    uncited(dir);
    const lines = message(run(dir, {}, { env })).split("\n");
    assert.equal(lines.length, 1, content);
    assert.doesNotMatch(lines[0], /E1-A|Malformed/);
  }

  const home = tmp();
  const hub = hubIn(home);
  writeFileSync(join(hub, ".claude", "orchestration", "profile.json"), "{}");
  approveProfile(home, hub);
  uncited(hub);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ session_id: "s1", cwd: hub, source: "startup" }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: hub, HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: data },
  });
  assert.equal(message(r), HUB_LINE);
  assert.ok(!existsSync(join(data, "open-items")));
});

test("E59 T7: malformed boxes give one count line", () => {
  const dir = project();
  notes(dir, "E1.md", ["- [ ] no id here", "- [x] E1-A missing colon", "```", "- [ ] in a fence", "```"]);
  assert.deepEqual(block(run(dir, {})), ["Malformed boxes: 2 (orch-open --check)"]);
});

test("E59: from an agent worktree the notes and state of the main worktree are read", () => {
  const dir = tmp();
  repoWith(dir);
  const open = join(dir, ".claude", "worktrees", "agent-open");
  git(dir, "worktree", "add", "-q", "-b", "feat/open", open);
  mkdirSync(join(open, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(open, ".claude", "orchestration", "profile.json"), "{}");
  notes(dir, "E1.md", ["- [ ] E1-MAIN: main box"]);
  notes(open, "E1.md", ["- [ ] E1-WT: worktree box"]);
  state(open, ["E1-MAIN"]);
  const out = message(run(open, {}));
  assert.match(out, /- E1-MAIN \(notes\/E1\.md:1\): main box/);
  assert.doesNotMatch(out, /E1-WT/);
  // The main worktree has no profile: nothing is approved there.
  rmSync(join(dir, ".claude", "orchestration"), { recursive: true });
  assert.doesNotMatch(message(run(open, {})), /E1-MAIN|Open items/);
});

test("E59: a failure in the boxes leaves the rest of the output", () => {
  const dir = project();
  notes(dir, "E1.md", ["- [ ] E1-A: a"]);
  const preload = join(tmp(), "throw.js");
  writeFileSync(preload, `require(${JSON.stringify(join(ROOT, "scripts", "open-items.js"))}).missingItems = () => {\n  throw new Error("boom");\n};\n`);
  const transcript_path = join(tmp(), "s.jsonl");
  const r = run(dir, { transcript_path }, { preload });
  assert.equal(message(r), [LOAD_SKILL, HEADER, `Transcript of this conversation: ${transcript_path}`].join("\n"));
});
