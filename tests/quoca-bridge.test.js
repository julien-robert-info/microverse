"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { ROOT, bin, makeRepo } = require("./helpers.js");
const { eventsKey } = require("../scripts/quota/events.js");

// Stands in for quoca: logs each call, then does what FAKE says.
const FAKE = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const [command, ...args] = process.argv.slice(2);
const stdin = fs.readFileSync(0, "utf8");
const options = Object.keys(process.env).filter((k) => k.startsWith("CLAUDE_PLUGIN_OPTION_"));
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ command, args, stdin, options }) + "\\n");
const mode = process.env.FAKE ?? "ok";
if (mode === "crash") throw new Error("boom");
if (mode === "refuse") { console.error("quoca " + command + ": bad argument"); process.exit(2); }
if (mode === "error") { console.log(JSON.stringify({ v: 1, error: "no reading" })); process.exit(1); }
if (mode === "loop") {
  const r = spawnSync(process.execPath, [process.env.FAKE_BACK, "--json", "--no-write", "--mode", "off"], { encoding: "utf8" });
  process.stdout.write(r.stdout);
  process.exit(r.status);
}
console.log(JSON.stringify({ v: 1, mode: "off", reason: "fake", warnings: [], command, args, stdin }));
console.error("fake stderr");
`;

const temp = (name) => realpathSync.native(mkdtempSync(join(tmpdir(), name)));
function put(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

// A home where quoca is installed, in a folder with a space in its name.
// `enabled` is the user's enabledPlugins value (null: no entry); `marker`
// false leaves no marker.
function account({ enabled = true, marker = true, source = FAKE, options } = {}) {
  const home = temp("microverse-quoca-");
  const root = join(home, "plugins", "fake quoca");
  if (source !== null) put(join(root, "bin", "quoca"), source);
  if (marker) put(join(home, ".claude", "quoca", "quota-plugin.json"), { v: 1, root, at: Date.now() - 120e3 });
  put(join(home, ".claude", "settings.json"), { ...(enabled !== null && { enabledPlugins: { "quoca@market": enabled } }), ...(options && { pluginConfigs: options }) });
  const log = join(home, "calls.log");
  const project = temp("microverse-project-");
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  return { home, root, project, calls, env: { HOME: home, USERPROFILE: home, CLAUDE_PLUGIN_DATA: "", FAKE_LOG: log } };
}

// stdout and stderr apart.
function node(file, args, acc, { env = {}, input = "", cwd = acc.project } = {}) {
  const r = spawnSync(process.execPath, [file, ...args], { cwd, input, encoding: "utf8", env: { ...process.env, ...acc.env, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const run = (name, args, acc, opts) => node(bin(name), args, acc, opts);

const ADVICE = ["--json", "--no-write", "--mode", "off"];
const RECORD = ["--five-hour", "10", "--five-hour-resets", "2099-01-01T00:00:00Z"];
const desktop = (acc) => join(acc.home, ".claude", "microverse", "statusline", "desktop.json");
// The built-in answer: the same command with the relay forbidden.
const builtIn = (name, args, acc) => run(name, args, acc, { env: { MICROVERSE_QUOCA_RELAYED: "1" } });

test("T1 without a marker every command answers as before, silently", () => {
  const acc = account({ marker: false });
  for (const [name, args] of [["orch-quota", ADVICE], ["orch-reading", ["--bogus"]], ["orch-event", ["list"]]]) {
    assert.deepEqual(run(name, args, acc), builtIn(name, args, acc), name);
  }
  assert.equal(JSON.parse(run("orch-quota", ADVICE, acc).out).reason, "quota_mode=off");
  assert.deepEqual(acc.calls(), []);
});

test("T2 with a valid marker the arguments, stdin, streams and exit code are relayed", () => {
  const acc = account();
  for (const [name, command] of [["orch-quota", "advice"], ["orch-reading", "record"], ["orch-event", "event"]]) {
    const r = run(name, ["--source", "two words", "--json"], acc, { input: `in ${command}` });
    assert.equal(r.code, 0, r.err);
    assert.equal(r.err, "fake stderr\n");
    const said = JSON.parse(r.out);
    assert.deepEqual([said.command, said.args, said.stdin], [command, ["--source", "two words", "--json"], `in ${command}`]);
  }
  const refused = run("orch-reading", ["--x"], acc, { env: { FAKE: "refuse" } });
  assert.deepEqual([refused.code, refused.out, refused.err], [2, "", "quoca record: bad argument\n"]);
});

test("T2b MICROVERSE_QUOCA_ROOT needs no marker and overrides a disabled plugin", () => {
  const acc = account({ enabled: false, marker: false });
  const r = run("orch-quota", ADVICE, acc, { env: { MICROVERSE_QUOCA_ROOT: acc.root } });
  assert.equal(JSON.parse(r.out).reason, "fake");
});

test("T3 folder gone: the built-in code answers, one warning, stdout clean", () => {
  const acc = account({ source: null });
  for (const env of [{}, { MICROVERSE_QUOCA_ROOT: join(acc.home, "nowhere") }]) {
    const r = run("orch-quota", ADVICE, acc, { env });
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).reason, "quota_mode=off");
    assert.match(r.err, /^microverse: quoca is not in .*: the built-in code answers\n$/);
  }
});

test("T4 false or absent in enabledPlugins, and a project file over the user's, keep the built-in code", () => {
  const reason = (acc) => {
    const r = run("orch-quota", ADVICE, acc);
    assert.equal(r.err === "" || r.err === "fake stderr\n", true, r.err);
    return JSON.parse(r.out).reason;
  };
  assert.equal(reason(account({ enabled: false })), "quota_mode=off");
  assert.equal(reason(account({ enabled: null })), "quota_mode=off");

  const shared = account();
  put(join(shared.project, ".claude", "settings.json"), { enabledPlugins: { "quoca@market": false } });
  assert.equal(reason(shared), "quota_mode=off");
  put(join(shared.project, ".claude", "settings.local.json"), { enabledPlugins: { "quoca@market": true } });
  assert.equal(reason(shared), "fake");

  const user = account({ enabled: false });
  put(join(user.project, ".claude", "settings.json"), { enabledPlugins: { "quoca@market": true } });
  assert.equal(reason(user), "fake");

  const unreadable = account();
  put(join(unreadable.project, ".claude", "settings.local.json"), "{ not json");
  assert.equal(reason(unreadable), "quota_mode=off");

  const badMarker = account();
  put(join(badMarker.home, ".claude", "quoca", "quota-plugin.json"), "{ not json");
  assert.equal(reason(badMarker), "quota_mode=off");
});

test("T5 a crashing advice is answered by the built-in code, its error form is passed through", () => {
  const acc = account();
  const crashed = run("orch-quota", ADVICE, acc, { env: { FAKE: "crash" } });
  assert.equal(crashed.code, 0);
  assert.equal(JSON.parse(crashed.out).reason, "quota_mode=off");
  assert.match(crashed.err, /^microverse: quoca advice failed \(exit 1\): the built-in code answers\n$/);

  const error = run("orch-quota", ADVICE, acc, { env: { FAKE: "error" } });
  assert.deepEqual([error.code, JSON.parse(error.out).error, error.err], [1, "no reading", ""]);

  const broken = account({ source: "const = ;" });
  assert.equal(JSON.parse(run("orch-quota", ADVICE, broken).out).reason, "quota_mode=off");
});

test("T5 a refused or crashed record or event is never run again", () => {
  const acc = account();
  for (const FAKE of ["refuse", "crash"]) {
    const r = run("orch-reading", RECORD, acc, { env: { FAKE } });
    assert.equal(r.code, FAKE === "refuse" ? 2 : 1);
    // A crash shares exit 1 with a failed write: both are named. A refusal
    // speaks for itself.
    if (FAKE === "refuse") assert.equal(r.err, "quoca record: bad argument\n");
    else assert.match(r.err, /^microverse: quoca record failed \(exit 1\), not run again$/m);
    assert.equal(existsSync(desktop(acc)), false, FAKE);
    const e = run("orch-event", ["watch", "on"], acc, { env: { FAKE } });
    assert.equal(e.code, r.code);
    if (FAKE === "refuse") assert.equal(e.err, "quoca event: bad argument\n");
    else assert.match(e.err, /^microverse: quoca event failed \(exit 1\), not run again$/m);
    if (FAKE === "crash") assert.match(run("orch-event", ["list"], acc, { env: { FAKE } }).err, /quoca event failed \(exit 1\)/);
    assert.equal(existsSync(join(acc.home, ".claude", "microverse", "quota-events.json")), false, FAKE);
  }
  assert.equal(acc.calls().length, 5);
  // The same record, built in, does write: the assertions above can fail.
  assert.equal(builtIn("orch-reading", RECORD, acc).code, 0);
  assert.equal(existsSync(desktop(acc)), true);
});

test("T6 a command that calls back does not relay again", () => {
  const acc = account();
  const r = run("orch-quota", ADVICE, acc, { env: { FAKE: "loop", FAKE_BACK: bin("orch-quota") } });
  assert.equal(JSON.parse(r.out).reason, "quota_mode=off");
  assert.equal(acc.calls().length, 1);
});

test("T7 the settings taken from microverse's options are not passed, typed flags are", () => {
  const acc = account();
  const repo = makeRepo({}).dir;
  const hook = node(join(ROOT, "scripts", "status-command.js"), [], acc, {
    cwd: repo,
    input: JSON.stringify({ command_name: "microverse:status", cwd: repo, session_id: "s1" }),
    env: { CLAUDE_PROJECT_DIR: repo, CLAUDE_PLUGIN_OPTION_WEEK_TARGET: "61", CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "off", CLAUDE_PLUGIN_OPTION_QUOTA_FILE: "a b.json" },
  });
  assert.equal(hook.code, 0, hook.err);
  const [fromHook] = acc.calls();
  assert.deepEqual([fromHook.command, fromHook.args, fromHook.options], ["advice", ["--no-write", "--json"], []]);

  run("orch-quota", ["--target", "71", "--running", "1", "--live-session", "s2", "--live-count", "3", "--launch", "rick"], acc, { env: { MICROVERSE_OPTION_FLAGS: "1" } });
  assert.deepEqual(acc.calls().at(-1).args, ["--running", "1", "--live-session", "s2", "--live-count", "3", "--launch", "rick"]);

  // A counter of `record`, not the setting of the same name.
  run("orch-reading", ["--five-hour", "41"], acc, { env: { MICROVERSE_OPTION_FLAGS: "1" } });
  assert.deepEqual(acc.calls().at(-1).args, ["--five-hour", "41"]);

  run("orch-status", ["--target", "72", "--launch", "morty"], acc, { cwd: repo });
  assert.deepEqual(acc.calls().at(-1).args, ["--no-write", "--target", "72", "--launch", "morty", "--json"]);

  run("orch-report", ["--since", "HEAD", "--reserve", "13", "--no-write"], acc, { cwd: repo });
  assert.deepEqual(acc.calls().at(-1).args.slice(0, 3), ["--reserve", "13", "--no-write"]);
});

test("T8 orch-config shows quoca's settings and says so only when it is master", () => {
  const options = { "microverse@m": { options: { week_target: 81, five_hour_limit: 82 } }, "quoca@market": { options: { week_target: 91 } } };
  const read = (acc) => JSON.parse(run("orch-config", ["--json", "--project", acc.project], acc).out);

  const master = read(account({ options }));
  assert.deepEqual([master.options.week_target.value, master.options.five_hour_limit.value, typeof master.quoca.root], [91, 82, "string"]);

  const off = read(account({ options, enabled: false }));
  assert.deepEqual([off.options.week_target.value, off.quoca], [81, undefined]);
});

test("T9 the guard reads quoca@ then microverse@ and ignores the option variables, only when master", () => {
  const guard = (acc, env = {}) => {
    const resetsAt = Date.now() + 3 * 24 * 3600e3;
    put(join(acc.home, ".claude", "microverse", "statusline", "s.json"), { v: 1, at: Date.now(), week: { used: 75, resetsAt } });
    const repo = makeRepo({}).dir;
    const input = JSON.stringify({ tool_name: "Agent", cwd: repo, tool_input: { subagent_type: "microverse:morty" } });
    const r = node(join(ROOT, "scripts", "quota-guard.js"), [], acc, { input, cwd: repo, env: { CLAUDE_PROJECT_DIR: repo, ...env } });
    return r.out.includes('"permissionDecision":"ask"');
  };
  // At 75 % of the week, a target of 70 stops the launch and one of 100 does not.
  const prefixes = (quoca, microverse) => ({ ...(quoca && { "quoca@market": { options: quoca } }), ...(microverse && { "microverse@m": { options: microverse } }) });
  const wide = { week_target: 100, end_reserve: 0 };
  const narrow = { week_target: 70, end_reserve: 0 };
  const hook = (target) => ({ CLAUDE_PLUGIN_OPTION_WEEK_TARGET: String(target), CLAUDE_PLUGIN_OPTION_END_RESERVE: "0" });

  assert.equal(guard(account({ options: prefixes(narrow, wide) }), hook(100)), true, "quoca@ first, variables ignored");
  assert.equal(guard(account({ options: prefixes(wide, narrow) }), hook(70)), false, "quoca@ first, variables ignored");
  assert.equal(guard(account({ options: prefixes(null, narrow) }), hook(100)), true, "microverse@ next");
  assert.equal(guard(account({ options: prefixes(narrow, wide), enabled: false }), hook(100)), false, "not master: variables first");
  assert.equal(guard(account({ options: prefixes(wide, narrow), enabled: false }), {}), true, "not master: microverse@ only");
});

test("T9 the old reserve name under quoca@ beats the new one under microverse@", () => {
  const acc = account({ options: { "quoca@market": { options: { weekday_reserve: 11 } }, "microverse@m": { options: { end_reserve: 22 } } } });
  const read = JSON.parse(run("orch-config", ["--json", "--project", acc.project], acc).out);
  assert.equal(read.options.end_reserve.value, 11);
});

test("orch-doctor says who computes the quota, from which folder, and the marker's age", () => {
  const engine = (acc, env) => JSON.parse(run("orch-doctor", ["--json", "--project", acc.project], acc, { env }).out).records.find((r) => r.name === "quota-engine");
  const master = account();
  assert.equal(engine(master).state, "ok");
  assert.match(engine(master).detail, /^quoca computes the quota, from .*fake quoca \(marker 2 min old\)$/);
  assert.match(engine(master, { MICROVERSE_QUOCA_ROOT: master.root }).detail, /set by MICROVERSE_QUOCA_ROOT/);
  assert.equal(engine(account({ source: null })).state, "warn");
  assert.match(engine(account({ marker: false })).detail, /^microverse computes the quota, from [^;]*$/);
  assert.match(engine(account({ enabled: false })).detail, /^microverse computes the quota, .*not enabled.*fake quoca/);
});

// Whether the guard asks before a morty, 10 points under the five-hour limit.
function guardAsks(acc, env = {}) {
  const resetsAt = Date.now() + 3 * 24 * 3600e3;
  put(join(acc.home, ".claude", "microverse", "statusline", "s.json"), { v: 1, at: Date.now(), five: { used: 80, resetsAt: Date.now() + 3600e3 }, week: { used: 10, resetsAt } });
  const repo = makeRepo({}).dir;
  put(join(repo, ".claude", "orchestration", "profile.json"), {});
  const input = JSON.stringify({ tool_name: "Agent", cwd: repo, tool_input: { subagent_type: "microverse:morty" } });
  const r = node(join(ROOT, "scripts", "quota-guard.js"), [], acc, { input, cwd: repo, env: { CLAUDE_PROJECT_DIR: repo, ...env } });
  assert.equal(r.code, 0, r.err);
  return r.out.includes('"permissionDecision":"ask"');
}
const stored = (acc, plugin, name, value) => put(join(acc.home, ".claude", plugin, name), value);
const calibration = (morty, extra = {}) => {
  const cell = (median) => ({ n: 5, median });
  return { at: Date.now(), ratio5: 1, roles: { rick: cell(morty), morty: cell(morty), council: cell(1) }, ...extra };
};

test("the guard reads quoca's calibration when quoca is master and has one", () => {
  const asks = ({ own, theirs, ...opts }) => {
    const acc = account(opts);
    stored(acc, "microverse", "calibration.json", calibration(own));
    if (theirs) stored(acc, "quoca", "calibration.json", calibration(theirs));
    return guardAsks(acc);
  };
  const [cheap, dear] = [2, 30];
  assert.equal(asks({ own: dear, theirs: cheap }), false);
  assert.equal(asks({ own: cheap, theirs: dear }), true);
  assert.equal(asks({ own: dear }), true, "no calibration of quoca's");
  assert.equal(asks({ own: cheap }), false, "no calibration of quoca's");
  assert.equal(asks({ own: cheap, theirs: dear, enabled: false }), false, "not master");
  assert.equal(asks({ own: dear, theirs: cheap, enabled: false }), true, "not master");
});

test("the guard reads quoca's events when quoca is master and has them, unless a file is named", () => {
  const promo = { id: "promo", start: Date.now() - 3600e3, end: Date.now() + 24 * 3600e3, factor: 4, counters: ["five-hour", "seven-day"] };
  const declared = { ...promo, start: new Date(promo.start).toISOString(), end: new Date(promo.end).toISOString(), source: "test" };
  const declarations = (events) => ({ v: 1, events, ends: {}, refused: [] });
  // Computed with the promotion: a guard that knows it costs a morty a quarter
  // and lets it pass, one that does not takes the observed ratio and asks.
  const cal = calibration(16, { base5: 1, base7: 1, eventsKey: eventsKey([promo]) });
  const asks = ({ own, theirs, env, ...opts }) => {
    const acc = account(opts);
    stored(acc, "microverse", "calibration.json", cal);
    if (own) stored(acc, "microverse", "quota-events.json", declarations(own));
    if (theirs) stored(acc, "quoca", "quota-events.json", declarations(theirs));
    return guardAsks(acc, { MICROVERSE_USER_EVENTS_FILE: "", ...env });
  };
  assert.equal(asks({ theirs: [declared] }), false);
  assert.equal(asks({ own: [declared], theirs: [] }), true, "quoca's file, even without the promotion");
  assert.equal(asks({ own: [declared] }), false, "no events file of quoca's");
  assert.equal(asks({ theirs: [declared], enabled: false }), true, "not master");

  const named = join(temp("microverse-events-"), "named.json");
  put(named, declarations([]));
  assert.equal(asks({ theirs: [declared], env: { MICROVERSE_USER_EVENTS_FILE: named } }), true, "a named file wins");
});

test("orch-doctor takes quota_mode from quoca when it is master, whatever the flag says", () => {
  const options = (theirs, own) => ({ "quoca@market": { options: { quota_mode: theirs } }, "microverse@m": { options: { quota_mode: own } } });
  const counters = (acc, mode) => JSON.parse(run("orch-doctor", ["--json", "--project", acc.project, "--mode", mode], acc).out).records.find((r) => r.name === "counters").detail;
  const off = /quota off \(quota_mode is off\)/;

  assert.match(counters(account({ options: options("off", "auto") }), "auto"), off);
  assert.doesNotMatch(counters(account({ options: options("auto", "off") }), "off"), off);
  assert.match(counters(account({ options: options("auto", "auto"), enabled: false }), "off"), off, "not master: the flag");

  const acc = account({ options: options("off", "auto") });
  const hook = node(join(ROOT, "scripts", "doctor-command.js"), [], acc, {
    input: JSON.stringify({ command_name: "microverse:doctor", cwd: acc.project }),
    env: { CLAUDE_PROJECT_DIR: acc.project, CLAUDE_PLUGIN_OPTION_QUOTA_MODE: "auto" },
  });
  assert.match(JSON.parse(hook.out).reason, off);
});
