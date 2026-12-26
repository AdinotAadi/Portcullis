---
name: sonar-gate
description: Runs a SonarQube scan and judges the quality gate. Uses the configured server when SONAR_HOST_URL and SONAR_TOKEN are set. Otherwise starts a disposable SonarQube container with Docker, scans, and deletes it. Use when the user invokes /sonar-gate, or says "run SonarQube", "check the quality gate", "scan this with Sonar". Reports PASS, FAIL or NOT RUN. Never fixes code.
argument-hint: "[--base <git ref>] [--project-key <key>]"
disable-model-invocation: true
---

# /sonar-gate

Follow section 3 of `common/quality-gates.md` from the AI-DLC rule-details directory. Use the first existing path of `.aidlc/aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`.

## Steps
1. Run `python scripts/aidlc_sonar_scan.py --dry-run` first. Show the plan to the user: the mode, the scope and the report folder. If the plan uses a disposable container, tell the user that the first run downloads about 1 GB of images. Wait for the user to agree.
2. Run `python scripts/aidlc_sonar_scan.py --base <ref>` for a change, or without `--base` for the whole tree. In a user-level install the script is in `~/.claude/scripts/`.
3. Read `aidlc-docs/operations/sonar/<key>/report.md`. Run `python scripts/aidlc_evidence_scan.py` on it.
4. Report the verdict. Exit 0 is PASS, 1 is FAIL, 3 is NOT RUN.

## Hard rules
- NOT RUN is not a pass. Say so, with the reason from the script.
- If only one of `SONAR_HOST_URL` and `SONAR_TOKEN` is set, stop and ask. Do not unset one yourself.
- Never print the token or the admin password.
- Never fix code. The user decides on every finding.
- Record the commit hash that the report shows. A code change after the scan makes the result stale.
