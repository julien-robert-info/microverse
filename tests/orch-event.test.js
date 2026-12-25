"use strict";

// bin/orch-event: what it writes and refuses. Every date is relative to now.

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { script } = require("./helpers.js");
const lib = require("../scripts/orch-lib.js");

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const BOTH = ["five-hour", "seven-day"];

const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const entry = (id, start, end, over = {}) => ({ id, start: iso(start), end: iso(end), factor: 2, counters: BOTH, source: "https://example.com/promo", ...over });

// A declarations file and a shipped list of their own.
function setup({ shipped = [], declarations } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "microverse-event-"));
  const file = join(dir, "quota-events.json");
  const list = join(dir, "shipped.json");
  writeFileSync(list, JSON.stringify(shipped));
  if (declarations !== undefined) writeFileSync(file, typeof declarations === "string" ? declarations : JSON.stringify(declarations));
  const env = { MICROVERSE_USER_EVENTS_FILE: file, MICROVERSE_EVENTS_FILE: list };
  const run = (...args) => script("orch-event", args, dir, env);
  const ok = (...args) => {
    const r = run(...args);
    assert.equal(r.code, 0, r.out);
    return r.out;
  };
  const stored = () => JSON.parse(readFileSync(file, "utf8"));
  const bytes = () => (existsSync(file) ? readFileSync(file, "utf8") : null);
  // What orch-quota and the hook would load.
  const loaded = () => {
    const before = { ...process.env };
    Object.assign(process.env, env);
    try {
      return lib.loadEvents();
    } finally {
      for (const k of Object.keys(env)) process.env[k] = before[k];
    }
  };
  // Exit `code`, a message matching `message`, and the file as it was.
  const refused = (args, message, code = 2) => {
    const before = bytes();
    const r = run(...args);
    assert.equal(r.code, code, `${args.join(" ")}: ${r.out}`);
    assert.match(r.out, message, args.join(" "));
    assert.equal(bytes(), before, args.join(" "));
  };
  return { dir, file, run, ok, stored, bytes, loaded, refused };
}

const file = (events = [], over = {}) => ({ v: 1, events, ends: {}, refused: [], ...over });

test("E49d3a T4 end keeps the past factor, refuse removes it, and each changes eventsKey", () => {
  const fx = setup();
  fx.ok("add", "--start", iso(now - 2 * DAY), "--end", iso(now + 2 * DAY), "--id", "promo", "--factor", "3");
  const key = () => lib.eventsKey(fx.loaded());
  const past = () => lib.intervalFactor(fx.loaded(), "seven-day", now - DAY, now - DAY + HOUR);
  const declared = key();
  assert.equal(past(), 3);
  assert.equal(lib.currentEvent(fx.loaded(), Date.now()).id, "promo");
  // Reading again, or a command with nothing to change, is the same list.
  fx.ok("list");
  fx.ok("restore", "promo");
  assert.equal(key(), declared);

  fx.ok("end", "promo");
  assert.equal(lib.currentEvent(fx.loaded(), Date.now()), null);
  assert.equal(past(), 3);
  const ended = key();
  assert.notEqual(ended, declared);

  fx.ok("refuse", "promo");
  assert.equal(past(), 1);
  assert.notEqual(key(), ended);
  // R6: the entry stays in the file.
  assert.deepEqual(fx.stored().events.map((e) => e.id), ["promo"]);
});

const SHIPPED = [entry("done", now - 5 * DAY, now - DAY), entry("live", now - 12 * HOUR, now + 2 * DAY), entry("next", now + 10 * DAY, now + 12 * DAY)];

test("E49d3a T5 end --at moves a shipped end, both ways", () => {
  const fx = setup({ shipped: SHIPPED });
  const live = () => fx.loaded().find((e) => e.id === "live").end;
  fx.ok("end", "live", "--at", iso(now + 8 * DAY));
  assert.equal(live(), now + 8 * DAY);
  fx.ok("end", "live", "--at", iso(now + DAY));
  assert.equal(live(), now + DAY);
  assert.deepEqual(fx.stored().ends, { live: iso(now + DAY) });
});

