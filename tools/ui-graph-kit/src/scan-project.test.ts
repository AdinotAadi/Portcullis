/**
 * `ui:scan` (G37 / S9c) and the predicates that read its output.
 *
 * Built on throwaway app dirs: a manifest, runner configs, a tsconfig chain
 * with comments, an angular.json, env templates and a handful of test files.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { envNames, parseJsonc, readProjectScan, scanProject, writeProjectScan } from "./scan-project.js";
import { buildPredicateContext, configMatches, depMatches, envMatches, fileExists } from "./predicates.js";

function write(root: string, rel: string, text: string) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, "utf8");
}

function fixture(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-scan-"));
  write(
    root,
    "package.json",
    JSON.stringify({
      name: "demo-app",
      scripts: { build: "ng build", test: "ng test", "e2e:qalc": "playwright test -c e2e/qalc", lint: "eslint ." },
      dependencies: { "@angular/core": "17.3.0", "face-api.js": "0.22.2" },
      devDependencies: { karma: "6.4.2", "@playwright/test": "1.55.0", vitest: "3.2.4" },
    }),
  );
  write(root, "karma.conf.js", "module.exports = () => {};\n");
  write(root, "vitest.config.ts", "export default {};\n");
  write(root, "e2e/qalc/playwright.config.ts", "export default {};\n");
  write(
    root,
    "tsconfig.base.json",
    `{
  // base aliases
  "compilerOptions": { "baseUrl": ".", "paths": { "@core/*": ["src/app/core/*"], "@env": ["src/environments/environment"], }, },
}`,
  );
  write(
    root,
    "tsconfig.json",
    `/* root */ { "extends": "./tsconfig.base.json", "compilerOptions": { "paths": { "@core/*": ["src/core/*"], "@shared/*": ["src/shared/*"] } } }`,
  );
  write(
    root,
    "angular.json",
    JSON.stringify({
      projects: {
        websm: {
          root: "",
          sourceRoot: "src",
          projectType: "application",
          prefix: "app",
          architect: {
            test: { builder: "@angular-devkit/build-angular:karma", options: { karmaConfig: "karma.conf.js", main: "src/test.ts" } },
          },
        },
      },
    }),
  );
  write(root, "src/test.ts", "// karma entry\n");
  write(root, ".env.example", "E2E_BASE_URL=https://qa.example.test\nexport E2E_PASSWORD=hunter2-example\n# COMMENTED=1\nRECAPTCHA_SITE_KEY=abc\n");
  write(root, ".env.local.template", "API_TOKEN=\n");
  write(root, ".env", "REAL_SECRET_NAME=do-not-read\n");
  write(root, "src/app/a.component.spec.ts", "");
  write(root, "src/app/b.service.spec.ts", "");
  write(root, "src/app/__tests__/c.test.tsx", "");
  write(root, "e2e/qalc/specs/login.spec.ts", "");
  write(root, "node_modules/pkg/x.spec.ts", "");
  write(root, "dist/y.spec.ts", "");
  return root;
}

test("scanProject: manifest, runners, tsconfig chain, angular, env names, test counts", () => {
  const root = fixture();
  const s = scanProject(root);
  assert.equal(s.schema, "qalc.project-scan/1");
  assert.equal(s.app, "demo-app");
  assert.equal(s.deps["face-api.js"], "0.22.2");
  assert.equal(s.devDeps["@playwright/test"], "1.55.0");
  assert.deepEqual(Object.keys(s.testScripts).sort(), ["e2e:qalc", "test"]);

  assert.deepEqual(s.runners.karma, { version: "6.4.2", configs: ["karma.conf.js"] });
  assert.deepEqual(s.runners.vitest.configs, ["vitest.config.ts"]);
  assert.deepEqual(s.runners.playwright, { version: "1.55.0", configs: ["e2e/qalc/playwright.config.ts"] });
  assert.equal(s.runners.jest.version, null);

  // Child wins over the extended base; base-only aliases survive.
  assert.deepEqual(s.configs.tsconfigPaths["@core/*"], ["src/core/*"]);
  assert.deepEqual(s.configs.tsconfigPaths["@env"], ["src/environments/environment"]);
  assert.deepEqual(s.configs.tsconfigPaths["@shared/*"], ["src/shared/*"]);
  assert.equal(s.configs.baseUrl, ".");
  assert.deepEqual(s.configs.tsconfig, ["tsconfig.base.json", "tsconfig.json"]);

  assert.equal(s.angular?.projects.length, 1);
  assert.deepEqual(s.angular?.projects[0], {
    name: "websm",
    root: "",
    sourceRoot: "src",
    projectType: "application",
    prefix: "app",
    testBuilder: "@angular-devkit/build-angular:karma",
    testConfig: "karma.conf.js",
    e2eBuilder: null,
  });

  // node_modules and dist are never counted.
  assert.equal(s.tests.total, 4);
  const count = (p: string) => s.tests.patterns.find((x) => x.pattern === p)?.count;
  assert.equal(count("*.spec.ts"), 3);
  assert.equal(count("__tests__/**"), 1);
  assert.deepEqual(s.tests.dirs, { src: 3, e2e: 1 });

  assert.ok(s.files.includes("src/test.ts"), "a karma entry file is inventoried");
  assert.ok(s.files.includes("angular.json"));
});

test("scanProject: env templates yield NAMES only — no value, and a real .env is never read", () => {
  const root = fixture();
  const s = scanProject(root);
  assert.deepEqual(s.env.files, [".env.example", ".env.local.template"]);
  assert.deepEqual(s.env.declared, ["API_TOKEN", "E2E_BASE_URL", "E2E_PASSWORD", "RECAPTCHA_SITE_KEY"]);
  const json = JSON.stringify(s);
  assert.ok(!json.includes("hunter2"), "a template value leaked into the scan");
  assert.ok(!json.includes("qa.example.test"), "a template value leaked into the scan");
  assert.ok(!json.includes("REAL_SECRET_NAME"), "the real .env was read");
});

test("parseJsonc / envNames helpers", () => {
  assert.deepEqual(parseJsonc(`{ "a": "http://x//y", /* c */ "b": [1,2,], }`), { a: "http://x//y", b: [1, 2] });
  assert.deepEqual(envNames("A=1\n  export B = 2\n#C=3\nnot a line\nD.E=x"), ["A", "B", "D.E"]);
});

test("write/read round-trip; a foreign file reads as null", () => {
  const root = fixture();
  const out = path.join(root, "ui-graph-out");
  const file = writeProjectScan(out, scanProject(root));
  assert.equal(path.basename(file), "project-scan.json");
  assert.equal(readProjectScan(out)?.app, "demo-app");
  fs.writeFileSync(file, JSON.stringify({ schema: "other" }));
  assert.equal(readProjectScan(out), null);
});

test("predicates answer from project-scan.json when present", () => {
  const root = fixture();
  const out = path.join(root, "ui-graph-out");
  writeProjectScan(out, scanProject(root));
  // Change the manifest AFTER the scan: the scan is what dep: must answer from.
  write(root, "package.json", JSON.stringify({ dependencies: { "late-dep": "1.0.0" } }));
  const ctx = buildPredicateContext(root, [], { outDir: out });
  assert.ok(ctx.scan);
  assert.deepEqual(depMatches(ctx, "face-api.js"), ["face-api.js"]);
  assert.deepEqual(depMatches(ctx, "late-dep"), []);

  assert.deepEqual(configMatches(ctx, "karma"), ["karma.conf.js"]);
  assert.deepEqual(configMatches(ctx, "playwright|jest"), ["e2e/qalc/playwright.config.ts"]);
  assert.deepEqual(configMatches(ctx, "angular"), ["angular.json"]);
  assert.deepEqual(configMatches(ctx, "tsconfigPaths").sort(), ["@core/*", "@env", "@shared/*"]);

  assert.equal(fileExists(ctx, "src/test.ts"), true);
  assert.equal(fileExists(ctx, "e2e/qalc/*.config.ts"), true);
  // Not in the scan's inventory, but on disk: the disk still answers.
  write(root, "e2e/qalc/support/unique.ts", "");
  assert.equal(fileExists(ctx, "e2e/qalc/support/unique.ts"), true);
  assert.equal(fileExists(ctx, "nope.ts"), false);

  const env = envMatches(ctx, "E2E_*|*CAPTCHA*", { E2E_ROLE: "x", EMPTY_ONE: "" });
  assert.deepEqual(env.declared, ["E2E_BASE_URL", "E2E_PASSWORD", "RECAPTCHA_SITE_KEY"]);
  assert.deepEqual(env.set, ["E2E_ROLE"]);
});

test("predicates keep their pre-scan behaviour when there is no project-scan.json", () => {
  const root = fixture();
  const ctx = buildPredicateContext(root, ["useCamera"]);
  assert.equal(ctx.scan, null);
  assert.deepEqual(depMatches(ctx, "@playwright/test"), ["@playwright/test"], "package.json is read directly");
  assert.equal(fileExists(ctx, "src/test.ts"), true);
  // Root-only, conventional names — never a tree walk.
  assert.deepEqual(configMatches(ctx, "karma|vitest"), ["karma.conf.js", "vitest.config.ts"]);
  assert.deepEqual(configMatches(ctx, "playwright"), [], "a nested config is not found without a scan");
  assert.deepEqual(envMatches(ctx, "E2E_*", {}).declared, []);
  // An explicit null ignores a scan on disk.
  writeProjectScan(path.join(root, "ui-graph-out"), scanProject(root));
  assert.equal(buildPredicateContext(root, [], { scan: null }).scan, null);
});
