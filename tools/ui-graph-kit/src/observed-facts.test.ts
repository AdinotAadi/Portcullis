/**
 * S6 — facts observed in runs, fed back as context (never an oracle).
 *
 *   npx tsx --test src/observed-facts.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  collectObservedFacts,
  idFromFileName,
  readObservedFacts,
  refreshObservedFacts,
  renderObservedBlock,
  OBSERVED_NOTE,
  confirmedLabel,
} from "./observed-facts.js";

const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "qalc-obs-"));
function write(root: string, rel: string, text: string): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text, "utf8");
}
const prov = (id: string) => `/** qalc-provenance\n *  packet: ${id}\n *  packet-hash: h\n */\n`;

test("idFromFileName follows the staged / promoted naming convention", () => {
  assert.equal(idFromFileName("src/x/saas.lib.api.staged.ts"), "saas.lib.api");
  assert.equal(idFromFileName("a/saas.pages.X.test.tsx"), "saas.pages.X");
  assert.equal(idFromFileName("websm.login.spec.ts"), "websm.login");
  assert.equal(idFromFileName("helpers.ts"), null);
});

test("absent runs: nothing collected, nothing written, no block", () => {
  const root = tmp();
  const facts = refreshObservedFacts({ root, qaOut: path.join(root, "ui-graph-out") });
  assert.equal(facts.size, 0);
  assert.equal(fs.existsSync(path.join(root, "ui-graph-out", "qa", "observed")), false);
  assert.deepEqual(renderObservedBlock(null), []);
});

test("results are tied to packets by provenance (and by name when the file is gone); api statuses and triage collected", () => {
  const root = tmp();
  const qaOut = path.join(root, "ui-graph-out");
  // The file's header names the packet — not its filename.
  write(root, "src/t/renamed.staged.ts", prov("app.real.id"));
  write(root, "e2e/qalc/app.login.spec.ts", prov("app.login"));
  write(root, "runs/20260929-0900-app-unit/results.json", JSON.stringify({
    tool: "ui:unit-run", suite: "unit",
    tests: [
      { file: "src/t/renamed.staged.ts", status: "passed" },
      { file: "src/t/renamed.staged.ts", status: "failed" },
      { file: "src/gone/app.old.id.staged.ts", status: "passed" },
    ],
  }));
  write(root, "runs/20260930-1000-app-unit/results.json", JSON.stringify({
    tool: "ui:unit-run", suite: "unit", run: { started: "2026-09-30T10:00:00.000Z" },
    tests: [{ file: "src/t/renamed.staged.ts", status: "passed" }],
  }));
  // Playwright reports testDir-relative names: found through searchDirs.
  write(root, "ui-graph-out/runs/20260930-auto/results.json", JSON.stringify({
    tool: "ui:run", suite: "automation",
    tests: [
      { file: "app.login.spec.ts", status: "passed", annotations: [{ type: "qalc-api", description: "api:POST:/api/login|200|schema-ok" }] },
      { file: "app.login.spec.ts", status: "failed", annotations: [{ type: "qalc-api", description: "api:POST:/api/login|401|schema-ok" }, { type: "other", description: "x" }] },
    ],
  }));
  write(root, "runs/20260930-1000-app-unit/triage/verdicts.json", JSON.stringify({
    verdicts: [{ file: "src/t/renamed.staged.ts", verdict: "product-bug" }, { nothing: true }],
  }));
  write(root, "runs/20260930-1000-app-unit/triage/broken.json", "{not json");

  const facts = collectObservedFacts({ root, qaOut, searchDirs: ["e2e/qalc"] });
  assert.deepEqual([...facts.keys()].sort(), ["app.login", "app.old.id", "app.real.id"]);

  const real = facts.get("app.real.id")!;
  assert.equal(real.note, OBSERVED_NOTE);
  assert.equal(real.totals.runs, 2);
  assert.deepEqual(real.totals, { runs: 2, passed: 2, failed: 1, skipped: 0 });
  assert.equal(real.last!.run, "20260930-1000-app-unit");
  assert.equal(real.last!.date, "2026-09-30T10:00:00.000Z");
  assert.equal(real.runs[0].date, "2026-09-29T09:00", "date read off the run directory name");
  assert.deepEqual(real.triage, { "product-bug": 1 });
  assert.deepEqual(real.idFrom, ["provenance"]);

  assert.deepEqual(facts.get("app.old.id")!.idFrom, ["filename"]);
  assert.deepEqual(facts.get("app.login")!.endpoints, { "api:POST:/api/login": ["200", "401"] });

  refreshObservedFacts({ root, qaOut, searchDirs: ["e2e/qalc"] });
  const back = readObservedFacts(qaOut, "app.login")!;
  assert.deepEqual(back.endpoints, { "api:POST:/api/login": ["200", "401"] });

  const block = renderObservedBlock(back).join("\n");
  assert.match(block, /^### Observed in runs — context, NOT an oracle$/m);
  assert.match(block, /\*\*Never assertable\.\*\*/);
  assert.match(block, /`api:POST:\/api\/login` → `200`, `401`/);
  assert.equal(renderObservedBlock(back).join("\n"), block, "deterministic");
  assert.match(renderObservedBlock(facts.get("app.old.id")).join("\n"), /by file NAME only/);
});

// ===========================================================================
// The confirm tally (decision 66) replaces a run's triage verdicts
// ===========================================================================

/** Planted in every sealed file. It must never reach a designer (gate-policy §5 invariant 10). */
const CANARY = "CANARY-SRC-7f3a";

const trow = (key: string, target: string, outcome: string, over: Record<string, unknown> = {}) => ({
  key, target, cluster: null, status: "case", votes: {}, outcome, confidence: null, cause_located: false,
  triage: "none", triage_verdict: null, veto: null, needs_gate: false, gate: null, settled: null,
  inherited_from: null, known_issue: null, missing_lenses: [], invalid: [], ...over,
});

function confirmedRoot(): { root: string; qaOut: string } {
  const root = tmp();
  const qaOut = path.join(root, "ui-graph-out");
  write(root, "src/t/app.t.staged.ts", prov("app.t"));
  // Run 1 — no confirm stage: its triage verdicts count, as before.
  write(root, "runs/20261001-0900-app-unit/results.json", JSON.stringify({
    tool: "ui:unit-run", suite: "unit", tests: [{ file: "src/t/app.t.staged.ts", status: "failed" }],
  }));
  write(root, "runs/20261001-0900-app-unit/triage/a.json", JSON.stringify({ file: "src/t/app.t.staged.ts", verdict: "test-defect" }));
  // Run 2 — confirmed: the tally's labels count, and its triage files do not.
  const run = "runs/20261014-1000-app-unit";
  write(root, `${run}/results.json`, JSON.stringify({
    tool: "ui:unit-run", suite: "unit",
    tests: [1, 2, 3, 4].map(() => ({ file: "src/t/app.t.staged.ts", status: "failed" })),
  }));
  write(root, `${run}/triage/T--a.json`, JSON.stringify({ test_key: "T--a", file: "src/t/app.t.staged.ts", verdict: "test-defect", bundle: { title: "x" } }));
  write(root, `${run}/triage/T--b.json`, JSON.stringify({ test_key: "T--b", file: "src/t/app.t.staged.ts", verdict: "env-flake" }));
  write(root, `${run}/confirm/tally.json`, JSON.stringify({
    run: "20261014-1000-app-unit", gate_on: "split",
    rows: [
      trow("T--a", "app.t", "PRODUCT_BUG", { triage: "overrode-triage", triage_verdict: "test-defect" }),
      trow("T--a2", "app.t", "PRODUCT_BUG", { status: "inherited", inherited_from: "T--a" }),
      trow("T--b", "app.t", "ORACLE_DEFECT", { triage_verdict: "env-flake" }),
      trow("T--c", "app.t", "TEST_DEFECT", { status: "deterministic", confidence: "DETERMINISTIC" }),
      trow("T--d", "app.t", "ENV_FLAKE"),
      trow("T--ki", "app.t", "KNOWN_ISSUE", { status: "known-issue", known_issue: "ISSUE-1" }),
      // Nothing settled, so nothing counted:
      trow("T--p", "app.t", "PENDING", { missing_lenses: ["code"] }),
      trow("T--s", "app.t", "SPLIT", { needs_gate: true, gate: `${run}/gates/001-confirm-dispute.packet.json` }),
      trow("T--nv", "app.t", "NEEDS_VERIFICATION", { needs_gate: true }),
      trow("T--maj", "app.t", "TEST_DEFECT", { needs_gate: true, triage: "DISPUTED" }),
      trow("T--u", "app.t", "UNCONFIRMED", { triage_verdict: "product-bug" }),
      trow("T--m", "app.t", "UNMAPPED", { status: "unmapped" }),
      trow("T--q", "app.t", "QUARANTINED", { status: "quarantined" }),
    ],
    targets: [],
  }));
  // The sealed folders, shaped so a tolerant verdict-walker WOULD count them if it looked.
  write(root, `${run}/confirm/code/T--a.json`, JSON.stringify({ key: "T--a", lens: "code", verdict: "PRODUCT_BUG", file: "src/t/app.t.staged.ts", packet: "app.t", citations: [CANARY], divergence: `src/${CANARY}.ts:1`, plain_summary: CANARY }));
  write(root, `${run}/confirm/grants/T--a.json`, JSON.stringify({ run: "x", key: "T--a", files: [`src/${CANARY}.ts`], packet: "app.t", verdict: "product-bug" }));
  write(root, `${run}/issues/ISSUE-1.md`, `# Saving does nothing\n\n## Likely cause\n\n${CANARY}\n`);
  write(root, `${run}/issues/issues.md`, `- ISSUE-1 ${CANARY}\n`);
  write(root, `${run}/jira-drafts/ISSUE-1.md`, `${CANARY}\n`);
  return { root, qaOut };
}