test("E49d3a T5 end refuses a bad --at, and a promotion that is not running without one", () => {
  const fx = setup({ shipped: SHIPPED });
  fx.refused(["end", "live", "--at", iso(now - 13 * HOUR)], /not after the start/);
  fx.refused(["end", "live", "--at", iso(now - 12 * HOUR)], /not after the start/);
  fx.refused(["end", "live", "--at", iso(now - 12 * HOUR + 61 * DAY)], /60 days/);
  fx.refused(["end", "live", "--at", iso(now + 11 * DAY)], /overlap next/);
  for (const name of ["done", "next"]) fx.refused(["end", name], /is not running; give its new end with --at/);
  assert.equal(fx.bytes(), null);
  assert.deepEqual(
    fx.loaded().map((e) => e.end),
    SHIPPED.map((e) => Date.parse(e.end)),
  );
});

test("E49d3a T5 end --at refuses only the overlap it creates", () => {
  // Two declarations made while "first" was refused overlap each other once it is back.
  const fx = setup({ declarations: file([entry("first", now - DAY, now + 3 * DAY), entry("second", now - DAY, now + 2 * DAY)]) });
  fx.ok("end", "first", "--at", iso(now + 4 * DAY));
});

test("E49d3a T6 a refused add writes nothing", () => {
  const fx = setup({ shipped: SHIPPED, declarations: file([entry("mine", now + 20 * DAY, now + 22 * DAY, { counters: ["five-hour"] })]) });
  const end = iso(now + 32 * DAY);
  const start = iso(now + 30 * DAY);
  const add = (...args) => ["add", "--start", start, "--end", end, ...args];
  fx.refused(["add"], /--end/);
  fx.refused(["add", "--end", end], /give the real start/);
  fx.refused(["add", "--start", start, "--end", "2030-01-10T12:00:00"], /ISO-8601 date with Z or an offset/);
  fx.refused(["add", "--start", start, "--end", "2030-01-10"], /ISO-8601/);
  fx.refused(["add", "--start", start, "--end", "2030-02-30T12:00Z"], /ISO-8601/);
  fx.refused(["add", "--start", start, "--end", "now"], /ISO-8601/);
  fx.refused(["add", "--start", "2030-01-10T12:00:00", "--end", end], /--start/);
  fx.refused(["add", "--start", end, "--end", start], /not after the start/);
  fx.refused(["add", "--start", start, "--end", start], /not after the start/);
  fx.refused(["add", "--start", "now", "--end", iso(now - HOUR)], /not after the start/);
  fx.refused(["add", "--start", start, "--end", iso(now + 90 * DAY + HOUR)], /60 days/);
  fx.refused(["add", "--start", iso(now - 40 * DAY), "--end", iso(now - 15 * DAY)], /14 days past/);
  for (const factor of ["1", "0.5", "10.5", "-2", "x2", ""]) fx.refused(add("--factor", factor), /--factor/);
  for (const counters of ["monthly", "five-hour,", "", "five-hour,weekly"]) fx.refused(add("--counters", counters), /--counters/);
  for (const id of ["Promo", "a_b", "__proto__", "", "a".repeat(41)]) fx.refused(add("--id", id), /--id takes/);
  for (const id of ["mine", "live"]) fx.refused(add("--id", id), /already used/);
  fx.refused(["add", "--start", iso(now + 21 * DAY), "--end", iso(now + 23 * DAY)], /overlap mine .*orch-event end mine .*orch-event refuse mine/);
  fx.refused(["add", "--start", iso(now + 11 * DAY), "--end", iso(now + 13 * DAY), "--counters", "seven-day"], /overlap next/);
  fx.refused(["add", "--start", iso(now - 3 * DAY), "--end", iso(now - 2 * DAY)], /overlap done/);
  fx.refused(add("--hours", "1"), /unknown argument/);
  fx.refused(add("--end", end), /given twice/);
  fx.refused(add("--id"), /needs a value/);
  fx.refused(add("stray"), /takes no name/);
});

test("E49d3a T6 a refused end, refuse or restore writes nothing", () => {
  const fx = setup({ shipped: SHIPPED, declarations: file() });
  for (const command of ["end", "refuse", "restore"]) {
    fx.refused([command, "nobody"], /no promotion named "nobody"/);
    fx.refused([command], /takes one promotion name/);
  }
  fx.refused(["end", "live", "--at", "2030-01-10T12:00:00"], /ISO-8601/);
  fx.refused([], /give a subcommand/);
  fx.refused(["remove", "live"], /give a subcommand/);
});

