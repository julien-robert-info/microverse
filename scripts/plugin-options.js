"use strict";

// Generic reader of a plugin's options, the way the engine resolves them: the
// `pluginConfigs` of the settings files, local > project > user. It knows no
// option name and no plugin name: the caller gives the manifest, the key prefix
// of the plugin (`<name>@`), the groups, and the choices of the options whose
// manifest type is a free text.

const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

// `choices` maps an option to its accepted values.
function specOf(name, field, { choices = {} } = {}) {
  const spec = { type: field.type === "number" ? "number" : field.type === "file" ? "file" : "string" };
  if (typeof field.min === "number") spec.min = field.min;
  if (typeof field.max === "number") spec.max = field.max;
  if (field.default !== undefined) spec.default = field.default;
  const options = choices[name] ?? field.options;
  if (Array.isArray(options)) spec.options = options;
  return spec;
}

// The value as the engine would accept it, or { why } when it would not. `fold`:
// a choice is compared trimmed and lower-cased, and returned so.
function accept(name, spec, raw, fold = false) {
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
  if (fold && spec.options) {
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

// Reads every option of `groups` ({ group: [names] }) that the manifest
// declares; `folded` lists the options whose choice ignores case and spaces.
// Returns { options: { name: { value, source, file?, spec, group } },
// settings: [{ scope, file, json }], notes }. `prefix` is the key prefix of the
// plugin in `pluginConfigs` (`<name>@`).
function readGroups({ home, project, manifest, prefix, groups, choices, folded = [] }) {
  const notes = [];
  const fields = manifest.userConfig ?? {};
  const specs = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, specOf(name, field, { choices })]));

  const sources = [];
  const settings = [];
  for (const { scope, file } of settingsFiles(resolve(home), resolve(project))) {
    const r = readJson(file);
    if (r.note) notes.push(r.note);
    if (!r.json) continue;
    settings.push({ scope, file, json: r.json });
    const configs = r.json.pluginConfigs;
    const key = configs && typeof configs === "object" ? Object.keys(configs).filter((k) => k.startsWith(prefix)) : [];
    const options = key.map((k) => configs[k]?.options).filter((o) => o && typeof o === "object");
    sources.push({ scope, file, options });
  }

  // First file whose value is acceptable wins; each rejected value leaves a note.
  const read = (name) => {
    const spec = specs[name];
    for (const { scope, file, options } of sources) {
      for (const o of options) {
        if (!(name in o)) continue;
        const r = accept(name, spec, o[name], folded.includes(name));
        if (r.why) notes.push(`${file}: ${name} ${r.why}, treated as not set`);
        else return { value: r.value, source: scope, file };
      }
    }
    return null;
  };

  const out = {};
  for (const [group, names] of Object.entries(groups)) {
    for (const name of names) {
      if (!specs[name]) continue;
      const found = read(name);
      out[name] = found
        ? { ...found, spec: specs[name], group }
        : { value: specs[name].default ?? null, source: "default", spec: specs[name], group };
    }
  }
  return { options: out, settings, notes };
}

const isSet = (v) => (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && !v.includes("${"));

// One option for a script: the first set flag, else the first set environment
// value, else what the read found (file or default). `flag` and `env` take a
// value or a list in priority order. A flag or an environment value is taken as
// given, as the scripts always did, except that a number must be numeric;
// bounds and choices stay with the caller. `read` is the result of a read
// (`{ options }`), read once by the caller.
// Returns { value, source: 'flag'|'env'|'local'|'project'|'user'|'default'|<fallback source>, notes }.
function resolveOption(name, { flag, env, read } = {}) {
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

module.exports = { specOf, accept, settingsFiles, readJson, readGroups, isSet, resolveOption };
