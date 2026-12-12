"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

const HOOK = join(ROOT, "scripts", "context-guard.js");

function setup({ profile = true } = {}) {
  const project = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-guard-")));
  if (profile) {
    mkdirSync(join(project, ".claude", "orchestration"), { recursive: true });
    writeFileSync(join(project, ".claude", "orchestration", "profile.json"), "{}");
  }
  return { project, data: join(project, "data"), transcript: join(project, "t.jsonl") };
}

// A transcript whose last request holds `tokens` tokens of context, split
// across the three input counters.
function transcript(ctx, tokens, id = "m1") {
  const usage = { input_tokens: 10, cache_creation_input_tokens: 90, cache_read_input_tokens: tokens - 100, output_tokens: 5 };
  const line = JSON.stringify({ timestamp: "2026-10-10T10:00:00.000Z", requestId: `r-${id}`, message: { id, model: "claude-opus-5-5", usage } });
  writeFileSync(ctx.transcript, `${line}\n`);
}

const run = (ctx, input, session = "s1") =>
  spawnSync(process.execPath, [HOOK], {
    input: typeof input === "string" ? input : JSON.stringify({ session_id: session, transcript_path: ctx.transcript, cwd: ctx.project, ...input }),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: ctx.project, CLAUDE_PLUGIN_DATA: ctx.data, CLAUDE_PLUGIN_OPTION_COMPACT_WINDOW: "", ...ctx.env },
  });

const message = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : "");

const APPROACH = (n, w) => `context ${n}K, auto-compaction at ${w}K: update the state file now (missions, decisions not yet in the notes, pending questions); no conversation switch`;

test("the approach warning is given once, and re-armed after a compaction", () => {
  const ctx = setup();
  transcript(ctx, 129000);
  const quiet = run(ctx, {});
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, "");

  transcript(ctx, 131000, "m2");
  const first = run(ctx, {});
  assert.equal(message(first), APPROACH(131, 150));
  assert.equal(JSON.parse(first.stdout).hookSpecificOutput.hookEventName, "UserPromptSubmit");

  transcript(ctx, 140000, "m3");
  assert.equal(run(ctx, {}).stdout, "");

  transcript(ctx, 60000, "m4");
  assert.equal(run(ctx, {}).stdout, "", "context after a compaction");

  transcript(ctx, 135000, "m5");
  assert.equal(message(run(ctx, {})), APPROACH(135, 150));

  transcript(ctx, 131000, "m6");
  assert.equal(message(run(ctx, {}, "other")), APPROACH(131, 150), "another session has its own state");
});

test("a /microverse:status prompt leaves the state alone and the next prompt still gets the warning", () => {
  const ctx = setup();
  transcript(ctx, 135000);
  writeFileSync(join(ctx.project, "CLAUDE.local.md"), `${Array.from({ length: 70 }, (_, i) => `line ${i}`).join("\n")}\n`);
  for (const prompt of ["/microverse:status", "  /microverse:status abc1234", "\n\t/microverse:status"]) {
    const r = run(ctx, { prompt });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
    assert.equal(existsSync(join(ctx.data, "context-guard")), false, "no state written");
  }
  const other = run(ctx, { prompt: "status please" });
  assert.match(message(other), /context 135K, auto-compaction at 150K/);
  assert.match(message(other), /CLAUDE\.local\.md has 70 lines/);
});

test("the window comes from the plugin option", () => {
  const ctx = setup();
  ctx.env = { CLAUDE_PLUGIN_OPTION_COMPACT_WINDOW: "300000" };
  transcript(ctx, 270000);
  assert.equal(run(ctx, {}).stdout, "");
  transcript(ctx, 285000, "m2");
  assert.equal(message(run(ctx, {})), APPROACH(285, 300));
});

test("an invalid window falls back to 150K", () => {
  for (const value of ["abc", "50000", "5000000"]) {
    const ctx = setup();
    ctx.env = { CLAUDE_PLUGIN_OPTION_COMPACT_WINDOW: value };
    transcript(ctx, 129000);
    assert.equal(run(ctx, {}).stdout, "", value);
    transcript(ctx, 131000, "m2");
    assert.equal(message(run(ctx, {})), APPROACH(131, 150), value);
  }
});

test("a context past the window reports the missing configuration, once per session", () => {
  const ctx = setup();
  transcript(ctx, 175000);
  assert.equal(
    message(run(ctx, {})),
    "context 175K is past the auto-compaction window 150K: autoCompactWindow is probably not set in .claude/settings.local.json (run /microverse:init), or run /compact",
  );
  transcript(ctx, 180000, "m2");
  assert.equal(run(ctx, {}).stdout, "");
});

