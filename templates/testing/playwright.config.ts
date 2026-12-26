/**
 * QALC automation-suite Playwright config — TEMPLATE.
 *
 * Copy to `<app>/<spec-dir>/playwright.config.ts` (the `spec-dir` your app
 * declares in qa-pipeline.config.yaml, e.g. `e2e/qalc/`) and edit the marked
 * lines. `ui:run` is invoked with `--config <spec-dir>/playwright.config.ts`,
 * so this file — not the app's own Playwright config, if it has one — is what
 * governs a QALC run.
 *
 * WHY QALC SHIPS ITS OWN CONFIG RATHER THAN REUSING THE APP'S
 * -----------------------------------------------------------
 * A QALC run must not inherit an app config's `webServer`, its retries, or its
 * reporter. Three of those would corrupt the evidence:
 *
 *  - `webServer` would START something. Infrastructure is gated and never
 *    auto-started — the human launches the environment, the pipeline never does.
 *  - `retries` would let a flaky pass overwrite a real failure, and triage has
 *    no way to tell a retried pass from a first-attempt one. Runs are single-shot.
 *  - the JSON reporter is how `ui:run` reads results at all.
 */

import { defineConfig, devices } from "@playwright/test";

/**
 * The target. `E2E_BASE_URL` is collected at the intake step (SKILL.md Step 3)
 * and lives only in the environment — never commit a URL for a real tenant here.
 */
const baseURL = process.env.E2E_BASE_URL;
if (!baseURL) {
  throw new Error(
    "E2E_BASE_URL is unset. QALC collects it at intake before preflight; " +
      "a run against a guessed target proves nothing about the intended one.",
  );
}

export default defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.ts$/,

  // Single-shot. A retried pass is not evidence, and triage cannot distinguish
  // it from a first-attempt pass. `ui:run` records `retriesConfigured` and a
  // non-zero value invalidates a run's `runtime-proven` claim.
  retries: 0,

  // Parallel across files is fine; within a file, order can be load-bearing.
  fullyParallel: false,
  workers: process.env.CI ? 1 : undefined,

  // `ui:run` parses the JSON reporter. Keep it. `list` is for the human watching.
  reporter: [["list"], ["json", { outputFile: "../../ui-graph-out/pw-report.json" }]],

  // NEVER add `webServer`. Infrastructure is gated (ACCEPTANCE B6): the human
  // starts the environment, the pipeline verifies it is reachable at preflight.

  use: {
    baseURL,

    // Evidence, not decoration — the triager reads these before judging.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",

    // EDIT: set true only when preflight reported UNABLE_TO_VERIFY_LEAF_SIGNATURE
    // for your QA host AND the human chose this over NODE_EXTRA_CA_CERTS.
    // Leave false for any host with a verifiable chain.
    ignoreHTTPSErrors: false,

    actionTimeout: 15_000,
    navigationTimeout: 30_000,

    // Pinned so a date, number or currency the app renders is the same on
    // every machine (G17). Without these, an assertion on "01/10/2026" passes
    // on one laptop and fails on the next — a flake triage cannot explain.
    // The QA backend's own timezone is the environment's business, not this file's.
    locale: process.env.E2E_LOCALE ?? "en-US",
    timezoneId: process.env.E2E_TIMEZONE ?? "UTC",
  },

  timeout: 60_000,
  expect: { timeout: 10_000 },

  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
