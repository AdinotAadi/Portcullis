/**
 * `ui:ledger` — S8 (TASKS T3.4). Every case runs on a throwaway app dir.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import {
  emptyLedger,
  heldTargets,
  ledgerPath,
  ledgerStatus,
  loadLedger,
  main,
  maintenanceRequests,
  parsePacketContracts,
  recordDispatch,
  recordOverride,
  recordRun,
  recordVerdict,
  releaseHold,
  renderStatus,
  saveLedger,
  verdictAllowed,
  type LedgerSuite,
  type Verdict,
} from "./ledger.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const BODY = "## 5.1 Mission\n\nm\n";

function app(): { root: string; qaOut: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-ledger-"));
  const qaOut = path.join(root, "ui-graph-out");
  const dir = path.join(qaOut, "qa", "module-packets");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "app.mod.md"),
    `---\npacket: app.mod\nsuite: unit\ngraph-hash: g123\npacket-hash: ${sha(BODY)}\n` +
      `api-contracts: [{id: "api:GET:/x", file: "api-contracts/x.md", contract-hash: "c0ffee"}, {id: "api:POST:/a", file: "api-contracts/a.md", contract-hash: "abc123"}]\n` +
      `test-file: src/qalc/staged/app.mod.staged.ts\n---\n\n# app.mod\n${BODY}`,
  );
  return { root, qaOut };
}

// Deterministic, strictly increasing timestamps.
let tick = 0;
const at = () => new Date(Date.UTC(2026, 8, 30, 10, 0, tick++)).toISOString();

test("parsePacketContracts reads the api-contracts frontmatter, sorted by id", () => {
  const cs = parsePacketContracts(`---\napi-contracts: [{id: "b", file: "f", contract-hash: "22"}, {id: "a", file: "g", contract-hash: "11"}]\n---\n`);
  assert.deepEqual(cs, [
    { id: "a", file: "g", hash: "11" },
    { id: "b", file: "f", hash: "22" },
  ]);
  assert.deepEqual(parsePacketContracts(`---\napi-contracts: []\n---\n`), []);
});

test("record-dispatch stores packet-hash (recomputed) and contract hashes at dispatch", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  const r = recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  assert.equal(r.ok, true);
  assert.equal(r.attempt, 1);
  const d = l.targets["app.mod"].dispatches[0];
  assert.equal(d.packetHash, sha(BODY));
  assert.equal(d.packetHashStamped, sha(BODY));
  assert.equal(d.graphHash, "g123");
  assert.deepEqual(
    d.contractHashes.map((c) => `${c.id}@${c.hash}`),
    ["api:GET:/x@c0ffee", "api:POST:/a@abc123"],
  );
});

test("a missing packet is recorded as such, not invented", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  const r = recordDispatch(l, { qaOut, target: "app.nope", suite: "unit", run: "r1", now: at() });
  assert.equal(r.ok, true);
  assert.equal(l.targets["app.nope"].dispatches[0].packetMissing, true);
  assert.equal(l.targets["app.nope"].dispatches[0].packetHash, null);
});

test("the third dispatch in a cycle is refused and parks the target with its evidence", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  assert.equal(recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() }).ok, true);
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "test-defect", now: at() });
  assert.equal(recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() }).ok, true);
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "test-defect", now: at() });

  // At the cap, before the refusal: shown as at-budget.
  assert.deepEqual(ledgerStatus(l).overBudget.map((o) => o.id), ["app.mod"]);

  const third = recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r2", now: at() });
  assert.equal(third.ok, false);
  assert.match(third.message, /REFUSED/);
  const t = l.targets["app.mod"];
  assert.equal(t.status, "parked");
  assert.equal(t.designAttempts, 2, "a refused dispatch is not an attempt");
  assert.equal(t.dispatches.length, 2);
  assert.ok(t.parked!.evidence.some((e) => /dispatch attempt 2/.test(e)));
  assert.equal(t.parked!.evidence.filter((e) => /verdict test-defect/.test(e)).length, 2);

  // Parked stays parked.
  assert.equal(recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r3", now: at() }).ok, false);
  const s = ledgerStatus(l);
  assert.deepEqual(s.parked.map((p) => p.id), ["app.mod"]);
  assert.deepEqual(s.overBudget, []);
  assert.match(renderStatus(s), /PARKED[\s\S]*app\.mod/);
});

/** A decision file's text, as `readHumanDecision` will read it. */
const decisionOf = (d: Record<string, unknown>) => ({ gateExists: () => true, gateRead: () => JSON.stringify(d) });
const approve = { gate: "design-attempts-override", target: "app.mod", decision: "approve", by: "human", at: "t", notes: "" };

