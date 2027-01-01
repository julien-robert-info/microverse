// Hands the quota over to the plugin quoca when it is active; otherwise the
// built-in code answers, unchanged.
//
// quoca is master when the effective `quoca@…` value of `enabledPlugins` is
// true and its marker ~/.claude/quoca/quota-plugin.json names a folder holding
// bin/quoca. MICROVERSE_QUOCA_ROOT (tests, --plugin-dir) overrides both.
// quoca is never looked up in PATH.
"use strict";

const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { homedir } = require("node:os");
const { isAbsolute, join, resolve } = require("node:path");
const lib = require("./orch-lib.js");
const { settingsFiles, readJson } = require("./plugin-options.js");
const { QUOTA_GROUP, readQuotaOptions } = require("./quota/options.js");

const PREFIX = "quoca@";
// Set on the relayed command: whatever it runs must not relay again.
const RELAYED = "MICROVERSE_QUOCA_RELAYED";
// Set by the callers that turn microverse's options into flags (the Board, the
// status command): those flags are settings nobody typed.
const OPTION_FLAGS = "MICROVERSE_OPTION_FLAGS";
const SETTING_FLAGS = ["--target", "--reserve", "--reserve-days", "--weekday-reserve", "--five-hour", "--file", "--mode", "--max-agents"];

const holdsQuoca = (root) => existsSync(join(root, "bin", "quoca"));

// The first settings file that names quoca decides: local, project, user. A
// file that cannot be read might be the one that disables it: "off". "absent":
// no file names quoca.
function settingOf(home, project) {
  for (const { file } of settingsFiles(home, project)) {
    const { json, note } = readJson(file);
    if (note) return "off";
    const plugins = json?.enabledPlugins;
    const keys = plugins && typeof plugins === "object" ? Object.keys(plugins).filter((k) => k.startsWith(PREFIX)) : [];
    if (keys.length) return keys.some((k) => plugins[k] === true) ? "on" : "off";
  }
  return "absent";
}

// { state, root, at, enabled, setting }:
//   master  quoca computes the quota, from `root`;
//   broken  it should, but `root` has no bin/quoca: the built-in code does;
//   off     the built-in code does.
// `at` is the marker's time, null with the override or without a marker.
// `setting` is what `enabledPlugins` says, marker or not, null with the override.
function quoca({ project = process.cwd(), home = homedir(), env = process.env } = {}) {
  const forced = env.MICROVERSE_QUOCA_ROOT;
  if (forced) {
    const root = resolve(forced);
    return { state: holdsQuoca(root) ? "master" : "broken", root, at: null, enabled: null, setting: null };
  }
  const { json: marker } = readJson(join(home, ".claude", "quoca", "quota-plugin.json"));
  const read = () => settingOf(home, lib.mainRoot(project) ?? project);
  if (marker?.v !== 1 || typeof marker.root !== "string" || !isAbsolute(marker.root)) {
    // Read on demand: finding the project runs git, which every hook of an
    // account without quoca would pay for a value it does not use.
    return { state: "off", root: null, at: null, enabled: null, get setting() { return read(); } };
  }
  const at = Number.isFinite(marker.at) ? marker.at : null;
  const setting = read();
  const on = setting === "on";
  return { state: !on ? "off" : holdsQuoca(marker.root) ? "master" : "broken", root: marker.root, at, enabled: on, setting };
}

// The quota settings as quoca reads them from the files: what `quoca@` sets,
// else what `microverse@` sets, else the default. The reserve falls back to its
// old name inside each prefix first.
function masterOptions({ project, home = homedir() }) {
  const dir = lib.mainRoot(project) ?? project;
  const own = readQuotaOptions({ home, project: dir, prefix: PREFIX });
  const taken = readQuotaOptions({ home, project: dir });
  for (const [name, entry] of Object.entries(taken.options)) {
    if (own.options[name].source === "default" && entry.source !== "default") own.options[name] = entry;
  }
  return { options: own.options, notes: [...new Set([...own.notes, ...taken.notes])] };
}

// Without the settings the caller took from microverse's options: as flags, and
// as the variables a hook gets, which quoca would rank above its settings.
// Only `advice` takes settings: `record` has a counter named --five-hour.
function relayedRequest(command, argv, env) {
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    if (command === "advice" && env[OPTION_FLAGS] && SETTING_FLAGS.includes(argv[i])) i++;
    else args.push(argv[i]);
  }
  return { args, env: relayedEnv(env) };
}

// The variables quoca starts with: none of the settings taken from
// microverse's options.
function relayedEnv(env) {
  const child = { ...env, [RELAYED]: "1" };
  for (const name of QUOTA_GROUP) delete child[`CLAUDE_PLUGIN_OPTION_${name.toUpperCase()}`];
  delete child[OPTION_FLAGS];
  return child;
}

// Exit 0, or exit 1 with the error form on stdout. An uncaught exception exits
// 1 too, but says nothing there.
function answered(r, args) {
  if (r.status === 0) return true;
  if (r.status !== 1) return false;
  const out = r.stdout.toString("utf8").trim();
  if (!args.includes("--json")) return out !== "";
  try {
    return typeof JSON.parse(out).error === "string";
  } catch {
    return false;
  }
}

function warn(reason) {
  process.stderr.write(`microverse: quoca ${lib.sanitize(reason)}\n`);
}

// Runs `quoca <command>` in place of the calling script and returns true, with
// process.exitCode set; false when the built-in code has to answer.
// `advice` is replayed by the built-in code when it crashes. `record` and
// `event` never are once started: they may have written.
function relay(command, argv = process.argv.slice(2), env = process.env) {
  if (env[RELAYED]) return false;
  const found = quoca({ env });
  if (found.state === "off") return false;
  if (found.state === "broken") {
    warn(`is not in ${found.root}: the built-in code answers`);
    return false;
  }
  const replayable = command === "advice";
  const request = relayedRequest(command, argv, env);
  const r = spawnSync(process.execPath, [join(found.root, "bin", "quoca"), command, ...request.args], {
    env: request.env,
    stdio: replayable ? ["inherit", "pipe", "pipe"] : "inherit",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (!r.pid) {
    warn(`could not start (${r.error?.code ?? "unknown error"}): the built-in code answers`);
    return false;
  }
  if (replayable) {
    if (r.error || !answered(r, request.args)) {
      warn(`${command} failed (${r.error?.code ?? r.signal ?? `exit ${r.status}`}): the built-in code answers`);
      return false;
    }
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
  } else if (![0, 2].includes(r.status)) {
    // Exit 1 is quoca's failed write as much as an uncaught error.
    warn(`${command} failed (${r.signal ?? `exit ${r.status}`}), not run again`);
  }
  process.exitCode = r.status ?? 1;
  return true;
}

module.exports = { quoca, masterOptions, relay, relayedEnv, OPTION_FLAGS, RELAYED };
