# Organisation of a project

A project may carry `.claude/orchestration/organisation.json`, an optional file
written by hand and not versioned by default, like the profile. It changes who
reviews and which models a role may run on, without editing the plugin. It is
read from the main worktree: an agent's worktree sees the file of `main`.

```json
{
  "name": "O2",
  "models": { "council": [], "morty": ["sonnet"] },
  "review": "never"
}
```

| Key | Meaning |
|---|---|
| `name` | text shown by `orch-status` and in a refusal; `organisation` when absent |
| `models` | role (`rick`, `morty`, `council`, `meeseeks`) to a list of aliases among `haiku`, `sonnet`, `opus`; replaces that role's list of "Roles and models"; roles not cited keep theirs |
| `review` | `risky` (default), `always` or `never` |

Any other key, role or alias makes the file invalid.

## Effects

- **Models**: `agent-model-guard` denies a launch whose model is not in the
  role's list. An empty list disables the role: its launch is denied with the
  organisation's name and must not be retried with another model.
- **Review policy**: `risky` is the behaviour of `review.md` (a `council` for a
  risky diff only). `always` sends every diff to `council`. `never` sends none:
  the orchestrator reads the diff against the brief itself, with `agent-check`.
  A role disabled in `models` wins over the policy: with `council: []` no
  `council` is launched whatever `review` says.
- **Display**: `orch-status` prints the organisation under its first line, for
  example `organisation O2: review never, council disabled`. Without a file it
  prints nothing and the defaults of `SKILL.md` apply.

## Invalid file

An unreadable or invalid file never blocks a launch: the hook applies the
defaults. `orch-status` says the file is ignored and `orch-doctor` reports it
as `fix`. A file that allows a model beyond the role's defaults (for example
`morty: ["opus"]`) launches nothing by itself but costs more: `orch-doctor`
reports it as `warn`.

Not part of the file: the advisor, the effort, the compaction window and the
number of agents in parallel.
