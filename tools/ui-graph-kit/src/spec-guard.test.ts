/**
 * `runPreExecGuards` — S3 / S5 (BLOCKERS N16, N17, N34).
 *
 * Built on a throwaway app dir: a packet written the way the emitters write
 * it, a staged file with a provenance header, and a spec document. Each case
 * breaks exactly one link in that chain.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { countQuestionRows, packetBodyHashes, parseProvenance, questionQueueFindings, runPreExecGuards } from "./spec-guard.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const GRAPH = JSON.stringify({ version: 3, nodes: { apis: [] }, edges: [] });

function fixture(opts: {
  body?: string;
  headerHash?: string;
  openQuestions?: number;
  queueRows?: number;
  contract?: { slug: string; hashInHeader: string; hashOnDisk: string | null };
  testBody?: string;
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-guard-"));
  const qa = path.join(root, "ui-graph-out", "qa");
  fs.mkdirSync(path.join(qa, "module-packets"), { recursive: true });
  fs.mkdirSync(path.join(qa, "test-specs"), { recursive: true });
  fs.writeFileSync(path.join(root, "ui-graph-out", "ui-graph.json"), GRAPH);

  // Written exactly as module-backlog.ts writes it: fm + "\n# id\n" + body.
  const body = opts.body ?? "## Mission\n\nrow 1\n";
  const packet = `---\npacket: app.mod\npacket-hash: ${sha(body)}\n---\n\n# app.mod\n${body}`;
  fs.writeFileSync(path.join(qa, "module-packets", "app.mod.md"), packet);

  const contractLine = opts.contract ? ` *  contract: ${opts.contract.slug}@${opts.contract.hashInHeader}\n` : "";
  if (opts.contract?.hashOnDisk) {
    fs.mkdirSync(path.join(qa, "api-contracts"), { recursive: true });
    fs.writeFileSync(
      path.join(qa, "api-contracts", `${opts.contract.slug}.md`),
      `---\ncontract-hash: ${opts.contract.hashOnDisk}\n---\n\nbody\n`,
    );
  }
  const staged =
    `/** qalc-provenance\n *  packet: app.mod\n *  suite: unit\n *  packet-hash: ${opts.headerHash ?? sha(body)}\n` +
    ` *  graph-hash: deadbeef\n${contractLine} *  spec-version: 1\n */\n` +
    (opts.testBody ?? `it("a", () => { expect(f(1)).toBe(2); });\n`);
  fs.writeFileSync(path.join(root, "a.staged.ts"), staged);

  const rows = Array.from({ length: opts.queueRows ?? 0 }, (_, i) => `| Q${i + 1} | advisory | q | why | if |`).join("\n");
  fs.writeFileSync(
    path.join(qa, "test-specs", "app.mod.md"),
    `---\nspec-for: app.mod\nopen-questions: ${opts.openQuestions ?? 0}\n---\n\n## 9. Question queue\n\n| id | kind | q | why | if |\n|---|---|---|---|---|\n${rows}\n`,
  );
  return root;
}

const checks = (root: string, severity: "fail" | "warn" = "fail") =>
  runPreExecGuards({ root, suite: "unit", files: ["a.staged.ts"] })
    .findings.filter((f) => f.severity === severity)
    .map((f) => f.check);

test("runPreExecGuards", async (t) => {
  await t.test("a clean chain passes (graph moved → warn only)", () => {
    const root = fixture({});
    const r = runPreExecGuards({ root, suite: "unit", files: ["a.staged.ts"] });
    assert.equal(r.ok, true);
    assert.deepEqual(checks(root, "warn"), ["graph-hash"]);
  });

  await t.test("N16: packet body changed after design → fail", () => {
    assert.deepEqual(checks(fixture({ headerHash: sha("## Mission\n\nold row\n") })), ["packet-hash"]);
  });

  await t.test("N34: the hash is recomputed from the body, not read from the packet frontmatter", () => {
    const root = fixture({});
    const f = path.join(root, "ui-graph-out", "qa", "module-packets", "app.mod.md");
    // Edit the body but leave the frontmatter hash alone — a stale self-vouching packet.
    fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("row 1", "row 1 edited"));
    assert.deepEqual(checks(root), ["packet-hash"]);
  });

  await t.test("N17: open-questions must be the literal queue count, advisory included", () => {
    assert.deepEqual(checks(fixture({ openQuestions: 0, queueRows: 6 })), ["open-questions"]);
    assert.deepEqual(checks(fixture({ openQuestions: 6, queueRows: 6 })), []);
  });

  await t.test("backend contract changed since design → fail; unchanged → pass", () => {
    const h = "a".repeat(64);
    assert.deepEqual(checks(fixture({ contract: { slug: "POST__api_x", hashInHeader: h, hashOnDisk: "b".repeat(64) } })), [
      "contract-hash",
    ]);
    assert.deepEqual(checks(fixture({ contract: { slug: "POST__api_x", hashInHeader: h, hashOnDisk: h } })), []);
    assert.deepEqual(checks(fixture({ contract: { slug: "POST__api_x", hashInHeader: h, hashOnDisk: null } })), [
      "contract-hash",
    ]);
  });

  await t.test("the assertion lint runs as part of the guard", () => {
    assert.deepEqual(checks(fixture({ testBody: `it("a", () => { expect(v).toEqual(expect.any(String)); });\n` })), [
      "assert-lint",
    ]);
  });

  await t.test("no provenance header → fail", () => {
    const root = fixture({});
    fs.writeFileSync(path.join(root, "a.staged.ts"), `it("a", () => { expect(1).toBe(1); });\n`);
    assert.deepEqual(checks(root), ["provenance"]);
  });
});

