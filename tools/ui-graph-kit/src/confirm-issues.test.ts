/**
 * The issue a human reads: built only from words agents already wrote and a
 * tally already checked, numbered stably across runs, and with nothing from
 * the source-reading judge leaking into the one file that is not sealed.
 *
 *   npx tsx --test src/confirm-issues.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { renderIssues } from "./confirm-issues.js";
import { errorSignature } from "./confirm-prep.js";
import { emptyLedger, recordVerdict, saveLedger } from "./ledger.js";

const CANARY = "CANARY-SRC-7f3a";
const RUN = "r1";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-issues-"));
  const qaOut = path.join(root, "ui-graph-out");
  const runDir = path.join(root, "runs", RUN);
  const c = path.join(runDir, "confirm");
  for (const d of ["cases", "judgements", "code"]) fs.mkdirSync(path.join(c, d), { recursive: true });
  fs.mkdirSync(path.join(runDir, "triage"), { recursive: true });
  fs.mkdirSync(path.join(qaOut, "qa"), { recursive: true });
  const w = (f: string, o: unknown) => fs.writeFileSync(f, JSON.stringify(o, null, 2));
  const row = (key: string, target: string, outcome: string, extra: Record<string, unknown> = {}) => ({
    key, target, cluster: null, status: "case", votes: {}, outcome, confidence: "UNANIMOUS", cause_located: false,
    triage: "CORROBORATED", triage_verdict: null, veto: null, needs_gate: false, gate: null, settled: null,
    inherited_from: null, known_issue: null, missing_lenses: [], invalid: [], ...extra,
  });

  w(path.join(c, "index.json"), {
    run: RUN,
    suite: "automation",
    failures: [
      { key: "T--a", target: "T", title: "saves a valid template", file: "e2e/qalc/t.spec.ts", status: "case" },
      { key: "T--b", target: "T", title: "saves twice", file: "e2e/qalc/t.spec.ts", status: "inherited" },
      { key: "U--a", target: "U", title: "loads the list", status: "case" },
      { key: "V--a", target: "V", title: "later", status: "case" },
      { key: "W--a", target: "W", title: "old bug", status: "known-issue" },
      { key: "X--a", target: "X", title: "disputed", status: "case" },
    ],
  });
  w(path.join(c, "tally.json"), {
    run: RUN,
    rows: [
      row("T--a", "T", "PRODUCT_BUG", { cause_located: true }),
      row("T--b", "T", "PRODUCT_BUG", { status: "inherited", inherited_from: "T--a" }),
      row("U--a", "U", "TEST_DEFECT"),
      row("V--a", "V", "UNCONFIRMED", { triage_verdict: "env-flake" }),
      row("W--a", "W", "KNOWN_ISSUE", { status: "known-issue", known_issue: "ISSUE-4" }),
      row("X--a", "X", "SPLIT", { needs_gate: true, gate: "runs/r1/gates/004-confirm-dispute.packet.json" }),
    ],
    targets: [
      { target: "T", next: "product-bug", ledger_verdict: "product-bug", issue_keys: ["T--a", "T--b"], keep: [], unconfirmed: false },
      { target: "U", next: "test-defect", ledger_verdict: "test-defect", issue_keys: [], keep: [], unconfirmed: false },
    ],
  });
  w(path.join(c, "cases", "T--a.json"), {
    key: "T--a", suite: "automation", target: "T", spec: "qa/test-specs/T.md", test_file: "e2e/qalc/t.spec.ts",
    title: "saves a valid template", error: { message: "expect(toast).toBeVisible() failed after 5000ms" }, lenses: ["oracle", "code", "env"],
  });
  w(path.join(runDir, "triage", "T--a.json"), {
    verdict: "product-bug",
    confidence: "high",
    divergence: { actual: "POST /templates returned 201; no toast within the settle window", oracle: "§5.4-3 POST /templates 201" },
    bundle: {
      title: "Saving a new template shows no confirmation",
      repro_steps: ["Sign in as the role in QA_ADMIN_USER", "Open /admin/templates", "Click Save"],
      expected: "The toast \"Template created\" appears",
      actual: "Nothing appears and the list is unchanged",
      trace_excerpt: "row 18 click template-save",
      scope: "Admin → Templates → Create dialog",
    },
  });
  w(path.join(c, "judgements", "T--a-oracle.json"), { verdict: "PRODUCT_BUG", plain_summary: "The test expects what the contract promises." });
  w(path.join(c, "judgements", "T--a-env.json"), { verdict: "PRODUCT_BUG", plain_summary: "The API answered; nothing environmental." });
  w(path.join(c, "code", "T--a.json"), {
    verdict: "PRODUCT_BUG",
    plain_summary: `The app treats a successful save as a failure ${CANARY}`,
    divergence: "src/useCreateTemplate.ts:42",
    reasoning: CANARY,
  });
  w(path.join(qaOut, "qa", "qa-backlog.json"), { targets: [{ id: "T", tier: "critical" }] });

  // ISSUE-4 is open and seen again; ISSUE-2's target has since gone green with no hold.
  w(path.join(qaOut, "qa", "known-issues.json"), {
    issues: [
      { id: "ISSUE-2", target: "Z", title: "fixed one", error_signature: "x", status: "open", runs: ["r0"] },
      { id: "ISSUE-4", target: "W", title: "old bug", error_signature: "y", status: "open", runs: ["r0"] },
    ],
  });
  const l = emptyLedger();
  recordVerdict(l, { target: "Z", run: "r0", verdict: "runtime-proven", suite: "automation", now: "t" });
  saveLedger(qaOut, l, "t");
  return { root, qaOut, runDir };
}

describe("renderIssues", () => {
  test("renders the issue from the triager's words and the judges' summaries", () => {
    const { root, qaOut, runDir } = fixture();
    const r = renderIssues({ root, run: RUN, qaOut });
    assert.equal(r.ok, true);
    assert.deepEqual(r.created, ["ISSUE-5"], "numbered after the highest known id");
    assert.deepEqual(r.linked, ["ISSUE-4"]);
    assert.deepEqual(r.fixed, ["ISSUE-2"]);
    assert.ok(r.lines.includes("HOLD T ISSUE-5"), "the orchestrator gets the id without reading issues/");
    assert.ok(!r.lines.some((l) => l.startsWith("HOLD U")));

    const md = fs.readFileSync(path.join(runDir, "issues", "ISSUE-5.md"), "utf8");
    assert.match(md, /^# ISSUE-5 — Saving a new template shows no confirmation/);
    assert.match(md, /cause located/);
    assert.match(md, /\*\*Priority hint:\*\* critical — owner to confirm/);
    assert.match(md, /1\. Sign in as the role in QA_ADMIN_USER/);
    assert.match(md, /The app treats a successful save as a failure/);
    assert.match(md, /`src\/useCreateTemplate\.ts:42`/);
    assert.match(md, /Also failing for the same reason:\*\* `saves twice`/);
    assert.ok(fs.existsSync(path.join(runDir, "jira-drafts", "ISSUE-5.md")));

    const roll = fs.readFileSync(path.join(runDir, "issues", "issues.md"), "utf8");
    for (const h of ["New issues (1)", "Already known", "Undecided — your call (1)", "Test defects", "Unconfirmed", "Fixed since"])
      assert.ok(roll.includes(h), h);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("known-issues.json — the one unsealed output — carries nothing from the code judge", () => {
    const { root, qaOut } = fixture();
    renderIssues({ root, run: RUN, qaOut });
    const k = fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8");
    assert.ok(!k.includes(CANARY) && !k.includes("useCreateTemplate"), "source-free");
    const issue5 = JSON.parse(k).issues.find((i: { id: string }) => i.id === "ISSUE-5");
    assert.equal(issue5.title, "Saving a new template shows no confirmation");
    assert.equal(issue5.error_signature, errorSignature("expect(toast).toBeVisible() failed after 5000ms"));
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("a re-run is byte-identical and files nothing new", () => {
    const { root, qaOut, runDir } = fixture();
    renderIssues({ root, run: RUN, qaOut });
    const snap = (d: string) => fs.readdirSync(d).sort().map((f) => [f, fs.readFileSync(path.join(d, f), "utf8")]);
    const before = [snap(path.join(runDir, "issues")), snap(path.join(runDir, "jira-drafts")), fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8")];
    const again = renderIssues({ root, run: RUN, qaOut });
    assert.deepEqual(again.created, []);
    assert.deepEqual(again.linked.sort(), ["ISSUE-4", "ISSUE-5"]);
    const after = [snap(path.join(runDir, "issues")), snap(path.join(runDir, "jira-drafts")), fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8")];
    assert.deepEqual(after, before);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("no tally → FAIL with the steps to run", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-issues-"));
    const r = renderIssues({ root, run: "r0" });
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /run ui:confirm prep, select and tally first/);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Decision 68 — the index records the oracle rows the bug rests on
// ---------------------------------------------------------------------------

describe("renderIssues: oracle_rows (decision 68)", () => {
  const PACKET = [
    "---",
    "packet: T",
    'api-contracts: [{id: "api:POST /templates", file: "api-contracts/tpl-post.md", contract-hash: "abcdef0123456789"}]',
    "---",
    "",
    "## 5.4 Oracle inventory",
    "",
    "**Toasts**",
    "- `Template created`",
    "- `Deleted`",
    "",
    "**API**",
    "- `POST /templates` returns 201",
    "",
    "## 5.5 Data",
    "",
  ].join("\n");
  const SPEC = [
    "# Test spec T",
    "",
    "| test | expected | oracle |",
    "|---|---|---|",
    "| saves a valid template | the toast appears | (§5.4 oracle: `Template created`; contract tpl-post) |",
    "| saves twice | a second toast | (§5.4 oracle: `Deleted`) |",
    "",
    "provenance: contract: tpl-post@abcdef0123456789",
    "",
  ].join("\n");

  function withPacketAndSpec(spec = SPEC, packet = PACKET) {
    const f = fixture();
    fs.writeFileSync(path.join(f.root, "T.spec.md"), spec);
    fs.writeFileSync(path.join(f.root, "T.packet.md"), packet);
    const caseFile = path.join(f.runDir, "confirm", "cases", "T--a.json");
    const c = JSON.parse(fs.readFileSync(caseFile, "utf8"));
    fs.writeFileSync(caseFile, JSON.stringify({ ...c, spec: "T.spec.md", packet: "T.packet.md" }));
    return f;
  }
  const issuesOf = (qaOut: string) => JSON.parse(fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8")).issues as Record<string, any>[];

  test("a created issue records the rows its failing test cites, verbatim", () => {
    const { root, qaOut } = withPacketAndSpec();
    renderIssues({ root, run: RUN, qaOut });
    const t = issuesOf(qaOut).find((i) => i.id === "ISSUE-5")!;
    assert.deepEqual(
      [...t.oracle_rows].sort((a: any, b: any) => (a.id < b.id ? -1 : 1)),
      [
        { id: "Toasts: Template created", text: "- `Template created`" },
        { id: "contract:tpl-post@abcdef0123456789", text: "contract:tpl-post@abcdef0123456789" },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      "only the rows THIS test cites (not `Deleted`, which only `saves twice` cites) — plus the backend contract",
    );
  });

  test("unresolvable → null; an issue created earlier is left alone", () => {
    // No packet/spec on the case file at all.
    const a = fixture();
    renderIssues({ root: a.root, run: RUN, qaOut: a.qaOut });
    const rowsA = issuesOf(a.qaOut);
    assert.equal(rowsA.find((i) => i.id === "ISSUE-5")!.oracle_rows, null);
    assert.ok(!("oracle_rows" in rowsA.find((i) => i.id === "ISSUE-4")!), "ISSUE-4 predates decision 68: not touched");
    // The spec never names the test.
    const b = withPacketAndSpec("# nothing here\n");
    renderIssues({ root: b.root, run: RUN, qaOut: b.qaOut });
    assert.equal(issuesOf(b.qaOut).find((i) => i.id === "ISSUE-5")!.oracle_rows, null);
    // A citation naming nothing the packet states.
    const c = withPacketAndSpec(SPEC.replace("`Template created`", "`No such row`"), PACKET);
    renderIssues({ root: c.root, run: RUN, qaOut: c.qaOut });
    assert.deepEqual(issuesOf(c.qaOut).find((i) => i.id === "ISSUE-5")!.oracle_rows.map((r: any) => r.id), ["contract:tpl-post@abcdef0123456789"], "the row it cited is not in the packet; the contract it names still is");
  });

  test("a re-run does not rewrite the rows of an existing issue", () => {
    const { root, qaOut } = withPacketAndSpec();
    renderIssues({ root, run: RUN, qaOut });
    const first = JSON.stringify(issuesOf(qaOut));
    fs.writeFileSync(path.join(root, "T.packet.md"), PACKET.replace("`Template created`", "`Created`"));
    renderIssues({ root, run: RUN, qaOut });
    assert.equal(JSON.stringify(issuesOf(qaOut)), first);
  });

  test("a sealed folder is never a source, even if the case file names it", () => {
    const { root, qaOut, runDir } = withPacketAndSpec();
    fs.mkdirSync(path.join(runDir, "issues"), { recursive: true });
    fs.writeFileSync(path.join(runDir, "issues", "ISSUE-9.md"), SPEC);
    const caseFile = path.join(runDir, "confirm", "cases", "T--a.json");
    const c = JSON.parse(fs.readFileSync(caseFile, "utf8"));
    fs.writeFileSync(caseFile, JSON.stringify({ ...c, spec: `runs/${RUN}/issues/ISSUE-9.md` }));
    renderIssues({ root, run: RUN, qaOut });
    assert.equal(issuesOf(qaOut).find((i) => i.id === "ISSUE-5")!.oracle_rows, null);
  });

  test("an obsolete issue is retired: the same failure files a new issue instead of relinking", () => {
    const { root, qaOut } = withPacketAndSpec();
    renderIssues({ root, run: RUN, qaOut });
    const file = path.join(qaOut, "qa", "known-issues.json");
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    j.issues.find((i: any) => i.id === "ISSUE-5").status = "obsolete";
    fs.writeFileSync(file, JSON.stringify(j));
    const r = renderIssues({ root, run: RUN, qaOut });
    assert.deepEqual(r.created, ["ISSUE-6"]);
    const all = issuesOf(qaOut);
    assert.equal(all.find((i) => i.id === "ISSUE-5")!.status, "obsolete");
    assert.equal(all.find((i) => i.id === "ISSUE-6")!.status, "open");
  });
});