test("a human override grants one extra attempt for this cycle only, and needs its gate file", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  const yes = decisionOf(approve);
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });

  // No decision on disk → refused, nothing granted.
  const noGate = recordOverride(l, { target: "app.mod", run: "r1", gate: "missing.json", gateExists: () => false });
  assert.equal(noGate.ok, false);
  assert.equal(l.targets["app.mod"].extraAttempts ?? 0, 0);

  // A file that exists is not enough: it must be this gate, this target, a human, and an approval.
  const refused = (d: Record<string, unknown>, extra?: number) =>
    recordOverride(l, { target: "app.mod", run: "r1", gate: "g/006-x.decision.json", extra, ...decisionOf(d) });
  assert.match(refused({ ...approve, gate: "spec-review" }).message, /not a `design-attempts-override` decision/);
  assert.match(refused({ ...approve, target: "app.other" }).message, /for target app\.other, not app\.mod/);
  assert.match(refused({ ...approve, by: "policy" }).message, /not a human decision/);
  assert.match(refused({ ...approve, decision: "reject" }).message, /not an approval/);
  assert.match(refused(approve, 3).message, /--extra must be an integer from 1 to 2/);
  assert.equal(l.targets["app.mod"].extraAttempts ?? 0, 0, "nothing granted by any refusal");
  // The skill's own decision shape names the gate in the file name, not a field.
  const { gate: _g, ...noField } = approve;
  assert.equal(
    recordOverride(emptyLedger(), { target: "app.mod", run: "r1", gate: "runs/r1/gates/007-design-attempts-override.decision.json", ...decisionOf(noField) }).ok,
    true,
  );

  assert.equal(recordOverride(l, { target: "app.mod", run: "r1", gate: "g/006.json", ...yes, now: at() }).ok, true);
  assert.deepEqual(ledgerStatus(l).overBudget, [], "no longer at budget once granted");
  const third = recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  assert.equal(third.ok, true);
  assert.equal(third.attempt, 3);
  assert.match(third.message, /human override/);

  // The grant is spent: the fourth parks.
  assert.equal(recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() }).ok, false);
  assert.equal(l.targets["app.mod"].status, "parked");
  // And a parked target cannot be overridden back into play.
  assert.equal(recordOverride(l, { target: "app.mod", run: "r1", gate: "g/006.json", ...yes }).ok, false);
});

test("an override expires when the cycle closes green", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  recordOverride(l, { target: "app.mod", run: "r1", gate: "g.json", ...decisionOf(approve), suite: "unit", now: at() });
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "executed-green", now: at() });
  assert.equal(l.targets["app.mod"].extraAttempts, 0);
  assert.equal(l.targets["app.mod"].overrides!.length, 1, "history is kept");
});

test("a green verdict closes the cycle — a maintenance re-design starts at attempt 1", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  assert.equal(recordVerdict(l, { target: "app.mod", run: "r1", verdict: "executed-green", now: at() }).ok, true);
  const r = recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r5", now: at() });
  assert.equal(r.ok, true);
  assert.equal(r.attempt, 1);
  assert.equal(l.targets["app.mod"].totalDispatches, 3);
});

test("evidence vocabularies never mix: runtime-proven is refused for a unit target", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  const bad = recordVerdict(l, { target: "app.mod", run: "r1", verdict: "runtime-proven", now: at() });
  assert.equal(bad.ok, false);
  assert.equal(l.targets["app.mod"].verdicts.length, 0);
  assert.equal(recordVerdict(l, { target: "app.mod", run: "r1", verdict: "executed-green-live", now: at() }).ok, false);
  assert.equal(recordVerdict(l, { target: "e2e.x", run: "r1", verdict: "executed-green", suite: "automation" }).ok, false);
  assert.equal(recordVerdict(l, { target: "e2e.x", run: "r1", verdict: "runtime-proven", suite: "automation" }).ok, true);
});