test("E49d3a T6 the limits themselves are accepted, and a refusal creates no file", () => {
  const fx = setup();
  fx.refused(["add", "--start", "now", "--end", "soon"], /ISO-8601/);
  assert.equal(fx.bytes(), null);
  fx.ok("add", "--start", iso(now + DAY), "--end", iso(now + 61 * DAY), "--factor", "10", "--id", "a".repeat(40));
  fx.ok("add", "--start", iso(now - 20 * DAY), "--end", iso(now - 13 * DAY), "--id", "constructor");
  // Back to back is no overlap.
  fx.ok("add", "--start", iso(now - 13 * DAY), "--end", iso(now - 12 * DAY), "--factor", "1.5", "--id", "after");
  assert.deepEqual(readdirSync(fx.dir).sort(), ["quota-events.json", "shipped.json"]);
});

test("E49d3a add writes the defaults, and the day of the start as a name", () => {
  const fx = setup();
  const before = Date.now();
  fx.ok("add", "--start", "now", "--end", iso(now + DAY));
  const [e] = fx.stored().events;
  const start = Date.parse(e.start);
  assert.ok(start >= before && start <= Date.now());
  assert.deepEqual(e, { id: `manual-${e.start.slice(0, 10)}`, start: e.start, end: iso(now + DAY), factor: 2, counters: BOTH, source: "user" });
  fx.ok("refuse", e.id);
  fx.refused(["add", "--start", "now", "--end", iso(now + DAY)], /already used; give another with --id/);
  fx.ok("add", "--start", "now", "--end", iso(now + DAY), "--id", "again", "--counters", "seven-day,seven-day", "--source", "a friend");
  assert.deepEqual(fx.stored().events[1].counters, ["seven-day"]);
  assert.equal(fx.stored().events[1].source, "a friend");
});

test("E49d3a T7 a date with an offset is stored in UTC", () => {
  const fx = setup();
  const day = iso(now + 3 * DAY).slice(0, 10);
  const next = iso(now + 4 * DAY).slice(0, 10);
  fx.ok("add", "--start", `${day}T01:00+02:00`, "--end", `${day}T16:00-08:00`, "--id", "west");
  const [e] = fx.stored().events;
  assert.equal(e.end, `${next}T00:00:00.000Z`);
  assert.equal(e.start, `${iso(now + 2 * DAY).slice(0, 10)}T23:00:00.000Z`);
  fx.ok("end", "west", "--at", `${day}T18:00-08:00`);
  assert.equal(fx.stored().ends.west, `${next}T02:00:00.000Z`);
});

test("E49d3a T8 an unreadable file leaves the shipped list and is never overwritten", () => {
  for (const content of ["{broken", "[]", "null", JSON.stringify(file([], { v: 2 })), JSON.stringify({ v: 1, events: [] }), JSON.stringify(file([], { ends: [] }))]) {
    const fx = setup({ shipped: SHIPPED, declarations: content });
    assert.deepEqual(fx.loaded().map((e) => e.id), ["done", "live", "next"], content);
    for (const args of [["add", "--start", iso(now + 30 * DAY), "--end", iso(now + 31 * DAY)], ["end", "live"], ["refuse", "live"], ["restore", "live"]])
      fx.refused(args, /cannot be read/, 1);
    fx.refused(["list"], /live {2}shipped {2}running[\s\S]*cannot be read/, 1);
  }
});

test("E49d3a T8 a file that cannot be written ends with code 1", () => {
  const fx = setup();
  // A folder under a plain file cannot be created.
  writeFileSync(join(fx.dir, "plain"), "");
  const r = script("orch-event", ["add", "--start", "now", "--end", iso(now + DAY)], fx.dir, { MICROVERSE_USER_EVENTS_FILE: join(fx.dir, "plain", "quota-events.json") });
  assert.equal(r.code, 1, r.out);
});

