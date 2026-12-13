// Helpers shared by the bin/ scripts. CommonJS without dependencies, so the
// scripts run on any Node >= 22 without an install step.
"use strict";

const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync, writeSync } =require("node:fs");
const { homedir } = require("node:os");
const { basename, dirname, join, resolve } = require("node:path");

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? (r.error ? String(r.error) : "") };
}

// GIT_OPTIONAL_LOCKS=0: `git status` would otherwise refresh the index and take
// index.lock in a worktree a live agent is committing in, failing its commit.
// `core.fsmonitor=false`: a .git/config of a repository we only inspect may name
// a fsmonitor command, which `git status` would run.
function git(args, cwd) {
  return run("git", ["-c", "core.fsmonitor=false", ...args], { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
}

// A branch name that git accepts and that stays inert when it reaches a
// terminal or a cmd.exe command line: git allows `a&b` or `a%PATH%`, which cmd
// would expand or split, and control characters.
function validBranch(name) {
  if (typeof name !== "string" || !name || name.startsWith("-")) return false;
  if (/[&|<>^%!"\u0000-\u001f\u007f-\u009f]/.test(name)) return false;
  // `--branch` expands `@{-1}` to the previous branch: the name must come back unchanged.
  const r = git(["check-ref-format", "--branch", name]);
  return r.code === 0 && r.out.trim() === name;
}

// A script run with --json calls this once: its failures are then its JSON
// result, on stdout, and every caller of `fail` follows without change.
let jsonErrors = false;
const failAsJson = () => {
  jsonErrors = true;
};

function fail(message) {
  // Callers do not expect a return, so exit here; writeSync because console.error
  // on a pipe may still be queued when process.exit cuts it.
  try {
    if (jsonErrors) writeSync(1, `${JSON.stringify({ v: 1, error: sanitize(message) })}\n`);
    else writeSync(2, `${message}\n`);
  } catch {}
  process.exit(2);
}

// `--key value` and `--flag` pairs; everything else is positional. A name in
// `flags` is boolean: it never takes the next token as its value.
function parseArgs(argv, { flags = [] } = {}) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      opts._.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (flags.includes(key) || next === undefined || next.startsWith("--")) opts[key] = true;
    else {
      opts[key] = next;
      i++;
    }
  }
  return opts;
}

function repoRoot(cwd = process.cwd()) {
  const r = git(["rev-parse", "--show-toplevel"], cwd);
  if (r.code !== 0) fail("not in a git repository");
  return r.out.trim();
}

function loadProfile(root) {
  const file = join(root, ".claude", "orchestration", "profile.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail(`unreadable profile (${file}): ${e.message}`);
  }
}

// Models each role may be launched with by default; the agent-model-guard hook
// enforces them and an organisation file may replace a role's list.
const ALLOWED_MODELS = {
  rick: ["opus", "sonnet"],
  morty: ["sonnet"],
  council: ["opus"],
  meeseeks: ["haiku", "sonnet"],
};
const MODEL_ALIASES = ["haiku", "sonnet", "opus"];
const REVIEW_POLICIES = ["risky", "always", "never"];

// The optional organisation of a project: `.claude/orchestration/organisation.json`
// under `root` (the main worktree root, so that a worktree reads the file of
// `main`). Returns { organisation, error }: organisation is null when the file
// is absent (error null) or invalid (error says why), so a caller that must
// fail closed tests `error` and one that must never block ignores it.
// Keys: name (text), models (role -> aliases), review (risky|always|never).
// Anything else is an error, not silently ignored.
function loadOrganisation(root) {
  const file = join(root, ".claude", "orchestration", "organisation.json");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return e && e.code === "ENOENT" ? { organisation: null, error: null } : { organisation: null, error: `unreadable organisation file (${file}): ${e && e.message}` };
  }
  const bad = (why) => ({ organisation: null, error: `invalid organisation file (${file}): ${why}` });
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return bad(e.message);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return bad("not an object");
  for (const k of Object.keys(data)) if (!["name", "models", "review"].includes(k)) return bad(`unknown key "${k}"`);
  if (data.name !== undefined && (typeof data.name !== "string" || !data.name.trim())) return bad("name must be a non-empty text");
  const review = data.review === undefined ? "risky" : data.review;
  if (!REVIEW_POLICIES.includes(review)) return bad(`review must be one of ${REVIEW_POLICIES.join(", ")}`);
  const models = {};
  if (data.models !== undefined) {
    if (!data.models || typeof data.models !== "object" || Array.isArray(data.models)) return bad("models must be an object");
    for (const [role, list] of Object.entries(data.models)) {
      if (!Object.hasOwn(ALLOWED_MODELS, role)) return bad(`unknown role "${role}" in models`);
      if (!Array.isArray(list) || list.some((m) => !MODEL_ALIASES.includes(m))) return bad(`models.${role} must be a list of ${MODEL_ALIASES.join(", ")}`);
      models[role] = [...new Set(list)];
    }
  }
  return { organisation: { name: data.name === undefined ? "organisation" : data.name.trim(), models, review }, error: null };
}

// Models allowed for `role` under `organisation` (null for none).
function allowedModels(role, organisation) {
  if (organisation && Object.hasOwn(organisation.models, role)) return organisation.models[role];
  return ALLOWED_MODELS[role];
}

// One line for orch-status: policy and the roles an organisation disables or
// changes. `error` set means the file is ignored.
function organisationLine({ organisation, error }) {
  if (error) return `organisation file invalid, defaults apply: ${error}`;
  if (!organisation) return null;
  const parts = [`review ${organisation.review}`];
  for (const [role, list] of Object.entries(organisation.models)) {
    if (!list.length) parts.push(`${role} disabled`);
    else if (list.join() !== ALLOWED_MODELS[role].join()) parts.push(`${role} ${list.join("/")}`);
  }
  return `organisation ${organisation.name}: ${parts.join(", ")}`;
}

function defaultBase(root) {
  for (const b of ["main", "master"]) {
    if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`], root).code === 0) return b;
  }
  fail("neither main nor master: pass --base");
}

// Worktree checked out on `branch`, from `git worktree list --porcelain`.
function worktreeFor(root, branch) {
  const r = git(["worktree", "list", "--porcelain"], root);
  let path = null;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return null;
}

// Paths compared case-insensitively with one separator, as on Windows.
function normPath(p) {
  return p.replace(/\//g, "\\").toLowerCase();
}

// Running processes as { pid, ppid, name, line }, on Windows (CIM) and POSIX (ps).
function listProcesses() {
  if (process.platform === "win32") {
    const r = run("powershell.exe", [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
    ]);
    if (r.code !== 0) fail(`cannot read the process list: ${r.err.trim()}`);
    const list = JSON.parse(r.out || "[]");
    return (Array.isArray(list) ? list : [list]).map((p) => ({
      pid: p.ProcessId,
      ppid: p.ParentProcessId,
      name: p.Name ?? "",
      line: p.CommandLine ?? "",
    }));
  }
  const r = run("ps", ["-eo", "pid=,ppid=,comm=,args="]);
  return r.out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(l);
      return { pid: Number(m?.[1]), ppid: Number(m?.[2]), name: m?.[3] ?? "", line: m?.[4] ?? "" };
    });
}

// Context size of the last request found in transcript text (JSON lines):
// { model, ts, tokens } with tokens = input + cache read + cache write, or null.
// A request with an advisor call counts its last executor step only.
// Streamed replies repeat the same message id + request id on several lines with
// partial counts: the maximum of each counter is kept. A line cut by a tail read
// does not parse and is skipped.
function lastContext(text) {
  const requests = new Map();
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const m = o.message;
    if (!m?.usage || !m.model?.startsWith("claude")) continue;
    // With an advisor call the top-level usage sums the executor's steps: the
    // context is that of the last "message" step, not the sum.
    const steps = Array.isArray(m.usage.iterations) ? m.usage.iterations.filter((it) => it.type === "message") : [];
    const u = steps.length ? steps.at(-1) : m.usage;
    const cc = u.cache_creation;
    const written = cc ? (cc.ephemeral_5m_input_tokens ?? 0) + (cc.ephemeral_1h_input_tokens ?? 0) : (u.cache_creation_input_tokens ?? 0);
    const tokens = (u.input_tokens ?? 0) + written + (u.cache_read_input_tokens ?? 0);
    const id = `${m.id}:${o.requestId ?? ""}`;
    const prev = requests.get(id);
    requests.set(id, { model: m.model, ts: o.timestamp, tokens: Math.max(tokens, prev?.tokens ?? 0) });
  }
  return [...requests.values()].sort((a, b) => (a.ts < b.ts ? -1 : 1)).at(-1) ?? null;
}

// The last `maxBytes` of a file as text.
function readTail(file, maxBytes) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const len = Math.min(size, maxBytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const HOUR = 3600e3;
const DAY = 24 * HOUR;

// $/MTok: input, 5m cache write, 1h cache write, cache read, output.
const PRICES = {
  "claude-opus-5-5": [4, 5, 8, 0.2, 20],
  "claude-sonnet-5-5": [2, 2.5, 4, 0.1, 10],
  "claude-sonnet-5": [2, 2.5, 4, 0.2, 10],
};
// Haiku 5.5 is priced by request size: above 100K tokens of context, x5.
const HAIKU = { small: [0.1, 0.125, 0.2, 0.01, 0.5], large: [0.5, 0.625, 1, 0.05, 2.5], limit: 100e3 };

// Streamed replies repeat the same message id + request id on several lines
// with partial counts: keep the maximum of each counter.
function readRequests(file, kind, since, requests, agent = null) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"usage"')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const m = o.message;
    if (!m?.usage || !m.model?.startsWith("claude")) continue;
    if (since && new Date(o.timestamp) < since) continue;
    const v = counters(m.usage);
    // Per-step usage when an advisor may have run: "message" steps are the
    // executor (their sum is the top-level usage), "advisor_message" steps are
    // billed to the advisor's own model. Kept by index so that a streamed
    // repeat takes the maximum of each counter step by step.
    const iters = (m.usage.iterations ?? []).map((it) => ({ advisor: it.type === "advisor_message", model: it.model ?? null, v: counters(it) }));
    const id = `${m.id}:${o.requestId ?? ""}`;
    const prev = requests.get(id);
    if (prev) {
      for (let i = 0; i < v.length; i++) v[i] = Math.max(v[i], prev.v[i]);
      for (let j = 0; j < Math.max(iters.length, prev.iters.length); j++) {
        const a = iters[j], b = prev.iters[j];
        if (!a) iters[j] = b;
        else if (b) a.v = a.v.map((x, i) => Math.max(x, b.v[i]));
      }
    }
    requests.set(id, { kind, agent, model: m.model, ts: o.timestamp, v, iters });
  }
}

// [input, 5m write, 1h write, read, output] of a usage object.
function counters(u) {
  const cc = u.cache_creation ?? {};
  let w5 = cc.ephemeral_5m_input_tokens ?? 0;
  const w1 = cc.ephemeral_1h_input_tokens ?? 0;
  if (!u.cache_creation && u.cache_creation_input_tokens) w5 = u.cache_creation_input_tokens;
  return [u.input_tokens ?? 0, w5, w1, u.cache_read_input_tokens ?? 0, u.output_tokens ?? 0];
}

// Cost vector of the executor part of a request, or null without a price. The
// Haiku tier depends on each call's size, so its steps are priced one by one.
function executorCost(r) {
  const steps = r.iters.filter((it) => !it.advisor);
  if (!r.model.startsWith("claude-haiku-5-5") || !steps.length) return priceOf(r.model, r.v);
  const parts = steps.map((it) => priceOf(r.model, it.v));
  return parts.reduce((a, c) => a.map((x, i) => x + c[i]), [0, 0, 0, 0, 0]);
}

const advisorSteps = (r) => r.iters.filter((it) => it.advisor && it.model);

function priceOf(model, v) {
  let p = PRICES[model];
  if (!p && model.startsWith("claude-haiku-5-5")) p = v[0] + v[1] + v[2] + v[3] > HAIKU.limit ? HAIKU.large : HAIKU.small;
  return p ? v.map((x, i) => (x / 1e6) * p[i]) : null;
}

// Total cost of a request, advisor steps included; `priced` is false when a
// model has no price, and `cost` then leaves it out.
function requestCost(r) {
  const sum = (c) => c.reduce((a, x) => a + x, 0);
  const c = executorCost(r);
  let cost = c ? sum(c) : 0;
  let priced = Boolean(c);
  for (const it of advisorSteps(r)) {
    const ac = priceOf(it.model, it.v);
    if (ac) cost += sum(ac);
    else priced = false;
  }
  return { cost, priced };
}

// The transcript's sibling .meta.json names the agent type and its task. Claude
// Code adds `"finished": true` to it when the agent hands back; `metaMtime` lets
// the caller tell that write from a later resumption of the transcript.
function agentInfo(file) {
  const id = file.replace(/^.*agent-/, "").replace(/.jsonl$/, "");
  const meta = file.replace(/.jsonl$/, ".meta.json");
  try {
    const m = JSON.parse(readFileSync(meta, "utf8"));
    let metaMtime = null;
    try {
      metaMtime = statSync(meta).mtimeMs;
    } catch {
      // vanished after the read
    }
    return { id, file, type: m.agentType ?? "?", description: m.description ?? "", finished: m.finished === true, metaMtime };
  } catch {
    return { id, file, type: "?", description: "", finished: false, metaMtime: null };
  }
}

// Claude Code names a project's folder after its path, every character other
// than a letter or digit replaced by "-". The drive letter's case varies.
const projectSlug = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();

const projectsRoot = () => join(homedir(), ".claude", "projects");

// Every transcript of every project, from directory listings and stat only:
// { path, project, kind: "conversation" | "agent", mtime }; an agent also has
// `session`, the name of the session folder it sits in.
function walkTranscripts(root = projectsRoot()) {
  const out = [];
  const add = (path, project, kind, session) => {
    try {
      const entry = { path, project, kind, mtime: statSync(path).mtimeMs };
      if (session !== undefined) entry.session = session;
      out.push(entry);
    } catch {
      // vanished between the listing and the stat
    }
  };
  const list = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const p of list(root)) {
    if (!p.isDirectory()) continue;
    const pdir = join(root, p.name);
    for (const e of list(pdir)) {
      if (e.isFile() && e.name.endsWith(".jsonl")) add(join(pdir, e.name), p.name, "conversation");
      else if (e.isDirectory()) {
        const sub = join(pdir, e.name, "subagents");
        for (const a of list(sub)) if (a.isFile() && a.name.startsWith("agent-") && a.name.endsWith(".jsonl")) add(join(sub, a.name), p.name, "agent", e.name);
      }
    }
  }
  return out;
}

const RUNNING_WINDOW = 10 * 60e3;

// The tail read to find an agent's last recorded activity.
const TAIL_BYTES = 64 * 1024;

// When the agent last acted, from the last `timestamp` recorded inside its
// transcript. File times are not evidence of that: another process can rewrite
// them on old transcripts without the agent writing anything. The mtime is
// only a cheap prefilter (when it is older than `since`, nothing is read and
// it is returned as is) and the fallback of a transcript with no readable
// timestamp (older formats, unreadable file). With `exact`, that fallback is
// `null` instead: for a conversation the file time proves nothing (it is
// rewritten while the conversation waits).
function lastActivity(file, mtime, since = null, { exact = false } = {}) {
  if (since !== null && mtime < since) return mtime;
  const fallback = exact ? null : mtime;
  let tail;
  try {
    tail = readTail(file, TAIL_BYTES);
  } catch {
    return fallback;
  }
  // The last line may be partial, and so may the first of a tail cut mid-file:
  // a line that does not parse is skipped. CRLF leaves a "\r" that JSON.parse
  // accepts as whitespace.
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"timestamp"')) continue;
    let ts;
    try {
      ts = Date.parse(JSON.parse(lines[i]).timestamp);
    } catch {
      continue;
    }
    if (!Number.isNaN(ts)) return ts;
  }
  // A last line longer than the tail never parses, but its own timestamp is
  // often still in the part read (an escaped one inside a text has a backslash
  // before its quotes and does not match).
  const m = [...tail.matchAll(/"timestamp":\s*"([^"]+)"/g)].at(-1);
  const ts = m ? Date.parse(m[1]) : NaN;
  return Number.isNaN(ts) ? fallback : ts;
}

// The `finished` mark is written within a second of the transcript's last
// line; a transcript whose last activity is newer than that by more than this
// slack was written to again, so the agent was resumed.
const FINISH_SLACK = 2000;

// An agent that handed back and was not resumed since: marked `finished`, its
// last activity (`lastActivity`, not the file time: the meta file can be
// touched from outside too) not newer than that mark.
const agentFinished = (info, activity) => info.finished && info.metaMtime !== null && activity <= info.metaMtime + FINISH_SLACK;

// Agents working now on the account: subagent transcripts whose last recorded
// activity is within the last ten minutes and not marked finished, `meeseeks`
// left out (they cost little and do not take a slot). An agent without the
// mark (interrupted, or from a Claude Code that does not write it) counts for
// the whole window.
// `others` are those of projects other than `currentSlug`.
// `live` = { session, count }: the registry of that session is the truth for
// how many agents it has running (session compared as is, not lowercased); its
// transcripts only tell which they are: the `count` most recently active, not
// finished and not meeseeks (the window does not apply, the registry says they
// run). The missing ones are anonymous agents. `count` is added to the current
// project.
// `agents` lists the counted agents as { role, model, effort, others } (the
// cell of `agentCell`; null fields for an anonymous one), for `runningCost`.
// `conversations` counts the conversations of projects other than `currentSlug`
// (the current one cannot tell which is the caller's) whose last recorded
// timestamp is within the window; they are not agents, so not in `total`.
// `activeProjects` names those projects (folder names, lowercase, once each).
function countRunning(files, { now = Date.now(), currentSlug = null, live = null } = {}) {
  let total = 0;
  let others = 0;
  let conversations = 0;
  const activeProjects = new Set();
  const agents = [];
  const liveSeen = [];
  for (const f of files) {
    if (f.kind === "conversation") {
      if (f.project.toLowerCase() === currentSlug || f.mtime < now - RUNNING_WINDOW) continue;
      const activity = lastActivity(f.path, f.mtime, null, { exact: true });
      if (activity !== null && activity >= now - RUNNING_WINDOW) {
        conversations++;
        activeProjects.add(f.project.toLowerCase());
      }
      continue;
    }
    if (f.kind !== "agent") continue;
    const inLive = live && f.session === live.session;
    if (!inLive && f.mtime < now - RUNNING_WINDOW) continue;
    const info = agentInfo(f.path);
    if (info.type.endsWith("meeseeks")) continue;
    const activity = lastActivity(f.path, f.mtime);
    if (!inLive && activity < now - RUNNING_WINDOW) continue;
    if (agentFinished(info, activity)) continue;
    if (inLive) {
      liveSeen.push({ f, info, activity });
      continue;
    }
    total++;
    const other = f.project.toLowerCase() !== currentSlug;
    if (other) others++;
    agents.push({ ...agentCell(f.path, info), others: other });
  }
  if (live) {
    liveSeen.sort((a, b) => b.activity - a.activity);
    for (let i = 0; i < live.count; i++) {
      const s = liveSeen[i];
      agents.push(s ? { ...agentCell(s.f.path, s.info), others: false } : { role: null, model: null, effort: null, others: false });
    }
    total += live.count;
  }
  return { total, others, agents, conversations, activeProjects: [...activeProjects] };
}

const CAL = { days: 14, fresh: 6 * HOUR, minCost: 1, minIntervals: 5, recent: 48 * HOUR, recentMin: 3, factor: 2, quantile: 0.25 };
const ROLES = ["rick", "morty", "council"];
// Launch model and effort of each role: the hooks cannot read the agents'
// frontmatter. A test keeps this table equal to `agents/*.md`.
const ROLE_DEFAULTS = {
  rick: { model: "opus", effort: "high" },
  morty: { model: "sonnet", effort: "medium" },
  council: { model: "opus", effort: "high" },
  meeseeks: { model: "haiku", effort: "low" },
};

const MODEL_FAMILY = /(opus|sonnet|haiku|fable)/;

// The cost cell of an agent: { role, model, effort }. The role is what follows
// the last ":" of its type; the model is a family (`sonnet`, from the last
// assistant line of the tail, else the launch alias of the meta file, else
// `other`); the effort is the one the transcript's lines carry (one per
// agent), else the role's default. Only the tail of the file is read.
function agentCell(file, info) {
  const role = String(info?.type ?? "").split(":").at(-1);
  let tail = "";
  try {
    tail = readTail(file, TAIL_BYTES);
  } catch {
    // unreadable: the defaults below apply
  }
  let model = null;
  let effort = null;
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0 && !(model && effort); i--) {
    if (!lines[i].includes('"assistant"')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (o.type !== "assistant" || o.message?.model === "<synthetic>") continue;
    if (!model) model = /^claude-(opus|sonnet|haiku|fable)/.exec(o.message?.model ?? "")?.[1] ?? null;
    if (!effort && typeof o.effort === "string" && o.effort) effort = o.effort;
  }
  // A last line longer than the tail never parses; its effort is often still
  // in the part read.
  effort ??= [...tail.matchAll(/"effort":\s*"([a-z]+)"/g)].at(-1)?.[1] ?? null;
  if (!model) {
    try {
      const alias = JSON.parse(readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")).model;
      model = MODEL_FAMILY.exec(String(alias ?? ""))?.[1] ?? null;
    } catch {
      // no meta file
    }
  }
  return { role, model: model ?? "other", effort: effort ?? ROLE_DEFAULTS[role]?.effort ?? null };
}

function quantile(sorted, p) {
  const pos = p * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const sortedNumbers = (a) => [...a].sort((x, y) => x - y);

// Cost of the requests with a timestamp in [t1, t2], by binary search over a
// timeline sorted by time with running sums.
function costLine(requests) {
  const rows = [...requests.values()]
    .map((r) => ({ t: Date.parse(r.ts), ...requestCost(r) }))
    .filter((r) => !Number.isNaN(r.t))
    .sort((a, b) => a.t - b.t);
  const cost = [0];
  const unpriced = [0];
  for (const r of rows) {
    cost.push(cost.at(-1) + r.cost);
    unpriced.push(unpriced.at(-1) + (r.priced ? 0 : 1));
  }
  const bound = (t, after) => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (after ? rows[mid].t <= t : rows[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return (t1, t2) => {
    const a = bound(t1, false);
    const b = bound(t2, true);
    return { cost: cost[b] - cost[a], unpriced: unpriced[b] - unpriced[a] };
  };
}

// Points per dollar of each interval between two consecutive readings of a
// counter in the same window. An interval whose cost is unknown (a model
// without a price) or under the minimum says nothing and is left out.
function intervalRatios(observations, type, from, between) {
  const obs = observations.filter((o) => o.periodType === type && (o.provider ?? "claude") === "claude").sort((a, b) => a.observedAt - b.observedAt);
  const out = [];
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1];
    const b = obs[i];
    if (a.observedAt < from || Math.abs(a.resetAt - b.resetAt) >= HOUR) continue;
    const points = (b.usedFraction - a.usedFraction) * 100;
    if (!(points > 0)) continue;
    const span = between(a.observedAt, b.observedAt);
    if (span.unpriced || span.cost < CAL.minCost) continue;
    out.push(points / span.cost);
  }
  return out;
}

// Points of the quota counters per API-equivalent dollar and the cost of the
// agent roles, from the transcripts of all projects. `files` comes from
// walkTranscripts. The ratio is a low quantile because usage the transcripts
// do not hold (claude.ai, another machine) only makes a ratio look larger.
// When the last 48 hours differ from the stored ratio by more than x2 either
// way the plan changed: the recent ratio replaces it, and only intervals since
// then count until enough of them exist. `observations` come from one source
// only (`source`, stored in the result): the two never mix, and a stored ratio
// of the other source is no basis for detecting a plan change.
function computeCalibration({ files, observations, now = Date.now(), previous = null, source = "extension" }) {
  const cutoff = now - CAL.days * DAY;
  const requests = new Map();
  const mtimes = new Map();
  for (const f of files) {
    if (f.mtime < cutoff) continue;
    try {
      readRequests(f.path, f.kind, null, requests, f.kind === "agent" ? agentInfo(f.path) : null);
      mtimes.set(f.path, lastActivity(f.path, f.mtime, now - RUNNING_WINDOW));
    } catch {
      // unreadable or removed: its requests are missing, the interval costs are lower bounds
    }
  }
  const between = costLine(requests);

  // A plan change narrows the window to the intervals since it; once that is
  // older than the cutoff the window is the ordinary one again.
  let since = previous?.since >= cutoff ? previous.since : null;
  const counters = [["5", "five-hour", "5h"], ["7", "seven-day", "week"]];
  const changed = {};
  const sameSource = !previous || (previous.source ?? "extension") === source;
  for (const [key, type, label] of counters) {
    const prev = sameSource ? previous?.[`ratio${key}`] ?? null : null;
    const recent = intervalRatios(observations, type, now - CAL.recent, between);
    if (prev === null || recent.length < CAL.recentMin) continue;
    const r = quantile(sortedNumbers(recent), CAL.quantile);
    if (r > prev * CAL.factor || r < prev / CAL.factor) changed[key] = { text: `${label} ${fmtRatio(prev)}→${fmtRatio(r)}`, r, n: recent.length };
  }
  if (Object.keys(changed).length) since = now - CAL.recent;

  const cal = { at: now, source, ratio5: null, n5: 0, ratio7: null, n7: 0, since, change: null, roles: {} };
  for (const [key, type] of counters) {
    const kept = intervalRatios(observations, type, Math.max(cutoff, since ?? 0), between);
    cal[`n${key}`] = kept.length;
    if (kept.length >= CAL.minIntervals) cal[`ratio${key}`] = quantile(sortedNumbers(kept), CAL.quantile);
    else if (since && sameSource && previous?.[`ratio${key}`] != null) {
      cal[`ratio${key}`] = previous[`ratio${key}`];
      cal[`n${key}`] = previous[`n${key}`];
    }
    if (changed[key]) {
      cal[`ratio${key}`] = changed[key].r;
      cal[`n${key}`] = changed[key].n;
    }
  }
  const texts = Object.values(changed).map((c) => c.text);
  if (texts.length) cal.change = `Calibration changed (subscription?): ${texts.join(", ")} points/$`;

  const runs = new Map();
  for (const r of requests.values()) {
    if (r.kind !== "agent") continue;
    const run = runs.get(r.agent.file) ?? { type: r.agent.type, cost: 0, priced: true, first: r.ts, file: r.agent.file };
    const c = requestCost(r);
    run.cost += c.cost;
    if (!c.priced) run.priced = false;
    if (r.ts < run.first) run.first = r.ts;
    runs.set(r.agent.file, run);
  }
  // The same runs feed `roles` and `cells`; a cell is `role/model/effort` and
  // `role/model` holds its efforts together (the fallback of a rare effort).
  const byCell = new Map();
  for (const role of ROLES) {
    const kept = [...runs.values()].filter((r) => new RegExp(`(^|:)${role}$`).test(r.type) && r.priced && Date.parse(r.first) >= cutoff && mtimes.get(r.file) < now - RUNNING_WINDOW);
    const costs = kept.map((r) => r.cost);
    cal.roles[role] = { n: costs.length, median: costs.length >= CAL.minIntervals ? quantile(sortedNumbers(costs), 0.5) : null };
    for (const r of kept) {
      const c = agentCell(r.file, { type: r.type });
      for (const key of [`${role}/${c.model}/${c.effort}`, `${role}/${c.model}`]) byCell.set(key, [...(byCell.get(key) ?? []), r.cost]);
    }
  }
  cal.cells = {};
  for (const key of [...byCell.keys()].sort()) {
    const costs = byCell.get(key);
    cal.cells[key] = { n: costs.length, median: costs.length >= CAL.minIntervals ? quantile(sortedNumbers(costs), 0.5) : null };
  }
  return cal;
}

const fmtRatio = (x) => String(Number(x.toPrecision(3)));

// Points of the 5h counter one agent of this cell may use, not rounded: the
// first level with enough runs among the cell, its model with every effort,
// and its role with every model; `FIVE_HOUR_COST` without one or without
// `ratio5`. `cell` names the level taken. A calibration without `cells` (an
// older file) starts at the role.
function agentCostOf(cal, { role, model, effort }) {
  const levels = [
    ["cell", `${role}/${model}/${effort}`, cal?.cells?.[`${role}/${model}/${effort}`]],
    ["model", `${role}/${model}`, cal?.cells?.[`${role}/${model}`]],
    ["role", role, cal?.roles?.[role]],
  ];
  if (cal?.ratio5) {
    for (const [source, cell, l] of levels) {
      if (l?.median != null && l.n >= CAL.minIntervals) return { points: cal.ratio5 * l.median, source, cell, runs: l.n };
    }
  }
  return { points: FIVE_HOUR_COST, source: "default", cell: null, runs: null };
}

// Share of a council review a morty reserves: the councils per morty the
// calibration measured, at most one; a whole review without a morty count.
function reviewShare(cal) {
  const { morty, council } = cal?.roles ?? {};
  if (!(morty?.n > 0)) return 1;
  return Math.min(1, (council?.n ?? 0) / morty.n);
}

// Cost of one agent of a cell, with the role's review: a morty also reserves
// its share of a council (a council is not guarded, its room is kept when its
// morty is launched); a rick and a council count for themselves. A cost that
// fell to `FIVE_HOUR_COST` already stands for a morty with its council.
function costWithReview(cal, cell) {
  const own = agentCostOf(cal, cell);
  if (cell.role !== "morty" || own.source === "default") return own;
  const council = agentCostOf(cal, { role: "council", ...ROLE_DEFAULTS.council });
  return { ...own, points: own.points + reviewShare(cal) * council.points };
}

// Points of the 5h counter the running agents may still use, not rounded:
// each at the whole cost of its cell (what it has spent may belong to another
// window), `launchDefault` for an agent without a cell of a costed role.
function runningCost(agents, cal, launchDefault) {
  let sum = 0;
  for (const a of agents ?? []) {
    sum += ROLES.includes(a.role) ? costWithReview(cal, a).points : launchDefault;
  }
  return sum;
}

// Points of the 5h counter an active conversation of another project may still
// use (a session the orchestrator opened, or the user's own); one sample.
const CONVERSATION_COST = 6;

// What the running agents and conversations of a `countRunning` result may use,
// not rounded: `runningCost` plus `CONVERSATION_COST` per conversation. Agents
// of a conversation stay counted as agents.
const runningTotalCost = (counted, cal, launchDefault) => runningCost(counted.agents, cal, launchDefault) + counted.conversations * CONVERSATION_COST;

// Cost of the launch to come, `{ points, source, cell, runs }`, at least 1
// point (it divides the room left). `launch` = { role, model, effort } (the
// model as an alias or a full name, missing parts from `ROLE_DEFAULTS`), or
// null for the dearest of the guarded roles: a rick or a morty with its review.
function launchCost(cal, launch = null) {
  const cost = (c) => {
    const r = costWithReview(cal, c);
    return { ...r, points: Math.max(1, r.points) };
  };
  if (!launch) {
    const [a, b] = ["rick", "morty"].map((role) => cost({ role, ...ROLE_DEFAULTS[role] }));
    return b.points > a.points ? b : a;
  }
  const role = String(launch.role ?? "").split(":").at(-1);
  const d = ROLE_DEFAULTS[role];
  const model = MODEL_FAMILY.exec(String(launch.model ?? "").toLowerCase())?.[1] ?? d?.model ?? "other";
  const effort = typeof launch.effort === "string" && launch.effort ? launch.effort : (d?.effort ?? null);
  return cost({ role, model, effort });
}

const calibrationFile = () => join(process.env.CLAUDE_PLUGIN_DATA || join(homedir(), ".claude", "microverse"), "calibration.json");

function loadCalibration() {
  try {
    const cal = JSON.parse(readFileSync(calibrationFile(), "utf8"));
    return typeof cal.at === "number" ? cal : null;
  } catch {
    return null;
  }
}

const calibrationStale = (cal, now = Date.now()) => !cal || now - cal.at > CAL.fresh || cal.at > now;

function saveCalibration(cal) {
  const file = calibrationFile();
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(cal, null, 2));
}

// Where the current project stands in the hub's registry, `{ priority, problem }`.
// `priority` is `{ rank, paused, reserve, ahead }` or null (no registry, an
// unreadable one, or a project that is not in it); `problem` says why a registry
// that exists could not be used. `root` is the project's main worktree and
// `active` the `activeProjects` of `countRunning`. A project that is not paused
// keeps `worst` points (the dearest launch) for each project of a better rank,
// not paused, that has an active conversation: the ones that write now, not the
// ones that merely exist. An equal rank reserves nothing.
function projectPriority(root, active, worst) {
  // Required here: hub-lib requires this file.
  const hub = require("./hub-lib.js");
  const { registry, problem } = hub.readRegistry();
  if (!registry) return { priority: null, problem: `Priorities ignored: registry ${problem}` };
  const me = registry.projects.find((p) => hub.samePath(p.root, root));
  if (!me) return { priority: null, problem: null };
  if (me.paused) return { priority: { rank: me.rank, paused: true, reserve: 0, ahead: [] }, problem: null };
  const ahead = registry.projects
    .filter((p) => p !== me && !p.paused && p.rank < me.rank && active.includes(projectSlug(p.root)))
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
    .map((p) => p.name);
  return { priority: { rank: me.rank, paused: false, reserve: ahead.length * worst, ahead }, problem: null };
}

// The line of `orch-quota` for a priority, or null when there is nothing to say.
function priorityLine(priority) {
  if (!priority) return null;
  if (priority.paused) return `Priority: rank ${priority.rank}; paused by the hub`;
  if (!(priority.reserve > 0)) return null;
  return `Priority: rank ${priority.rank}; ${Math.round(priority.reserve)} points kept for ${priority.ahead.join(", ")}`;
}

// Pacing advice for launching agents: the first rule that applies. `delta`
// is the weekly counter minus the pacing line, in points; `period` is the
// current period's target. An agent here is a morty (with its council review)
// or a rick; `running` of them are already working. `running` counts the
// places, `runningPoints` (not rounded) what they may still use of the 5h
// counter and `launchCost` what the next one may use; they default to
// `running * agentCost` and `agentCost`. `reserve` (points, from
// `projectPriority`) is kept on top of `runningPoints` for the projects of a
// better rank; `paused` is the hub's pause of this project.
const AHEAD = 5; // points above the pacing line before advising to slow down
const BEHIND = 10; // points below it before advising to speed up
const AGENT_COST = 3; // weekly points an agent may still use once launched
const FIVE_HOUR_RESUME = 5; // points above the five-hour limit where resuming stops too
const FIVE_HOUR_COST = 15; // points of the five-hour counter one agent may use

// The level names the branch taken, so that callers decide from it and never
// from the text.
function paceDecision({ used7, used5, delta, target, period, fiveLimit, reset5 = "", running = 0, agentCost = FIVE_HOUR_COST, runningPoints = running * agentCost, launchCost = agentCost, reserve = 0, paused = false }) {
  if (used7 >= target) return { level: "stop", more: 0, text: `stop: no more resuming agents (≥ ${target} %); keep the rest for end-of-week questions` };
  if (used7 >= target - AGENT_COST) return { level: "week-limit", more: 0, text: `no new agent (≥ ${target - AGENT_COST} %): finish, review and merge the running ones` };
  if (used5 >= fiveLimit + FIVE_HOUR_RESUME) return { level: "no-resume", more: 0, text: `no more resuming agents${reset5}` };
  if (paused) return { level: "paused", more: 0, text: "Paused by the hub: no new agent; finish the running ones." };
  if (used5 >= fiveLimit) return { level: "five-hour", more: 0, text: `no new agent${reset5}` };
  if (used7 >= period || delta > AHEAD) return { level: "smooth", more: 0, text: "smooth out: no new agent until the counter drops back under the line" };
  // Each running agent keeps its share of the room left under the five-hour
  // limit: a launch that does not fit would hit the limit and stop them all.
  const next = Math.max(1, launchCost);
  const fits = Math.floor((fiveLimit - used5 - runningPoints - reserve) / next);
  if (fits < 1)
    return {
      level: "no-room",
      more: 0,
      text: `no new agent: ${fiveLimit - used5} points left before the 5h limit, ${running ? `${running} running (~${Math.round(runningPoints)} points) and ` : runningPoints > 0 ? `~${Math.round(runningPoints)} points kept for conversations in other projects and ` : ""}${reserve > 0 ? `${Math.round(reserve)} kept for higher-priority projects and ` : ""}about ${Math.round(next)} for the next${reset5}`,
    };
  const total = Math.min(delta < -BEHIND ? 3 : 2, running + fits);
  const more = Math.max(0, total - running);
  const where = "(morty on distinct zones, one per shared resource)";
  if (delta < -BEHIND) return { level: "launch", more, text: `speed up: up to ${total} agents at once ${where}` };
  if (total >= 2) return { level: "launch", more, text: `normal: up to ${total} agents at once ${where}` };
  return { level: "launch", more, text: "normal: one agent at a time" };
}

const paceAdvice = (o) => paceDecision(o).text;

// Claude Code compacts about this many tokens before `autoCompactWindow`
// (likely a reserved output budget plus a buffer; undocumented).
const COMPACT_OFFSET = 33000;

// Status line readings ([{ at, five?, week? }] from scripts/statusline.js) as
// observations of the extension's shape. `used` is 0-100, `usedFraction` 0-1.
// An absent window yields no observation: it is not a reading of 0.
function statuslineObservations(readings) {
  const out = [];
  for (const r of readings) {
    for (const [periodType, w] of [["five-hour", r.five], ["seven-day", r.week]]) {
      if (w) out.push({ periodType, usedFraction: w.used / 100, resetAt: w.resetsAt, observedAt: r.at, source: "statusline" });
    }
  }
  return out;
}

// The observations that raise a counter: per counter, the first reading of
// each window and every reading strictly above the highest value seen in it.
// A window is a run of readings (by time) whose reset stays within an hour of
// the run's first one. Sessions append to the history independently, so it
// holds duplicates and stale lower values that would fake intervals.
function risingOnly(observations) {
  const out = [];
  for (const type of ["five-hour", "seven-day"]) {
    const obs = observations
      .filter((o) => o.periodType === type)
      .sort((a, b) => a.observedAt - b.observedAt || a.usedFraction - b.usedFraction);
    let first = null;
    let max = -Infinity;
    for (const o of obs) {
      if (!first || !(Math.abs(o.resetAt - first.resetAt) < HOUR)) {
        first = o;
        max = o.usedFraction;
        out.push(o);
      } else if (o.usedFraction > max) {
        max = o.usedFraction;
        out.push(o);
      }
    }
  }
  return out;
}

// The current reading of one counter among observations of any source: group
// them by window (two resets less than an hour apart are one window, the
// extension's jitter), keep the latest window whose reset is still ahead, and
// return its highest value (a counter does not fall inside a window, and an
// idle session may rewrite an old value after a fresher one) with the resetAt,
// time and source of its newest reading. Readings without a reset belong to no
// window. Null when no window is current.
function currentReading(observations, now) {
  const live = observations.filter((o) => Number.isFinite(o.resetAt) && o.resetAt > now).sort((a, b) => a.resetAt - b.resetAt);
  if (!live.length) return null;
  let start = live.length - 1;
  while (start > 0 && live[start].resetAt - live[start - 1].resetAt < HOUR) start--;
  const group = live.slice(start);
  const newest = group.reduce((a, b) => (b.observedAt >= a.observedAt ? b : a));
  return {
    usedFraction: group.reduce((m, o) => Math.max(m, o.usedFraction), -Infinity),
    resetAt: newest.resetAt,
    observedAt: newest.observedAt,
    source: newest.source,
  };
}

function fmtAge(ms) {
  if (ms < 60e3) return "under 1 min";
  if (ms < HOUR) return `${Math.floor(ms / 60e3)} min`;
  return `${Math.floor(ms / HOUR)} h`;
}

// Where the "Claude Code Usage" VS Code extension stores its readings.
function defaultQuotaFile() {
  const rel = ["Code", "User", "globalStorage", "growthjack.claude-code-usage", "quota-observations-v2.json"];
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), ...rel);
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", ...rel);
  return join(homedir(), ".config", ...rel);
}

// An unset plugin option can reach us as an empty string or as the literal
// `${user_config.KEY}`: neither is a value.
const setOption = (v) => typeof v === "string" && v.trim() !== "" && !v.includes("${");

// The three sources as one list; per counter, the current reading of each.
// Callers read the files (this module cannot require statusline.js) and pass
// `extensionObs` (the extension's observations), `statuslineObs` and
// `historyObs`. `week` and `five` are the merged observations by time.
function mergeReadings({ extensionObs, statuslineObs, historyObs, now }) {
  const ext = extensionObs.filter((o) => (o.provider ?? "claude") === "claude");
  const merged = [...ext.map((o) => ({ ...o, source: "extension" })), ...statuslineObs, ...historyObs];
  const byType = (type) => merged.filter((o) => o.periodType === type).sort((a, b) => a.observedAt - b.observedAt);
  const five = byType("five-hour");
  const week = byType("seven-day");
  return { extensionObs: ext, week, f: currentReading(five, now), w: currentReading(week, now) };
}

const fmtDate = (ms) =>
  new Date(ms).toLocaleString("en-GB", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

const QUOTA_DEFAULTS = { target: 98, reserve: 30, reserveDays: 5, fiveHour: 90 };

// The quota limits from raw option values (string, `true` for a flag without
// value, undefined). A value is set when it is a usable string and a finite
// number: "0" is set (an even pace), "" or "${user_config.KEY}" are not. The
// reserve falls back to the old `weekday_reserve` option while it is unset.
function quotaLimits({ target, reserve, weekdayReserve, reserveDays, fiveHour }) {
  const read = (v) => (setOption(v) && Number.isFinite(Number(v)) ? Number(v) : undefined);
  const days = read(reserveDays) ?? QUOTA_DEFAULTS.reserveDays;
  return {
    target: read(target) ?? QUOTA_DEFAULTS.target,
    reserve: read(reserve) ?? read(weekdayReserve) ?? QUOTA_DEFAULTS.reserve,
    reserveDays: Math.min(6, Math.max(0, Math.floor(days))),
    fiveHour: read(fiveHour) ?? QUOTA_DEFAULTS.fiveHour,
  };
}

// The weekly window as contiguous periods: `reserve` points are kept for the
// last `days` calendar days before the reset (the reset day included), from
// 00:00 local time. Before them the target is lowered by the reserve. One
// period when there is no reserve to keep. Pure: nothing depends on the time.
function quotaPeriods({ resetAt, target, reserve, days }) {
  const windowStart = resetAt - 7 * DAY;
  const d = Math.min(6, Math.max(0, Math.floor(Number.isFinite(days) ? days : QUOTA_DEFAULTS.reserveDays)));
  const whole = [{ name: "whole window", start: windowStart, end: resetAt, target }];
  if (d === 0 || !(reserve > 0)) return whole;
  // Calendar days, not 24 h steps: a clock change keeps the 00:00 boundary.
  const day = new Date(resetAt - 1);
  // setDate first: on the day a zone skips 00:00 (clock change at midnight),
  // setHours would land on 01:00 and setDate would keep it on the target day.
  day.setDate(day.getDate() - (d - 1));
  day.setHours(0, 0, 0, 0);
  const reserveStart = day.getTime();
  if (reserveStart <= windowStart || reserveStart >= resetAt) return whole;
  return [
    { name: "first days", start: windowStart, end: reserveStart, target: Math.max(0, target - reserve) },
    { name: "last days", start: reserveStart, end: resetAt, target },
  ];
}

// Counters and pacing line from the merged readings; null without a current
// weekly reading. The window is split by quotaPeriods; the pace line is
// linear inside the period that holds `now`.
function quotaState({ week, f, w, now, target, reserve, reserveDays }) {
  if (!w) return null;
  const used7 = Math.round(w.usedFraction * 100);
  // Without a current five-hour window the counter is back to 0.
  const used5 = f ? Math.round(f.usedFraction * 100) : 0;

  const windowStart = w.resetAt - 7 * DAY;
  const periods = quotaPeriods({ resetAt: w.resetAt, target, reserve, days: reserveDays });
  const period = periods.find((p) => p.end > now) ?? periods.at(-1);

  // Usage when the period began: the last reading of this window taken before
  // it, else 0 at the window start, else the first reading inside the period.
  const sameWindow = week.filter((o) => Number.isFinite(o.resetAt) && Math.abs(o.resetAt - w.resetAt) < HOUR);
  const before = sameWindow.filter((o) => o.observedAt <= period.start).at(-1);
  let startUsed;
  if (before) startUsed = before.usedFraction * 100;
  else if (period.start === windowStart) startUsed = 0;
  else startUsed = (sameWindow.find((o) => o.observedAt >= period.start) ?? w).usedFraction * 100;

  const elapsed = Math.min(1, Math.max(0, (now - period.start) / (period.end - period.start)));
  const expected = startUsed + (period.target - startUsed) * elapsed;
  const delta = used7 - expected;
  const reset5 = f ? ` until the 5h counter resets (${fmtDate(f.resetAt)})` : "";
  return { used5, used7, f, w, period, periods, expected, delta, reset5 };
}

// The 5h counter can rise fast: a reading older than this may be far off.
const STALE_FIVE_HOUR = 15 * 60e3;

function staleFiveHourWarning(f, now) {
  if (!f || now - f.observedAt <= STALE_FIVE_HOUR) return null;
  return `Warning: 5h reading ${Math.round((now - f.observedAt) / 60e3)} min old; the 5h counter can rise quickly: ask the user for it before launching more than one agent.`;
}

// Marker left by `orch-reading --none`: the plan has no quota windows. Same
// folder as statusline.js's dataDir(), but outside statusline/, which
// readReadings() parses as readings.
const quotaModeFile = () => join(homedir(), ".claude", "microverse", "quota-mode.json");

// The marker, or null when absent or not { v: 1, mode: "off", at, source }.
function readQuotaMarker() {
  try {
    const m = JSON.parse(readFileSync(quotaModeFile(), "utf8"));
    if (m && m.v === 1 && m.mode === "off" && Number.isFinite(m.at)) return { at: m.at, source: m.source === "user" ? "user" : "get_usage" };
  } catch {}
  return null;
}

// How to pace: { mode: "off" | "metered" | "ask", reason, warning? }.
// `option` is the quota_mode setting (auto or off; any other non-empty value is
// read as auto, with a warning). `marker` is readQuotaMarker(). `readings` is
// { extensionObs, statuslineObs, historyObs } as read by the caller, without
// pruning and, for the history, of any age (readHistory({ days: Infinity })):
// an old file proves a subscription existed. The latest reading of any source
// wins over the marker, so a plan change needs no command back: a fresh reading
// cancels the marker.
// Reasons: option, get_usage, user, no-source (off); reading (metered); stale (ask).
function quotaMode({ option, marker, readings, now }) {
  const raw = setOption(option) ? option.trim().toLowerCase() : "auto";
  const warning = raw !== "auto" && raw !== "off" ? `Warning: quota_mode ${JSON.stringify(option.trim())} unknown, read as auto.` : undefined;
  const done = (mode, reason) => ({ mode, reason, ...(warning && { warning }) });
  if (raw === "off") return done("off", "option");

  const { extensionObs = [], statuslineObs = [], historyObs = [] } = readings ?? {};
  const all = [...extensionObs.filter((o) => (o.provider ?? "claude") === "claude"), ...statuslineObs, ...historyObs];
  // A loop, not Math.max(...): a spread of a large file overflows the stack.
  const latest = all.reduce((m, o) => (Number.isFinite(o.observedAt) && o.observedAt > m ? o.observedAt : m), -Infinity);
  if (marker && marker.at > latest) return done("off", marker.source);
  if (mergeReadings({ extensionObs, statuslineObs, historyObs, now }).w) return done("metered", "reading");
  return all.length ? done("ask", "stale") : done("off", "no-source");
}

// Worktrees of `cwd`'s repository as { path, head, branch }, main one first.
function listWorktrees(cwd) {
  const r = git(["worktree", "list", "--porcelain"], cwd);
  if (r.code !== 0) return [];
  return r.out
    .split(/\r?\n\r?\n/)
    .map((block) => {
      const wt = {};
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith("worktree ")) wt.path = line.slice(9);
        else if (line.startsWith("HEAD ")) wt.head = line.slice(5);
        else if (line.startsWith("branch ")) wt.branch = line.slice(7).replace(/^refs\/heads\//, "");
      }
      return wt;
    })
    .filter((wt) => wt.path && wt.head);
}

// Worktrees of the agents under <projectDir>/.claude/worktrees/ as
// { branch|null, path, rel, merged, last?, dirty? }. Merged means the worktree's
// HEAD is an ancestor of the main worktree's HEAD. Paths are compared in a
// normal form (forward slashes, lower case) because git and the environment
// disagree on drive-letter case and separators on Windows. With `details`,
// `last` is the last commit ("<hash> <subject>", "" when unknown) and `dirty`
// whether uncommitted changes remain. Throws as the git calls do.
function agentWorktrees(projectDir, { details = false } = {}) {
  const norm = (p) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const all = listWorktrees(projectDir);
  const prefix = `${norm(projectDir)}/.claude/worktrees/`;
  const projectLen = norm(projectDir).length;
  const rows = [];
  for (const wt of all.slice(1)) {
    if (!norm(wt.path).startsWith(prefix)) continue;
    const merged = git(["merge-base", "--is-ancestor", wt.head, all[0].head], all[0].path).code === 0;
    const rel = wt.path.replace(/\\/g, "/").slice(projectLen + 1);
    const row = { branch: wt.branch ?? null, path: wt.path, rel, merged };
    if (details) {
      row.last = git(["log", "-1", "--format=%h %s"], wt.path).out.trim();
      row.dirty = git(["status", "--porcelain"], wt.path).out.trim() !== "";
    }
    rows.push(row);
  }
  return rows;
}

// Text taken from a repository, a transcript or a process must not drive the
// terminal (ESC/OSC sequences, C1 controls) nor read differently from what it
// says (line separators, bidi and zero-width characters) nor carry instructions
// the human cannot see (tag characters). Newline is kept, tabs become spaces,
// accents and ordinary text are untouched. `max` caps the length in code points.
const UNSAFE_TEXT = new RegExp("[\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u180e\\u200b-\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\u{e0000}-\\u{e007f}\\p{Default_Ignorable_Code_Point}]", "gu");
function sanitize(text, max) {
  let s = String(text ?? "").replace(/\t/g, "  ").replace(UNSAFE_TEXT, "");
  if (max && [...s].length > max) s = `${[...s].slice(0, max - 1).join("")}…`;
  return s;
}

// Profile trust. `profile.json` holds shell commands, so a cloned repository
// must not get them run before the user has read them. Approval is the sha256
// of the profile of the MAIN worktree (a branch's profile never counts), kept
// per repository in a file under the user's home that hooks and bin scripts
// both resolve the same way (CLAUDE_PLUGIN_DATA is not set for the Bash tool).
const TRUST_MAX_COMMANDS = 20;
const TRUST_MAX_CHARS = 200;

// Root of the main worktree, from any of the repository's worktrees, or null
// when it cannot be found; `cwd` itself outside a repository (a profile can exist there, e.g. in the hook).
function mainRoot(cwd = process.cwd()) {
  const r = git(["rev-parse", "--git-common-dir"], cwd);
  const abs = r.code === 0 && r.out.trim() ? resolve(cwd, r.out.trim()) : null;
  if (abs && basename(abs) === ".git") return dirname(abs);
  // A git dir not named .git (--separate-git-dir): git lists the git dir itself
  // as the first worktree and records the main worktree nowhere in it, but the
  // main worktree holds a `.git` file pointing back, and agent worktrees live
  // below it. Not found (bare repository, worktree outside the main tree):
  // null, which profileTrust turns into "unapproved" rather than "none".
  if (abs) {
    const wtree = git(["config", "--file", join(abs, "config"), "core.worktree"], cwd);
    if (wtree.code === 0 && wtree.out.trim()) return resolve(abs, wtree.out.trim());
    const key = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
    const here = git(["rev-parse", "--show-toplevel"], cwd);
    for (let d = here.code === 0 ? resolve(here.out.trim()) : resolve(cwd); ; d = dirname(d)) {
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(d, ".git"), "utf8"));
        if (m && key(resolve(d, m[1].trim())) === key(abs)) return d;
      } catch {}
      if (dirname(d) === d) break;
    }
    return null;
  }
  const top = git(["rev-parse", "--show-toplevel"], cwd);
  return top.code === 0 ? top.out.trim() : resolve(cwd);
}

function trustFile() {
  return join(homedir(), ".claude", "microverse", "trust.json");
}

function trustKey(root) {
  const real = realpathSync.native(root);
  return process.platform === "win32" ? real.toLowerCase() : real;
}

function readTrustStore() {
  const file = trustFile();
  if (!existsSync(file)) return {};
  try {
    const store = JSON.parse(readFileSync(file, "utf8"));
    if (store && typeof store === "object" && !Array.isArray(store)) return store;
  } catch {}
  return {};
}

// { state: "none" | "approved" | "unapproved" | "invalid", reason, hash, file,
// setup, checks, teardown, commands, profile }. Hash and parsed profile come
// from the same read, so what is approved is what is run. "invalid" (unreadable
// JSON or a wrong schema) has no commands and cannot be approved. Line ends are
// normalized before hashing: a raw CR cannot occur in a JSON string, so a CRLF
// rewrite (autocrlf) changes no command. A null root (main worktree not found)
// fails safe as unapproved, never as "none".
function profileTrust(root) {
  if (root === null) {
    return { state: "unapproved", reason: "main worktree not found", hash: null, file: null, setup: [], checks: [], teardown: [], commands: [], profile: null };
  }
  const file = join(root, ".claude", "orchestration", "profile.json");
  if (!existsSync(file)) return { state: "none", hash: null, file, setup: [], checks: [], teardown: [], commands: [], profile: null };
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const hash = createHash("sha256").update(text).digest("hex");
  let profile = null;
  try {
    profile = JSON.parse(text);
  } catch {}
  const reason = profileProblem(profile);
  if (reason) return { state: "invalid", reason, hash, file, setup: [], checks: [], teardown: [], commands: [], profile: null };
  // Past the validation these are the only lists anything may run.
  const setup = profile.setup ?? [];
  const checks = (profile.checks ?? []).map((c) => c.run);
  const teardown = profile.teardown ?? [];
  const approved = readTrustStore()[trustKey(root)] === hash;
  return { state: approved ? "approved" : "unapproved", hash, file, setup, checks, teardown, commands: [...setup, ...checks, ...teardown], profile };
}

// Why the profile cannot be trusted, or null. Strict on purpose: a value of
// another type must never be run by a consumer that reads the raw profile.
function profileProblem(p) {
  if (p === null || typeof p !== "object" || Array.isArray(p)) return "not a JSON object";
  const strings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
  for (const key of ["setup", "teardown", "servers"]) {
    if (p[key] !== undefined && !strings(p[key])) return `"${key}" must be an array of strings`;
  }
  if (p.checks !== undefined) {
    if (!Array.isArray(p.checks)) return '"checks" must be an array of objects';
    for (const c of p.checks) {
      if (c === null || typeof c !== "object" || Array.isArray(c) || typeof c.run !== "string") return 'each "checks" entry must be an object whose "run" is a string';
      if (c.name !== undefined && typeof c.name !== "string") return 'a check "name" must be a string';
      if (c.paths !== undefined && !strings(c.paths)) return 'a check "paths" must be an array of strings';
    }
  }
  if (p.diffPatterns !== undefined) {
    if (!Array.isArray(p.diffPatterns)) return '"diffPatterns" must be an array of objects';
    for (const d of p.diffPatterns) {
      if (d === null || typeof d !== "object" || typeof d.pattern !== "string") return 'each "diffPatterns" entry must be an object whose "pattern" is a string';
      if (d.why !== undefined && typeof d.why !== "string") return 'a diffPatterns "why" must be a string';
    }
  }
  return null;
}

// The line the user runs to approve the profile whose fingerprint is `hash`, for
// the project whose main worktree is `root`. It names this very script by
// absolute path, because the plugin's bin/ is not on the PATH of every shell
// (marketplace install: the script lives in the plugin cache), and the project
// explicitly, because a terminal opened elsewhere has another cwd. The `!`
// prefix exists only at the Claude Code CLI prompt: the VS Code extension and
// the desktop app send it to the model as a prompt, so there the bare command is
// given, to run in a terminal.
function approvalCommand(hash, root) {
  // Forward slashes are accepted by node, PowerShell, cmd and bash alike; inside
  // double quotes a POSIX shell still expands $, ` and \.
  const quote = (p) => {
    const s = resolve(p);
    return `"${process.platform === "win32" ? s.replace(/\\/g, "/") : s.replace(/[\\$`"]/g, "\\$&")}"`;
  };
  return `node ${quote(join(__dirname, "..", "bin", "orch-trust"))} ${hash} --project ${quote(root)}`;
}

function approvalCli() {
  return process.env.CLAUDE_CODE_ENTRYPOINT === "cli";
}

// The approval line as the user must type it: with `! ` in the CLI.
function approvalLine(hash, root) {
  return `${approvalCli() ? "! " : ""}${approvalCommand(hash, root)}`;
}

// The sentence for the model: which form to give, passed on verbatim.
function approvalAsk(hash, root) {
  return approvalCli()
    ? `Ask the user to type at the Claude Code prompt: ${approvalLine(hash, root)}`
    : `Ask the user to run in a terminal (the \`!\` prefix exists only in the Claude Code CLI): ${approvalLine(hash, root)}`;
}

// Only the approval line, run by the user, calls this.
function approveProfile(root, hash) {
  const store = readTrustStore();
  store[trustKey(root)] = hash;
  const file = trustFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`);
  renameSync(tmp, file);
}

// Lines showing the commands a profile would run, sanitized. `full` (what the
// user reads before approving) shows every command whole; otherwise the list
// is bounded and says how much it left out.
function describeCommands(commands, { full = false } = {}) {
  const shown = full ? commands : commands.slice(0, TRUST_MAX_COMMANDS);
  let cut = commands.length - shown.length;
  const lines = shown.map((c) => {
    const s = sanitize(c, full ? 0 : TRUST_MAX_CHARS);
    if (!full && [...sanitize(c)].length > TRUST_MAX_CHARS) cut++;
    return `    ${s.replace(/\n/g, "\\n")}`;
  });
  if (cut) lines.push(`    (${cut} truncated or omitted, read them with orch-trust)`);
  return lines;
}

module.exports = {
  mainRoot, profileTrust, approveProfile, approvalLine, approvalAsk, describeCommands,
  sanitize, validBranch,
  listWorktrees, agentWorktrees,
  quotaMode, quotaModeFile, readQuotaMarker, statuslineObservations, risingOnly, currentReading, fmtAge, defaultQuotaFile, setOption, mergeReadings, fmtDate, QUOTA_DEFAULTS, quotaLimits, quotaPeriods, quotaState, STALE_FIVE_HOUR, staleFiveHourWarning, paceDecision, projectPriority, priorityLine,
  COMPACT_OFFSET, failAsJson, run, git, fail, parseArgs, repoRoot, loadProfile, loadOrganisation, allowedModels, organisationLine, ALLOWED_MODELS, MODEL_ALIASES, defaultBase, worktreeFor, normPath, listProcesses, lastContext, readTail, paceAdvice,
  FIVE_HOUR_COST, agentFinished, lastActivity, readRequests, executorCost, advisorSteps, priceOf, requestCost, agentInfo, projectSlug, projectsRoot, walkTranscripts,
  countRunning, computeCalibration, ROLE_DEFAULTS, agentCell, agentCostOf, runningCost, CONVERSATION_COST, runningTotalCost, launchCost, calibrationFile, loadCalibration, saveCalibration, calibrationStale, fmtRatio,
};
