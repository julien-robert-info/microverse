"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { git, makeRepo, script } = require("./helpers.js");

const HOUR = 3600e3;

function commit(dir, file, message) {
  writeFileSync(join(dir, file), `${message}\n`);
  git(dir, "add", file);
  git(dir, "commit", "-qm", message);
}

// A feature branch of two commits merged with a merge commit.
function merge(dir, name, files) {
  git(dir, "checkout", "-q", "-b", `feat/${name}`);
  for (const f of files) commit(dir, `${f}.txt`, `feat: ${f}`);
  git(dir, "checkout", "-q", "main");
  git(dir, "merge", "--no-ff", "-q", "-m", `merge: ${name}`, `feat/${name}`);
}

const head = (dir) => git(dir, "rev-parse", "--short", "HEAD").out.trim();

// A repository whose `--since` commit is followed by two merges and a direct
// commit, after a commit that must not appear.
function series() {
  const { dir } = makeRepo({});
  commit(dir, "before.txt", "chore: before");
  const since = head(dir);
  merge(dir, "one", ["a1", "a2"]);
  commit(dir, "direct.txt", "fix: direct");
  merge(dir, "two", ["b1"]);
  return { dir, since };
}

const emptyHome = () => {
  const home = mkdtempSync(join(tmpdir(), "microverse-home-"));
  return { HOME: home, USERPROFILE: home };
};

function quotaFile(week, five) {
  const now = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "quota.json");
  writeFileSync(
    file,
    JSON.stringify({
      observations: [
        { periodType: "seven-day", usedFraction: week, resetAt: now + 48 * HOUR, observedAt: now },
        { periodType: "five-hour", usedFraction: five, resetAt: now + 2 * HOUR, observedAt: now },
      ],
    }),
  );
  return file;
}

test("lists the merges with their commits and the direct commits, oldest first", () => {
  const { dir, since } = series();
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  const section = r.out.split("## Agents")[0];
  const items = section.split("\n").filter((l) => l.startsWith("-") || l.startsWith("  -"));
  assert.match(section, new RegExp(`## Merged since ${since}`));
  assert.equal(items.length, 6, section);
  assert.match(items[0], /^- \w+ merge: one$/);
  assert.match(items[1], /^ {2}- \w+ feat: a1$/);
  assert.match(items[2], /^ {2}- \w+ feat: a2$/);
  assert.match(items[3], /^- \w+ fix: direct$/);
  assert.match(items[4], /^- \w+ merge: two$/);
  assert.match(items[5], /^ {2}- \w+ feat: b1$/);
  assert.doesNotMatch(section, /chore: before/);
});

test("says nothing when nothing was merged since the commit", () => {
  const { dir, since } = series();
  const r = script("orch-report", ["--since", head(dir), "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /## Merged since \w+\s+nothing/);
  assert.notEqual(since, head(dir));
});

test("an agent run of the fake home appears under Agents with the total", () => {
  const { dir, since } = series();
  const home = mkdtempSync(join(tmpdir(), "microverse-home-"));
  const slug = dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const sessions = join(home, ".claude", "projects", slug);
  const subagents = join(sessions, "sess1", "subagents");
  mkdirSync(subagents, { recursive: true });
  const ts = new Date(Date.now() + 60e3).toISOString();
  const line = (id, model, input) =>
    JSON.stringify({ timestamp: ts, requestId: `r-${id}`, message: { id, model, usage: { input_tokens: input, output_tokens: 0 } } }) + "\n";
  writeFileSync(join(sessions, "sess1.jsonl"), line("m1", "claude-opus-5-5", 1e6));
  writeFileSync(join(subagents, "agent-a1.jsonl"), line("m2", "claude-sonnet-5-5", 1.5e6));
  writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ agentType: "microverse:morty", description: "Add the thing" }));
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1)], dir, { HOME: home, USERPROFILE: home });
  assert.equal(r.code, 0, r.out);
  const agents = r.out.split("## Agents")[1].split("## Quota")[0];
  assert.match(agents, /microverse:morty\tclaude-sonnet-5-5\t1\t3\.00\tAdd the thing/);
  assert.match(agents, /Total: \$3\.00/);
  assert.doesNotMatch(agents, /Advisor:/);
});