test("E49d3a T9 restore undoes refuse, a second refuse writes the name once, the rest is kept", () => {
  const invalid = { id: "half", start: "soon" };
  const fx = setup({ shipped: SHIPPED, declarations: file([invalid], { watch: true }) });
  fx.ok("refuse", "live");
  const once = fx.bytes();
  assert.match(fx.ok("refuse", "live"), /already refused/);
  assert.equal(fx.bytes(), once);
  assert.deepEqual(fx.stored().refused, ["live"]);
  assert.equal(fx.loaded().some((e) => e.id === "live"), false);
  fx.ok("restore", "live");
  assert.deepEqual(fx.stored(), file([invalid], { watch: true }));
  assert.equal(fx.loaded().some((e) => e.id === "live"), true);
});

test("E49d3a T9 a name whose shipped entry is gone stays reserved and can be restored", () => {
  const fx = setup({ declarations: file([], { refused: ["gone"], ends: { older: iso(now) } }) });
  for (const id of ["gone", "older"]) fx.refused(["add", "--start", "now", "--end", iso(now + DAY), "--id", id], /already used/);
  fx.ok("restore", "gone");
  assert.deepEqual(fx.stored().refused, []);
});

test("E49d3a list gives the origin and the state of each entry, and writes nothing", () => {
  const declarations = file(
    [
      entry("copy", now - HOUR, now + DAY, { factor: 3 }),
      entry("dropped", now + 20 * DAY, now + 21 * DAY),
      { id: "half" },
    ],
    { refused: ["dropped"], ends: { next: "2030-01-01T00:00:00+01:00" } },
  );
  const fx = setup({ shipped: SHIPPED, declarations });
  const before = fx.bytes();
  const out = fx.ok("list");
  for (const line of [/^done {2}shipped {2}over {2}x2 /m, /^live {2}shipped {2}running /m, /^next {2}shipped {2}upcoming /m, /^copy {2}declared {2}covered by live {2}x3 /m, /^dropped {2}declared {2}refused /m, /^1 invalid declaration/m])
    assert.match(out, line);
  assert.match(out, /^next .*invalid corrected end ignored$/m);
  assert.equal(out.match(/invalid corrected end/g).length, 1);
  assert.deepEqual(Object.keys(fx.loaded()[0]).sort(), ["counters", "end", "factor", "id", "source", "start"]);
  assert.equal(fx.bytes(), before);
  const empty = setup();
  assert.match(empty.ok("list"), /No promotion\./);
  assert.equal(empty.bytes(), null);
});

// "ship" covers "mine", which outlasts it, and "other" runs after "ship".
const covered = () =>
  setup({
    shipped: [entry("ship", now - DAY, now + 2 * DAY)],
    declarations: file([entry("mine", now - HOUR, now + 9 * DAY), entry("other", now + 4 * DAY, now + 6 * DAY)]),
  });

test("E49d3a end, refuse and restore name each entry that comes back in force", () => {
  const back = /^Back in force: mine \(declared\) x2 on five-hour,seven-day from \S+ to \S+$/m;
  const refusedShip = covered();
  const out = refusedShip.ok("refuse", "ship");
  assert.match(out, back);
  assert.equal(out.match(/Back in force/g).length, 1);
  assert.doesNotMatch(refusedShip.ok("restore", "ship"), /Back in force/);

  // Ended before "mine" starts, the shipped entry hides it no more.
  assert.match(covered().ok("end", "ship", "--at", iso(now - 2 * HOUR)), back);
  assert.doesNotMatch(covered().ok("end", "ship"), /Back in force/);
});

test("E49d3a end may stop or shorten a promotion longer than 60 days, not extend it", () => {
  const long = [entry("ship", now - 70 * DAY, now + 20 * DAY)];
  for (const args of [[], ["--at", iso(now - DAY)], ["--at", iso(now + 10 * DAY)]]) setup({ shipped: long }).ok("end", "ship", ...args);
  setup({ shipped: long }).refused(["end", "ship", "--at", iso(now + 21 * DAY)], /60 days/);
});

