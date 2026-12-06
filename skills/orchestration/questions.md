# Questions to the user

Whoever asks the user something (the orchestrator, a `rick`, a spec interview)
sorts the question first, then writes what is left to the template of § 3.

## 1. Ask or settle alone

Look for the answer before asking, in this order: past answers
(`notes/answered-questions.md`, the answer and "decided alone" sections of the
notes), the code and the notes, a measurement, an option that dominates (the
others cost something and give the user nothing).

Run a measurement without asking when it reads only and costs at most 1
percentage point of the weekly quota; above that, outside a plan the user
validated, it is a priority question.

Always the user's, even when one option looks better:

- taste: what they see or hear (screens, texts, voice), names, user-facing
  texts, the README;
- the product others get: what users of a published plugin or app receive
  (packaging, defaults, publication, dependencies, licence);
- priorities: the order of their goals, adding or dropping a mission, spending
  more than 1 point of the week outside a validated plan;
- a risk to accept: data exposure, a deletion with no way back, weaker
  security, a merge without review, anything that cannot be undone;
- an action or a fact only they have: their settings, their machine, what
  their screen shows, an approval, pushing, deploying, publishing, an account.

Anything else is settled alone when it can be undone cheaply, and asked only
when it cannot. The orchestrator sorts a `rick`'s questions again: it knows
more than the notes do. A request for an action (open a screen, push, delete
folders) is not a question: it goes to "What remains to ask" (SKILL.md § 6),
unnumbered. Never offer an option that is impossible or breaks the project's
rules.

## 2. Report what was settled alone

- A `rick` writes each decision in section 2 of its notes, under a subsection
  titled in the user's language ("Settled alone", "Tranché seul"): the choice,
  the alternative dropped, the source (past answer Q<n>, file and section,
  measurement, dominance), how to undo it. No question number.
- The series report lists each in one line under "To confirm" (report.md § 3).
  The user reopens one by naming it; it then becomes a numbered question.
- A numbered question the orchestrator settles alone gets a section "Decided
  alone (<date>)", in the user's language, in the mission's notes; "(settled by
  the orchestrator, <date>)" in `notes/answered-questions.md`; and its number
  in the state file's `Answered` bullet.

## 3. Template

The block lives in the mission's notes file, in the user's language. The board
pane reads it: keep the heading, the option bullets, the recommendation and the
waits line exactly in this shape.

```markdown
### Q<n>. <the question, in the user's words>

<The concept in plain words: what it is about, the problem, why now.>

<A concrete example: a real case, with its numbers.>

<Optional figure, § 4.>

Detail: <files, fields, hooks; optional>

- **a.** <title> : <what the user sees or lives next> ; <cost or risk>
- **b.** <title> : <...>

**Recommendation: a.** <the reason, tied to the user's priorities>

**Waits:** <what waits on the answer>
```

- Title: the domain's words; no code, no internal id.
- First paragraph, 2 to 4 sentences: the user's vocabulary, no code. Gloss a
  mission id at its first mention: "E44 (model comparison)".
- Second paragraph: a real case, with its numbers when there are some.
- Code vocabulary only in the last context paragraph, opening with "Detail:".
- 2 to 4 options, each exactly `- **a.** <title> : <effect>`. Other shapes
  (`- a. …`, `- a (recommended) : …`, `- **a. title**`) get no buttons in the
  board pane.
- 120 to 250 words, figure and detail excluded.
- Before sending: can the user answer without opening another file? Does each
  option say what changes for them? Are the title and the first paragraph free
  of code?

## 4. Figures

Add one when the question shows a flow, a structure (components,
repositories, plugins), a quantity over time, a comparison of at least three
options on at least two criteria, or a screen before and after. Not for a yes
or no, a name, the order of two missions, a licence. The question must read
without its figure; one figure per question at most.

- Default: text. A fenced `text` block, 60 columns at most, plain characters;
  or a Markdown table for a comparison.
- SVG only when the shape carries the information (a curve, a quantity, a
  screen before and after): a fenced `svg` block after the context, before the
  options. `viewBox="0 0 600 H"` and `width="600"`, H at most 360; transparent
  background; a `<title>` first child, used as its alt text; mid-tone colours
  that read on dark and light themes (lines `#8f8b80`, series `#e0825c`,
  `#86aefc`, `#7cc99a`, `#e8b657`); 4 KB at most; no `<script>`,
  `<foreignObject>` or external link.
- No Mermaid: the board pane has no renderer for it.
- In the chat, copy a text figure or a table with the question; for an SVG,
  one line points to the question's detail in the board pane.