test("helpers", async (t) => {
  await t.test("packetBodyHashes covers both emitter layouts", () => {
    const body = "## Mission\nx\n";
    assert.ok(packetBodyHashes(`---\na: 1\n---\n\n# id\n${body}`).includes(sha(body)));
    assert.ok(packetBodyHashes(`---\na: 1\n---\n\n${body}`).includes(sha(body)));
    assert.ok(packetBodyHashes(`---\r\na: 1\r\n---\r\n\r\n${body}`).includes(sha(body)));
  });

  await t.test("parseProvenance accepts `spec:` (component contract) and contract lines", () => {
    const p = parseProvenance(`/** qalc-provenance\n *  spec: app.C\n *  packet-hash: abc\n *  contract: GET__api_x@0123456789ab\n */`);
    assert.equal(p.packet, "app.C");
    assert.equal(p.packetHash, "abc");
    assert.deepEqual(p.contracts, [{ slug: "GET__api_x", hash: "0123456789ab" }]);
  });

  await t.test("countQuestionRows counts Q-rows once each, bold ids included", () => {
    assert.equal(countQuestionRows("| Q1 | a |\n| **Q2** | b |\n| Q1 | dup |\n| NC-1 | no |"), 2);
  });

  await t.test("countQuestionRows reads bold-paragraph queues, confined to the queue section", () => {
    const spec = [
      "> **Q1 resolved before transcription.** not open",
      "## 8. Question queue — 2 open, both advisory",
      "",
      "**Q2 — a conflict.**",
      "text",
      "**Q3 — not computed.**",
      "## 9. Non-coverage",
      "**Q9 — not in the queue**",
    ].join("\n");
    assert.equal(countQuestionRows(spec), 2);
  });

  await t.test("the question queue has one fixed format: a flat list of Q<n>; resolved questions live elsewhere", () => {
    const good = [
      "## 8. Question queue",
      "| id | severity | need |",
      "|---|---|---|",
      "| Q10 | blocking | a |",
      "| Q11 | advisory | b |",
      "- **Q12 — scope.** advisory",
      "",
      "## 9. Resolved questions",
      "| id | closed by |",
      "|---|---|",
      "| Q1 | §5.11 Q9 |",
      "| Q2 | gate 006 |",
    ].join("\n");
    assert.equal(countQuestionRows(good), 3, "the resolved section is never counted");
    assert.deepEqual(questionQueueFindings(good), []);
    assert.deepEqual(questionQueueFindings("## 8. Question queue\n\nNone.\n"), []);
    assert.equal(countQuestionRows("## 8. Question queue\n\nNone.\n"), 0);
    assert.match(questionQueueFindings("## 3. Test list\n\n| 1 | x |\n").join(" | "), /no `Question queue` section/);
  });

  await t.test("the queue shapes the lane-era parser absorbed are now spec defects, each named", () => {
    // From live runs: history tables and sub-headings inside the queue, ids like QN1, A4-QQ-1, C-Q6.
    const nested = [
      "## 8. Question queue",
      "### Prior questions (attempt 2): all resolved",
      "| Q1 | resolved |",
      "### Open",
      "| id | severity |",
      "|---|---|",
      "| QN1 | blocking |",
      "| Q10 | blocking |",
      "**A4-QQ-1: advisory.**",
      "| C-Q6 | blocking |",
    ].join("\n");
    const f = questionQueueFindings(nested).join(" | ");
    assert.match(f, /sub-heading \("Prior questions \(attempt 2\): all resolved"\)/);
    assert.match(f, /question id "QN1" is not Q<n>/);
    assert.match(f, /question id "A4-QQ-1" is not Q<n>/);
    assert.match(f, /question id "C-Q6" is not Q<n>/);
    assert.match(questionQueueFindings("## 8. Question queue\n| Q3 | answered by gate 006 |\n").join(" | "), /Q3 reads as resolved/);
    // The count reads only well-formed open ids, so a malformed queue cannot pass by luck.
    assert.equal(countQuestionRows(nested), 2);
  });

  await t.test("a trailing YAML comment on open-questions does not break the count check", async () => {
    // The fixture writes the frontmatter value verbatim, so a comment rides along.
    assert.deepEqual(checks(fixture({ openQuestions: "6   # 0 blocking + 6 advisory" as unknown as number, queueRows: 6 })), []);
  });
});
