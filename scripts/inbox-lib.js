// The account's inbox: one append-only JSONL file where the Board, the hub and
// the user's conversations leave decisions (answers, ranks, pause, notes) that
// each project's orchestrator reads and acknowledges. Contract in
// docs/inbox-contract.md; the only writer is bin/orch-inbox.
"use strict";

const { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync } = require("node:fs");
const { randomBytes } = require("node:crypto");
const { homedir } = require("node:os");
const { dirname, isAbsolute, join, resolve } = require("node:path");

const MAX_LINE_BYTES = 4096;
const MAX_VALUE_CHARS = 2000;
const KINDS = ["answer", "rank", "pause", "resume", "note", "ack"];
const AUTHORS = ["user", "hub", "orchestrator"];
const VIAS = ["board", "hub", "cli"];
const FIELDS = ["v", "id", "at", "author", "via", "kind", "target", "question", "value", "ref"];
const ID = /^\d{10,}-[0-9a-f]{6}$/;
const QUESTION = /^Q\d{1,5}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function inboxFile() {
  return join(homedir(), ".claude", "microverse", "inbox.jsonl");
}

// A path target compares by its real path when it exists (as the profile trust
// does, so a junction or symlink matches), else after `resolve`; without case
// on Windows. "hub" stays as is.
function normTarget(target) {
  if (target === "hub") return target;
  let abs = resolve(target);
  try {
    abs = realpathSync.native(abs);
  } catch {}
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

// "hub" or an absolute path; on Windows a drive letter or a UNC path, since a
// rooted path without a drive resolves against each reader's current drive.
function validTarget(t) {
  if (t === "hub") return true;
  if (typeof t !== "string") return false;
  return process.platform === "win32" ? /^(?:[A-Za-z]:[\\/]|\\\\[^\\/])/.test(t) : isAbsolute(t);
}

const isText = (v) => typeof v === "string" && v.length > 0 && [...v].length <= MAX_VALUE_CHARS;

// Why `e` is not a valid v1 event, or null. Used to write and to read, so a
// forged or hand-edited line cannot get past the reader either.
function eventProblem(e) {
  if (!e || typeof e !== "object" || Array.isArray(e)) return "not an object";
  for (const k of Object.keys(e)) if (!FIELDS.includes(k)) return `unknown field: ${k}`;
  if (e.v !== 1) return "v must be 1";
  if (typeof e.id !== "string" || !ID.test(e.id)) return "bad id";
  if (typeof e.at !== "string" || !ISO.test(e.at) || Number.isNaN(Date.parse(e.at))) return "bad at";
  if (!AUTHORS.includes(e.author)) return `author must be one of ${AUTHORS.join(", ")}`;
  if (!VIAS.includes(e.via)) return `via must be one of ${VIAS.join(", ")}`;
  if (!KINDS.includes(e.kind)) return `kind must be one of ${KINDS.join(", ")}`;
  if (!validTarget(e.target)) return "target must be \"hub\" or an absolute path";
  const has = (k) => e[k] !== undefined;
  const only = (...allowed) => {
    for (const k of ["question", "value", "ref"]) if (has(k) && !allowed.includes(k)) return `${k} is not allowed for kind ${e.kind}`;
    return null;
  };
  switch (e.kind) {
    case "answer":
      return only("question", "value") ?? (typeof e.question === "string" && QUESTION.test(e.question) ? null : "question must be Q<n>") ?? (isText(e.value) ? null : `value must be 1 to ${MAX_VALUE_CHARS} characters`);
    case "rank":
      return only("value") ?? (Number.isSafeInteger(e.value) && e.value >= 1 ? null : "value must be an integer of at least 1");
    case "pause":
    case "resume":
      return only();
    case "note":
      return only("value") ?? (isText(e.value) ? null : `value must be 1 to ${MAX_VALUE_CHARS} characters`);
    default:
      return only("ref") ?? (typeof e.ref === "string" && ID.test(e.ref) ? null : "ref must be an event id");
  }
}

// The valid v1 events in file order, and how many lines were skipped (torn,
// of another version, or invalid). Blank lines are neither.
function readEvents() {
  let text = "";
  try {
    text = readFileSync(inboxFile(), "utf8");
  } catch {}
  const events = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e = null;
    try {
      e = JSON.parse(line);
    } catch {}
    if (eventProblem(e)) skipped++;
    else events.push(e);
  }
  return { events, skipped };
}

// Events of `target` that are not acknowledged: no ack of the same target cites them.
function pendingEvents(events, target) {
  const t = normTarget(target);
  const acked = new Set(events.filter((e) => e.kind === "ack" && normTarget(e.target) === t).map((e) => e.ref));
  return events.filter((e) => e.kind !== "ack" && normTarget(e.target) === t && !acked.has(e.id));
}

const newId = () => `${Date.now()}-${randomBytes(3).toString("hex")}`;

// Appends one event as one line in one call. A torn last line (no final
// newline after a crash) would swallow this one, so it is closed first, in the
// same call. Throws when the line is invalid or over 4 KiB; nothing is written then.
function appendEvent(fields) {
  const event = { v: 1, id: newId(), at: new Date().toISOString(), ...fields };
  const problem = eventProblem(event);
  if (problem) throw new Error(problem);
  let line = `${JSON.stringify(event)}\n`;
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new Error(`line over ${MAX_LINE_BYTES} bytes`);
  const file = inboxFile();
  mkdirSync(dirname(file), { recursive: true });
  if (endsTorn(file)) line = `\n${line}`;
  appendFileSync(file, line, { flag: "a" });
  return event;
}

function endsTorn(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    if (!size) return false;
    const b = Buffer.alloc(1);
    readSync(fd, b, 0, 1, size - 1);
    return b[0] !== 0x0a;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

module.exports = { MAX_VALUE_CHARS, KINDS, AUTHORS, VIAS, QUESTION, inboxFile, normTarget, eventProblem, readEvents, pendingEvents, appendEvent };
