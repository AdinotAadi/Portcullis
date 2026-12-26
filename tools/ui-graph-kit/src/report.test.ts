/**
 * `ui:report` — the "Agent stages" section and the history line's cost field.
 *
 * The section reads `runs/<run-id>/agents/*.json`. The parked ADK used to write
 * them; `tools/observability/ingest.py --emit-agent-records` does now, with
 * `ok: null` and `source: "usage-store"`. These cases pin how that renders —
 * above all that an unknown outcome is never printed as a failure.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { renderRunReport, writeRunReport, type RunStateView } from "./report.js";

function state(): RunStateView {
  return {
    "run-id": "20261006-1000-app-unit",
    app: "app",
    suite: "unit",
    entry: "skill",
    mode: "full",
    "gate-mode": "interactive",
    "config-hash": "c",
    started: "2026-10-06T04:30:00.000Z",
    status: "done",
    hashes: { graph: null, "coverage-baseline": null },
    stages: {},
    targets: [],
    budget: { "max-batches": 1, batch: 1 },
  };
}

function runDir(records: Record<string, unknown>[] = []): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-report-"));
  if (records.length) {
    fs.mkdirSync(path.join(dir, "agents"));
    records.forEach((r, i) =>
      fs.writeFileSync(path.join(dir, "agents", `${i}.json`), JSON.stringify(r)),
    );
  }
  return dir;
}

const storeRecord = (agent: string, cost: number | null, target = "app.mod") => ({
  target,
  stage: agent === "main-thread" ? "coordination" : "3 Design",
  agent,
  ok: null,
  "duration-ms": null,
  usage: { "input-tokens": 1000, "output-tokens": 10, "cost-usd": cost },
  errors: [],
  source: "usage-store",
});

test("usage-store records: ok renders as an em dash, never as a failure", () => {
  const { markdown } = renderRunReport(
    runDir([storeRecord("qa-module-designer", 0.5)]),
    state(),
    null,
  );
  assert.match(markdown, /## Agent stages/);
  assert.match(markdown, /\| `app\.mod` \| 3 Design \| qa-module-designer \| — \|/);
  assert.doesNotMatch(markdown, /\*\*no\*\*/);
  assert.match(markdown, /transcript usage store/);
});

test("orchestration is split out of the run total", () => {
  const { markdown, record } = renderRunReport(
    runDir([storeRecord("qa-module-designer", 0.5), storeRecord("main-thread", 2, "(run)")]),
    state(),
    null,
  );
  assert.match(markdown, /\*\*\$2\.5000\*\* — agents \$0\.5000, orchestration \$2\.0000/);
  assert.equal(record["agent-cost-usd"], 2.5);
});

test("an explicit ok:false still renders as a failure (ADK-shaped records)", () => {
  const { markdown } = renderRunReport(
    runDir([{ ...storeRecord("qa-module-designer", 0.1), ok: false, source: undefined, errors: ["boom"] }]),
    state(),
    null,
  );
  assert.match(markdown, /\| \*\*no\*\* \|/);
  assert.match(markdown, /boom/);
  assert.doesNotMatch(markdown, /transcript usage store/);
});

test("no agents/ dir: no section, and the history cost is null, not zero", () => {
  const { markdown, record } = renderRunReport(runDir(), state(), null);
  assert.doesNotMatch(markdown, /## Agent stages/);
  assert.equal(record["agent-cost-usd"], null);
});

test("records with no cost at all: history cost is null, not zero", () => {
  const { record } = renderRunReport(
    runDir([storeRecord("qa-module-designer", null)]),
    state(),
    null,
  );
  assert.equal(record["agent-cost-usd"], null);
});

// ==========================================================================
// "Issues" — from the confirm tally (decision 66), behind the firewall
// ==========================================================================

const RUN = "20261014-1000-app-unit";
/** Planted in every sealed file. It must never reach the report (gate-policy §5 invariant 10). */
const CANARY = "CANARY-SRC-7f3a";

function put(root: string, rel: string, body: unknown): void {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof body === "string" ? body : JSON.stringify(body, null, 2));
}

type Row = Record<string, unknown>;
const row = (key: string, target: string, over: Row = {}): Row => ({
  key,
  target,
  cluster: null,
  status: "case",
  votes: {},
  outcome: "PENDING",
  confidence: null,
  cause_located: false,
  triage: "none",
  triage_verdict: null,
  veto: null,
  needs_gate: false,
  gate: null,
  settled: null,
  inherited_from: null,
  known_issue: null,
  missing_lenses: [],
  invalid: [],
  ...over,
});

const GATE = `runs/${RUN}/gates/007-confirm-dispute.packet.json`;

