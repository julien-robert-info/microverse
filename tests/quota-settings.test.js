"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");
const { QUOTA_DEFAULTS } = require("../scripts/orch-lib.js");

const options = JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")).userConfig;
const skill = (...p) => readFileSync(join(ROOT, "skills", ...p), "utf8");

test("E37 T4: the manifest defaults are the ones the scripts apply", () => {
  assert.equal(options.week_target.default, QUOTA_DEFAULTS.target);
  assert.equal(options.weekday_reserve.default, QUOTA_DEFAULTS.reserve);
  assert.equal(options.end_reserve_days.default, QUOTA_DEFAULTS.reserveDays);
  assert.equal(options.five_hour_limit.default, QUOTA_DEFAULTS.fiveHour);
});

test("E37 T4: end_reserve has no default, so an empty value can fall back to weekday_reserve", () => {
  assert.equal("default" in options.end_reserve, false);
  assert.equal(options.end_reserve.type, "number");
  assert.deepEqual([options.end_reserve.min, options.end_reserve.max], [0, 100]);
});

test("E37 T4: end_reserve_days is bounded to 0-6 days, the range quotaLimits keeps", () => {
  assert.deepEqual([options.end_reserve_days.min, options.end_reserve_days.max], [0, 6]);
});

test("E37 T4: both skills pass the three reserve options in single quotes, none unquoted", () => {
  for (const file of [["orchestration", "SKILL.md"], ["status", "SKILL.md"]]) {
    const text = skill(...file);
    for (const k of ["end_reserve", "end_reserve_days", "weekday_reserve"]) {
      assert.ok(text.includes(`'\${user_config.${k}}'`), `${file.join("/")} ${k}`);
    }
    assert.equal(/(^|[^'])\$\{user_config\.(end_reserve|end_reserve_days|weekday_reserve)\}/.test(text), false, file.join("/"));
  }
});