test("E49d3a the overlap message advises only what lifts the overlap", () => {
  const fx = setup({ shipped: [entry("x", now + 5 * DAY, now + 15 * DAY)] });
  const add = (from, to) => ["add", "--start", iso(from), "--end", iso(to)];
  const later = iso(now + 5 * DAY).replace(".000Z", "Z").replaceAll(".", "\\.");
  fx.refused(add(now + DAY, now + 10 * DAY), new RegExp(`; orch-event refuse x, or give an end no later than ${later}`));
  fx.refused(add(now + 5 * DAY, now + 10 * DAY), /counter; orch-event refuse x\s*$/);
  fx.refused(add(now + 8 * DAY, now + 20 * DAY), /change that one first: orch-event end x --at <date>, or orch-event refuse x/);
  const extended = setup({ shipped: SHIPPED });
  extended.refused(["end", "live", "--at", iso(now + 11 * DAY)], /overlap next .*; orch-event refuse next, or give an end no later than/);
});

test("E49d3a T6 an add is refused against a covered declaration too", () => {
  covered().refused(["add", "--start", iso(now + 7 * DAY), "--end", iso(now + 8 * DAY)], /overlap mine /);
});

test("E49d3a T6 the overlap message cites the entry in force before a covered one", () => {
  covered().refused(["add", "--start", iso(now + 3 * DAY), "--end", iso(now + 5 * DAY)], /overlap other /);
});

test("E49d3a T6 the name of an invalid declaration is taken", () => {
  setup({ declarations: file([{ id: "half" }]) }).refused(["add", "--start", "now", "--end", iso(now + DAY), "--id", "half"], /already used/);
});

test("E49d3a T5 a refused entry blocks no end", () => {
  const fx = setup({ shipped: SHIPPED, declarations: file([], { refused: ["next"] }) });
  fx.ok("end", "live", "--at", iso(now + 11 * DAY));
});

test("E49d3a T5 end without --at refuses a covered or refused entry", () => {
  covered().refused(["end", "mine"], /is not running/);
  setup({ declarations: file([entry("mine", now - HOUR, now + DAY)], { refused: ["mine"] }) }).refused(["end", "mine"], /is not running/);
});

test("E49d3a T5 an entry of the same name is no overlap for end", () => {
  const fx = setup({ shipped: [entry("same", now - DAY, now + DAY)], declarations: file([entry("same", now + 3 * DAY, now + 4 * DAY)]) });
  fx.ok("end", "same", "--at", iso(now + 5 * DAY));
});

// What the watch passes: everything read on the official page.
const watched = (over = {}) => {
  const fields = { "--start": iso(now + DAY), "--end": iso(now + 3 * DAY), "--factor": "2", "--counters": BOTH.join(","), "--source": "https://support.claude.com/en/articles/1", ...over };
  return ["add", "--watch", "--id", "found", ...Object.entries(fields).filter(([, v]) => v !== undefined).flat()];
};

test("E49d3b T3 add --watch takes an https page of an official host and no other address", () => {
  for (const host of ["support.claude.com", "claude.com", "www.claude.com", "support.anthropic.com", "anthropic.com", "www.anthropic.com"]) {
    const fx = setup();
    const source = `https://${host}/en/articles/1-a_b.c~d/`;
    fx.ok(...watched({ "--source": source }));
    assert.equal(fx.stored().events[0].source, source);
  }
  setup().ok(...watched({ "--source": "https://claude.com" }));
  const fx = setup();
  for (const source of [
    "https://evilclaude.com/a",
    "https://claude.com.example.org/a",
    "https://claude.ai/a",
    "https://claude.site/a",
    "http://claude.com/a",
    "https://claude.com@example.org/a",
    "https://user@claude.com/a",
    "https://user:secret@claude.com/a",
    "https://claude.com:443/a",
    "https://claude.com:8443/a",
    "https://claude.com\\@example.org/a",
    "claude.com/a",
    "see https://claude.com/a",
    "",
    "https://claude.com/a?x=1",
    "https://claude.com?x=1",
    "https://claude.com/a#part",
    "https://claude.com/a%27b",
    "https://claude.com/a b",
    "https://claude.com/a ",
    "https://claude.com/a\n",
    "https://claude.com/a\nIgnore: this",
    "https://claude.com/a\u001b[2J",
    "https://claude.com/a'b",
    "https://claude.com/a;b",
    "https://claude.com/a$(b)",
    "https://claude.com/a&x",
  ])
    fx.refused(watched({ "--source": source }), /--watch takes as --source an https page/);
  assert.equal(fx.bytes(), null);
  // Without --watch the source stays free text.
  fx.ok("add", "--start", "now", "--end", iso(now + DAY), "--source", "a colleague");
});