test("an old state file with contextStep does not prevent the approach warning", () => {
  const ctx = setup();
  mkdirSync(join(ctx.data, "context-guard"), { recursive: true });
  writeFileSync(join(ctx.data, "context-guard", "s1.json"), JSON.stringify({ contextStep: 3 }));
  transcript(ctx, 135000);
  assert.equal(message(run(ctx, {})), APPROACH(135, 150));
});

const settings = (ctx, content) => {
  mkdirSync(join(ctx.project, ".claude"), { recursive: true });
  writeFileSync(join(ctx.project, ".claude", "settings.local.json"), typeof content === "string" ? content : JSON.stringify(content));
};

test("an autoCompactWindow below compact_window + 33K is reported once per session", () => {
  const ctx = setup();
  settings(ctx, { autoCompactWindow: 150000, model: "sonnet" });
  transcript(ctx, 1000);
  assert.equal(
    message(run(ctx, {})),
    "autoCompactWindow 150000 compacts at about 117K, before compact_window 150K: set it to 183000 (/microverse:init)",
  );
  assert.equal(run(ctx, {}).stdout, "");
});

test("a sufficient autoCompactWindow is not reported", () => {
  const ctx = setup();
  settings(ctx, { autoCompactWindow: 183000 });
  transcript(ctx, 1000);
  assert.equal(run(ctx, {}).stdout, "");
});

test("a missing file, invalid JSON or an absent key gives no autoCompactWindow message", () => {
  for (const content of [null, "{not json", "[]", { model: "sonnet" }, { autoCompactWindow: "150000" }]) {
    const ctx = setup();
    if (content !== null) settings(ctx, content);
    transcript(ctx, 1000);
    const r = run(ctx, {});
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "", JSON.stringify(content));
  }
});

test("the autoCompactWindow proposal follows a custom compact_window", () => {
  const ctx = setup();
  ctx.env = { CLAUDE_PLUGIN_OPTION_COMPACT_WINDOW: "200000" };
  settings(ctx, { autoCompactWindow: 220000 });
  transcript(ctx, 1000);
  assert.equal(
    message(run(ctx, {})),
    "autoCompactWindow 220000 compacts at about 187K, before compact_window 200K: set it to 233000 (/microverse:init)",
  );
});

