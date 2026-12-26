/**
 * The optional `karma-browser` of an app's `component:` / `unit:` block.
 *
 *   npx tsx --test src/karma-browser.test.ts
 *
 * An app whose stylesheet hides an aside below 1200 px needs a 1920×1080
 * custom launcher; `ng test --browsers=ChromeHeadless` was hard-coded. The
 * default stays ChromeHeadless; a custom launcher lives in the app's karma
 * config, so preflight WARNS (never fails) when it is not declared there —
 * the same treatment as the Karma `proxies` check.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DEFAULT_KARMA_BROWSER, inspectKarmaLauncher, karmaBrowserOf, karmaLauncherSnippet } from "./api-auth.js";
import { karmaBrowserFor } from "./karma-run.js";
import { runPreflight } from "./preflight.js";

function app(opts: { block?: string[]; karma?: string; suite?: "component" | "unit" }): { root: string; config: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-kb-"));
  fs.writeFileSync(
    path.join(root, "angular.json"),
    JSON.stringify({
      projects: {
        App: {
          architect: {
            test: {
              builder: "@angular-devkit/build-angular:karma",
              options: { karmaConfig: "karma.conf.js" },
              configurations: { "qalc-staged": { main: "src/test-qalc.ts" } },
            },
          },
        },
      },
    }),
  );
  fs.writeFileSync(path.join(root, "karma.conf.js"), opts.karma ?? "module.exports = function (config) { config.set({ browsers: ['Chrome'] }); };");
  const config = path.join(root, "qa-pipeline.config.yaml");
  fs.writeFileSync(
    config,
    [
      "apps:",
      "  t-app:",
      "    short: tapp",
      `    root: ${root.replace(/\\/g, "/")}`,
      `    ${opts.suite ?? "component"}:`,
      "      stack: angular",
      ...(opts.block ?? []),
    ].join("\n"),
  );
  return { root, config };
}

const QALC_LAUNCHER = `module.exports = function (config) {
  config.set({
    browsers: ['Chrome'],
    customLaunchers: {
      ChromeHeadlessQalc: { base: 'ChromeHeadless', flags: ['--window-size=1920,1080'] },
    },
  });
};`;

test("karmaBrowserOf: absent is the default; a name is configured; anything else is an error", () => {
  assert.deepEqual(karmaBrowserOf({ stack: "angular" }), { browser: DEFAULT_KARMA_BROWSER, configured: false });
  assert.equal(DEFAULT_KARMA_BROWSER, "ChromeHeadless");
  assert.deepEqual(karmaBrowserOf(undefined), { browser: "ChromeHeadless", configured: false });
  assert.deepEqual(karmaBrowserOf({ "karma-browser": "ChromeHeadlessQalc" }), { browser: "ChromeHeadlessQalc", configured: true });
  assert.ok("error" in karmaBrowserOf({ "karma-browser": "Chrome --no-sandbox" }));
  assert.ok("error" in karmaBrowserOf({ "karma-browser": 3 }));
});

test("inspectKarmaLauncher: built-ins pass; a custom launcher must be declared in customLaunchers", () => {
  const plain = app({});
  assert.equal(inspectKarmaLauncher(plain.root, "qalc-staged", "ChromeHeadless").ok, true);
  const missing = inspectKarmaLauncher(plain.root, "qalc-staged", "ChromeHeadlessQalc");
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /no `customLaunchers`/);
  assert.equal(missing.snippet, karmaLauncherSnippet("ChromeHeadlessQalc"));
  assert.match(missing.snippet, /--window-size=1920,1080/);

  const declared = app({ karma: QALC_LAUNCHER });
  assert.equal(inspectKarmaLauncher(declared.root, "qalc-staged", "ChromeHeadlessQalc").ok, true);
  const other = inspectKarmaLauncher(declared.root, "qalc-staged", "ChromeHeadlessWide");
  assert.equal(other.ok, false);
  assert.match(other.detail, /none is named ChromeHeadlessWide/);

  const commented = app({ karma: "module.exports = (c) => c.set({ customLaunchers: {} /* ChromeHeadlessQalc: {} */ });" });
  assert.equal(inspectKarmaLauncher(commented.root, "qalc-staged", "ChromeHeadlessQalc").ok, false, "a commented-out entry is not a declaration");
  for (const a of [plain, declared, commented]) fs.rmSync(a.root, { recursive: true, force: true });
});

test("karmaBrowserFor reads the suite block of the app whose root is the run's root", async () => {
  const a = app({ block: ["      karma-browser: ChromeHeadlessQalc"] });
  assert.deepEqual(await karmaBrowserFor(a.root, null, a.config, "component"), { browser: "ChromeHeadlessQalc", configured: true });
  assert.deepEqual(await karmaBrowserFor(a.root, null, a.config, "unit"), { browser: "ChromeHeadless", configured: false }, "per suite");
  assert.deepEqual(await karmaBrowserFor(path.join(a.root, "elsewhere"), null, a.config, "component"), { browser: "ChromeHeadless", configured: false });
  const u = app({ suite: "unit", block: ["      karma-browser: FirefoxHeadless"] });
  assert.deepEqual(await karmaBrowserFor(u.root, "t-app", u.config, "unit"), { browser: "FirefoxHeadless", configured: true });
  for (const x of [a, u]) fs.rmSync(x.root, { recursive: true, force: true });
});

test("preflight karma-browser: warns (never fails) when the launcher is undeclared", async () => {
  const run = (a: { root: string; config: string }, suite: "component" | "automation" = "component") =>
    runPreflight({ root: a.root, config: a.config, app: "t-app", suite, timeoutMs: 1000 });
  const check = (r: Awaited<ReturnType<typeof run>>) => r.checks.find((c) => c.check === "karma-browser");

  const missing = app({ block: ["      karma-browser: ChromeHeadlessQalc"] });
  const w = check(await run(missing))!;
  assert.equal(w.status, "warn");
  assert.match(w.detail, /ChromeHeadlessQalc/);
  assert.equal(w.data?.["snippet"], karmaLauncherSnippet("ChromeHeadlessQalc"));

  const declared = app({ block: ["      karma-browser: ChromeHeadlessQalc"], karma: QALC_LAUNCHER });
  assert.equal(check(await run(declared))?.status, "pass");

  const unset = app({});
  const d = check(await run(unset))!;
  assert.equal(d.status, "pass");
  assert.match(d.detail, /launches ChromeHeadless/);
  assert.equal(check(await run(unset, "automation"))?.status ?? "skip", "skip");
  for (const a of [missing, declared, unset]) fs.rmSync(a.root, { recursive: true, force: true });
});