test("quarantine ages once per run and escalates to maintenance at 3 runs; idempotent per run", () => {
  const { root } = app();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "a.staged.ts"), `/** qalc-provenance\n *  packet: app.mod\n *  suite: unit\n */\n`);
  const results = {
    tests: [
      { file: "src/a.staged.ts", title: "m > flaky", status: "failed", quarantined: true },
      { file: "src/a.staged.ts", title: "m > solid", status: "passed" },
    ],
  };
  const l = emptyLedger();
  recordRun(l, { results, run: "r1", suite: "unit", root, now: at() });
  recordRun(l, { results, run: "r1", suite: "unit", root, now: at() }); // same run again
  const key = "src/a.staged.ts::m > flaky";
  assert.equal(l.quarantine[key].age, 1);
  assert.equal(l.quarantine[key].target, "app.mod");
  assert.equal(l.targets["app.mod"].results.length, 1);
  assert.deepEqual(
    { p: l.targets["app.mod"].results[0].passed, f: l.targets["app.mod"].results[0].failed },
    { p: 1, f: 1 },
  );

  recordRun(l, { results, run: "r2", suite: "unit", root, now: at() });
  assert.equal(l.quarantine[key].escalate, null);
  const third = recordRun(l, { results, run: "r3", suite: "unit", root, now: at() });
  assert.deepEqual(third.escalated, [key]);
  assert.equal(l.quarantine[key].escalate, "escalate-to-maintenance");
  assert.deepEqual(ledgerStatus(l).escalations.map((e) => e.key), [key]);

  // A run where the test is no longer tagged releases it.
  recordRun(l, { results: { tests: [{ file: "src/a.staged.ts", title: "m > flaky", status: "passed" }] }, run: "r4", suite: "unit", root });
  assert.equal(l.quarantine[key].status, "released");
  assert.deepEqual(ledgerStatus(l).escalations, []);
});

test("the @qalc-quarantine tag in tags[] or title counts as quarantined", () => {
  const l = emptyLedger();
  recordRun(l, {
    results: {
      tests: [
        { file: "e2e/x.spec.ts", title: "x @qalc-quarantine", status: "passed" },
        { file: "e2e/y.spec.ts", title: "y", status: "passed", tags: ["@qalc-quarantine"] },
      ],
    },
    run: "r1",
    suite: "automation",
  });
  assert.deepEqual(Object.keys(l.quarantine), ["e2e/x.spec.ts::x @qalc-quarantine", "e2e/y.spec.ts::y"]);
});

test("saveLedger is atomic and deterministic: sorted keys, no temp files left", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  recordVerdict(l, { target: "z.last", run: "r1", verdict: "product-bug", suite: "unit", now: "t" });
  recordVerdict(l, { target: "a.first", run: "r1", verdict: "env-flake", suite: "unit", now: "t" });
  saveLedger(qaOut, l, "2026-09-30T00:00:00.000Z");
  const first = fs.readFileSync(ledgerPath(qaOut), "utf8");
  saveLedger(qaOut, loadLedger(qaOut), "2026-09-30T00:00:00.000Z");
  assert.equal(fs.readFileSync(ledgerPath(qaOut), "utf8"), first, "load → save round-trips byte-identically");
  assert.deepEqual(Object.keys(JSON.parse(first).targets), ["a.first", "z.last"]);
  assert.deepEqual(
    fs.readdirSync(path.dirname(ledgerPath(qaOut))).filter((f) => f.includes(".tmp")),
    [],
  );
});