test("advisor calls of conversations and agents are summed under Agents", () => {
  const { dir, since } = series();
  const home = mkdtempSync(join(tmpdir(), "microverse-home-"));
  const slug = dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
  const sessions = join(home, ".claude", "projects", slug);
  const subagents = join(sessions, "sess1", "subagents");
  mkdirSync(subagents, { recursive: true });
  const ts = new Date(Date.now() + 60e3).toISOString();
  const line = (id, advisorInput) =>
    JSON.stringify({
      timestamp: ts,
      requestId: `r-${id}`,
      message: {
        id,
        model: "claude-sonnet-5-5",
        usage: {
          input_tokens: 1e6,
          output_tokens: 0,
          iterations: [
            { type: "message", input_tokens: 1e6, output_tokens: 0 },
            { type: "advisor_message", model: "claude-opus-5-5", input_tokens: advisorInput, output_tokens: 0 },
          ],
        },
      },
    }) + "\n";
  // 0.25M + 0.5M + 0.25M advisor input tokens at $4 per MTok: 4 dollars.
  writeFileSync(join(sessions, "sess1.jsonl"), line("m1", 250000));
  writeFileSync(join(subagents, "agent-a1.jsonl"), line("m2", 500000) + line("m3", 250000));
  writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ agentType: "microverse:morty", description: "Add the thing" }));
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1)], dir, { HOME: home, USERPROFILE: home });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out.split("## Agents")[1].split("## Quota")[0], /Advisor: 3 calls, 4\.00 \$/);
});

test("without transcripts the error of orch-usage is printed and the report goes on", () => {
  const { dir, since } = series();
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out.split("## Agents")[1].split("## Quota")[0], /no conversation for/);
  assert.match(r.out, /## Context[\s\S]*no conversation for/);
});

test("the quota file option reaches orch-quota", () => {
  const { dir, since } = series();
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.99, 0.1)], dir, emptyHome());
  assert.match(r.out.split("## Quota")[1].split("## Context")[0], /Advice: stop/);
});

test("the reserve options reach orch-quota; orch-quota drops a literal ${user_config.…}", () => {
  const { dir, since } = series();
  const limits = (...args) => JSON.parse(script("orch-report", ["--json", "--since", since, "--file", quotaFile(0.2, 0.1), ...args], dir, emptyHome()).out).quota.limits;
  assert.equal(limits("--reserve-days", "3").reserveDays, 3);
  assert.equal(limits("--weekday-reserve", "20").reserve, 20);
  assert.equal(limits("--reserve", "${user_config.end_reserve}", "--weekday-reserve", "20").reserve, 20);
});

test("T5 quota off: the text and --json say so without counters; the metered output is unchanged", () => {
  const { dir, since } = series();
  const file = quotaFile(0.99, 0.1);
  const text = script("orch-report", ["--since", since, "--mode", "off", "--file", file], dir, emptyHome());
  assert.equal(text.code, 0, text.out);
  const quota = text.out.split("## Quota")[1].split("## Context")[0];
  assert.match(quota, /Quota: off \(quota_mode=off\)/);
  assert.doesNotMatch(quota, /Counters|Pace|Advice: stop/);
  const json = script("orch-report", ["--json", "--since", since, "--mode", "off", "--file", file], dir, emptyHome());
  assert.equal(json.code, 0, json.out);
  const j = JSON.parse(json.out);
  assert.equal(j.quota.mode, "off");
  assert.equal(j.quota.reason, "quota_mode=off");
  assert.equal("error" in j.quota, false);
  assert.equal(j.merged.length, 3);
  // Metered, with or without --mode auto: the counters and the advice of before.
  for (const args of [[], ["--mode", "auto"]]) {
    const r = script("orch-report", ["--since", since, ...args, "--file", file], dir, emptyHome());
    assert.match(r.out.split("## Quota")[1].split("## Context")[0], /Counters: .*week 99 %[\s\S]*Advice: stop/);
    const m = JSON.parse(script("orch-report", ["--json", "--since", since, ...args, "--file", file], dir, emptyHome()).out);
    assert.equal(m.quota.mode, "metered");
    assert.equal(m.quota.counters.week.used, 99);
  }
});

