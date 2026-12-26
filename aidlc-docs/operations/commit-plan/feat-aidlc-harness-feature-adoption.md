# Commit Plan: feat/aidlc-harness-feature-adoption

**Base**: main (9cbfc7b) | **Ticket**: none (personal-project exception) | **Approved by human**: yes, 2026-11-25 (audit.md)
**Excluded**: `aidlc-docs/` (git-ignored), `scripts/__pycache__/` (generated, now ignored by commit 1)

| # | Message | Purpose | Files | Why grouped | Verified |
|---|---|---|---|---|---|
| 1 | `chore(aidlc): allow tools directory and ignore generated files` | Let the repo track `tools/` and ignore node_modules, dist and `__pycache__` | `.gitignore` | One file, one purpose; needed before commits 3 and 7 | `git status` shows no `__pycache__`, `tools/` visible |
| 2 | `feat(aidlc): add governance, state and artifact-template capabilities` | Known-debt ledger, artifact templates, decisions and glossary, project profile, fast-track lane, gate policy, confirm checks | `.aidlc-rule-details/common/{known-debt-ledger,artifact-templates,decisions-and-glossary,project-profile,fast-track-lane,gate-policy,confirm-checks}.md`, `templates/artifacts/` (27 templates, includes the operations and test templates the later rules use) | Rules and the templates they instantiate form one capability | Files present; template headings parse (sensor self-test at commit 4) |
| 3 | `feat(aidlc): add test-first, impact and coverage discipline rules` | Test-first, blast radius, traceability, as-built docs, suites, triage, honest coverage, packet-only; hooked into code generation and build and test | `.aidlc-rule-details/construction/{test-first,blast-radius,traceability,as-built-docs,test-suites,failure-triage,honest-coverage,packet-only-discipline}.md`, edits to `construction/code-generation.md` and `construction/build-and-test.md` | The two edits exist only to call these rules | Diff of the two edits is additive and leaves the 2-option messages alone |
| 4 | `feat(aidlc): add Python enforcement scripts and hook example` | Gate sensors, trace check, radius, frozen-test and diff-first guards, stage-tick guard, session reinject, self-test runner; example hook registration | `scripts/aidlc_*.py` (9 files), `templates/claude-settings-hooks.example.json` | Scripts and the settings example that registers them | `python scripts/aidlc_hook_selftest.py` ends ALL OK |
| 5 | `feat(aidlc): overhaul operations into eight stages` | Remove the placeholder; add Install and Sync, Post-Change Verification, Observe and Incident, Maintain and Retro and reviewer discipline; extend the code review | `.aidlc-rule-details/operations/{operations,install-and-sync,post-change-verification,observe-and-incident,maintain-and-retro,reviewer-discipline}.md` | One stage family in one directory | No "placeholder" in operations.md; references resolve |
| 6 | `feat(aidlc): add session-resume and prompt-breakdown skills` | Two on-demand skills for `~/.claude/skills/` | `shared-skills/` | One purpose | Each has SKILL.md and INSTALL.md |
| 7 | `feat(aidlc): add Playwright and test-convention templates` | Reusable test helpers and conventions | `templates/testing/` | One purpose; before the kit that reads them | README present |
| 8 | `feat(aidlc): add optional UI graph scanner kit` | Source-only TypeScript scanner and coverage toolchain | `tools/ui-graph-kit/` | One purpose | Not installed or built (stated in README) |
| 9 | `docs(aidlc): wire new capabilities and operations stages into the entry points` | Depth matrix, entry points, overview, welcome message, terminology, state templates, governance stage order, README | `CLAUDE.md`, `AGENTS.md`, `README.md`, `.aidlc-rule-details/common/{process-overview,welcome-message,terminology,release-governance}.md`, `.aidlc-rule-details/inception/{workflow-planning,workspace-detection}.md` | Pure wiring of the above; last so every file it names exists | `cmp CLAUDE.md AGENTS.md` identical; no Operations placeholder wording |

**Order**: 1 first (ignore rules), 2 before 3-5 (templates), 4 after 2 and 3 (sensors read templates), 7 before 8, 9 last.
**Checks**: every changed or new file is in exactly one commit; documentation-only commits cannot break a build. Final tip: self-test ALL OK, entry points identical. Intermediate commits: `intermediate commits: not verified` for the self-test (it needs the whole tree), verified for file presence.
**Note**: the installed commit guard may block the keyless commit (Gate G2). If it does I will not work around it and will give you a script with one add and commit per row; nothing is pushed.

---

## Plan v2 (2026-11-25, after the user chose to fix RV-1 and RV-2 and asked for the three follow-ups)
**Approved by human**: executed by the user 2026-11-25 (ran the v2 script; no wording given). The first 9 commits stay local and unpushed, so the fixes are folded into the commits they belong to (no "fix" commits), and the two follow-ups are new logical commits.

| # | Action | Purpose | Files | Verified |
|---|---|---|---|---|
| 4 (fixup into d29b6d0) | `--fixup` then autosquash | Trace check also finds `requirements-spec.md`, with a self-test case | `scripts/aidlc_trace_check.py` | `python scripts/aidlc_trace_check.py --selftest` OK |
| 8 (fixup into 0c99545) | `--fixup` then autosquash | RV-1: unverified TLS retry only with `--insecure`; RV-2: escape the single quote | `tools/ui-graph-kit/src/{preflight,viewer,lane-viewer,dashboard,coverage-report}.ts` | `node --check` (syntax only) |
| 10 | `chore(aidlc): enforce LF line endings for Markdown, JSON and web sources` | EOL policy | `.gitattributes` | index already LF (271 of 271 blobs), no renormalization |
| 11 | `docs(aidlc): add changelog and record harness version 1.1.0` | Changelog, version pin; `.gitignore` allow line it needs | `CHANGELOG.md`, `.gitignore` | file present, tracked |

**Expected end tree**: `a249128bebb5005669747800119e390170ba0f8b` (the script checks it). The re-review verdict (Approve) is bound to that tree.
**Script**: `C:\Users\aditya.patel\aidlc-commit-harness-adoption-v2.sh` (stops if the branch has an upstream; rebases with `--autostash`; does not push). Rewriting history is allowed only because nothing was pushed.
