/**
 * The tally decides what a failure means; these tests pin every rule of
 * decision 66 and the one property the firewall rests on — nothing the code
 * judge read reaches a file a designer can open.
 *
 *   npx tsx --test src/confirm-tally.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  VOTE_VERDICTS,
  decideCase,
  divergenceInGrant,
  reconcile,
  rollUp,
  runTally,
  validateVote,
  type TallyRow,
  type Vote,
  type VoteVerdict,
} from "./confirm-tally.js";

const vote = (lens: Vote["lens"], verdict: VoteVerdict, extra: Partial<Vote> = {}): Vote => ({
  key: "k",
  lens,
  verdict,
  citations: ["spec.md:3"],
  ...extra,
});
const GRANT = ["src/useCreate.ts"];

describe("validateVote", () => {
  test("an uncited verdict is void; an uncited NEEDS_VERIFICATION stands", () => {
    assert.ok("error" in validateVote({ key: "k", lens: "oracle", verdict: "PRODUCT_BUG", citations: [] }, "k", "oracle"));
    assert.ok("vote" in validateVote({ key: "k", lens: "oracle", verdict: "NEEDS_VERIFICATION" }, "k", "oracle"));
  });
  test("a vote for another case, another lens or an unknown verdict does not count", () => {
    const c = ["a:1"];
    assert.ok("error" in validateVote({ key: "x", lens: "oracle", verdict: "PRODUCT_BUG", citations: c }, "k", "oracle"));
    assert.ok("error" in validateVote({ key: "k", lens: "env", verdict: "PRODUCT_BUG", citations: c }, "k", "oracle"));
    assert.ok("error" in validateVote({ key: "k", lens: "oracle", verdict: "MAYBE", citations: c }, "k", "oracle"));
    assert.ok("error" in validateVote(undefined, "k", "oracle"));
  });
});

describe("divergenceInGrant", () => {
  test("matches a granted file by path, with or without a column", () => {
    assert.equal(divergenceInGrant("src/useCreate.ts:42", GRANT), true);
    assert.equal(divergenceInGrant("D:\\app\\src\\useCreate.ts:42:7", GRANT), true);
    assert.equal(divergenceInGrant("src/other.ts:42", GRANT), false);
    assert.equal(divergenceInGrant("matches_oracle", GRANT), false);
    assert.equal(divergenceInGrant(undefined, GRANT), false);
  });
});

describe("decideCase — every vote combination", () => {
  const backed = ["yes", "no", "unclear"] as const;
  for (const o of VOTE_VERDICTS)
    for (const c of VOTE_VERDICTS)
      for (const e of VOTE_VERDICTS)
        for (const ab of backed)
          for (const inGrant of [true, false]) {
            const d = decideCase(
              {
                oracle: vote("oracle", o, { assertion_backed: ab }),
                code: vote("code", c, { divergence: inGrant ? "src/useCreate.ts:42" : "matches_oracle" }),
                env: vote("env", e),
              },
              GRANT,
            );
            const votes = [o, c, e];
            const n = (v: VoteVerdict) => votes.filter((x) => x === v).length;
            const label = `${o}/${c}/${e} backed=${ab} grant=${inGrant} → ${d.outcome}`;
            test(label, () => {
              if (!VOTE_VERDICTS.some((v) => n(v) >= 2)) assert.equal(d.outcome, "SPLIT");
              if (d.outcome === "PRODUCT_BUG") {
                assert.ok(n("PRODUCT_BUG") >= 2);
                assert.notEqual(ab, "no", "veto A");
              }
              if (d.outcome === "TEST_DEFECT") {
                assert.ok(n("TEST_DEFECT") >= 2);
                assert.ok(!(c === "PRODUCT_BUG" && inGrant), "veto B");
              }
              if (d.outcome === "ENV_FLAKE") {
                assert.ok(n("ENV_FLAKE") >= 2);
                assert.equal(e, "ENV_FLAKE", "the env judge's own vote");
              }
              if (d.outcome === "ORACLE_DEFECT") assert.ok(n("ORACLE_DEFECT") >= 2);
              if (["PRODUCT_BUG", "TEST_DEFECT", "ORACLE_DEFECT", "ENV_FLAKE"].includes(d.outcome))
                assert.equal(d.confidence, n(d.outcome as VoteVerdict) === 3 ? "UNANIMOUS" : "MAJORITY");
              if (d.cause_located) assert.ok(d.outcome === "PRODUCT_BUG" && c === "PRODUCT_BUG" && inGrant);
            });
          }
});

describe("decideCase — the rules by name", () => {
  test("a missing vote is PENDING, naming the lens", () => {
    const d = decideCase({ oracle: vote("oracle", "PRODUCT_BUG"), env: vote("env", "PRODUCT_BUG") }, GRANT);
    assert.equal(d.outcome, "PENDING");
    assert.deepEqual(d.missing_lenses, ["code"]);
  });
  test("veto A: an unbacked assertion cannot prove a bug", () => {
    const d = decideCase(
      { oracle: vote("oracle", "PRODUCT_BUG", { assertion_backed: "no" }), code: vote("code", "PRODUCT_BUG"), env: vote("env", "PRODUCT_BUG") },
      GRANT,
    );
    assert.equal(d.outcome, "SPLIT");
    assert.equal(d.veto, "A");
  });
  test("veto B: a cited code divergence is not outvoted into a test defect", () => {
    const d = decideCase(
      { oracle: vote("oracle", "TEST_DEFECT"), code: vote("code", "PRODUCT_BUG", { divergence: "src/useCreate.ts:42" }), env: vote("env", "TEST_DEFECT") },
      GRANT,
    );
    assert.equal(d.outcome, "SPLIT");
    assert.equal(d.veto, "B");
  });
  test("env burden: ENV_FLAKE needs the env judge's own vote", () => {
    const d = decideCase(
      { oracle: vote("oracle", "ENV_FLAKE"), code: vote("code", "ENV_FLAKE"), env: vote("env", "NEEDS_VERIFICATION") },
      GRANT,
    );
    assert.equal(d.outcome, "SPLIT");
    assert.equal(d.veto, "env-burden");
  });
  test("rule 2a: an uncontested arrange mismatch is a test defect, confidence ARRANGE", () => {
    const nv = (l: Vote["lens"]) => vote(l, "NEEDS_VERIFICATION");
    const d = decideCase({ oracle: nv("oracle"), code: vote("code", "TEST_DEFECT", { divergence: "arrange_mismatch" }), env: nv("env") }, GRANT);
    assert.deepEqual([d.outcome, d.confidence], ["TEST_DEFECT", "ARRANGE"]);
    // A code-judge PRODUCT_BUG never wins on its own, and a contested arrange call stays split.
    assert.equal(decideCase({ oracle: nv("oracle"), code: vote("code", "PRODUCT_BUG", { divergence: "src/useCreate.ts:42" }), env: nv("env") }, GRANT).outcome, "NEEDS_VERIFICATION");
    assert.equal(decideCase({ oracle: vote("oracle", "PRODUCT_BUG"), code: vote("code", "TEST_DEFECT", { divergence: "arrange_mismatch" }), env: nv("env") }, GRANT).outcome, "SPLIT");
  });
  test("a unanimous product bug pinned to a granted file is cause-located", () => {
    const d = decideCase(
      {
        oracle: vote("oracle", "PRODUCT_BUG", { assertion_backed: "yes" }),
        code: vote("code", "PRODUCT_BUG", { divergence: "src/useCreate.ts:42" }),
        env: vote("env", "PRODUCT_BUG"),
      },
      GRANT,
    );
    assert.deepEqual([d.outcome, d.confidence, d.cause_located], ["PRODUCT_BUG", "UNANIMOUS", true]);
  });
});

describe("reconcile — gate-on modes", () => {
  const maj = { outcome: "PRODUCT_BUG", confidence: "MAJORITY", cause_located: false, veto: null, missing_lenses: [], invalid: [] } as const;
  const una = { ...maj, confidence: "UNANIMOUS" } as const;
  test("agreement corroborates in every mode", () => {
    for (const m of ["split", "split+disputed-majority", "any-dispute"] as const)
      assert.deepEqual(reconcile(maj, "product-bug", m), { triage: "CORROBORATED", needs_gate: false });
  });
  test("a majority against the triager gates unless the mode is split", () => {
    assert.deepEqual(reconcile(maj, "test-defect", "split"), { triage: "overrode-triage", needs_gate: false });
    assert.deepEqual(reconcile(maj, "test-defect", "split+disputed-majority"), { triage: "DISPUTED", needs_gate: true });
    assert.deepEqual(reconcile(maj, "test-defect", "any-dispute"), { triage: "DISPUTED", needs_gate: true });
  });
  test("a unanimous verdict against the triager stands unless the mode is any-dispute", () => {
    assert.deepEqual(reconcile(una, "test-defect", "split+disputed-majority"), { triage: "overrode-triage", needs_gate: false });
    assert.deepEqual(reconcile(una, "test-defect", "any-dispute"), { triage: "DISPUTED", needs_gate: true });
  });
  test("a split always needs a human", () => {
    assert.equal(reconcile({ ...maj, outcome: "SPLIT", confidence: null }, null, "split").needs_gate, true);
  });
});

describe("rollUp", () => {
  const row = (key: string, target: string, outcome: TallyRow["outcome"], extra: Partial<TallyRow> = {}): TallyRow => ({
    key, target, cluster: null, status: "case", votes: {}, outcome, confidence: "MAJORITY", cause_located: false,
    triage: "none", triage_verdict: null, veto: null, needs_gate: false, gate: null, settled: null,
    inherited_from: null, known_issue: null, missing_lenses: [], invalid: [], ...extra,
  });
  test("precedence oracle-defect > test-defect > product-bug > env-flake", () => {
    const t = rollUp([row("a", "T", "PRODUCT_BUG"), row("b", "T", "TEST_DEFECT"), row("c", "T", "ENV_FLAKE")]);
    assert.equal(t[0].next, "test-defect");
    assert.deepEqual(t[0].keep, ["a"], "the bug-catching assertion is kept through the redesign");
    assert.deepEqual(t[0].issue_keys, ["a"]);
    assert.equal(rollUp([row("a", "T", "ORACLE_DEFECT"), row("b", "T", "TEST_DEFECT")])[0].next, "oracle-defect");
  });
  test("pending and disputed rows hold the target", () => {
    assert.equal(rollUp([row("a", "T", "PRODUCT_BUG"), row("b", "T", "PENDING")])[0].next, "pending");
    assert.equal(rollUp([row("a", "T", "PRODUCT_BUG"), row("b", "T", "SPLIT", { needs_gate: true })])[0].next, "disputed");
  });
  test("a known issue counts as a product bug; unconfirmed falls back to the triager", () => {
    assert.equal(rollUp([row("a", "T", "KNOWN_ISSUE")])[0].ledger_verdict, "product-bug");
    const u = rollUp([row("a", "T", "UNCONFIRMED", { triage_verdict: "env-flake" })])[0];
    assert.deepEqual([u.next, u.unconfirmed], ["env-flake", true]);
  });
});

describe("runTally on disk", () => {
  const CANARY = "CANARY-SRC-7f3a";
  const setup = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-tally-"));
    const run = "r1";
    const c = path.join(root, "runs", run, "confirm");
    for (const d of ["cases", "judgements", "code", "grants"]) fs.mkdirSync(path.join(c, d), { recursive: true });
    fs.mkdirSync(path.join(root, "runs", run, "triage"), { recursive: true });
    const w = (f: string, o: unknown) => fs.writeFileSync(f, JSON.stringify(o));
    const failures = [
      { key: "T--bug", target: "T", title: "saves", status: "case", cluster: "c1" },
      { key: "T--bug2", target: "T", title: "saves twice", status: "inherited", cluster: "c1", inherited_from: "T--bug" },
      { key: "U--split", target: "U", title: "loads", status: "case", cluster: "c2" },
      { key: "V--over", target: "V", title: "later", status: "case", cluster: "c3" },
      { key: "W--known", target: "W", status: "known-issue", known_issue: "ISSUE-4" },
    ];
    w(path.join(c, "index.json"), { run, failures });
    w(path.join(c, "dispatch.json"), { run, judge: [{ key: "T--bug" }, { key: "U--split" }], unconfirmed: [{ key: "V--over" }] });
    for (const k of ["T--bug", "U--split"]) {
      w(path.join(c, "cases", `${k}.json`), { key: k, lenses: ["oracle", "code", "env-harness"] });
      w(path.join(c, "grants", `${k}.json`), { run, key: k, files: ["src/useCreate.ts"], expires: "2999-01-01T00:00:00Z" });
    }
    const v = (k: string, lens: string, verdict: string, extra = {}) => ({ key: k, lens, verdict, citations: ["x:1"], plain_summary: "s", ...extra });
    w(path.join(c, "judgements", "T--bug-oracle.json"), v("T--bug", "oracle", "PRODUCT_BUG", { assertion_backed: "yes" }));
    w(path.join(c, "judgements", "T--bug-env-harness.json"), v("T--bug", "env-harness", "PRODUCT_BUG"));
    w(path.join(c, "code", "T--bug.json"), v("T--bug", "code", "PRODUCT_BUG", {
      divergence: "src/useCreate.ts:42", reasoning: `status === 200 ${CANARY}`, plain_summary: `treats 201 as failure ${CANARY}`,
      citations: [`src/useCreate.ts:42 ${CANARY}`],
    }));
    w(path.join(c, "judgements", "U--split-oracle.json"), v("U--split", "oracle", "TEST_DEFECT"));
    w(path.join(c, "judgements", "U--split-env-harness.json"), v("U--split", "env-harness", "TEST_DEFECT"));
    w(path.join(c, "code", "U--split.json"), v("U--split", "code", "PRODUCT_BUG", { divergence: "src/useCreate.ts:9", plain_summary: CANARY }));
    w(path.join(root, "runs", run, "triage", "T--bug.json"), { verdict: "test-defect", confidence: "low" });
    w(path.join(root, "runs", run, "triage", "T--bug2.json"), { verdict: "product-bug", confidence: "high" });
    w(path.join(root, "runs", run, "triage", "V--over.json"), { verdict: "env-flake", confidence: "high" });
    return { root, run, c };
  };

  test("decides, opens one dispute gate, keeps the canary out, and settles on a human answer", () => {
    const { root, run, c } = setup();
    const r = runTally({ root, run, gateOn: "split+disputed-majority", now: () => "t" });
    assert.equal(r.ok, true);
    const by = Object.fromEntries(r.rows.map((x) => [x.key, x]));
    assert.deepEqual([by["T--bug"].outcome, by["T--bug"].confidence, by["T--bug"].cause_located, by["T--bug"].triage],
      ["PRODUCT_BUG", "UNANIMOUS", true, "overrode-triage"]);
    assert.deepEqual([by["T--bug2"].outcome, by["T--bug2"].triage], ["PRODUCT_BUG", "CORROBORATED"], "inherits its representative");
    assert.deepEqual([by["U--split"].outcome, by["U--split"].veto, by["U--split"].needs_gate], ["SPLIT", "B", true]);
    assert.equal(by["V--over"].outcome, "UNCONFIRMED");
    assert.equal(by["W--known"].outcome, "KNOWN_ISSUE");
    assert.equal(r.opened.length, 1);

    // Invariant 10: nothing the code judge wrote reaches a file a designer can read.
    const tally = fs.readFileSync(path.join(c, "tally.json"), "utf8");
    const packet = fs.readFileSync(path.join(root, r.opened[0]), "utf8");
    assert.ok(!tally.includes(CANARY) && !tally.includes("src/useCreate.ts"), "tally.json is source-free");
    assert.ok(!packet.includes(CANARY) && !packet.includes("src/useCreate.ts:9"), "the gate packet is source-free");

    // A re-run opens no second gate; a human answer settles the case.
    assert.equal(runTally({ root, run, gateOn: "split+disputed-majority", now: () => "t" }).opened.length, 0);
    fs.writeFileSync(
      path.join(root, r.opened[0]).replace(/\.packet\.json$/, ".decision.json"),
      JSON.stringify({ gate: "confirm-dispute", target: "U", decision: "product-bug", by: "human", at: "t", notes: "" }),
    );
    const settled = runTally({ root, run, gateOn: "split+disputed-majority", now: () => "t" });
    const u = settled.rows.find((x) => x.key === "U--split")!;
    assert.deepEqual([u.outcome, u.triage, u.needs_gate, u.settled], ["PRODUCT_BUG", "settled-at-gate", false, "product-bug"]);
    assert.equal(settled.targets.find((t) => t.target === "U")!.ledger_verdict, "product-bug");
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("a void vote makes the case PENDING and the run FAIL", () => {
    const { root, run, c } = setup();
    fs.writeFileSync(path.join(c, "code", "T--bug.json"), JSON.stringify({ key: "T--bug", lens: "code", verdict: "PRODUCT_BUG", citations: [] }));
    const r = runTally({ root, run, gateOn: "split", now: () => "t" });
    assert.equal(r.ok, false);
    const t = r.rows.find((x) => x.key === "T--bug")!;
    assert.deepEqual([t.outcome, t.missing_lenses], ["PENDING", ["code"]]);
    assert.ok(t.invalid.some((i) => /no citation/.test(i)));
    assert.match(r.lines.at(-1)!, /^QALC-CONFIRM: FAIL/);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("no index → FAIL with the step to run", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-tally-"));
    const r = runTally({ root, run: "r0", gateOn: "split" });
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /run ui:confirm prep first/);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
