// The quota options: their group, the choice of quota_mode, the fallback of
// end_reserve to its old name, and what the quota-guard hook is configured by.
// Used by bin/orch-quota, the hook and scripts/options.js; it requires only
// plugin-options.js, never scripts/options.js or orch-lib.js.
"use strict";

const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { readGroups, resolveOption } = require("../plugin-options.js");

// Key prefix of this plugin in `pluginConfigs`, and its manifest.
const PLUGIN_PREFIX = "microverse@";
const MANIFEST = join(__dirname, "..", "..", ".claude-plugin", "plugin.json");

const QUOTA_GROUP = ["week_target", "end_reserve", "end_reserve_days", "weekday_reserve", "five_hour_limit", "quota_mode", "quota_file", "max_agents"];
// plugin.json leaves quota_mode a free text because `quotaMode` accepts " Off "
// (case and spaces ignored): the list of choices is kept here.
const QUOTA_CHOICES = { quota_mode: ["auto", "off"] };
const QUOTA_FOLDED = ["quota_mode"];

const loadManifest = () => JSON.parse(readFileSync(MANIFEST, "utf8"));

// end_reserve falls back to its old name, then to that name's default. The
// source stays `weekday_reserve` when the old name was set in a file: the Board
// reads it.
function applyEndReserveFallback(out) {
  if (out.end_reserve && out.weekday_reserve) {
    const { end_reserve: end, weekday_reserve: old } = out;
    if (end.source === "default" && old.source !== "default") out.end_reserve = { ...old, source: "weekday_reserve", spec: end.spec, group: end.group };
    else if (end.source === "default") out.end_reserve = { ...end, value: old.value };
  }
  return out;
}

// { options, notes } for the quota group alone.
function readQuotaOptions({ home = homedir(), project = process.cwd(), manifest = loadManifest(), prefix = PLUGIN_PREFIX } = {}) {
  const { options, notes } = readGroups({ home, project, manifest, prefix, groups: { quota: QUOTA_GROUP }, choices: QUOTA_CHOICES, folded: QUOTA_FOLDED });
  return { options: applyEndReserveFallback(options), notes };
}

// One quota option: the flag, else CLAUDE_PLUGIN_OPTION_<NAME> of `env`
// (end_reserve then weekday_reserve), else what `read` found.
function resolveQuotaOption(name, { flag, env = process.env, read }) {
  const fromEnv = (n) => env[`CLAUDE_PLUGIN_OPTION_${n.toUpperCase()}`];
  const names = name === "end_reserve" ? ["end_reserve", "weekday_reserve"] : [name];
  return resolveOption(name, { flag, env: names.map(fromEnv), read });
}

// Agent types the hook guards (QUOTA_GUARDED_AGENTS, comma separated; empty or
// absent gives the default) and the file, relative to the project, that must
// exist for the guard to apply (QUOTA_GUARD_REQUIRES; set and empty = always).
const DEFAULT_GUARDED_AGENTS = ["microverse:morty", "microverse:rick"];
const DEFAULT_GUARD_REQUIRES = ".claude/orchestration/profile.json";

function guardedAgents(env = process.env) {
  const list = String(env.QUOTA_GUARDED_AGENTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_GUARDED_AGENTS;
}

function guardRequires(env = process.env) {
  const raw = env.QUOTA_GUARD_REQUIRES;
  return raw === undefined ? DEFAULT_GUARD_REQUIRES : raw.trim();
}

module.exports = {
  PLUGIN_PREFIX,
  MANIFEST,
  QUOTA_GROUP,
  QUOTA_CHOICES,
  QUOTA_FOLDED,
  loadManifest,
  applyEndReserveFallback,
  readQuotaOptions,
  resolveQuotaOption,
  guardedAgents,
  guardRequires,
};
