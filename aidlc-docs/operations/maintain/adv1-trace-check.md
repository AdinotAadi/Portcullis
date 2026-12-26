# Maintain and Retro: adv1-trace-check

## What worked
- Running the new trace check on this change's own documents found three real defects before release. They were fixed test-first.
- The red checkpoint caught each defect before the fix.

## What to improve
- Python code with escape sequences in a shell heredoc failed twice. Use a patch script written with the Write tool.
- The governance guard blocks a direct `git commit` without a ticket key. Use the home-folder commit script, as the user exception allows.

## Debt and actions
- ADV-2 (AIDLC-SEC-0004, vendored linter found under `--root`): open advisory, pre-existing. The user decides: fix or accept as known debt.
- Setext headings are not read by the trace check. Not needed now.
- ADV-1: closed.
