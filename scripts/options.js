"use strict";

// Reads the plugin's options the way the engine resolves them, for the scripts
// the model runs through Bash (they do not receive CLAUDE_PLUGIN_OPTION_*).
// Defaults and bounds come from the `userConfig` of plugin.json; the one thing
// kept here is the list of choices of quota_mode, which plugin.json leaves a
// free text because `quotaMode` accepts " Off " (case and spaces ignored).

const { readFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join, resolve } = require("node:path");

const GROUPS = {
  quota: ["week_target", "end_reserve", "end_reserve_days", "weekday_reserve", "five_hour_limit", "quota_mode", "quota_file", "max_agents"],
  context: ["compact_window"],
  board: ["board_autoopen"],
  trace: ["trace_dir"],
};
const CHOICES = { quota_mode: ["auto", "off"] };
// Claude Code compacts about 33K tokens below autoCompactWindow.
const COMPACT_MARGIN = 33000;
const PLUGIN_PREFIX = "microverse@";
const MANIFEST = join(__dirname, "..", ".claude-plugin", "plugin.json");

function loadManifest() {
  return JSON.parse(readFileSync(MANIFEST, "utf8"));
}

function specOf(name, field) {
  const spec = { type: field.type === "number" ? "number" : field.type === "file" ? "file" : "string" };
  if (typeof field.min === "number") spec.min = field.min;
  if (typeof field.max === "number") spec.max = field.max;
  if (field.default !== undefined) spec.default = field.default;
  const options = CHOICES[name] ?? field.options;
  if (Array.isArray(options)) spec.options = options;
  return spec;
}

// The value as the engine would accept it, or { why } when it would not.
function accept(name, spec, raw) {
  if (spec.type === "number") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (!Number.isFinite(n)) return { why: `${JSON.stringify(raw)} is not a number` };
    if ((spec.min !== undefined && n < spec.min) || (spec.max !== undefined && n > spec.max)) {
      return { why: `${n} is outside ${spec.min ?? "-inf"}..${spec.max ?? "inf"}` };
    }
    return { value: n };
  }
  if (typeof raw !== "string" || raw.trim() === "") return { why: `${JSON.stringify(raw)} is empty` };
  if (raw.includes("${")) return { why: `${JSON.stringify(raw)} is an unsubstituted template` };
  if (name === "quota_mode") {
    const v = raw.trim().toLowerCase();
    return spec.options.includes(v) ? { value: v } : { why: `${JSON.stringify(raw)} is not one of ${spec.options.join(", ")}` };
  }
  if (spec.options && !spec.options.includes(raw)) return { why: `${JSON.stringify(raw)} is not one of ${spec.options.join(", ")}` };
  return { value: raw };
}

// Files by priority (local > project > user), without duplicates: the project
// can be the home folder.
function settingsFiles(home, project) {
  const seen = new Set();
  return [
    { scope: "local", file: join(project, ".claude", "settings.local.json") },
    { scope: "project", file: join(project, ".claude", "settings.json") },
    { scope: "user", file: join(home, ".claude", "settings.json") },
  ].filter(({ file }) => {
    const k = process.platform === "win32" ? file.toLowerCase() : file;
    return !seen.has(k) && seen.add(k);
  });
}

// { json } or { missing: true } or { note }.
function readJson(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return e.code === "ENOENT" ? { missing: true } : { note: `${file}: unreadable (${e.code ?? e.message}), ignored` };
  }
  try {
    const json = JSON.parse(text);
    if (json === null || typeof json !== "object" || Array.isArray(json)) return { note: `${file}: not a JSON object, ignored` };
    return { json };
  } catch {
    return { note: `${file}: not valid JSON${text.charCodeAt(0) === 0xfeff ? " (starts with a BOM)" : ""}, ignored` };
  }
}

function readOptions({ home = homedir(), project = process.cwd(), manifest = loadManifest() } = {}) {
  const notes = [];
  const fields = manifest.userConfig ?? {};
  const specs = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, specOf(name, field)]));

  const sources = [];
  const settings = [];
  for (const { scope, file } of settingsFiles(resolve(home), resolve(project))) {
    const r = readJson(file);
    if (r.note) notes.push(r.note);
    if (!r.json) continue;
    settings.push({ scope, file, json: r.json });
    const configs = r.json.pluginConfigs;
    const key = configs && typeof configs === "object" ? Object.keys(configs).filter((k) => k.startsWith(PLUGIN_PREFIX)) : [];
    const options = key.map((k) => configs[k]?.options).filter((o) => o && typeof o === "object");
    sources.push({ scope, file, options });
  }

  // First file whose value is acceptable wins; each rejected value leaves a note.
  const read = (name) => {
    const spec = specs[name];
    for (const { scope, file, options } of sources) {
      for (const o of options) {
        if (!(name in o)) continue;
        const r = accept(name, spec, o[name]);
        if (r.why) notes.push(`${file}: ${name} ${r.why}, treated as not set`);
        else return { value: r.value, source: scope, file };
      }
    }
    return null;
  };

  const out = {};
  for (const [group, names] of Object.entries(GROUPS)) {
    for (const name of names) {
      if (!specs[name]) continue;
      const found = read(name);
      out[name] = found
        ? { ...found, spec: specs[name], group }
        : { value: specs[name].default ?? null, source: "default", spec: specs[name], group };
    }
  }

  // end_reserve falls back to its old name, then to that name's default.
  if (out.end_reserve && out.weekday_reserve) {
    const { end_reserve: end, weekday_reserve: old } = out;
    if (end.source === "default" && old.source !== "default") out.end_reserve = { ...old, source: "weekday_reserve", spec: end.spec, group: end.group };
    else if (end.source === "default") out.end_reserve = { ...end, value: old.value };
  }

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

const isSet = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && !v.includes("${"));

// One option for a script: the first set flag, else the first set environment
// value, else what readOptions found (file or default). `flag` and `env` take a
// value or a list in priority order (end_reserve, then its old name). A flag or
// an environment value is taken as given, as the scripts always did, except
// that a number must be numeric; bounds and choices stay with the caller.
// `read` is the result of readOptions, read once by the caller.
// Returns { value, source: 'flag'|'env'|'local'|'project'|'user'|'weekday_reserve'|'default', notes }.
function resolveOption(name, { flag, env, read = readOptions() } = {}) {
  const entry = read.options[name];
  const numeric = entry?.spec.type === "number";
  const notes = [];
  const candidates = [
    ...[flag].flat().map((raw) => ({ raw, source: "flag" })),
    ...[env].flat().map((raw) => ({ raw, source: "env" })),
  ];
  for (const { raw, source } of candidates) {
    if (!isSet(raw)) continue;
    if (!numeric) return { value: raw, source, notes };
    const n = typeof raw === "number" ? raw : Number(raw);
    if (Number.isFinite(n)) return { value: n, source, notes };
    notes.push(`${name} ${JSON.stringify(String(raw))} is not a number (${source}), ignored`);
  }
  return { value: entry?.value ?? null, source: entry?.source ?? "default", notes };
}

module.exports = { readOptions, resolveOption, GROUPS, CHOICES, COMPACT_MARGIN };
