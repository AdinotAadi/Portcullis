/** `ui:sweep` pairing and item selection (G28) — pure parts only; no network. */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { qalcItems, sweepPairs } from "./sweep.js";

const contract = (apiId: string, cleanup: string) =>
  `---\napi-id: ${apiId}\nsource: openapi\ncleanup: ${cleanup}\n---\n# x\n\n## Response 200\n\`\`\`json\n{}\n\`\`\`\n`;

test("sweepPairs uses contract-stated pairs only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-sweep-"));
  fs.writeFileSync(path.join(dir, "POST__api_templates.md"), contract("api:POST:/api/templates", "api:DELETE:/api/templates/:id"));
  fs.writeFileSync(path.join(dir, "GET__api_templates.md"), contract("api:GET:/api/templates", "none"));
  fs.writeFileSync(path.join(dir, "POST__api_users.md"), contract("api:POST:/api/users", "api:DELETE:/api/users/:userId"));
  // No GET /api/users contract -> no pair: a collection is never guessed.
  assert.deepEqual(sweepPairs(dir), [{ collection: "api:GET:/api/templates", cleanup: "api:DELETE:/api/templates/:id", idField: "id" }]);
});

test("qalcItems keeps only prefixed items, from a bare or wrapped list", () => {
  const items = [{ id: 1, name: "qalc-20260930-ab12-template" }, { id: 2, name: "Real customer" }];
  assert.deepEqual(qalcItems(items, "id"), [{ id: "1", marker: "qalc-20260930-ab12-template" }]);
  assert.deepEqual(qalcItems({ data: items, total: 2 }, "id").length, 1);
});