test("confirmedLabel: confirmed outcomes map to the lowercase vocabulary; unsettled ones to nothing", () => {
  assert.equal(confirmedLabel({ outcome: "PRODUCT_BUG" }), "product-bug");
  assert.equal(confirmedLabel({ outcome: "KNOWN_ISSUE" }), "product-bug");
  assert.equal(confirmedLabel({ outcome: "TEST_DEFECT" }), "test-defect");
  assert.equal(confirmedLabel({ outcome: "ORACLE_DEFECT" }), "oracle-defect");
  assert.equal(confirmedLabel({ outcome: "ENV_FLAKE" }), "env-flake");
  for (const o of ["PENDING", "SPLIT", "NEEDS_VERIFICATION", "UNMAPPED", "QUARANTINED", "UNCONFIRMED", undefined])
    assert.equal(confirmedLabel({ outcome: o }), null, String(o));
  assert.equal(confirmedLabel({ outcome: "TEST_DEFECT", needs_gate: true }), null, "a majority awaiting the gate is not settled");
});

test("a run with a confirm tally counts its confirmed labels, not its triage verdicts; a run without keeps triage", () => {
  const { root, qaOut } = confirmedRoot();
  const f = collectObservedFacts({ root, qaOut }).get("app.t")!;
  // Run 1's triage (test-defect ×1) + run 2's tally (never run 2's triage test-defect / env-flake).
  assert.deepEqual(f.triage, { "env-flake": 1, "oracle-defect": 1, "product-bug": 3, "test-defect": 2 });
  assert.deepEqual(f.verdictsFrom, ["confirm", "triage"]);
  assert.ok(f.sources.includes("runs/20261014-1000-app-unit/confirm/tally.json"));
  assert.ok(!f.sources.some((s) => s.startsWith("runs/20261014-1000-app-unit/triage/")), "the confirmed run's triage is not a source");
  assert.match(renderObservedBlock(f).join("\n"), /\*\*Verdicts\*\* \(confirmed by three blind judges where a run had a confirm tally, else the triager's\):/);
});

test("only confirmed runs: the block says the verdicts were confirmed", () => {
  const { root, qaOut } = confirmedRoot();
  fs.rmSync(path.join(root, "runs", "20261001-0900-app-unit"), { recursive: true });
  const f = collectObservedFacts({ root, qaOut }).get("app.t")!;
  assert.deepEqual(f.verdictsFrom, ["confirm"]);
  assert.match(renderObservedBlock(f).join("\n"), /\*\*Confirmed verdicts\*\* \(three blind judges, counted by `ui:confirm tally`\): `env-flake` ×1, `oracle-defect` ×1, `product-bug` ×3, `test-defect` ×1\./);
});

test("FIREWALL CANARY: nothing from confirm/code, confirm/grants, issues or jira-drafts reaches observed facts", () => {
  const { root, qaOut } = confirmedRoot();
  const facts = refreshObservedFacts({ root, qaOut });
  for (const f of facts.values()) {
    assert.ok(!JSON.stringify(f).includes(CANARY), `canary in facts for ${f.packet}`);
    assert.ok(!renderObservedBlock(f).join("\n").includes(CANARY), `canary in the §5.7 block for ${f.packet}`);
    assert.ok(!f.sources.some((s) => /\/(confirm\/(code|grants)|issues|jira-drafts)\//.test(s)), `a sealed source: ${f.sources}`);
  }
  for (const file of fs.readdirSync(path.join(qaOut, "qa", "observed")))
    assert.ok(!fs.readFileSync(path.join(qaOut, "qa", "observed", file), "utf8").includes(CANARY), file);
});