test("CLI: record-dispatch ×3 exits 0,0,2 and persists the park; status and record-run work", () => {
  const { root, qaOut } = app();
  const quiet = <T>(fn: () => T): T => {
    const log = console.log;
    const err = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      return fn();
    } finally {
      console.log = log;
      console.error = err;
    }
  };
  const d = ["--root", root, "record-dispatch", "--target", "app.mod", "--suite", "unit", "--run", "r1"];
  assert.equal(quiet(() => main(d)), 0);
  assert.equal(quiet(() => main(d)), 0);
  assert.equal(quiet(() => main(d)), 2);
  assert.equal(loadLedger(qaOut).targets["app.mod"].status, "parked");

  assert.equal(quiet(() => main(["--root", root, "record-verdict", "--target", "app.mod", "--run", "r1", "--verdict", "bogus"])), 2);
  assert.equal(quiet(() => main(["--root", root, "record-dispatch", "--target", "x"])), 2, "missing args is a usage error");

  const runDir = path.join(root, "runs", "r2");
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, "results.json"), JSON.stringify({ tests: [{ file: "a.ts", title: "t", status: "passed", quarantined: true }] }));
  assert.equal(quiet(() => main(["--root", root, "record-run", "--results", runDir, "--run", "r2", "--suite", "unit"])), 0);
  assert.equal(loadLedger(qaOut).quarantine["a.ts::t"].age, 1);

  let out = "";
  const log = console.log;
  console.log = (s: string) => (out += s);
  try {
    assert.equal(main(["--root", root, "status", "--json"]), 0);
  } finally {
    console.log = log;
  }
  const s = JSON.parse(out);
  assert.deepEqual(s.parked.map((p: { id: string }) => p.id), ["app.mod"]);
  assert.equal(s.quarantined, 1);
});

test("maintenanceRequests: test-defect verdicts and escalated quarantines, per suite, clearing themselves", () => {
  const { qaOut } = app();
  const l = emptyLedger();
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "test-defect", now: at() });
  recordDispatch(l, { qaOut, target: "app.cmp", suite: "component", run: "r1", now: at() });
  recordVerdict(l, { target: "app.cmp", run: "r1", verdict: "test-defect", now: at() });
  l.quarantine["e2e/qalc/a.spec.ts::t"] = {
    key: "e2e/qalc/a.spec.ts::t", file: "e2e/qalc/a.spec.ts", title: "t", suite: "automation", target: "app.flow",
    status: "quarantined", age: 3, firstRun: "r1", lastRun: "r3", runs: ["r1", "r2", "r3"], escalate: "escalate-to-maintenance",
  };
  l.quarantine["e2e/qalc/b.spec.ts::t"] = {
    key: "e2e/qalc/b.spec.ts::t", file: "e2e/qalc/b.spec.ts", title: "t", suite: "automation", target: null,
    status: "quarantined", age: 1, firstRun: "r3", lastRun: "r3", runs: ["r3"], escalate: null,
  };
  const unit = maintenanceRequests(l, "unit");
  assert.deepEqual([...unit.targets.keys()], ["app.mod"], "only this suite's targets");
  assert.match(unit.targets.get("app.mod")!, /test-defect/);
  const auto = maintenanceRequests(l, "automation");
  assert.deepEqual([...auto.files.keys()], ["e2e/qalc/a.spec.ts"], "only escalated quarantines");
  assert.match(auto.targets.get("app.flow")!, /quarantined 3 run\(s\), escalated/);
  // A green verdict clears the request.
  recordVerdict(l, { target: "app.mod", run: "r2", verdict: "executed-green", now: at() });
  assert.equal(maintenanceRequests(l, "unit").targets.size, 0);
});

// ---------------------------------------------------------------------------
// decision 66 — oracle-defect, held targets, confirm-dispute evidence
// ---------------------------------------------------------------------------

const SUITES: LedgerSuite[] = ["unit", "component", "automation"];

test("oracle-defect is accepted in every suite and is not green", () => {
  for (const suite of SUITES) {
    assert.equal(verdictAllowed("oracle-defect", suite), null, suite);
    const l = emptyLedger();
    const r = recordVerdict(l, { target: `t.${suite}`, run: "r1", verdict: "oracle-defect", suite, now: at() });
    assert.equal(r.ok, true, `${suite}: ${r.message}`);
    assert.equal(l.targets[`t.${suite}`].lastVerdict, "oracle-defect");
  }
  // Not green: it does not close the design cycle.
  const { qaOut } = app();
  const l = emptyLedger();
  recordDispatch(l, { qaOut, target: "app.mod", suite: "unit", run: "r1", now: at() });
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "oracle-defect", now: at() });
  assert.equal(l.targets["app.mod"].designAttempts, 1);
});