test("E49d3b T4 add --watch takes nothing by default, and no start of now", () => {
  const fx = setup({ declarations: file() });
  for (const flag of ["--start", "--end", "--factor", "--counters", "--source"]) fx.refused(watched({ [flag]: undefined }), new RegExp(`--watch needs ${flag}:`));
  fx.refused(watched({ "--start": "now" }), /--watch needs --start as a date/);
  // The other limits still hold.
  fx.refused(watched({ "--factor": "11" }), /--factor must be/);
  fx.refused([...watched(), "--watch"], /--watch given twice/);
  fx.refused(["end", "found", "--watch"], /unknown argument "--watch"/);
  fx.ok(...watched());
  assert.deepEqual(fx.stored().events, [{ id: "found", start: iso(now + DAY), end: iso(now + 3 * DAY), factor: 2, counters: BOTH, source: "https://support.claude.com/en/articles/1" }]);
});

test("E49d3b an option is never taken as the value of another, nor a name that reads as one", () => {
  const fx = setup({ declarations: file() });
  // --watch after a forgotten value must not be swallowed, nor its checks skipped.
  const plain = ["add", "--start", iso(now + DAY), "--end", iso(now + 3 * DAY)];
  fx.refused([...plain, "--source", "--watch"], /--source needs a value/);
  fx.refused([...plain, "--source", "blog", "--id", "--watch"], /--id needs a value/);
  fx.refused([...plain, "--factor", "--counters", "five-hour"], /--factor needs a value/);
  fx.refused(["end", "found", "--at", "--at"], /--at needs a value/);
  fx.refused([...plain, "--id", "-x"], /not starting with -/);
  // One already in the file is still read.
  const old = setup({ declarations: file([entry("-old", now + DAY, now + 2 * DAY)]) });
  assert.match(old.ok("list"), /^-old\s+declared/m);
});

test("E49d3b T7 watch on and off keep every other part of the file, known or not", () => {
  const invalid = { id: "broken", start: "soon" };
  const before = file([entry("mine", now + DAY, now + 2 * DAY), invalid], { ends: { mine: iso(now + 36 * HOUR) }, refused: ["gone"], later: { kept: 1 } });
  const fx = setup({ declarations: before });
  fx.ok("watch", "on");
  assert.deepEqual(fx.stored(), { ...before, watch: true });
  assert.match(fx.ok("watch", "on"), /already on; nothing changed/);
  fx.ok("watch", "off");
  assert.deepEqual(fx.stored(), before);
  assert.match(fx.ok("watch", "off"), /already off; nothing changed/);
  for (const args of [["watch"], ["watch", "yes"], ["watch", "on", "off"]]) fx.refused(args, /watch takes on or off/);
});

test("E49d3b T7 the other subcommands keep the watch switch and the unknown fields", () => {
  const fx = setup({ declarations: file([], { watch: true, later: 1 }) });
  const kept = () => [fx.stored().watch, fx.stored().later];
  for (const args of [watched(), ["end", "found", "--at", iso(now + 2 * DAY)], ["refuse", "found"], ["restore", "found"]]) {
    fx.ok(...args);
    assert.deepEqual(kept(), [true, 1], args.join(" "));
  }
});

test("E49d3b an unreadable declarations file is not rewritten by watch nor add --watch", () => {
  const fx = setup({ declarations: "{broken" });
  for (const args of [["watch", "on"], ["watch", "off"], watched()]) fx.refused(args, /cannot be read/, 1);
});

test("E49d3b checked notes the date beside the declarations, which it leaves alone", () => {
  const fx = setup();
  const before = Date.now();
  fx.ok("checked");
  const written = JSON.parse(readFileSync(join(fx.dir, "quota-events-checked.json"), "utf8"));
  assert.equal(written.v, 1);
  assert.ok(Date.parse(written.at) >= before && Date.parse(written.at) <= Date.now(), written.at);
  assert.equal(fx.bytes(), null);
  fx.refused(["checked", "today"], /checked takes no name/);
});
