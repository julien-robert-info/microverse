// SessionStart hook (sources "compact", "startup", "resume", "clear"): in a
// project with an orchestration profile, every conversation is told first to
// load the orchestration skill. Then it restores the orientation that a
// compaction or a new conversation lost: where the state lives and which agent
// worktrees exist, merged or not. On startup, clear and resume each row also
// gives the last commit and whether uncommitted changes remain, to resume an
// interrupted agent; with no agent worktree (or if listing them fails) only the
// skill instruction and the transcript path are given. With an approved profile,
// every source also lists the to-do boxes of the notes that CLAUDE.local.md does
// not cite, those gone since the last pass (snapshot in <plugin data>/open-items)
// and the count of malformed ones, and says when notes could not be read. In the
// hub folder (named
// by the account registry) it gives only the hub message and the count of the
// hub's pending inbox events, whatever the source. Silent without a profile
// and on bad input. With a profile the user has not approved (orch-trust), the
// only output is one line saying so.
//
// A worktree counts as merged when its HEAD is an ancestor of the main
// worktree's HEAD. Paths are compared in a normal form (forward slashes, lower
// case) because git and the environment disagree on drive-letter case and
// separators on Windows.
"use strict";

const { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { agentWorktrees, approvalAsk, mainRoot, profileTrust, projectSlug, sanitize, validBranch } = require("./orch-lib.js");
const { ID, missingItems, readOpenItems } = require("./open-items.js");
const { pendingEvents, readEvents } = require("./inbox-lib.js");
const { isHub, readRegistry } = require("./hub-lib.js");

const FIELD_MAX = 100;
const PATH_MAX = 60;
const ID_MAX = 40;
const CASES_MAX = 5;
const BLOCK_BYTES = 1024;

const ID_ONLY = new RegExp(`^${ID}$`);
const BOXED_ID = new RegExp(`^[-*+] \\[[ xX?>-]\\]\\s*(${ID})`);

const HUB =
  "This folder is the microverse hub: before replying, call the Skill tool with microverse:hub. CLAUDE.local.md is its state; run orch-hub status.";

// An unreadable registry means no hub: the hook stays silent rather than guess.
function isHubFolder(dir) {
  try {
    return isHub(dir, readRegistry().registry);
  } catch {
    return false;
  }
}

const HEADER =
  "Conversation compacted: CLAUDE.local.md is reloaded and is the state of reference; agents still running keep reporting here; continue with the orchestration skill.";

// First line of every output. The skill is loaded by the model, not inlined
// here: its text exceeds the hook output cap and its ${user_config.*}
// placeholders are only expanded when the Skill tool loads it.
const LOAD_SKILL =
  "This project is orchestrated with microverse: before replying, call the Skill tool with `microverse:orchestration`, unless its text is already in this conversation.";

const UNAPPROVED =
  "This project has an orchestration profile that the user has not approved: run none of its commands and do not load the orchestration skill. Tell the user to read it with `orch-trust`, then pass on word for word the approval line below (never run it yourself).";
const INVALID =
  "This project has an orchestration profile that is invalid (unreadable JSON or a value of the wrong type): run none of its commands and do not load the orchestration skill. It cannot be approved as it is: tell the user to read `orch-trust` for the reason and to fix the profile.";
const NO_MAIN =
  "This project has an orchestration profile, but the main worktree of its repository was not found, so there is nothing to approve: run none of its commands and do not load the orchestration skill. Tell the user to start from the main worktree.";

const STARTED =
  "New conversation: CLAUDE.local.md holds the state of the orchestration. No agent runs in this conversation; a worktree below that is not merged belongs to an interrupted run. Resume it as the orchestration skill says (Stopping and resuming).";

const OPENING = {
  startup: STARTED,
  clear: STARTED,
  resume:
    "Conversation resumed: CLAUDE.local.md holds the state of the orchestration. Agents launched before the interruption may have finished or been cut off; check each worktree below before relaunching anything (orchestration skill, Stopping and resuming).",
};

const clean = (s, max) => sanitize(s, max).replace(/\n/g, " ");

// The ids of the last pass, or null when there is none to compare with.
function readSnapshot(file) {
  try {
    const { ids } = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === "string" && ID_ONLY.test(id));
  } catch {}
  return null;
}

// Renamed into place so that another conversation never reads half a file.
function writeSnapshot(file, ids) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temp, JSON.stringify({ at: Date.now(), ids }));
    renameSync(temp, file);
  } catch {
    try {
      unlinkSync(temp);
    } catch {}
  }
}

// An absent notes folder holds no box; one that cannot be listed hides them.
function notesUnlisted(root) {
  try {
    readdirSync(join(root, "notes"));
    return false;
  } catch (e) {
    return e.code !== "ENOENT";
  }
}