/** An app root with one run that went through confirm, plus sealed files carrying the canary. */
function confirmedApp(): { root: string; dir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-report-confirm-"));
  const dir = path.join(root, "runs", RUN);
  const rows = [
    row("T--bug", "app.t", { outcome: "PRODUCT_BUG", confidence: "UNANIMOUS", triage: "CORROBORATED", triage_verdict: "product-bug", cause_located: true, votes: { oracle: "PRODUCT_BUG", code: "PRODUCT_BUG", env: "PRODUCT_BUG" } }),
    row("T--bug2", "app.t", { status: "inherited", inherited_from: "T--bug", outcome: "PRODUCT_BUG", triage: "CORROBORATED", triage_verdict: "product-bug" }),
    row("T--td", "app.t", { outcome: "TEST_DEFECT", confidence: "MAJORITY", triage: "overrode-triage", triage_verdict: "env-flake" }),
    row("T--od", "app.t", { outcome: "ORACLE_DEFECT", confidence: "UNANIMOUS" }),
    row("U--split", "app.u", { outcome: "SPLIT", needs_gate: true, gate: GATE, triage: "DISPUTED", triage_verdict: "test-defect" }),
    row("U--pend", "app.u", { outcome: "PENDING", missing_lenses: ["code"] }),
    row("U--settled", "app.u", { outcome: "PRODUCT_BUG", triage: "settled-at-gate", settled: "product-bug", triage_verdict: "test-defect" }),
    row("V--env", "app.v", { outcome: "ENV_FLAKE", confidence: "MAJORITY" }),
    row("V--ki", "app.v", { status: "known-issue", outcome: "KNOWN_ISSUE", known_issue: "ISSUE-1" }),
    row("V--un", "app.v", { outcome: "UNCONFIRMED", triage_verdict: "test-defect" }),
    row("V--unm", "app.v", { status: "unmapped", outcome: "UNMAPPED" }),
    row("V--q", "app.v", { status: "quarantined", outcome: "QUARANTINED" }),
    row("V--det", "app.v", { status: "deterministic", outcome: "TEST_DEFECT", confidence: "DETERMINISTIC" }),
  ];
  put(dir, "confirm/tally.json", { run: RUN, gate_on: "split+disputed-majority", rows, targets: [] });
  put(dir, `gates/007-confirm-dispute.packet.json`, {
    gate: "confirm-dispute", target: "app.u", question: "Disputed confirm case U--split", options: [],
    "policy-answer": null, "policy-reason": "never by policy — gate-policy §2 confirm-dispute",
  });
  put(root, "ui-graph-out/qa/known-issues.json", {
    issues: [
      { id: "ISSUE-1", target: "app.v", title: "Saving a profile shows no confirmation", error_signature: "s1", status: "open", runs: ["20261001-0900-app-unit", RUN] },
      { id: "ISSUE-2", target: "app.t", title: "Export button does nothing", error_signature: "s2", status: "open", runs: [RUN] },
      { id: "ISSUE-9", target: "app.z", title: "Some other run's issue", error_signature: "s9", status: "open", runs: ["20261001-0900-app-unit"] },
    ],
  });
  // The sealed folders. Each plants the canary where a careless renderer would copy it from:
  // a likely cause, a code citation, a divergence, an issue body, a draft body.
  put(dir, "confirm/code/T--bug.json", { key: "T--bug", lens: "code", verdict: "PRODUCT_BUG", citations: [`src/x.ts:12 ${CANARY}`], divergence: `src/x.ts:12`, plain_summary: CANARY });
  put(dir, "confirm/grants/T--bug.json", { run: RUN, key: "T--bug", files: [`src/${CANARY}.ts`], expires: "2099-01-01T00:00:00Z" });
  put(dir, "issues/ISSUE-2.md", `# Export button does nothing\n\n## Likely cause\n\nsrc/x.ts:12 — ${CANARY}\n`);
  put(dir, "issues/issues.md", `# Issues\n\n- ISSUE-2 — ${CANARY}\n`);
  put(dir, "jira-drafts/ISSUE-2.md", `Summary: Export button does nothing\n\n${CANARY}\n`);
  put(dir, "jira-drafts/ISSUE-1.md", `Summary: linked\n\n${CANARY}\n`);
  return { root, dir };
}

function issuesSection(markdown: string): string {
  const m = /## Issues\r?\n([\s\S]*?)(?=\r?\n## |\r?\n---)/.exec(markdown);
  assert.ok(m, "an Issues section");
  return m[1];
}

