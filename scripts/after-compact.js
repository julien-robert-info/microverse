// SessionStart hook (sources "compact", "startup", "resume", "clear"): in a
// project with an orchestration profile, every conversation is told first to
// load the orchestration skill. Then it restores the orientation that a
// compaction or a new conversation lost: where the state lives and which agent
// worktrees exist, merged or not. On startup, clear and resume each row also
// gives the last commit and whether uncommitted changes remain, to resume an
// interrupted agent; with no agent worktree (or if listing them fails) only the
// skill instruction and the transcript path are given. In the hub folder (named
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

const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { agentWorktrees, approvalAsk, mainRoot, profileTrust, sanitize, validBranch } = require("./orch-lib.js");
const { pendingEvents, readEvents } = require("./inbox-lib.js");
const { isHub, readRegistry } = require("./hub-lib.js");

const FIELD_MAX = 100;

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
      const field = (s) => sanitize(s, FIELD_MAX).replace(/\n/g, " ");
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
  if (transcript) lines.push(transcript);

  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: lines.join("\n") } }));
}

try {
  main();
} catch {}
// Not process.exit: on a pipe stdout is flushed asynchronously and exit cuts it.
process.exitCode = 0;