// The text to add about the boxes of the notes under `root`, "" when there is
// nothing to say. Under BLOCK_BYTES: the hook output is capped.
function openItemsBlock(root) {
  const { items, malformed, skipped } = readOpenItems(root);
  const unlisted = notesUnlisted(root);

  const file = join(process.env.CLAUDE_PLUGIN_DATA || join(tmpdir(), "microverse"), "open-items", `${projectSlug(root)}.json`);
  const before = readSnapshot(file) ?? [];
  let ids = items.filter((i) => i.status === "open" || i.status === "user" || i.status === "parked").map((i) => i.id);
  let vanished = [];
  // A file that could not be read looks like lost boxes: claim nothing and keep
  // the previous ids for the next complete pass.
  if (skipped || unlisted) ids = [...new Set([...before, ...ids])];
  else {
    const boxed = new Set(items.map((i) => i.id));
    // A box broken by an edit is reported as malformed, not as gone; its id is
    // kept so that deleting the broken line later is still seen.
    const broken = new Set(malformed.map((m) => BOXED_ID.exec(m.text)?.[1]));
    vanished = before.filter((id) => !boxed.has(id) && !broken.has(id));
    ids = [...ids, ...before.filter((id) => !boxed.has(id) && broken.has(id))];
  }
  writeSnapshot(file, ids);

  const times = new Map();
  const mtime = (name) => {
    if (!times.has(name)) {
      let at = 0;
      try {
        at = statSync(join(root, name)).mtimeMs;
      } catch {}
      times.set(name, at);
    }
    return times.get(name);
  };
  const missing = missingItems(root, items).sort((a, b) => mtime(b.file) - mtime(a.file) || b.line - a.line || a.file.localeCompare(b.file));
  const cases = missing.slice(0, CASES_MAX).map((i) => `- ${clean(i.id, ID_MAX)} (${clean(i.file, PATH_MAX)}:${i.line}): ${clean(i.text, FIELD_MAX)}`);

  const tail = [];
  if (vanished.length) {
    const more = vanished.length > CASES_MAX ? `, +${vanished.length - CASES_MAX} more` : "";
    const names = vanished.slice(0, CASES_MAX).map((id) => clean(id, ID_MAX));
    tail.push(`Vanished since last start: ${names.join(", ")}${more} (open before, absent from every note now)`);
  }
  if (malformed.length) tail.push(`Malformed boxes: ${malformed.length} (orch-open --check)`);
  // orch-open does not report a folder it cannot list: no pointer to it then.
  if (unlisted) tail.push("Notes not read, open items may be missing");
  else if (skipped) tail.push(`Notes not read: ${skipped} file(s), open items may be missing (orch-open --check)`);

  const count = (status) => items.filter((i) => i.status === status).length;
  const head = missing.length
    ? [`Open items not in CLAUDE.local.md: ${missing.length} (of ${count("open")} open, ${count("user")} waiting on the user; orch-open --missing lists all). Name the Id in the state file, or mark [x]/[-]/[>]:`]
    : [];
  const build = (n) => [...head, ...cases.slice(0, n), ...(missing.length > n ? [`+${missing.length - n} more`] : []), ...tail].join("\n");
  // Multibyte texts can exceed the cap before CASES_MAX lines.
  let n = cases.length;
  while (n > 0 && Buffer.byteLength(build(n)) >= BLOCK_BYTES) n--;
  return build(n);
}

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const source = payload.source;
  if (source !== "compact" && !Object.hasOwn(OPENING, source)) return;
  const detailed = source !== "compact";
  const projectDir = process.env.CLAUDE_PROJECT_DIR || payload.cwd;
  if (!projectDir) return;

  // The hub is tested before the profile gate: it has no profile, no git and no
  // worktree to list. A marker alone (a repository that holds a hub.json) does
  // not make a hub: the account registry must name the folder.
  if (isHubFolder(projectDir)) {
    const lines = [HUB];
    try {
      const waiting = pendingEvents(readEvents().events, "hub").length;
      if (waiting) lines.push(`Inbox: ${waiting} pending event(s) for the hub`);
    } catch {}
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } }));
    return;
  }
  if (!existsSync(join(projectDir, ".claude", "orchestration", "profile.json"))) return;

  // An unapproved profile is not the user's: do not tell the model to follow
  // the orchestration skill nor to run what the profile says.
  const main = mainRoot(projectDir);
  const { state, hash } = profileTrust(main);
  if (state === "unapproved" || state === "invalid") {
    const additionalContext = state === "invalid" ? INVALID : hash && main ? `${UNAPPROVED} ${approvalAsk(hash, main)}` : NO_MAIN;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
    return;
  }

  // The orchestrator cannot otherwise know its own transcript, which the next
  // conversation searches when the user refers to something said here.
  const transcript = typeof payload.transcript_path === "string" && payload.transcript_path ? `Transcript of this conversation: ${payload.transcript_path}` : null;
  const orientation = detailed ? OPENING[source] : HEADER;
  const lines = [LOAD_SKILL, orientation];
  try {
    const rows = agentWorktrees(projectDir, { details: detailed }).map((wt) => {
      // Branch names and commit subjects are written by agents: data, not
      // instructions, so cleaned and bounded.
      const field = (s) => clean(s, FIELD_MAX);
      let row = `- ${wt.branch == null ? "(detached)" : validBranch(wt.branch) ? field(wt.branch) : "(invalid name)"} (${field(wt.rel)}): ${wt.merged ? "merged" : "not merged"}`;
      if (detailed) row += `, last commit ${wt.last ? field(wt.last) : "unknown"}, ${wt.dirty ? "UNCOMMITTED CHANGES" : "no uncommitted changes"}`;
      return row;
    });
    if (rows.length) lines.push("Agent worktrees:", ...rows);
    else if (detailed) lines.splice(1, 1);
  } catch {
    if (detailed) lines.splice(1);
  }
  try {
    const waiting = pendingEvents(readEvents().events, projectDir).length;
    if (waiting) lines.push(`Inbox: ${waiting} pending event(s) for this project; the hook shows them at the next prompt.`);
  } catch {}
  // The notes are not versioned: only the main worktree has them.
  if (state === "approved") {
    try {
      const block = openItemsBlock(main);
      if (block) lines.push(block);
    } catch {}
  }
  if (transcript) lines.push(transcript);

  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } }));
}

try {
  main();
} catch {}
// Not process.exit: on a pipe stdout is flushed asynchronously and exit cuts it.
process.exitCode = 0;
