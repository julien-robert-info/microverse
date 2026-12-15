// Priority of a project among the account's, read from the hub's registry
// (`~/.claude/microverse/projects.json`, format in docs/quota-contract.md § 7).
// Used by bin/orch-quota and the quota-guard hook; it requires neither
// hub-lib.js nor orch-lib.js, and validates only the fields it uses.
"use strict";

const { readFileSync, realpathSync } = require("node:fs");
const { homedir } = require("node:os");
const { join, resolve } = require("node:path");

const registryFile = () => join(homedir(), ".claude", "microverse", "projects.json");

// The slug of orch-lib's `projectSlug` (the folder name of a project's
// transcripts); a test keeps the two equal.
const projectSlug = (dir) => dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();

// Whether two folders are the same one: the comparison of hub-lib's
// `samePath` (resolved, symlinks followed, lower-cased on Windows).
function normPath(p) {
  let abs = resolve(p);
  try {
    abs = realpathSync.native(abs);
  } catch {}
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}
const samePath = (a, b) => typeof a === "string" && typeof b === "string" && normPath(a) === normPath(b);

// A writer renames the file into place; on Windows a read can meet it while
// it is held, for a moment.
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
function readText(file) {
  const deadline = Date.now() + 500;
  for (let wait = 5; ; wait = Math.min(wait * 2, 50)) {
    try {
      return readFileSync(file, "utf8");
    } catch (e) {
      if (!TRANSIENT.has(e.code) || Date.now() >= deadline) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

// { projects, problem }: an absent file gives no projects and no problem; an
// unreadable or invalid one gives a null `projects` and the reason.
function readProjects() {
  let text;
  try {
    text = readText(registryFile());
  } catch (e) {
    if (e.code === "ENOENT") return { projects: [], problem: null };
    return { projects: null, problem: `unreadable: ${e.message}` };
  }
  let r;
  try {
    r = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    return { projects: null, problem: `not JSON: ${e.message}` };
  }
  if (!r || typeof r !== "object" || Array.isArray(r)) return { projects: null, problem: "not an object" };
  if (!Array.isArray(r.projects)) return { projects: null, problem: "projects must be an array" };
  for (const p of r.projects) {
    if (!p || typeof p !== "object" || Array.isArray(p)) return { projects: null, problem: "a project is not an object" };
    if (typeof p.root !== "string" || !p.root) return { projects: null, problem: "a project root must be a path" };
    if (typeof p.name !== "string") return { projects: null, problem: "a project name must be a string" };
    if (typeof p.rank !== "number" || !Number.isFinite(p.rank)) return { projects: null, problem: `${p.name}: rank must be a number` };
    if (typeof p.paused !== "boolean") return { projects: null, problem: `${p.name}: paused must be a boolean` };
  }
  return { projects: r.projects, problem: null };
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
  const { projects, problem } = readProjects();
  if (!projects) return { priority: null, problem: `Priorities ignored: registry ${problem}` };
  const me = projects.find((p) => samePath(p.root, root));
  if (!me) return { priority: null, problem: null };
  if (me.paused) return { priority: { rank: me.rank, paused: true, reserve: 0, ahead: [] }, problem: null };
  const ahead = projects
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

module.exports = { registryFile, projectSlug, samePath, readProjects, projectPriority, priorityLine };
