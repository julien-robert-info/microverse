"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, readFileSync, readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

// The audio report lives in the separate microverse-speak plugin; the core
// keeps only the state line and the words that hand it over.
function files(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

test("no skill of the core mentions the audio engine's names", () => {
  for (const f of files(join(ROOT, "skills"))) {
    const text = readFileSync(f, "utf8");
    for (const word of ["speak_", "orch-speak", "audio.md"]) assert.ok(!text.includes(word), `${f}: ${word}`);
  }
});

test("the orchestration skill names the plugin's skill and the trace line", () => {
  const text = readFileSync(join(ROOT, "skills", "orchestration", "SKILL.md"), "utf8");
  assert.ok(text.includes("microverse-speak:speak"));
  assert.ok(text.includes("audio report is on but the microverse-speak plugin is not installed"));
  assert.ok(text.includes("`Audio report: on`"));
});

test("the manifest has no speak_ option and hooks.json no audio hook", () => {
  const manifest = readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8");
  assert.ok(!manifest.includes("speak_"));
  assert.deepEqual(Object.keys(JSON.parse(manifest).userConfig).filter((k) => k.startsWith("speak")), []);
  const hooks = JSON.parse(readFileSync(join(ROOT, "hooks", "hooks.json"), "utf8")).hooks;
  assert.ok(!JSON.stringify(hooks.Stop ?? []).includes("audio"));
});

test("the audio files are gone", () => {
  for (const f of ["bin/orch-speak", "scripts/audio-guard.js", "skills/orchestration/audio.md"]) {
    assert.ok(!existsSync(join(ROOT, f)), f);
  }
});

// The same eight lines are checked by the plugin's own tests: this is the only
// guard that the board keeps the contract's test.
test("the board's audio test gives the contract's answers", () => {
  const src = readFileSync(join(ROOT, "hooks", "board", "sensors.tsx"), "utf8");
  // Evaluate the board's own function: its regex and its exclusion both count.
  const decl = /const isAudioOn = \(lines: string\[\]\) =>[\s\S]*?\n {2}\)\n/.exec(src);
  assert.ok(decl, "isAudioOn not found in sensors.tsx");
  const fn = new Function(`${decl[0].replace(": string[]", "")}; return isAudioOn;`)();
  const isOn = (line) => fn(line === null ? ["# State", "Pending: Q1"] : ["# State", line]);
  const cases = [
    [null, false],
    ["Audio report: on", true],
    ["- Audio report: on, voice en-GB-SoniaNeural, rate +20%", true],
    ["audio report: ON", true],
    ["   Audio report: on", true],
    ["Audio report: off", false],
    ["Audio report: on (edge-tts missing)", false],
    ["Note: audio report: on", false],
  ];
  for (const [line, want] of cases) assert.equal(isOn(line), want, line);
});
