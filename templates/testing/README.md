# Test templates (optional, copied into a project on request)

Starter files for Playwright end-to-end tests and for unit and component tests. Nothing here is loaded by the harness at workflow start; copy what a project needs when Code Generation or Build and Test calls for it (see `construction/test-suites.md` for the three-suite model and `construction/test-first.md` for the order of work).

Adapted from the qalc kit. The harness never runs these; it only hands them to you.

## Contents

| Path | Use | Suite |
|---|---|---|
| `playwright.config.ts` | Playwright config with trace and reporter settings | automation |
| `auth.setup.ts` | Logs in once per role and saves storage state. Credential values come from environment variables only | automation |
| `provisioner.example.ts` | Example of provisioning test data before a run | automation |
| `trace.fixture.ts` | Fixture that records which UI elements a test really touched, the input for runtime-proven coverage (`construction/honest-coverage.md`) | automation |
| `BaseE2ETest.java.md` | Reference for a Java/TestNG base class with the same tracing idea | automation |
| `support/api.ts`, `cleanup.ts`, `contract.ts` | API calls, leftover test-data cleanup, contract checks | automation |
| `support/clock.ts`, `unique.ts` | Controlled time and unique names | all |
| `support/mailbox.ts`, `totp.ts` | Reading a test inbox, generating one-time codes | automation |
| `support/clipboard.ts`, `media.ts`, `pdf.ts`, `print.ts` | Browser capabilities that are awkward to test | automation |
| `conventions/unit-conventions.template.md` | Rules for pure-module tests | unit |
| `conventions/component-conventions.template.md` | Rules for rendered-component tests (real user events, not synthetic ones) | component |
| `conventions/qa-conventions.template.md` | Rules for whole-app tests | automation |

## Rules that travel with these files

- Credential values are never written into a file; use environment variable names only.
- A retried pass is not evidence (`construction/failure-triage.md`).
- Test data created by a run carries a recognizable prefix so the cleanup helper can sweep it. The files use `qalc-` as that prefix: rename it in one place when you adopt them.
- Tests are authored from a self-contained packet, not from application source (`construction/packet-only-discipline.md`).

## Adopting

1. Copy the files you need into the project's test folder.
2. Rename the data prefix, fill in the base URL and role names, and record the choices in `aidlc-docs/project-profile.md`.
3. If you also use `tools/ui-graph-kit/`, its `install.mjs` copies the relevant templates into the app for you.