test("Issues: counts by outcome and against the triager come from the tally", () => {
  const { dir } = confirmedApp();
  const { markdown, record } = renderRunReport(dir, state(), null);
  const s = issuesSection(markdown);
  assert.doesNotMatch(markdown, /## Bugs and drafts/);
  assert.match(
    s,
    /\*\*13\*\* failure\(s\), \*\*7\*\* judged — 2 product-bug, 1 test-defect, 1 oracle-defect, 1 env-flake, 1 split\/unsettled, 1 pending\./,
  );
  assert.match(
    s,
    /Not judged: 1 known-issue · 1 inherited .* · 1 unconfirmed .* · 1 unmapped .* · 1 quarantined · 1 deterministic/,
  );
  assert.match(s, /Against the triager: 2 corroborated · 1 overrode-triage · 1 disputed · 1 settled at the gate\./);
  // PRODUCT_BUG (T--bug, its inherited T--bug2, the gate-settled U--settled) + KNOWN_ISSUE (V--ki).
  assert.equal(record.bugs, 4);
  assert.match(s, /QALC never files: a human confirms every outward-facing action\./);
});

test("Issues: open confirm-dispute gates and PENDING cases are named — what still needs a human", () => {
  const { dir } = confirmedApp();
  const s = issuesSection(renderRunReport(dir, state(), null).markdown);
  assert.match(s, /### Still needs a human/);
  assert.match(s, new RegExp(`\\*\\*1\\*\\* open \`confirm-dispute\` gate`));
  assert.match(s, new RegExp(`- \`${GATE.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\` — \`U--split\` \\(\`app\\.u\`, SPLIT\\)`));
  assert.match(s, /\*\*1\*\* case\(s\) PENDING/);
  assert.match(s, /- `U--pend` \(`app\.u`\) — missing: code/);
});

test("Issues: ids and titles from known-issues.json, issues.md and drafts by path only", () => {
  const { dir } = confirmedApp();
  const s = issuesSection(renderRunReport(dir, state(), null).markdown);
  assert.match(s, /- \*\*ISSUE-1\*\* — Saving a profile shows no confirmation · `app\.v` · open · linked — already known/);
  assert.match(s, /- \*\*ISSUE-2\*\* — Export button does nothing · `app\.t` · open · raised this run/);
  assert.doesNotMatch(s, /ISSUE-9/, "another run's issue is not this run's");
  assert.match(s, /\[`issues\/issues\.md`\]\(\.\.\/issues\/issues\.md\)/);
  assert.match(s, /\*\*2\*\* Jira draft\(s\) written\./);
  assert.match(s, /jira-drafts\/ISSUE-2\.md`/);
});

test("FIREWALL CANARY: nothing from confirm/code, confirm/grants, issues or jira-drafts reaches the report", () => {
  const { dir } = confirmedApp();
  const { markdown, record } = renderRunReport(dir, state(), null);
  assert.ok(!markdown.includes(CANARY), "the canary leaked into the report");
  assert.ok(!JSON.stringify(record).includes(CANARY), "the canary leaked into the history record");
  // Not vacuous: the report does point INTO the sealed folders — by path, which is allowed.
  assert.match(markdown, /jira-drafts\/ISSUE-2\.md`/);
  assert.match(markdown, /issues\/issues\.md/);
  // And through the written file, not just the rendered string.
  const out = writeRunReport(dir, state(), null);
  assert.ok(!fs.readFileSync(out.reportFile, "utf8").includes(CANARY));
});

test("no tally: the section falls back to the triager's per-target verdict", () => {
  const dir = runDir();
  const s0 = state();
  s0.targets = [
    { id: "app.t", lane: "coverage", status: "done-with-bug", "spec-file": "t.staged.ts", "design-attempts": 1, "gate-b-ref": null, result: "failed", "triage-verdict": "product-bug", verified: null },
  ];
  const { markdown, record } = renderRunReport(dir, s0, null);
  const s = issuesSection(markdown);
  assert.match(s, /\*\*1\*\* product bug\(s\) recorded by triage \(no confirm tally for this run\)/);
  assert.match(s, /QALC never files/);
  assert.equal(record.bugs, 1);
  assert.doesNotMatch(s, /judged/);
});

test("confirm judges show in Agent stages with their cost, and confirm spend is split by lens", () => {
  const { dir } = confirmedApp();
  fs.mkdirSync(path.join(dir, "agents"));
  const judge = (agent: string, cost: number, i: number) =>
    fs.writeFileSync(
      path.join(dir, "agents", `${i}-${agent}.json`),
      JSON.stringify({ ...storeRecord(agent, cost, "app.t"), stage: "7b Confirm" }),
    );
  judge("qa-judge", 0.2, 1);
  judge("qa-judge", 0.3, 2);
  judge("qa-judge-code", 0.5, 3);
  const { markdown, record } = renderRunReport(dir, state(), null);
  assert.match(markdown, /\| `app\.t` \| 7b Confirm \| qa-judge \| — \| 1000 \| 10 \| \$0\.2000 \|/);
  assert.match(markdown, /\| `app\.t` \| 7b Confirm \| qa-judge-code \| — \| 1000 \| 10 \| \$0\.5000 \|/);
  assert.match(
    markdown,
    /Confirm \(7b\): \*\*\$1\.0000\*\* — oracle \+ env lenses \(`qa-judge`\) \$0\.5000 over 2 dispatch\(es\), code lens \(`qa-judge-code`\) \$0\.5000 over 1\./,
  );
  assert.equal(record["agent-cost-usd"], 1);
});