test("--no-write reaches orch-quota and does not swallow the next option", () => {
  const { dir, since } = series();
  const home = emptyHome();
  const data = join(home.HOME, "data");
  const env = { ...home, CLAUDE_PLUGIN_DATA: data };
  const file = quotaFile(0.99, 0.1);
  const r = script("orch-report", ["--no-write", "--since", since, "--file", file], dir, env);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out.split("## Quota")[1].split("## Context")[0], /Advice: stop/);
  assert.equal(existsSync(join(data, "calibration.json")), false);
  // Without the flag the calibration computed by orch-quota is saved.
  script("orch-report", ["--since", since, "--file", file], dir, env);
  assert.equal(existsSync(join(data, "calibration.json")), true);
});

test("--session names the conversation of the Context section", () => {
  const { dir, since } = series();
  const home = mkdtempSync(join(tmpdir(), "microverse-home-"));
  const sessions = join(home, ".claude", "projects", dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase());
  mkdirSync(sessions, { recursive: true });
  const ts = new Date().toISOString();
  const line = (id, input) =>
    JSON.stringify({ timestamp: ts, requestId: `r-${id}`, message: { id, model: "claude-opus-5-5", usage: { input_tokens: input, output_tokens: 0 } } }) + "\n";
  writeFileSync(join(sessions, "older.jsonl"), line("m1", 40000));
  writeFileSync(join(sessions, "newer.jsonl"), line("m2", 90000));
  utimesSync(join(sessions, "older.jsonl"), new Date(Date.now() - HOUR), new Date(Date.now() - HOUR));
  const env = { HOME: home, USERPROFILE: home };
  const context = (extra) => script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1), ...extra], dir, env).out.split("## Context")[1];
  assert.match(context([]), /Session newer .*context 90K/);
  assert.match(context(["--session", "older"]), /Session older .*context 40K/);
});

test("a missing or unknown --since is a usage error", () => {
  const { dir } = series();
  assert.equal(script("orch-report", [], dir, emptyHome()).code, 2);
  assert.equal(script("orch-report", ["--since", "does-not-exist"], dir, emptyHome()).code, 2);
});

