---
name: break-test
description: Tries to break a change in a sandbox, with the written permission of the owner. It writes abuse cases in the project test framework. It runs them against listed local targets only. It reports what breaks. Use when the user invokes /break-test, or says "try to break this", "attack-test my code" or "active red team on my own code". It needs an authorization record first.
argument-hint: "[<diff range | PR | branch>]"
disable-model-invocation: true
---

# /break-test

Follow `operations/break-test.md` from the AI-DLC rule-details directory. Use the first path that exists in this list: `.aidlc/aidlc-rule-details/`, `.aidlc-rule-details/`, `.kiro/aws-aidlc-rule-details/`, `.amazonq/aws-aidlc-rule-details/`, then `~/.claude/.aidlc-rule-details/`. Use the templates `templates/artifacts/break-test.template.md` and `templates/artifacts/break-test-authorization.template.md` when they are available.

## Standalone use
1. Get the evidence: a PR, a branch, a range such as `main..feature`, or the working tree. Look for the attack paths of the Attack-Path Review.
2. Write the authorization record first. Ask the owner to approve it in the owner's own words. Run `python scripts/aidlc_break_scope_check.py <authorization.md>`. Start only after a pass.
3. Follow the steps of the rule file. Write the report to `aidlc-docs/operations/break-test/<name>/report.md` when an `aidlc-docs/` folder exists. Otherwise present it in chat.

## Hard rules
- Test only the targets in the authorization record. The default is in-process, `localhost` and loopback.
- Write cases as tests with a harmless canary value. Do not use scanners, exploit frameworks or network tools.
- Never edit application code. Write new case files only.
- Pick the case sets from `operations/break-test-catalog.md`. Each case names the file and the function of this repository that it exercises (AB-13).
- Run `python scripts/aidlc_evidence_scan.py` on the report before you present it.
- Never use a real credential, real customer data or a production system.
- Cite a clause ID for every finding. A BLOCKING finding needs a reproduced case and the three lenses of `common/confirm-checks.md`.
- Follow `construction/fix-loop.md` for fixes. One agent at a time, one build at a time.
- The stage runs in one session, so it is not independent. The owner decides.
