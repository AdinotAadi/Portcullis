# Packaging a prompt as a skill (Stage 6)

Goal: a standalone skill that loses nothing the author meant, loads detail only when needed, and
carries the fixes you are confident in, each traceable to a gap. It must work in any Claude Code
setup.

Everything goes to `<out>/package/`. Never write into any `.claude/` directory:
installing the skill is the human's step — copying the folder into a project or `~/.claude/skills/`.

## Contents
- Layout
- Steps
- Verbatim or condensed
- What to change and what to leave
- Checks before handing over

## Layout (under `<out>/package/`)

```
<name>/                 ← the standalone skill: copy this folder to install it
├── SKILL.md            ← frontmatter + spine
├── references/         ← one file per macro or tight group; contents list over 100 lines
├── templates/          ← state templates, JSON schemas
├── scripts/            ← deterministic helpers, tested, each with a PASS|FAIL last line
└── evals/evals.json
line-map.md             ← original section → new file, so no sentence is silently lost
CHANGES.md              ← each change → the gap ID it closes; deliberately unchanged; still open
```

## Steps

1. **Section map.** From the Stage 0 inventory, map line ranges to reference files, one per macro or
   tight group (state, discovery, taxonomy, tracing, scenarios, tests, validation, second pass, gate,
   output, execution rules) plus `roles.md` for the agent layer. As JSON:
   `{"files": {"state-protocol.md": {"title": "...", "reader": "...", "ranges": [[13, 338, "label"]]}}}`.
2. **Split and prove coverage.** `python ${CLAUDE_SKILL_DIR}/scripts/split_prompt.py <prompt.md> <map.json> <out>/package/split/` —
   exits non-zero if any non-blank original line is unmapped. Keep this even when condensing: it is
   the traceability proof behind `line-map.md`.
3. **Verbatim or condensed** (below) — the human's choice, recorded in CHANGES.
4. **SKILL.md spine.** Frontmatter: `name` (lowercase, hyphens, ≤ 64), a description (third person, what
   and when and what it does not cover, ≤ 1024 chars), `disable-model-invocation: true` unless the human
   wants it auto-loaded, minimal `allowed-tools`, `model`/`effort` not downgraded for reviewing or
   judging work, and frontmatter `hooks` for any rule a hook can enforce. Body: who you are, the
   non-negotiables, when to use it (and not), run parameters with defaults, a numbered "what you do"
   with the reference file per step, what you never do, what you return, known limits. Scripts are
   called as `python ${CLAUDE_SKILL_DIR}/scripts/<x>.py … --out <file>`.
5. **Missing contracts as new files.** Typical: subagent brief and return schema, safety rules, a state
   template with run metadata, worked examples (one good output, one rejection).
6. **Hooks for what prose cannot hold.** Write scope, command deny lists, read restrictions, required
   order — registered in the skill's or the agent's frontmatter (never a machine-wide settings file),
   failing closed, extracting JSON with jq → python3 → sed so a missing or stubbed tool does not open
   the gate.
7. **Scripts.** Move fragile, repeatable steps into scripts. Test each on a small fixture *and* a
   deliberately broken one, and show the tests fail against the old version.
8. **Evals.** At least three realistic invocations with expected behaviour and what to measure.

## Verbatim or condensed

| | Verbatim | Condensed |
|---|---|---|
| What lands in references | the original lines, headings shifted, plus "Added in v<n>" sections | one canonical statement per rule, the original's checklists kept item for item |
| Traceability | the split itself | `line-map.md` + the split proof + a check that every original checklist item survives |
| Cost | repetition and contradictions stay in every load | fewer tokens per run, no contradictions to resolve at run time |
| Choose when | the author must recognise every word | the skill will run often, or the original contradicts itself |

## What to change and what to leave

- **Change** what is missing, contradictory or unenforced and cheap to fix: briefs, schemas,
  thresholds, IDs, state pinning, safety, scope statement, rules a hook can hold.
- **Keep** every checklist item and every gate the author wrote, and their intent; note in CHANGES
  what you deliberately left (for example emphasis) so the author can decide.
- **Do not claim** fixes you did not build. Keep a "still open" list that points at the gap register.

## Checks before handing over

- The split script passed; every original section appears in `line-map.md`.
- SKILL.md names every reference file it expects to be read, and every file exists.
- Scripts and hooks pass their fixtures and fail loudly on the broken ones — on the machine they will
  run on (a Windows box with only the Store `python3` stub is a real case).
- The register's status column matches what CHANGES says was done.
