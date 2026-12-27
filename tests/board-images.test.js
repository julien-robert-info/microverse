"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT } = require("./helpers.js");

const BOARD = join(ROOT, "hooks", "board");

// An image without a reserved height makes the panel scroll by itself at each
// redraw on Desktop: `Picture` is the only place allowed to draw one.
test("the Board draws its images through Picture only", () => {
  const drawing = readdirSync(BOARD)
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => [name, (readFileSync(join(BOARD, name), "utf8").match(/<Svg\b/g) ?? []).length])
    .filter(([, count]) => count > 0);

  assert.deepEqual(drawing, [["kit.tsx", 1]]);
});