test("commit subjects are printed without control or invisible characters", () => {
  const { dir, since } = series();
  commit(dir, "evil.txt", "fix: a\u001b]52;c;QQ\u0007b\u009bc\u2028d\u{e0041}e");
  const r = script("orch-report", ["--since", since, "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u{e0000}-\u{e007f}]/u);
  assert.match(r.out, /fix: a\]52;c;QQbcde/);
});

const jsonOf = (r) => {
  assert.equal(r.out.trim().split("\n").length, 1, "one line");
  return JSON.parse(r.out);
};

test("T1 --json: the merges with their sub-commits, direct commits with none", () => {
  const { dir, since } = series();
  const r = script("orch-report", ["--json", "--since", since, "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  const j = jsonOf(r);
  assert.equal(j.v, 1);
  assert.equal(j.since.sha, git(dir, "rev-parse", since).out.trim());
  assert.equal(j.since.at, Number(git(dir, "log", "-1", "--format=%ct", since).out.trim()) * 1000);
  assert.equal(j.base, "main");
  assert.deepEqual(
    j.merged.map((m) => [m.subject, m.commits.map((c) => c.subject)]),
    [["merge: one", ["feat: a1", "feat: a2"]], ["fix: direct", []], ["merge: two", ["feat: b1"]]],
  );
  for (const m of j.merged) {
    assert.match(m.sha, /^[0-9a-f]{7,}$/);
    assert.ok(m.at > 0 && m.at <= Date.now());
  }
  assert.match(j.merged[0].commits[0].sha, /^[0-9a-f]{7,}$/);
  // The quota is the object of orch-quota, without its version.
  assert.equal(j.quota.counters.week.used, 10);
  assert.equal(j.quota.v, undefined);
});

test("T1b --json: agent runs and the advisor calls of conversations and agents", () => {
  const { dir, since } = series();
  const home = mkdtempSync(join(tmpdir(), "microverse-home-"));
  const sessions = join(home, ".claude", "projects", dir.replace(/[^A-Za-z0-9]/g, "-").toLowerCase());
  const subagents = join(sessions, "sess1", "subagents");
  mkdirSync(subagents, { recursive: true });
  const ts = new Date(Date.now() + 60e3).toISOString();
  const line = (id, advisorInput) =>
    JSON.stringify({
      timestamp: ts,
      requestId: `r-${id}`,
      message: {
        id,
        model: "claude-sonnet-5-5",
        usage: {
          input_tokens: 1e6,
          output_tokens: 0,
          iterations: [
            { type: "message", input_tokens: 1e6, output_tokens: 0 },
            { type: "advisor_message", model: "claude-opus-5-5", input_tokens: advisorInput, output_tokens: 0 },
          ],
        },
      },
    }) + "\n";
  writeFileSync(join(sessions, "sess1.jsonl"), line("m1", 250000));
  writeFileSync(join(subagents, "agent-a1.jsonl"), line("m2", 500000) + line("m3", 250000));
  writeFileSync(join(subagents, "agent-a1.meta.json"), JSON.stringify({ agentType: "microverse:morty", description: "Add the thing" }));
  const r = script("orch-report", ["--json", "--since", since, "--file", quotaFile(0.1, 0.1)], dir, { HOME: home, USERPROFILE: home });
  const j = jsonOf(r);
  assert.equal(j.agents.runs.length, 1);
  assert.equal(j.agents.runs[0].description, "Add the thing");
  assert.equal(j.agents.total.advisor.calls, 2, "the agents' own");
  assert.deepEqual(j.advisor, { calls: 3, cost: 4 });
  assert.match(j.context.session, /sess1/);
});

test("T2 --json: a quota in error leaves the other keys", () => {
  const { dir, since } = series();
  const none = join(mkdtempSync(join(tmpdir(), "microverse-quota-")), "none.json");
  // Unreadable, not missing: a missing file and no other source is quota off, not an error.
  writeFileSync(none, "{not json");
  const r = script("orch-report", ["--json", "--since", since, "--file", none], dir, emptyHome());
  assert.equal(r.code, 0, r.out);
  const j = jsonOf(r);
  assert.match(j.quota.error, /no status line reading/);
  assert.deepEqual(Object.keys(j.quota), ["error"]);
  assert.equal(j.merged.length, 3);
  assert.match(j.agents.error, /no conversation for/);
  assert.match(j.context.error, /no conversation for/);
  assert.equal(j.advisor, null);
});

test("--json: usage errors are JSON with exit code 2, and the flag does not swallow the next option", () => {
  const { dir, since } = series();
  const bad = script("orch-report", ["--json", "--since", "does-not-exist"], dir, emptyHome());
  assert.equal(bad.code, 2);
  assert.deepEqual(JSON.parse(bad.out), { v: 1, error: "not a commit: does-not-exist" });
  const ok = script("orch-report", ["--since", since, "--json", "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.equal(jsonOf(ok).quota.counters.week.used, 10);
});

test("--json: strings are free of control and invisible characters", () => {
  const { dir, since } = series();
  const [ls, rlo] = [String.fromCharCode(0x2028), String.fromCharCode(0x202e)];
  commit(dir, "evil.txt", `fix: a\u001b]52;c;QQ\u0007b\u009bc${ls}d${rlo}e\u{e0041}f`);
  const r = script("orch-report", ["--json", "--since", since, "--file", quotaFile(0.1, 0.1)], dir, emptyHome());
  assert.doesNotMatch(r.out, new RegExp("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u2028\\u202e\\u{e0000}-\\u{e007f}]", "u"));
  assert.ok(jsonOf(r).merged.some((m) => m.subject === "fix: a]52;c;QQbcdef"));
});