test("maintenanceRequests: pinned for every pre-existing verdict; oracle-defect holds instead of redesigning", () => {
  // The suite each verdict is legal in (invariant §8), and whether it requests maintenance.
  const table: [Verdict, LedgerSuite, boolean][] = [
    ["executed-green", "unit", false],
    ["executed-green-live", "component", false],
    ["runtime-proven", "automation", false],
    ["test-defect", "unit", true],
    ["product-bug", "unit", false],
    ["env-flake", "unit", false],
    ["parked", "unit", false],
    ["not-proven", "unit", false],
    ["oracle-defect", "unit", false], // decision 66: holds, never redesigns
    ["oracle-defect", "component", false],
    ["oracle-defect", "automation", false],
  ];
  for (const [verdict, suite, requests] of table) {
    const l = emptyLedger();
    assert.equal(recordVerdict(l, { target: "x", run: "r1", verdict, suite, now: at() }).ok, true, verdict);
    const m = maintenanceRequests(l, suite);
    assert.deepEqual([...m.targets.keys()], requests ? ["x"] : [], `${verdict} [${suite}]`);
    assert.equal(m.files.size, 0);
  }
  // A test-defect superseded by an oracle-defect stops requesting maintenance.
  const l = emptyLedger();
  recordVerdict(l, { target: "x", run: "r1", verdict: "test-defect", suite: "unit", now: at() });
  recordVerdict(l, { target: "x", run: "r2", verdict: "oracle-defect", held: "ISSUE-4", now: at() });
  assert.equal(maintenanceRequests(l, "unit").targets.size, 0);
});

