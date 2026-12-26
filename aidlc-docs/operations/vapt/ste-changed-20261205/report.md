# VAPT Scan Report: ste-changed-20261205

## Verdict
- Verdict: PASS (0 blocking, 1 advisory).
- Passes: design (a short threat model, see below) and code.
- Ruleset: `operations/security-ruleset.md`, version 1.0 (OWASP SCP v2.1 and the four AIDLC-SEC clauses).
- Scanned state: `git diff HEAD | git hash-object --stdin` = `95925cb7b2545fa6df0962280f622b49ee64458e` (4 files, 145 insertions, 20 deletions). No new untracked file in the code scope.

## Threat model
I ran a short design pass. The change adds two `git` subprocess calls, and the rule `AIDLC-SEC-0003` names "subprocess invocation". Without a threat-model row, that call would be a finding. The model below is the row set.

| Threat | Entry point | Asset | Control | Clause |
|---|---|---|---|---|
| Command injection through the `git` calls | `--root` value on the command line | The user's machine | The calls use an argument list with no shell. `root` is one list item after `-C`. No value is built from file content. `has_commit` and `repo_prefix` use fixed arguments | SCP-203, SCP-210 |
| Option injection (a `--root` value that starts with a dash) | `--root` value | The user's machine | `root` follows `-C` as its own argument, so git reads it as a path. The user owns the command line, so there is no trust boundary | SCP-8 |
| Path traversal through the paths in the git output | Output of `git status` | Files outside the project | The paths only go to `Path(root) / path` and then `is_file()`. The check reads Markdown files that git lists as changed in the repository. `removeprefix` can only shorten a path | SCP-188, SCP-190 |
| Untrusted file content executed | The Markdown files that the user checks | The user's machine | The files are read as text and linted. The script never executes or imports them | SCP-2, SCP-210 |
| Error text that leaks system details | Failure of a `git` call | Information | A failed call gives a short fixed message (`UNDECIDABLE: git status failed under --root`). `has_commit` and `repo_prefix` return a safe value and print nothing. No stack trace in normal use | SCP-107, SCP-108 |
| Hanging `git` call | A broken repository | Availability | Each call has a 60-second timeout | SCP-110 |

## Threat-model trace
| Threat | Where the control is in the diff |
|---|---|
| Command injection, option injection | `has_commit` and `repo_prefix` and `changed_files` in `scripts/aidlc_ste_check.py`: list arguments, no `shell=`, no `os.system`, no `eval` or `exec` (grep of the diff found none) |
| Path traversal | `split_paths` and `changed_files`: the paths are only matched with `startswith` and joined to `root` |
| Untrusted file content | No new read or execute path. `check_file` is unchanged |
| Error text | `has_commit` and `repo_prefix` catch `OSError` and `subprocess.SubprocessError`. `run` prints the fixed message |
| Hanging call | `timeout=60` on both new calls |

The threat model was written in the same session as the code. It was not approved before the code pass, so the trace shows that the diff meets the rows that I wrote. It does not show an independent design review.

## Findings
None. No BLOCKING finding and no ADVISORY finding that the change introduces.

Pre-existing advisory (surface not touched by the diff):
- **AIDLC-SEC-0004 (ADVISORY), pre-existing: yes.** The script runs the linter that the variable `AIDLC_STE_LINTER` names, with `python -I`. Whoever controls the environment of the user can run any Python file. The diff does not touch this code, and the surface is the user's own shell. The control that would settle it is a hash of the linter (SCP-204, integrity of executables) or a decision that the environment is trusted. The user decides: fix, or enter it in `aidlc-docs/known-debt.md` as pending-acceptance.

## Could not be evaluated
N/A: none. All six rows could be judged from the diff.

## Not a finding
- The test code in the diff creates temporary git repositories with `git init`, `git add` and `git commit`. They run in a temporary folder with fixed arguments, so no clause applies. Consider no new clause.
- A project `scripts/` folder is skipped before the first commit. This is a quality risk, not a security risk, and the user accepted it.

## Counts and independence
- 0 blocking, 1 advisory (pre-existing, not touched).
- The same session wrote the code, the threat model and this scan. The independence is weak. The user is the tie-breaker.

## Approval
Approved by human: pending.
