/**
 * The gate audit trail's one job: make a human override visible.
 *
 *   npx tsx --test src/gate.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeGate, readGates, readHumanDecision, CONFIRM_DISPUTE_OPTIONS, HELD_REEVALUATE_OPTIONS } from "./gate.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "qalc-gate-"));

const packet = (policyAnswer: string | null) => ({
  gate: "spec-review" as const,
  target: "saas.validation.schemas",
  opened: "2026-09-25T10:00:00.000Z",
  question: "Approve this test spec for transcription?",
  context: ["qa/test-specs/saas.validation.schemas.md"],
  options: ["approve", "edit-then-approve", "defer-target", "abort-run"],
  "policy-answer": policyAnswer,
  "policy-reason": policyAnswer === null ? null : "2 open question(s) > max-open-questions 0",
});

const decision = (d: string) => ({
  gate: "spec-review" as const,
  target: "saas.validation.schemas",
  decision: d,
  by: "human" as const,
  at: "2026-09-25T10:01:00.000Z",
  notes: "",
});

describe("writeGate", () => {
  test("records an override when the human departs from policy", () => {
    const dir = tmp();
    const r = writeGate(dir, 2, packet("reject"), decision("approve"));
    assert.equal(r.overrodePolicy, true);
    const written = JSON.parse(fs.readFileSync(r.decisionFile, "utf8"));
    assert.equal(written["overrode-policy"], true, "an override must be visible in the file itself");
  });

  test("records agreement as agreement", () => {
    const dir = tmp();
    const r = writeGate(dir, 2, packet("approve"), decision("approve"));
    assert.equal(r.overrodePolicy, false);
  });

  test("no policy rule means no override", () => {
    const dir = tmp();
    const r = writeGate(dir, 1, packet(null), decision("approve"));
    assert.equal(r.overrodePolicy, false, "absence of a rule is not an override of one");
  });

  test("writes BOTH halves — a decision with no packet hides what was asked", () => {
    const dir = tmp();
    const r = writeGate(dir, 3, packet("reject"), decision("approve"));
    assert.equal(fs.existsSync(r.packetFile), true);
    assert.equal(fs.existsSync(r.decisionFile), true);
    const p = JSON.parse(fs.readFileSync(r.packetFile, "utf8"));
    assert.deepEqual(p.options, ["approve", "edit-then-approve", "defer-target", "abort-run"]);
  });

  test("seq is zero-padded so gates sort in run order", () => {
    const dir = tmp();
    writeGate(dir, 10, packet(null), decision("approve"));
    writeGate(dir, 2, packet(null), decision("approve"));
    const names = fs.readdirSync(path.join(dir, "gates")).sort();
    assert.equal(names[0].startsWith("002-"), true, "002 must sort before 010");
  });

  test("readGates returns the pairs in order", () => {
    const dir = tmp();
    writeGate(dir, 1, { ...packet(null), gate: "target-selection" }, { ...decision("approve"), gate: "target-selection" });
    writeGate(dir, 2, packet("reject"), decision("approve"));
    const gates = readGates(dir);
    assert.equal(gates.length, 2);
    assert.equal(gates[0].packet?.gate, "target-selection");
    assert.equal(gates[1].decision?.["overrode-policy"], true);
  });
});

describe("confirm-dispute (decision 66)", () => {
  const file = "runs/r1/gates/004-confirm-dispute.decision.json";
  const read = (decision: string) =>
    readHumanDecision(file, "confirm-dispute", {
      target: "saas.lib.api",
      exists: () => true,
      read: () => JSON.stringify({ gate: "confirm-dispute", target: "saas.lib.api", decision, by: "human", at: "t", notes: "" }),
    });

  test("every option is a verdict the human chose, so every one reads as an approval", () => {
    for (const option of CONFIRM_DISPUTE_OPTIONS) {
      const r = read(option);
      assert.equal(r.ok, true, `${option} must not read as a refusal`);
    }
  });

  test("a decision for another target does not settle this case", () => {
    const r = readHumanDecision(file, "confirm-dispute", {
      target: "saas.lib.api",
      exists: () => true,
      read: () => JSON.stringify({ gate: "confirm-dispute", target: "saas.other", decision: "product-bug", by: "human", at: "t", notes: "" }),
    });
    assert.equal(r.ok, false);
  });
});

// Decision 68 — the held-reevaluate gate: both options are choices the human made.
test("held-reevaluate: scrap and keep both read as approvals; a refusal word or a policy answer does not", () => {
  const dir = tmp();
  for (const d of HELD_REEVALUATE_OPTIONS) {
    const f = path.join(dir, `${d}.decision.json`);
    fs.writeFileSync(f, JSON.stringify({ gate: "held-reevaluate", target: "t", decision: d, by: "human", at: "now", notes: "" }));
    const r = readHumanDecision(f, "held-reevaluate", { target: "t" });
    assert.equal(r.ok, true, d);
  }
  assert.deepEqual([...HELD_REEVALUATE_OPTIONS], ["scrap", "keep"]);
  const f = path.join(dir, "x.decision.json");
  fs.writeFileSync(f, JSON.stringify({ gate: "held-reevaluate", target: "t", decision: "scrap", by: "policy" }));
  assert.equal(readHumanDecision(f, "held-reevaluate", { target: "t" }).ok, false);
  fs.writeFileSync(f, JSON.stringify({ gate: "spec-review", target: "t", decision: "scrap", by: "human" }));
  assert.equal(readHumanDecision(f, "held-reevaluate", { target: "t" }).ok, false, "another gate's decision");
  fs.writeFileSync(f, JSON.stringify({ gate: "held-reevaluate", target: "other", decision: "scrap", by: "human" }));
  assert.equal(readHumanDecision(f, "held-reevaluate", { target: "t" }).ok, false, "another target's decision");
});