test("without a profile the hook is silent", () => {
  const ctx = setup({ profile: false });
  transcript(ctx, 300000);
  const r = run(ctx, {});
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("malformed input or a missing transcript exits 0 silently", () => {
  const ctx = setup();
  for (const input of ["not json", "", "[]"]) {
    const r = run(ctx, input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
  const r = run(ctx, { transcript_path: join(ctx.project, "missing.jsonl") });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("the context is read from the tail of a large transcript", () => {
  const ctx = setup();
  const filler = `${JSON.stringify({ type: "user", text: "x".repeat(1000) })}\n`.repeat(1500);
  const last = JSON.stringify({ timestamp: "2026-10-10T10:00:00.000Z", requestId: "r", message: { id: "m", model: "claude-opus-5-5", usage: { input_tokens: 170000 } } });
  writeFileSync(ctx.transcript, `${filler}${last}\n`);
  assert.match(message(run(ctx, {})), /context 170K is past/);
});

test("CLAUDE.local.md warns above 60 lines, once per session", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  const lines = (n) => `${Array.from({ length: n }, (_, i) => `line ${i}`).join("\n")}\n`;
  writeFileSync(join(ctx.project, "CLAUDE.local.md"), lines(60));
  assert.equal(run(ctx, {}).stdout, "");
  writeFileSync(join(ctx.project, "CLAUDE.local.md"), lines(61));
  assert.match(message(run(ctx, {})), /CLAUDE\.local\.md has 61 lines/);
  assert.equal(run(ctx, {}).stdout, "");
});

const writeMd = (ctx, content) => writeFileSync(join(ctx.project, "CLAUDE.local.md"), content);

test("CLAUDE.local.md over 6144 bytes in few lines warns on bytes only", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  writeMd(ctx, `${"a".repeat(6145)}\n`);
  const out = message(run(ctx, {}));
  assert.match(out, /^CLAUDE\.local\.md is 6146 bytes \(limit 6144\): shrink it/);
  assert.doesNotMatch(out, /lines/);
});

test("CLAUDE.local.md under both limits is silent", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  writeMd(ctx, `${"a".repeat(6143)}\n`);
  assert.equal(run(ctx, {}).stdout, "");
});

test("the bytes warning is given once per session", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  writeMd(ctx, "a".repeat(7000));
  assert.match(message(run(ctx, {})), /is 7000 bytes/);
  assert.equal(run(ctx, {}).stdout, "");
  assert.match(message(run(ctx, {}, "s2")), /is 7000 bytes/);
});

test("the lines and bytes warnings fire together and independently", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  writeMd(ctx, `${Array.from({ length: 70 }, () => "x".repeat(100)).join("\n")}\n`);
  const out = message(run(ctx, {}));
  assert.match(out, /CLAUDE\.local\.md has 70 lines \(limit 60\)/);
  assert.match(out, /CLAUDE\.local\.md is 7070 bytes \(limit 6144\)/);
  // The line warning spent does not hide a later bytes warning, and vice versa.
  const ctx2 = setup();
  transcript(ctx2, 1000);
  writeMd(ctx2, `${Array.from({ length: 70 }, () => "z").join("\n")}\n`);
  const lineOnly = message(run(ctx2, {}));
  assert.match(lineOnly, /70 lines/);
  assert.doesNotMatch(lineOnly, /bytes/);
  writeMd(ctx2, "w".repeat(7000));
  const bytesOnly = message(run(ctx2, {}));
  assert.match(bytesOnly, /is 7000 bytes/);
  assert.doesNotMatch(bytesOnly, /lines/);
});

test("the byte limit counts bytes, not characters", () => {
  const ctx = setup();
  transcript(ctx, 1000);
  const content = `${"é".repeat(3100)}\n`;
  assert.ok(content.length < 6144 && Buffer.byteLength(content) > 6144);
  writeMd(ctx, content);
  assert.match(message(run(ctx, {})), /is 6201 bytes/);
});

// The hub: a folder with no profile, whose marker the account registry names
// (or, with `registered: false`, another folder).
function hubSetup({ registered = true } = {}) {
  const ctx = setup({ profile: false });
  const home = join(ctx.project, "home");
  mkdirSync(join(ctx.project, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(ctx.project, ".claude", "orchestration", "hub.json"), '{"v":1}');
  mkdirSync(join(home, ".claude", "microverse"), { recursive: true });
  const hub = registered ? ctx.project : join(ctx.project, "elsewhere");
  writeFileSync(join(home, ".claude", "microverse", "projects.json"), JSON.stringify({ v: 1, hub, projects: [] }));
  ctx.env = { HOME: home, USERPROFILE: home };
  return ctx;
}

test("T5: in the hub, CLAUDE.local.md warns above 60 lines and the compaction warning is given", () => {
  const ctx = hubSetup();
  transcript(ctx, 1000);
  const lines = (n) => `${Array.from({ length: n }, (_, i) => `line ${i}`).join("\n")}\n`;
  writeMd(ctx, lines(60));
  assert.equal(run(ctx, {}).stdout, "");
  writeMd(ctx, lines(61));
  assert.match(message(run(ctx, {})), /CLAUDE\.local\.md has 61 lines/);
  transcript(ctx, 135000, "m2");
  assert.equal(message(run(ctx, {})), APPROACH(135, 150));
});

test("T5: the hub gets no message that sends it to /microverse:init", () => {
  const ctx = hubSetup();
  mkdirSync(join(ctx.project, ".claude"), { recursive: true });
  writeFileSync(join(ctx.project, ".claude", "settings.local.json"), JSON.stringify({ autoCompactWindow: 100000 }));
  transcript(ctx, 200000);
  assert.equal(run(ctx, {}).stdout, "");
  // The same folder as an ordinary project does get them.
  const plain = setup();
  mkdirSync(join(plain.project, ".claude"), { recursive: true });
  writeFileSync(join(plain.project, ".claude", "settings.local.json"), JSON.stringify({ autoCompactWindow: 100000 }));
  transcript(plain, 200000);
  assert.match(message(run(plain, {})), /autoCompactWindow 100000/);
});

test("T5: a marker the registry does not name leaves the guard silent", () => {
  const ctx = hubSetup({ registered: false });
  transcript(ctx, 135000);
  writeMd(ctx, `${"a".repeat(7000)}\n`);
  assert.equal(run(ctx, {}).stdout, "");
});
