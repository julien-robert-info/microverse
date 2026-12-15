"use strict";

// Reads the plugin's options the way the engine resolves them, for the scripts
// the model runs through Bash (they do not receive CLAUDE_PLUGIN_OPTION_*).
// Defaults and bounds come from the `userConfig` of plugin.json. The generic
// reading is in plugin-options.js; the quota options (their group, the choices
// of quota_mode, the end_reserve fallback) are in quota/options.js.

const { homedir } = require("node:os");
const { readGroups, resolveOption: resolve } = require("./plugin-options.js");
const { PLUGIN_PREFIX, QUOTA_GROUP, QUOTA_CHOICES, QUOTA_FOLDED, applyEndReserveFallback, loadManifest } = require("./quota/options.js");

const GROUPS = {
  quota: QUOTA_GROUP,
  context: ["compact_window"],
  board: ["board_autoopen"],
  trace: ["trace_dir"],
};
const CHOICES = { ...QUOTA_CHOICES };
// Claude Code compacts about 33K tokens below autoCompactWindow.
const COMPACT_MARGIN = 33000;

function readOptions({ home = homedir(), project = process.cwd(), manifest = loadManifest() } = {}) {
  const { options: out, settings, notes } = readGroups({ home, project, manifest, prefix: PLUGIN_PREFIX, groups: GROUPS, choices: CHOICES, folded: QUOTA_FOLDED });
  applyEndReserveFallback(out);

  const groups = Object.fromEntries(Object.entries(GROUPS).map(([g, names]) => [g, names.filter((n) => out[n])]));

  // The project's own settings that bear on the options, local before shared.
  const projectInfo = { model: null, advisorModel: null, autoCompactWindow: null, compactMismatch: false };
  for (const { json } of settings.filter((s) => s.scope !== "user")) {
    for (const k of ["model", "advisorModel", "autoCompactWindow"]) if (projectInfo[k] === null && json[k] !== undefined) projectInfo[k] = json[k];
  }
  const compact = out.compact_window?.value;
  projectInfo.compactMismatch = projectInfo.autoCompactWindow !== null && typeof compact === "number" && projectInfo.autoCompactWindow !== compact + COMPACT_MARGIN;

  return { options: out, groups, project: projectInfo, notes };
}

// One option for a script: the first set flag, else the first set environment
// value, else what readOptions found (file or default). `flag` and `env` take a
// value or a list in priority order (end_reserve, then its old name). A flag or
// an environment value is taken as given, as the scripts always did, except
// that a number must be numeric; bounds and choices stay with the caller.
// `read` is the result of readOptions, read once by the caller.
// Returns { value, source: 'flag'|'env'|'local'|'project'|'user'|'weekday_reserve'|'default', notes }.
function resolveOption(name, { flag, env, read = readOptions() } = {}) {
  return resolve(name, { flag, env, read });
}

module.exports = { readOptions, resolveOption, GROUPS, CHOICES, COMPACT_MARGIN };