test("--held is accepted only with product-bug or oracle-defect, and only as ISSUE-<n>", () => {
  for (const verdict of ["product-bug", "oracle-defect"] as Verdict[]) {
    const l = emptyLedger();
    const r = recordVerdict(l, { target: "app.mod", run: "r1", verdict, suite: "unit", held: "ISSUE-3", now: at() });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(l.targets["app.mod"].held, { issue: "ISSUE-3", since: "r1" });
    assert.match(r.message, /held on ISSUE-3/);
  }
  const refusedFor: [Verdict, LedgerSuite][] = [
    ["test-defect", "unit"],
    ["env-flake", "unit"],
    ["parked", "unit"],
    ["not-proven", "unit"],
    ["executed-green", "unit"],
    ["executed-green-live", "component"],
    ["runtime-proven", "automation"],
  ];
  for (const [verdict, suite] of refusedFor) {
    const l = emptyLedger();
    const r = recordVerdict(l, { target: "app.mod", run: "r1", verdict, suite, held: "ISSUE-3" });
    assert.equal(r.ok, false, verdict);
    assert.match(r.message, /REFUSED: --held is accepted only with verdict product-bug or oracle-defect/);
    assert.deepEqual(l.targets, {}, `${verdict}: a refusal touches nothing`);
  }
  for (const bad of ["ISSUE-", "issue-3", "ISSUE-3a", "BUG-3", "ISSUE-x", " ISSUE-3"]) {
    const l = emptyLedger();
    const r = recordVerdict(l, { target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", held: bad });
    assert.equal(r.ok, false, bad);
    assert.match(r.message, /is not an issue id \(expected ISSUE-<n>\)/);
    assert.deepEqual(l.targets, {});
  }
});

test("re-holding on the same issue keeps since; a different issue starts a new hold", () => {
  const l = emptyLedger();
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-3", now: at() });
  recordVerdict(l, { target: "app.mod", run: "r2", verdict: "product-bug", held: "ISSUE-3", now: at() });
  assert.deepEqual(l.targets["app.mod"].held, { issue: "ISSUE-3", since: "r1" });
  recordVerdict(l, { target: "app.mod", run: "r3", verdict: "oracle-defect", held: "ISSUE-7", now: at() });
  assert.deepEqual(l.targets["app.mod"].held, { issue: "ISSUE-7", since: "r3" });
  // A failure verdict without --held leaves the hold alone (same failure, linked to the known issue).
  recordVerdict(l, { target: "app.mod", run: "r4", verdict: "product-bug", now: at() });
  assert.deepEqual(l.targets["app.mod"].held, { issue: "ISSUE-7", since: "r3" });
});

test("every green verdict clears the hold; parked does not", () => {
  for (const [verdict, suite] of [
    ["executed-green", "unit"],
    ["executed-green-live", "component"],
    ["runtime-proven", "automation"],
  ] as [Verdict, LedgerSuite][]) {
    const l = emptyLedger();
    recordVerdict(l, { target: "t", run: "r1", verdict: "product-bug", suite, held: "ISSUE-1", now: at() });
    const r = recordVerdict(l, { target: "t", run: "r2", verdict, now: at() });
    assert.equal(r.ok, true, r.message);
    assert.equal(l.targets["t"].held, undefined, `${verdict} clears the hold`);
    assert.match(r.message, /hold on ISSUE-1 cleared/);
    assert.deepEqual(heldTargets(l), []);
  }
  const l = emptyLedger();
  recordVerdict(l, { target: "t", run: "r1", verdict: "oracle-defect", suite: "unit", held: "ISSUE-2", now: at() });
  recordVerdict(l, { target: "t", run: "r2", verdict: "parked", now: at() });
  assert.equal(l.targets["t"].status, "parked");
  assert.deepEqual(l.targets["t"].held, { issue: "ISSUE-2", since: "r1" }, "parking does not fix the bug");
  // Even a parked target's hold clears on a green — the file went all-green.
  recordVerdict(l, { target: "t", run: "r3", verdict: "executed-green", now: at() });
  assert.equal(l.targets["t"].held, undefined);
});

test("heldTargets lists held targets sorted by id; status renders them as their own section", () => {
  const l = emptyLedger();
  recordVerdict(l, { target: "z.last", run: "r2", verdict: "oracle-defect", suite: "component", held: "ISSUE-9", now: at() });
  recordVerdict(l, { target: "a.first", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-10", now: at() });
  recordVerdict(l, { target: "m.free", run: "r1", verdict: "product-bug", suite: "unit", now: at() });
  recordVerdict(l, { target: "b.mid", run: "r3", verdict: "product-bug", suite: "automation", held: "ISSUE-2", now: at() });
  assert.deepEqual(heldTargets(l), [
    { target: "a.first", issue: "ISSUE-10", since: "r1" },
    { target: "b.mid", issue: "ISSUE-2", since: "r3" },
    { target: "z.last", issue: "ISSUE-9", since: "r2" },
  ]);
  const s = ledgerStatus(l);
  assert.deepEqual(s.held, heldTargets(l));
  const text = renderStatus(s);
  assert.match(text, / 3 held /);
  assert.match(text, /HELD ON BUG[^\n]*\n  a\.first — held-on-bug: ISSUE-10 since run r1\n  b\.mid — held-on-bug: ISSUE-2 since run r3\n  z\.last — held-on-bug: ISSUE-9 since run r2\n/);
  assert.match(renderStatus(ledgerStatus(emptyLedger())), /HELD ON BUG[^\n]*\n  none/);
});

/** A `confirm-dispute` decision the human wrote for app.mod. */
const settled = (decision: string) => ({ gate: "confirm-dispute", target: "app.mod", decision, by: "human", at: "t", notes: "" });

test("--gate: the confirm-dispute decision must be this target's, a human's, and BE the verdict recorded", () => {
  // Accepted for each verdict a human can settle a dispute as; the path is stored.
  for (const v of ["product-bug", "test-defect", "oracle-defect", "env-flake"] as Verdict[]) {
    const l = emptyLedger();
    const r = recordVerdict(l, { target: "app.mod", run: "r1", verdict: v, suite: "unit", gate: "g/009.json", ...decisionOf(settled(v)), now: at() });
    assert.equal(r.ok, true, r.message);
    assert.equal(l.targets["app.mod"].verdicts[0].gate, "g/009.json");
    assert.match(r.message, /settled at gate g\/009\.json/);
  }
  // Without --gate no `gate` key is written (older ledgers round-trip unchanged).
  const plain = emptyLedger();
  recordVerdict(plain, { target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", now: at() });
  assert.equal("gate" in plain.targets["app.mod"].verdicts[0], false);

  const refused = (verdict: Verdict, d: Record<string, unknown>, exists = true) => {
    const l = emptyLedger();
    const r = recordVerdict(l, {
      target: "app.mod", run: "r1", verdict, suite: "unit", gate: "g/009-x.decision.json",
      gateExists: () => exists, gateRead: () => JSON.stringify(d),
    });
    assert.equal(r.ok, false);
    assert.deepEqual(l.targets, {}, "a refusal touches nothing");
    return r.message;
  };
  assert.match(refused("product-bug", settled("test-defect")), /settled the case as test-defect, not product-bug/);
  assert.match(refused("product-bug", settled("unresolved")), /records "unresolved" — the case stays disputed/);
  assert.match(refused("product-bug", { ...settled("product-bug"), target: "app.other" }), /for target app\.other, not app\.mod/);
  assert.match(refused("product-bug", { ...settled("product-bug"), by: "policy" }), /not a human decision/);
  assert.match(refused("product-bug", { ...settled("product-bug"), gate: "design-attempts-override" }), /not a `confirm-dispute` decision/);
  assert.match(refused("product-bug", settled("product-bug"), false), /not found/);
  // A green is never a dispute's answer, even when the file says so.
  assert.match(refused("executed-green", settled("executed-green")), /not a confirm-dispute option/);

  // --gate and --held together: the dispute settled as a product bug, and the target holds.
  const l = emptyLedger();
  const both = recordVerdict(l, {
    target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-5", gate: "g.json", ...decisionOf(settled("product-bug")), now: at(),
  });
  assert.equal(both.ok, true, both.message);
  assert.deepEqual(heldTargets(l), [{ target: "app.mod", issue: "ISSUE-5", since: "r1" }]);
});

test("CLI: record-verdict --held / --gate persist, refusals exit 2, status shows the hold", () => {
  const { root, qaOut } = app();
  const quiet = <T>(fn: () => T): { code: T; out: string; err: string } => {
    const log = console.log;
    const error = console.error;
    let out = "";
    let err = "";
    console.log = (s: string) => (out += s + "\n");
    console.error = (s: string) => (err += s + "\n");
    try {
      return { code: fn(), out, err };
    } finally {
      console.log = log;
      console.error = error;
    }
  };
  const v = (...extra: string[]) =>
    quiet(() => main(["--root", root, "record-verdict", "--target", "app.mod", "--run", "r1", "--suite", "unit", ...extra]));

  const wrongVerdict = v("--verdict", "test-defect", "--held", "ISSUE-3");
  assert.equal(wrongVerdict.code, 2);
  assert.match(wrongVerdict.err, /--held is accepted only with verdict product-bug or oracle-defect/);
  assert.equal(v("--verdict", "product-bug", "--held", "BUG-3").code, 2);
  assert.equal(v("--verdict", "product-bug", "--held").code, 2, "a bare --held is a usage error");
  assert.equal(fs.existsSync(ledgerPath(qaOut)), false, "no refusal wrote the ledger");

  // The decision file, as the skill writes it, relative to --root.
  const gates = path.join(root, "runs", "r1", "gates");
  fs.mkdirSync(gates, { recursive: true });
  fs.writeFileSync(path.join(gates, "009-confirm-dispute.decision.json"), JSON.stringify({ target: "app.mod", decision: "oracle-defect", by: "human", at: "t", notes: "" }));
  const gateArg = "runs/r1/gates/009-confirm-dispute.decision.json";
  assert.equal(v("--verdict", "product-bug", "--gate", gateArg).code, 2, "decision says oracle-defect");
  const ok = v("--verdict", "oracle-defect", "--held", "ISSUE-3", "--gate", gateArg);
  assert.equal(ok.code, 0, ok.err);
  const t = loadLedger(qaOut).targets["app.mod"];
  assert.deepEqual(t.held, { issue: "ISSUE-3", since: "r1" });
  assert.equal(t.verdicts[0].gate, path.resolve(root, gateArg));

  const status = quiet(() => main(["--root", root, "status"]));
  assert.match(status.out, /HELD ON BUG[^\n]*\n  app\.mod — held-on-bug: ISSUE-3 since run r1/);
  const json = quiet(() => main(["--root", root, "status", "--json"]));
  assert.deepEqual(JSON.parse(json.out).held, [{ target: "app.mod", issue: "ISSUE-3", since: "r1" }]);

  // Green clears it on disk.
  assert.equal(quiet(() => main(["--root", root, "record-verdict", "--target", "app.mod", "--run", "r2", "--verdict", "executed-green"])).code, 0);
  assert.equal(loadLedger(qaOut).targets["app.mod"].held, undefined);
});

// ---------------------------------------------------------------------------
// decision 68 — release-hold: a human's `scrap` is the only thing that deletes `held`
// ---------------------------------------------------------------------------

function heldFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-release-"));
  const qaOut = path.join(root, "ui-graph-out");
  const l = emptyLedger();
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-3", now: at() });
  saveLedger(qaOut, l, at());
  const gate = (over: Record<string, unknown> = {}, name = "ISSUE-3.decision.json") => {
    const f = path.join(root, name);
    fs.writeFileSync(f, JSON.stringify({ gate: "held-reevaluate", target: "app.mod", decision: "scrap", by: "human", at: at(), notes: "", ...over }));
    return f;
  };
  return { root, qaOut, l, gate };
}

test("releaseHold: a human scrap for that target deletes `held` and only `held`", () => {
  const { l, gate } = heldFixture();
  const before = JSON.parse(JSON.stringify(l.targets["app.mod"]));
  const r = releaseHold(l, { target: "app.mod", run: "r5", gate: gate() });
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /hold released: app\.mod \(was held on ISSUE-3/);
  const { held, ...rest } = before;
  assert.equal(l.targets["app.mod"].held, undefined);
  assert.deepEqual(l.targets["app.mod"], rest, "verdicts, attempts and status are history, untouched");
  assert.deepEqual(heldTargets(l), []);
});

test("releaseHold refuses — and changes nothing — with no file, a policy decision, a keep, another target, another gate, or no hold", () => {
  const { root, l, gate } = heldFixture();
  const snapshot = JSON.stringify(l);
  const refused = (f: string, target = "app.mod", re: RegExp) => {
    const r = releaseHold(l, { target, run: "r5", gate: f });
    assert.equal(r.ok, false, f);
    assert.match(r.message, re);
    assert.equal(JSON.stringify(l), snapshot, "a refusal changes nothing");
  };
  refused(path.join(root, "missing.json"), "app.mod", /not found/);
  refused(gate({ by: "policy" }), "app.mod", /not a human decision/);
  refused(gate({ decision: "keep" }), "app.mod", /records "keep", not scrap/);
  refused(gate({ target: "app.other" }), "app.mod", /is for target app\.other/);
  refused(gate({ gate: "promotion" }), "app.mod", /not a `held-reevaluate` decision/);
  refused(gate({ decision: "hold" }), "app.mod", /not an approval/);
  const ok = gate();
  refused(ok, "app.unheld", /is for target app\.mod/);
  const u = emptyLedger();
  recordVerdict(u, { target: "app.mod", run: "r1", verdict: "executed-green", suite: "unit", now: at() });
  assert.equal(releaseHold(u, { target: "app.mod", run: "r5", gate: ok }).ok, false, "not held");
});

test("CLI release-hold: scrap releases and saves; a refusal exits 2 and leaves the file alone", () => {
  const { root, qaOut, gate } = heldFixture();
  const run = (extra: string[]) => {
    const [log, err] = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      return main(["--root", root, "release-hold", "--target", "app.mod", "--run", "r5", ...extra]);
    } finally {
      [console.log, console.error] = [log, err];
    }
  };
  const bytes = () => fs.readFileSync(ledgerPath(qaOut), "utf8");
  const before = bytes();
  assert.equal(run(["--gate", gate({ decision: "keep" })]), 2);
  assert.equal(bytes(), before);
  assert.equal(run([]), 2, "--gate is required");
  assert.equal(run(["--gate", gate()]), 0);
  assert.deepEqual(heldTargets(loadLedger(qaOut)), []);
});
