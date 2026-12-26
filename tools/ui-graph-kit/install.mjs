/**
 * Drop the kit into a target repo.
 *
 *   node install.mjs ../path/to/app
 *
 * Copies `src/` to <target>/scripts/ui-graph/, adds the npm scripts, and prints
 * the two integration snippets. Never overwrites a file it did not write, and
 * never touches application source — only additive.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Harness layout: the shared test templates live in <harness>/templates/testing, two levels up.
// A kit-local templates/ folder still wins if someone adds one.
const TEMPLATES = fs.existsSync(path.join(HERE, "templates"))
  ? path.join(HERE, "templates")
  : path.join(HERE, "..", "..", "templates", "testing");
const target = process.argv[2];

if (!target) {
  console.error("usage: node install.mjs <path-to-app-root>");
  process.exit(1);
}
const root = path.resolve(target);
if (!fs.existsSync(path.join(root, "package.json"))) {
  console.error(`[kit] ${root} has no package.json — is that the app root?`);
  process.exit(1);
}

const dest = path.join(root, "scripts", "ui-graph");
fs.mkdirSync(path.join(dest, "tracer"), { recursive: true });

// The kit's OWN tests are node:test files and must never be vendored. The app
// collects `scripts/**` under its default vitest glob, so a copied `*.test.ts`
// is loaded by vitest, finds no vitest suite, and fails the app's `npm test` —
// three red suites that belong to the kit, in a repo whose own 26 tests pass.
// That breaks the one invariant the developer actually feels.
const isKitTest = (f) => /\.test\.[cm]?[jt]sx?$/.test(f);

let copied = 0;
let skipped = 0;
for (const f of fs.readdirSync(path.join(HERE, "src"))) {
  const from = path.join(HERE, "src", f);
  if (fs.statSync(from).isDirectory()) continue;
  if (isKitTest(f)) {
    skipped++;
    continue;
  }
  fs.copyFileSync(from, path.join(dest, f));
  copied++;
}

// A previous install may have vendored them before this rule existed; remove
// those, or the fix only helps repos that never installed the older kit.
for (const f of fs.existsSync(dest) ? fs.readdirSync(dest) : []) {
  if (!isKitTest(f)) continue;
  fs.rmSync(path.join(dest, f), { force: true });
  skipped++;
}
fs.copyFileSync(
  path.join(HERE, "src", "tracer", "recorder.js"),
  path.join(dest, "tracer", "recorder.js"),
);
copied++;

// Test-support templates (mailbox/totp helpers) — the installed copy performs
// setup work itself, so it must carry the files it writes.
const supportSrc = path.join(TEMPLATES, "support");
if (fs.existsSync(supportSrc)) {
  const supportDest = path.join(dest, "templates", "support");
  fs.mkdirSync(supportDest, { recursive: true });
  for (const f of fs.readdirSync(supportSrc)) {
    fs.copyFileSync(path.join(supportSrc, f), path.join(supportDest, f));
    copied++;
  }
}
// Every other template the agents actually require at runtime. These used to
// be printed as advice at the end of the install ("copy templates/trace.fixture.ts
// into your e2e fixtures") and were therefore routinely not copied — the
// automation transcriber HALTs without the trace fixture, and a spec that lacks
// it records no runtime evidence at all. Advice is not installation.
//
// Copied beside the CLIs, never over an existing file: once an app has edited
// its own copy, a re-install must not silently revert it.
const templateDest = path.join(dest, "templates");
fs.mkdirSync(templateDest, { recursive: true });
for (const f of [
  "trace.fixture.ts",
  // Shipped because a run needs it and advice is not installation —
  // the same reasoning that moved trace.fixture.ts here.
  "playwright.config.ts",
  "provisioner.example.ts",
  "BaseE2ETest.java.md",
]) {
  const from = path.join(TEMPLATES, f);
  const to = path.join(templateDest, f);
  if (!fs.existsSync(from) || fs.existsSync(to)) continue;
  fs.copyFileSync(from, to);
  copied++;
}

for (const [src, out] of [
  ["docs-graph.md", "README.md"],
  ["docs-coverage.md", "README-coverage.md"],
])
  fs.copyFileSync(path.join(HERE, src), path.join(dest, out));

// The setup catalogue as DATA (G36). Without it an installed copy evaluates
// only the coded recipes and says so — the 31 catalogue items with no detector
// would silently vanish instead of surfacing as `unknown` gate questions.
{
  const catalogue = path.join(HERE, "..", "contracts", "test-setup-catalogue.json");
  if (fs.existsSync(catalogue)) {
    fs.mkdirSync(path.join(dest, "contracts"), { recursive: true });
    fs.copyFileSync(catalogue, path.join(dest, "contracts", "test-setup-catalogue.json"));
    copied++;
  }
}

// npm scripts — added only when absent, so local edits survive a re-install.
const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.scripts ??= {};
const wanted = {
  "ui:graph": "tsx scripts/ui-graph/index.ts",
  "ui:coverage": "tsx scripts/ui-graph/coverage.ts",
  "ui:testids": "tsx scripts/ui-graph/add-testids.ts",
  // The Angular equivalent. Templates, not JSX; preview by default.
  "ui:ng-testids": "tsx scripts/ui-graph/ng-testids.ts",
  "ui:backlog": "tsx scripts/ui-graph/backlog.ts",
  "ui:preflight": "tsx scripts/ui-graph/preflight.ts",
  "ui:run": "tsx scripts/ui-graph/run.ts",
  "ui:coverage-diff": "tsx scripts/ui-graph/coverage-diff.ts",
  "ui:data-needs": "tsx scripts/ui-graph/data-needs.ts",
  // Stage 0. The fields only a human can supply, listed once instead of
  // discovered one preflight failure at a time.
  "ui:intake": "tsx scripts/ui-graph/intake.ts",
  "ui:provision": "tsx scripts/ui-graph/provision.ts",
  "ui:test-setup": "tsx scripts/ui-graph/test-setup.ts",
  // The two jsdom executors. One module, `--suite` selects the vocabulary.
  "ui:module-backlog": "tsx scripts/ui-graph/module-backlog.ts",
  "ui:component-backlog": "tsx scripts/ui-graph/component-backlog.ts",
  "ui:component-coverage": "tsx scripts/ui-graph/component-coverage.ts",
  "ui:unit-coverage": "tsx scripts/ui-graph/unit-coverage.ts",
  "ui:unit-run": "tsx scripts/ui-graph/vitest-run.ts --suite unit",
  "ui:component-run": "tsx scripts/ui-graph/vitest-run.ts --suite component",
  // The Angular executor. Same `results.json` shape as vitest-run.ts; the
  // difference is Karma driving a real headless Chrome instead of jsdom.
  "ui:karma-run": "tsx scripts/ui-graph/karma-run.ts --suite unit",
  // Angular COMPONENT suite: same Karma target, filed as component evidence.
  // A separate entry because `arg()` reads the FIRST --suite, so appending
  // `-- --suite component` to ui:karma-run would still run as unit.
  "ui:karma-component-run": "tsx scripts/ui-graph/karma-run.ts --suite component",
  // Component live mode for a cookie-session + app-minted-header API
  // (`api-auth.mode: session-broker`): logs in, harvests, proxies. `--probe` checks it once.
  "ui:session-broker": "tsx scripts/ui-graph/session-broker.ts",
  // Backend API contracts (Wave 4): --needed | --stamp | (check).
  "ui:api-contracts": "tsx scripts/ui-graph/api-contracts.ts",
  // Leftover qalc- test data (G28). DRY RUN unless --apply.
  "ui:sweep": "tsx scripts/ui-graph/sweep.ts",
  // Run ledger (S8): design-attempt budget, verdict history, quarantine age.
  "ui:ledger": "tsx scripts/ui-graph/ledger.ts",
  // Stage 7b confirm (decision 66): prep keys and clusters the failures, select picks the judge budget.
  "ui:confirm": "tsx scripts/ui-graph/confirm.ts",
  // Source grant (decision 69): builds the explicit list of source files a reviewer of one case may read, never audit-mode.
  "ui:source-grant": "tsx scripts/ui-graph/source-grant.ts",
  // Stage 8 for the unit suite (S9a / T3.6b): per-target verdict, self-mock and per-§5.4-row attribution.
  "ui:unit-coverage-diff": "tsx scripts/ui-graph/unit-coverage-diff.ts",
  // Run facts fed back to packets as CONTEXT, never an oracle (S6).
  "ui:observed-facts": "tsx scripts/ui-graph/observed-facts.ts",
  // Phase 0 project scan (G37 / T2.1): deps, runners, aliases, test inventory, env NAMES.
  "ui:scan": "tsx scripts/ui-graph/scan-project.ts",
  // Stage 5 gate: specs whose declared setup is not `active` are held, not transcribed (G38).
  "ui:setup-hold": "tsx scripts/ui-graph/setup-hold.ts",
  // Stage 7. It existed and was registered nowhere, so the final stage of every
  // run was prose typed into a chat rather than an artifact anyone could diff.
  "ui:report": "tsx scripts/ui-graph/report.ts",
  "ui:dashboard": "tsx scripts/ui-graph/dashboard.ts",
  // Stage 9, unit/component only: the rename that moves a staged file into the
  // app's collected tree. Refuses anything short of executed-green.
  "ui:promote": "tsx scripts/ui-graph/promote.ts",
  // One-time migration under a human gate: re-stamp component tests whose packet
  // changed in §5.11 alone, after proving it by reconstruction. --dry-run first.
  "ui:rehash": "tsx scripts/ui-graph/rehash.ts",
  // Before Gate B: the mechanical checks a test-spec must pass (question
  // count, §5.11 never in an assertion, cited answers hash-tracked).
  "ui:spec-check": "tsx scripts/ui-graph/spec-check.ts",
};
const added = [];
for (const [k, v] of Object.entries(wanted))
  if (!pkg.scripts[k]) {
    pkg.scripts[k] = v;
    added.push(k);
  }
if (added.length) fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");

console.log(
  `[kit] copied ${copied} files to ${path.relative(root, dest)}` +
    (skipped ? ` (${skipped} kit test file(s) skipped/removed — they are node:test, not vitest)` : ""),
);
console.log(`[kit] npm scripts ${added.length ? "added: " + added.join(", ") : "already present"}`);
console.log(`
Next:
  npm i -D tsx typescript        # if not already present
  npm run ui:graph               # build the graph  -> ui-graph-out/ui-graph.html
                                 #   (+ unit-graph.html, component-graph.html)
  npm run ui:dashboard           # QA dashboard: every component, every lane -> qa-dashboard.html
  npm run ui:testids             # preview data-testid backlog (add --write to apply)
  npm run ui:coverage            # measure E2E coverage, overlays it on the graph

To record runtime traces, wire ONE of:
  - TypeScript specs: copy templates/trace.fixture.ts into your e2e fixtures and
    import { test } from it instead of @playwright/test
  - Java/TestNG:      see templates/BaseE2ETest.java.md
`);
