"use strict";

// The to-do boxes written in a project's notes (`notes/*.md`, first level), and
// which of them the state file (`CLAUDE.local.md`) does not mention. Read only,
// no model involved. The notes are not versioned, so they live in the main
// worktree: callers pass that root (`mainRoot`).
//
//   - [ ] E33l-M13: rerun M13 ... -> E33m     one box per line
//
// Statuses: ' ' open, x/X done, - dropped, > parked, ? waiting for the user.

const { readdirSync, readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");

const MAX_BYTES = 4 * 1024 * 1024;
const ID = "[A-Za-z]+\\d+[A-Za-z0-9]*(?:-[A-Za-z0-9]+)*";
const BOX = new RegExp(`^\\s*[-*+] \\[([ xX?>-])\\] (${ID})\\s*:\\s*(.+?)\\s*$`);
const BOX_START = /^\s*[-*+] \[[ xX?>-]\]/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const STATUS = { " ": "open", x: "done", X: "done", "-": "dropped", ">": "parked", "?": "user" };
const ANSWERED = /^(répondu(?:e|s|es)?|answered)(?![\p{L}])/iu;
const RANGE_MAX = 500;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// `Q220-Q222` stands for the three questions; a reversed or huge range is read
// as its two ends only.
function questionsOf(text) {
  const out = new Set();
  for (const m of text.matchAll(/\bQ(\d+)\s*[-–]\s*Q(\d+)\b/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (b >= a && b - a < RANGE_MAX) for (let n = a; n <= b; n++) out.add(`Q${n}`);
  }
  for (const m of text.matchAll(/\bQ\d+\b/g)) out.add(m[0]);
  return [...out];
}

function carrierOf(id, text) {
  const arrow = /(?:→|->)\s*([^\s→]+)\s*$/.exec(text);
  if (arrow) {
    const target = arrow[1].replace(/[.,;:)\]]+$/, "");
    if (new RegExp(`^${ID}$`).test(target)) return target;
  }
  const dash = id.indexOf("-");
  return dash > 0 ? id.slice(0, dash) : null;
}

// Lines of one file; fenced lines are not boxes.
function scanFile(text, file, items, malformed) {
  let fence = null;
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = BOX.exec(line);
    if (m) {
      items.push({
        id: m[2],
        status: STATUS[m[1]],
        text: m[3],
        file,
        line: i + 1,
        questions: questionsOf(m[3]),
        carrier: carrierOf(m[2], m[3]),
      });
    } else if (BOX_START.test(line)) {
      malformed.push({ file, line: i + 1, text: line.trim() });
    }
  }
}

// { items, malformed, duplicates, skipped } for the notes under `root`. A
// repeated Id is a duplicate: the first one met (file names, then lines) is
// kept in `items`.
function readOpenItems(root) {
  const all = [];
  const malformed = [];
  let skipped = 0;
  let names = [];
  try {
    names = readdirSync(join(root, "notes"), { withFileTypes: true })
      .filter((e) => e.isFile() && /\.md$/i.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {}
  for (const name of names) {
    const path = join(root, "notes", name);
    try {
      if (statSync(path).size > MAX_BYTES) {
        skipped++;
        continue;
      }
      scanFile(readFileSync(path, "utf8"), `notes/${name}`, all, malformed);
    } catch {
      skipped++;
    }
  }
  const seen = new Map();
  const items = [];
  const duplicates = [];
  for (const it of all) {
    const first = seen.get(it.id);
    if (first) duplicates.push({ id: it.id, first: { file: first.file, line: first.line }, other: { file: it.file, line: it.line } });
    else {
      seen.set(it.id, it);
      items.push(it);
    }
  }
  return { items, malformed, duplicates, skipped };
}

// What the state file cites: its text, and the `Q<n>` of the questions
// section, split between the `Answered:` bullets and the others.
function readState(root) {
  let text = "";
  try {
    text = readFileSync(join(root, "CLAUDE.local.md"), "utf8").replace(/^﻿/, "");
  } catch {}
  const pending = new Set();
  const answered = new Set();
  let level = 0;
  let bullet = null;
  const flush = () => {
    if (bullet === null) return;
    const clean = bullet.replace(/[`*]/g, "").trim();
    for (const q of questionsOf(clean)) (ANSWERED.test(clean) ? answered : pending).add(q);
    bullet = null;
  };
  for (const line of text.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      if (level && h[1].length <= level) level = 0;
      if (!level && /^questions?\b/i.test(h[2])) level = h[1].length;
      continue;
    }
    if (!level) continue;
    if (/^\s*[-*+]\s/.test(line)) {
      flush();
      bullet = line.replace(/^\s*[-*+]\s+/, "");
    } else if (bullet !== null && /^\s+\S/.test(line)) bullet += ` ${line.trim()}`;
    else flush();
  }
  flush();
  return { text, pending, answered };
}

const mentions = (text, id) => new RegExp(`(?<![A-Za-z0-9-])${escapeRe(id)}(?![A-Za-z0-9]|-[A-Za-z0-9])`).test(text);

// Open and user boxes the state file does not follow.
function missingItems(root, items) {
  const state = readState(root);
  return items.filter((it) => {
    if (it.status !== "open" && it.status !== "user") return false;
    if (mentions(state.text, it.id)) return false;
    return !(it.status === "user" && it.questions.some((q) => state.pending.has(q)));
  });
}

// User boxes whose questions are all answered: the answer arrived.
function answeredItems(root, items) {
  const { answered } = readState(root);
  return items.filter((it) => it.status === "user" && it.questions.length > 0 && it.questions.every((q) => answered.has(q)));
}

const SYNTAX = `A to-do box is one line of a notes file (notes/*.md, first level):

  - [ ] <Id>: text

  <Id>   letters, digits, then optional -parts: E33l, E33l-M13
  status ' ' open, x done, - dropped, > parked, ? waiting for the user
  bullet -, * or +, indented or not; lines inside \`\`\` or ~~~ fences are ignored
  A text ending with "-> <Id>" (or "→ <Id>") names the carrier; otherwise it is
  the part of the Id before its first "-".

The state file (CLAUDE.local.md) follows a box when it cites its Id as a whole
word (E33l-M1 does not cite E33l-M13), or, for a [?] box, when one of its Q<n>
is in a bullet of the Questions section other than the Answered line.

Example:

\`\`\`
- [ ] E33l-M13: rerun M13 after the fix -> E33m
- [?] E41-Q: choose the layout (Q220)
\`\`\``;

module.exports = { ID, STATUS, BOX, questionsOf, carrierOf, readOpenItems, readState, missingItems, answeredItems, SYNTAX };
