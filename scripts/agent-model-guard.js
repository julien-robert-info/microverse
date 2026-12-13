// PreToolUse hook (matcher Agent|Task): keeps the agent/model combinations of
// the orchestration skill ("Roles and models") enforced. A launch of a
// `microverse:` agent with no model, or a model its role does not allow, is
// denied with the list of allowed models. A project's organisation file
// (.claude/orchestration/organisation.json of the main worktree) may replace a
// role's list; an empty list disables the role.
//
// It runs on every Agent call of every project where the plugin is enabled:
// anything it does not recognise (other agent types, unreadable input, an
// invalid organisation file) passes silently, and no error can turn into a block.
"use strict";

const { readFileSync } = require("node:fs");
const { ALLOWED_MODELS, allowedModels, loadOrganisation, mainRoot, sanitize } = require("./orch-lib.js");

// The organisation of the project of `cwd`, or null: absent, invalid or
// unreadable all mean the defaults.
function organisationOf(cwd) {
  try {
    const root = mainRoot(cwd) ?? cwd;
    return loadOrganisation(root).organisation;
  } catch {
    return null;
  }
}

function main() {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  if (payload.tool_name !== "Agent" && payload.tool_name !== "Task") return;
  const input = payload.tool_input;
  const type = input && input.subagent_type;
  if (typeof type !== "string" || !type.startsWith("microverse:")) return;

  const role = type.slice("microverse:".length);
  if (!Object.hasOwn(ALLOWED_MODELS, role)) return;
  const cwd = typeof payload.cwd === "string" && payload.cwd ? payload.cwd : process.cwd();
  const organisation = organisationOf(cwd);
  const allowed = allowedModels(role, organisation);

  const model = typeof input.model === "string" ? input.model.trim().toLowerCase() : "";
  if (allowed.includes(model)) return;

  let reason;
  if (!allowed.length) {
    const name = sanitize(organisation.name).slice(0, 80);
    reason = `${type} is disabled by the organisation "${name}" (models.${role} is empty in .claude/orchestration/organisation.json). Do not launch it.`;
  } else {
    const given = model ? `model "${input.model}"` : "no model";
    const by = organisation && Object.hasOwn(organisation.models, role) ? ` by the organisation "${sanitize(organisation.name).slice(0, 80)}"` : "";
    reason = `${type} was launched with ${given}. Allowed models for ${type}${by}: ${allowed.join(", ")}. Pass \`model\` explicitly (see "Roles and models" in the orchestration skill).`;
  }
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
    }),
  );
}

try {
  main();
} catch {}
// Not process.exit: on a pipe stdout is flushed asynchronously and exit cuts it.
process.exitCode = 0;
