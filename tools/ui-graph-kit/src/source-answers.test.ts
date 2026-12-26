/**
 * §5.11 arrange facts (W4): the answers file must be in the oracle's contract
 * format to be embedded; each answer carries its own hash; a spec may cite
 * §5.11 only outside its assertions and must list every answer it uses; a
 * test whose answer changed is refused before it runs.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  ANSWER_MAX_CHARS,
  answerBlocks,
  parseSourceAnswers,
  renderSourceAnswers,
  usableSourceAnswers,
  validateSourceAnswers,
} from "./source-answers.js";
import { headerSourceAnswerFindings, parseProvenance, specSourceAnswerFindings } from "./spec-guard.js";
import { checkSpec } from "./spec-check.js";

const FM = "---\nsource-answers: app.Card\nby: qa-source-oracle\nrun: r1\n---\n";
const Q1 = "Q1: Constructor parameters?\nANSWER: LeaseHttpService and Router.\nCITE: src/card.ts:12 `constructor(private lease: LeaseHttpService, private router: Router) {}`\nCONF: certain";
const Q2 = "Q2: Initial value of busy?\nANSWER: false.\nCITE: src/card.ts:8 `busy = false;`\nCONF: certain";
const Q3 = "Q3: Which tag renders the env list?\nANSWER: a p-dropdown.\nCITE: src/card.html:4 `<p-dropdown [options]=\"envs\">`\nCONF: inferred (selector in the template)";
const VALID = `${FM}\n${Q1}\n\n${Q2}\n\n---\n\n<!-- pass 2: run r1 -->\n\n${Q3}\n\nREFUSED Q4: What does save() return? — assert side\n`;

test("a file in the contract format validates; its answers carry stable per-answer hashes", () => {
  const sa = parseSourceAnswers(VALID, "app.Card");
  assert.deepEqual(sa.errors, []);
  assert.deepEqual(sa.blocks.map((b) => b.id), ["Q1", "Q2", "Q3"]);
  assert.ok(sa.blocks.every((b) => /^[0-9a-f]{16}$/.test(b.hash)));
  // Changing one answer moves only that answer's hash.
  const edited = parseSourceAnswers(VALID.replace("ANSWER: false.", "ANSWER: true."), "app.Card");
  assert.equal(edited.blocks[0].hash, sa.blocks[0].hash);
  assert.notEqual(edited.blocks[1].hash, sa.blocks[1].hash);
  assert.equal(edited.blocks[2].hash, sa.blocks[2].hash);
  assert.deepEqual(answerBlocks(VALID).map((b) => b.id), ["Q1", "Q2", "Q3"]);
});

test("prose, headings, repeated ids, missing fields and long answers are refused", () => {
  const prose = `${FM}\n# Resolved from source\n\n## A1 — Constructor\n\nConsequence: list it in providers.\n`;
  assert.match(validateSourceAnswers(prose).join(" | "), /text outside an answer block.*Resolved from source/);
  assert.match(validateSourceAnswers(prose).join(" | "), /no Q<n>: answer blocks/);
  assert.match(validateSourceAnswers(`${Q1}\n\n${Q1}\n`).join(" | "), /Q1 appears twice — number questions across passes/);
  assert.match(validateSourceAnswers("Q1: x?\nANSWER: y\nCONF: certain\n").join(" | "), /Q1: fields must be ANSWER, then CITE/);
  assert.match(validateSourceAnswers("Q1: x?\nANSWER: y\nCITE: a.ts:1 `y`\nCONF: sure\n").join(" | "), /CONF must be/);
  const long = `Q1: x?\nANSWER: ${"a".repeat(ANSWER_MAX_CHARS + 1)}\nCITE: a.ts:1 \`y\`\nCONF: certain\n`;
  assert.match(validateSourceAnswers(long).join(" | "), /ANSWER is \d+ characters/);
  assert.match(validateSourceAnswers(`${Q1}\nfunction body() { return 1; }\n`).join(" | "), /text outside an answer block/);
});

test("only a valid file is usable; a rejected one names its first reason", () => {
  assert.equal(usableSourceAnswers(parseSourceAnswers(VALID, "app.Card")).use?.id, "app.Card");
  const bad = usableSourceAnswers(parseSourceAnswers(`${FM}\n# notes\n`, "app.Card"));
  assert.equal(bad.use, null);
  assert.match(bad.rejected ?? "", /^source-answers\/app\.Card\.md: line \d+: text outside an answer block.*\(\+1 more\)$/);
  assert.deepEqual(usableSourceAnswers(null), { use: null, rejected: null });
});

test("§5.11 lists every answer's Qn@hash for the spec to copy", () => {
  const sa = parseSourceAnswers(VALID, "app.Card");
  const text = renderSourceAnswers(sa).join("\n");
  for (const b of sa.blocks) assert.ok(text.includes(`\`${b.id}@${b.hash}\``));
  assert.match(text, /a test row that cites §5\.11 is refused/);
});

const spec = (fmAnswers: string, fixtures: string, tests: string) =>
  `---\nspec: app.Card\npacket: app.Card\nopen-questions: 0\nsource-answers: [${fmAnswers}]\n---\n\n` +
  `## 3. Fixtures\n\n${fixtures}\n\n## 4. Test list\n\n${tests}\n\n## 8. Question queue\n\nNone.\n`;

test("spec rules: §5.11 never in an assertion section; cited and listed answers agree", () => {
  const sa = parseSourceAnswers(VALID, "app.Card");
  const [h1, h2] = [sa.blocks[0].hash, sa.blocks[1].hash];
  const clean = spec(`Q1@${h1}, Q2@${h2}`, "- stub LeaseHttpService (§5.11 Q1)\n- busy = false (§5.11 Q2)", "| 1 | getByRole('button') | toBeDisabled | §5.4 row 3 |");
  assert.deepEqual(specSourceAnswerFindings(clean), []);
  const inAssert = spec(`Q1@${h1}`, "- stub (§5.11 Q1)", "| 1 | getByRole('button') | toBeDisabled — §5.11 Q1 says so |");
  assert.match(specSourceAnswerFindings(inAssert).join(" | "), /an assertion section cites §5\.11 Q1/);
  const unlisted = spec(`Q1@${h1}`, "- stub (§5.11 Q1)\n- busy (§5.11 Q2)", "| 1 | x | y | §5.4 row 1 |");
  assert.match(specSourceAnswerFindings(unlisted).join(" | "), /cites §5\.11 Q2 but its frontmatter/);
  const uncited = spec(`Q1@${h1}, Q2@${h2}`, "- stub (§5.11 Q1)", "| 1 | x | y | §5.4 row 1 |");
  assert.match(specSourceAnswerFindings(uncited).join(" | "), /lists Q2, which the spec never cites/);
});

test("header rule: a test whose arranged-from answer changed or vanished is refused", () => {
  const qaOut = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-sa-"));
  fs.mkdirSync(path.join(qaOut, "qa", "source-answers"), { recursive: true });
  const file = path.join(qaOut, "qa", "source-answers", "app.Card.md");
  fs.writeFileSync(file, VALID);
  const sa = parseSourceAnswers(VALID, "app.Card");
  const packet = `---\npacket: app.Card\nsource-answers: {file: "source-answers/app.Card.md", hash: ${sa.hash}}\n---\n\n# app.Card\nbody\n`;
  const header = (q: string) => `/** qalc-provenance\n *  spec: app.Card\n *  packet-hash: ab\n${q} */\n`;
  const prov = parseProvenance(header(` *  source-answer: Q2@${sa.blocks[1].hash}\n`));
  assert.deepEqual(prov.sourceAnswers, [{ id: "Q2", hash: sa.blocks[1].hash }]);
  assert.deepEqual(headerSourceAnswerFindings(prov, packet, qaOut), []);
  // Q2's answer changes; a test that never used it is untouched, one that did is refused.
  fs.writeFileSync(file, VALID.replace("ANSWER: false.", "ANSWER: true."));
  assert.match(headerSourceAnswerFindings(prov, packet, qaOut).join(" | "), /answer Q2 changed since the test was designed/);
  const q1 = parseProvenance(header(` *  source-answer: Q1@${sa.blocks[0].hash}\n`));
  assert.deepEqual(headerSourceAnswerFindings(q1, packet, qaOut), []);
  const gone = parseProvenance(header(` *  source-answer: Q9@${"0".repeat(16)}\n`));
  assert.match(headerSourceAnswerFindings(gone, packet, qaOut).join(" | "), /answer Q9 .* is no longer in/);
  assert.match(headerSourceAnswerFindings(prov, "---\npacket: app.Card\n---\n\nbody\n", qaOut).join(" | "), /embeds no §5\.11 answers/);
  // ui:spec-check sees the same staleness before Gate B.
  const s = spec(`Q2@${sa.blocks[1].hash}`, "- busy (§5.11 Q2)", "| 1 | x | y | §5.4 row 1 |");
  assert.match(checkSpec(s, packet, qaOut).join(" | "), /lists Q2@[0-9a-f]{16} but the answer is now Q2@/);
  fs.rmSync(qaOut, { recursive: true, force: true });
});
