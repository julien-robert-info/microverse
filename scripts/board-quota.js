// What the Board's Quota tab reads from quoca: its report, or why there is
// none. quoca is found by the bridge, never in PATH.
"use strict";

const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const lib = require("./orch-lib.js");
const { quoca, relayedEnv } = require("./quoca-bridge.js");

// Under the Board's own timeout, so the Board gets an answer to tell apart.
const TIMEOUT_MS = 8000;

// A year of past weeks, as much as quoca keeps.
const WEEKS = "52";

// Why quoca is off, by what `enabledPlugins` says. Enabled but off: it has not
// written its marker yet.
const OFF = { absent: "not installed", off: "disabled", on: "not started" };

const line = (value) => `${JSON.stringify({ v: 1, ...value })}\n`;

function isObject(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

// A crash prints the source position before its message.
function reasonOf(r) {
  const lines = String(r.stderr ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const said = lines.find((l) => /^[\w.]*Error\b/.test(l)) ?? lines.find((l) => /\berror\b/i.test(l)) ?? lines[0];
  return lib.sanitize(said ?? r.error?.code ?? r.signal ?? (r.status ? `exit ${r.status}` : "unreadable output"), 160);
}

// The text to print: one JSON object.
function boardQuota({ env = process.env, project = process.cwd(), timeoutMs = TIMEOUT_MS } = {}) {
  try {
    const found = quoca({ project, env });
    if (found.state === "off") return line({ missing: OFF[found.setting] });
    if (found.state === "broken") return line({ missing: "broken" });
    const r = spawnSync(process.execPath, [join(found.root, "bin", "quoca"), "--json", "--weeks", WEEKS], {
      cwd: project,
      env: relayedEnv(env),
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    if (r.error?.code === "ETIMEDOUT") return line({ failed: "timeout" });
    // Exit 1 with an error object is an answer too.
    return isObject(r.stdout) ? `${r.stdout.trim()}\n` : line({ failed: reasonOf(r) });
  } catch (e) {
    return line({ failed: lib.sanitize(String(e.message).split("\n")[0], 160) });
  }
}

module.exports = { boardQuota };
