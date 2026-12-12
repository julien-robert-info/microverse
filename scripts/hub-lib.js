// The account's project registry and the hub's marker and status. Contract in
// docs/hub-contract.md; the only writer of the registry is bin/orch-hub.
"use strict";

const { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { basename, dirname, join } = require("node:path");
const { countRunning, lastActivity, profileTrust, projectSlug, sanitize, walkTranscripts } = require("./orch-lib.js");
const { normTarget, pendingEvents, readEvents } = require("./inbox-lib.js");

const NAME = /^[a-z0-9-]{1,24}$/;
const SESSION = /^local_[A-Za-z0-9-]{1,80}$/;
// A conversation counts as active when it wrote within this window (the one of
// orch-lib's RUNNING_WINDOW, which it does not export).
const ACTIVE_WINDOW = 10 * 60e3;
// Only transcripts written within a day are read for the last activity.
const RECENT = 24 * 3600e3;
const SECTION_MAX = 8 * 1024;
const REPORT_MAX = 400;

const registryFile = () => join(homedir(), ".claude", "microverse", "projects.json");
const markerFile = (dir) => join(dir, ".claude", "orchestration", "hub.json");

// Whether two folders are the same one, as the profile trust compares them.
const samePath = (a, b) => typeof a === "string" && typeof b === "string" && normTarget(a) === normTarget(b);

const isoSeconds = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

// Why `r` is not a valid v1 registry, or null.
function registryProblem(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return "not an object";
  if (r.v !== 1) return "v must be 1";
  if (r.hub !== null && (typeof r.hub !== "string" || !r.hub)) return "hub must be a path or null";
  if (!Array.isArray(r.projects)) return "projects must be an array";
  const names = new Set();
  for (const p of r.projects) {
    if (!p || typeof p !== "object" || Array.isArray(p)) return "a project is not an object";
    if (typeof p.name !== "string" || !NAME.test(p.name)) return "a project name is not [a-z0-9-]{1,24}";
    if (names.has(p.name)) return `duplicate name: ${p.name}`;
    names.add(p.name);
    if (typeof p.root !== "string" || !p.root) return `${p.name}: root must be a path`;
    if (!Number.isSafeInteger(p.rank) || p.rank < 1) return `${p.name}: rank must be an integer of at least 1`;
    if (typeof p.paused !== "boolean") return `${p.name}: paused must be a boolean`;
    if (p.session !== null && (typeof p.session !== "string" || !SESSION.test(p.session))) return `${p.name}: session must be local_… or null`;
    if (typeof p.added !== "string") return `${p.name}: added must be a date`;
  }
  return null;
}

// While another process reads the file, Windows refuses a rename onto it (and
// an open during a rename). Each read can also start an antivirus scan that
// holds the file, so frequent readers can delay a rename for several seconds:
// the budget follows graceful-fs, which retries such renames for up to 60 s.
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_BUDGET_MS = 60000;
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function retrying(fn) {
  const deadline = Date.now() + RETRY_BUDGET_MS;
  for (let wait = 5; ; wait = Math.min(wait * 2, 100)) {
    try {
      return fn();
    } catch (e) {
      if (!TRANSIENT.has(e.code) || Date.now() >= deadline) throw e;
      pause(wait);
    }
  }
}

// { registry, problem }: an absent file is an empty registry; an unreadable or
// invalid one gives a null registry and the reason, never an empty one, so that
// a writer cannot overwrite it by mistake.
function readRegistry() {
  let text;
  try {
    text = retrying(() => readFileSync(registryFile(), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { registry: { v: 1, hub: null, projects: [] }, problem: null };
    return { registry: null, problem: `unreadable: ${e.message}` };
  }
  let r = null;
  try {
    r = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { registry: null, problem: `not JSON: ${e.message}` };
  }
  const problem = registryProblem(r);
  return problem ? { registry: null, problem } : { registry: r, problem: null };
}

// Temporary file in the same folder, then a rename: a reader sees the old file
// or the new one, never a half-written one.
function writeRegistry(registry) {
  const problem = registryProblem(registry);
  if (problem) throw new Error(`refusing to write an invalid registry: ${problem}`);
  const file = registryFile();
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(registry, null, 2)}\n`);
  try {
    retrying(() => renameSync(tmp, file));
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw e;
  }
}

// The hub is the folder whose marker exists and that the registry names.
function isHub(dir, registry) {
  return Boolean(registry?.hub) && existsSync(markerFile(dir)) && samePath(dir, registry.hub);
}

// Default project name: the folder name, lowercase, anything else than a letter
// or digit a hyphen, 24 characters at most; null when nothing is left.
function defaultName(root) {
  const n = basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 24).replace(/-+$/, "");
  return n || null;
}

// The raw text of the `## ` sections whose title starts with `word` (accents
// and case ignored), up to the next heading of level 1 or 2; fences are
// honoured. Several matches are joined.
function rawSections(text, re) {
  const out = [];
  let on = false;
  let fence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = fence ? null : /^(#{1,2})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      on = h[1].length === 2 && re.test(h[2].normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());
      continue;
    }
    if (on) out.push(line);
  }
  return out.join("\n").trim();
}

function cut(text, maxBytes) {
  // A character takes at least one byte, so this prefix holds the answer.
  let s = text.slice(0, maxBytes);
  while (Buffer.byteLength(s) > maxBytes) s = s.slice(0, -1);
  return s;
}

// The state file of a project, as the contract gives it: raw missions and
// questions sections (cut at 8 KiB) and the "last report" line.
function readState(root) {
  let text;
  try {
    text = readFileSync(join(root, "CLAUDE.local.md"), "utf8").replace(/^﻿/, "");
  } catch {
    return { exists: false, missions: "", questions: "", lastReport: null };
  }
  const line = text.split(/\r?\n/).find((l) => /last report|dernier rapport/i.test(l));
  return {
    exists: true,
    missions: cut(sanitize(rawSections(text, /^missions?\b/)), SECTION_MAX),
    questions: cut(sanitize(rawSections(text, /^questions?\b/)), SECTION_MAX),
    lastReport: line === undefined ? null : sanitize(line.trim(), REPORT_MAX),
  };
}

// Pending questions: the `Q<n>` bullets of the questions section, `Answered`
// summaries not counted.
const countQuestions = (questions) => questions.split("\n").filter((l) => /^\s*[-*+]\s+(?:Pending:\s*)?Q\d+/i.test(l)).length;

// The status of every project of the registry, from files only: no process is
// started and no project file is written. Returns the v1 contract object.
function hubStatus(registry, { now = Date.now() } = {}) {
  const warnings = [];
  const { events, skipped } = readEvents();
  if (skipped) warnings.push(`${skipped} unreadable inbox line(s) skipped`);

  const bySlug = new Map();
  for (const f of walkTranscripts()) {
    const slug = f.project.toLowerCase();
    if (!bySlug.has(slug)) bySlug.set(slug, []);
    bySlug.get(slug).push(f);
  }
  const slugs = new Map();
  for (const p of registry.projects) {
    const s = projectSlug(p.root);
    if (slugs.has(s)) warnings.push(`${p.name} and ${slugs.get(s)} share the transcript folder ${s}: their activity cannot be told apart`);
    else slugs.set(s, p.name);
  }

  const projects = [...registry.projects]
    .sort((a, b) => a.rank - b.rank)
    .map((p) => {
      if (!existsSync(p.root)) warnings.push(`${p.name}: ${p.root} does not exist`);
      let trust = "none";
      try {
        trust = profileTrust(p.root).state;
      } catch (e) {
        trust = "invalid";
        warnings.push(`${p.name}: profile unreadable (${e.code ?? e.message})`);
      }
      const files = bySlug.get(projectSlug(p.root)) ?? [];
      let last = null;
      for (const f of files) {
        if (f.kind !== "conversation" || f.mtime < now - RECENT) continue;
        const t = lastActivity(f.path, f.mtime, null, { exact: true });
        if (t !== null && (last === null || t > last)) last = t;
      }
      const agents = countRunning(files.filter((f) => f.kind === "agent"), { now }).total;
      const state = trust === "approved" ? readState(p.root) : null;
      return {
        name: p.name,
        root: p.root,
        rank: p.rank,
        paused: p.paused,
        session: p.session,
        trust,
        lastActivity: last,
        agents,
        state,
        inbox: { pending: pendingEvents(events, p.root).length },
      };
    });
  return { v: 1, hub: registry.hub, projects, inbox: { pending: { hub: pendingEvents(events, "hub").length } }, warnings };
}

function statusText(status, { now = Date.now() } = {}) {
  const lines = [`hub: ${status.hub}`];
  for (const p of status.projects) {
    let conv = "none";
    if (p.lastActivity !== null) {
      const age = now - p.lastActivity;
      conv = age < ACTIVE_WINDOW ? "active" : `idle ${Math.max(0, Math.floor(age / 60e3))}m`;
    }
    const q = p.state ? countQuestions(p.state.questions) : 0;
    lines.push(`${p.rank}. ${p.name} — ${p.trust}, ${conv}, ${p.agents} agent(s), ${q} question(s), inbox ${p.inbox.pending}${p.paused ? ", paused" : ""}`);
  }
  if (!status.projects.length) lines.push("no project registered");
  if (status.inbox.pending.hub) lines.push(`hub inbox: ${status.inbox.pending.hub} pending`);
  for (const w of status.warnings) lines.push(`warning: ${w}`);
  return lines.join("\n");
}

module.exports = { NAME, SESSION, registryFile, markerFile, samePath, isoSeconds, registryProblem, readRegistry, writeRegistry, isHub, defaultName, readState, countQuestions, hubStatus, statusText };
