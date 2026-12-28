"use strict";

const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "..");
const bin = (name) => join(ROOT, "bin", name);

// An `env` value of undefined removes the variable from the child.
function sh(cmd, args, cwd, env = {}) {
  const full = { ...process.env, ...env };
  for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: full });
  return { code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

const git = (cwd, ...args) => sh("git", args, cwd);
// Scripts run with an empty home, so that none reads the real transcripts nor
// writes the real calibration; a test that needs files passes its own home.
const emptyHome = mkdtempSync(join(tmpdir(), "microverse-nohome-"));
// No promotion unless a test names its own events file: the shipped one is
// dated, and no expected value may depend on the day the tests run.
process.env.MICROVERSE_EVENTS_FILE = join(emptyHome, "no-events.json");
// Under Windows the VS Code extension file is searched in APPDATA, which a
// temporary HOME does not move.
process.env.APPDATA = join(emptyHome, "AppData", "Roaming");
// Nor the quoca plugin installed on the machine: neither its marker nor the
// settings that enable it, also for the tests that call `sh` directly.
process.env.HOME = emptyHome;
process.env.USERPROFILE = emptyHome;
delete process.env.MICROVERSE_QUOCA_ROOT;
delete process.env.MICROVERSE_QUOCA_RELAYED;
delete process.env.MICROVERSE_OPTION_FLAGS;
// Nor the declarations of whoever runs them.
process.env.MICROVERSE_USER_EVENTS_FILE = join(emptyHome, "no-declarations.json");
const script = (name, args, cwd, env) =>
  sh(process.execPath, [bin(name), ...args], cwd, { HOME: emptyHome, USERPROFILE: emptyHome, CLAUDE_PLUGIN_DATA: "", ...env });

// Records the approval of the profile of the repository at `dir` in the trust
// store of `home`, as `orch-trust <sha256>` does: { "<realpath, lowercased on
// Windows>": "<sha256 of profile.json>" } in <home>/.claude/microverse/trust.json.
function approveProfile(home, dir) {
  const bytes = readFileSync(join(dir, ".claude", "orchestration", "profile.json"), "utf8").replace(/\r\n/g, "\n");
  const key = realpathSync.native(dir);
  const file = join(home, ".claude", "microverse", "trust.json");
  let store = {};
  try {
    store = JSON.parse(readFileSync(file, "utf8"));
  } catch {}
  store[process.platform === "win32" ? key.toLowerCase() : key] = createHash("sha256").update(bytes).digest("hex");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(store));
}

// A repository on `main` with one commit, a feature branch checked out in a
// worktree with one commit, and the profile written as given. The profile is
// approved in the scripts' default home unless `approve` is false.
function makeRepo(profile, { approve = true } = {}) {
  // Long path form: on Windows the temp folder can be an 8.3 short name
  // (RUNNER~1), which git expands, so command-line matching would miss it.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-")));
  git(dir, "init", "-q", "-b", "main", ".");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "core.autocrlf", "false");
  // Background maintenance after a commit drops a lock file in .git while a test compares listings.
  git(dir, "config", "maintenance.auto", "false");
  mkdirSync(join(dir, ".claude", "orchestration"), { recursive: true });
  writeFileSync(join(dir, ".claude", "orchestration", "profile.json"), JSON.stringify(profile));
  writeFileSync(join(dir, "gen.txt"), "generated\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "chore: init");
  const wt = join(dir, ".claude", "worktrees", "w");
  git(dir, "worktree", "add", "-q", "-b", "feat/x", wt);
  writeFileSync(join(wt, "a.txt"), "a\n");
  git(wt, "add", "a.txt");
  git(wt, "commit", "-qm", "feat: a");
  if (approve) approveProfile(emptyHome, dir);
  return { dir, wt };
}

// Writes `content` to `file` and commits it in the checkout at `cwd`.
function commitFile(cwd, file, content, msg = `chore: ${file}`) {
  writeFileSync(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", msg);
}

// A fake account: a home with transcripts of several projects (requests priced
// at Opus 5.5 input rates, $4 per million tokens) and a plugin data folder.
// `env` points the scripts at them.
function makeAccount() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), "microverse-account-")));
  const data = join(home, "plugin-data");
  const root = join(home, ".claude", "projects");
  let n = 0;
  const folder = (project) => {
    const dir = join(root, join(home, project).replace(/[^A-Za-z0-9]/g, "-").toLowerCase());
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const line = (ts, dollars) =>
    JSON.stringify({
      timestamp: new Date(ts).toISOString(),
      requestId: `r${++n}`,
      message: { id: `m${n}`, model: "claude-opus-5-5", usage: { input_tokens: Math.round((dollars / 4) * 1e6), output_tokens: 0 } },
    }) + "\n";
  return {
    home,
    data,
    env: { HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"), CLAUDE_PLUGIN_DATA: data },
    // The directory of a project, which is also the working directory of a script run "in" it.
    project(name) {
      mkdirSync(join(home, name), { recursive: true });
      folder(name);
      return join(home, name);
    },
    conversation(project, ts, dollars) {
      appendFileSync(join(folder(project), "main.jsonl"), line(ts, dollars));
    },
    // A subagent transcript last written `ageMs` ago, with one request per `requests` item { ts, dollars }.
    // `meta.finished` sets the `finished` field of the .meta.json (a boolean), `meta.raw`
    // replaces its text, `meta.metaAgeMs` ages it (default: as old as the transcript).
    // `session` only names the session folder, it is not written in the .meta.json.
    agent(project, id, type, requests, ageMs = 0, meta = {}, session = "main") {
      const dir = join(folder(project), session, "subagents");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `agent-${id}.jsonl`);
      const metaFile = join(dir, `agent-${id}.meta.json`);
      writeFileSync(file, requests.map((r) => line(r.ts, r.dollars)).join(""));
      const body = { agentType: type, description: "task" };
      if (meta.finished !== undefined) body.finished = meta.finished;
      writeFileSync(metaFile, meta.raw ?? JSON.stringify(body));
      const t = new Date(Date.now() - ageMs);
      utimesSync(file, t, t);
      const mt = new Date(Date.now() - (meta.metaAgeMs ?? ageMs));
      utimesSync(metaFile, mt, mt);
    },
  };
}

// `git merge-tree --write-tree` exists from git 2.38; the tests relying on it skip without.
const hasMergeTree = sh("git", ["merge-tree", "--write-tree", "HEAD", "HEAD"], ROOT).code === 0;

module.exports = { ROOT, bin, sh, git, script, emptyHome, approveProfile, makeRepo, makeAccount, commitFile, hasMergeTree };
