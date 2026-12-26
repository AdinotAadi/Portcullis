/**
 * Backend API contracts — parse, stamp, validate (Wave 4).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { contractBodyHash, parseContract, stampContract, validateAgainstContract, validateSchema } from "./api-contracts.js";
import { apiSlug } from "./keys.js";
import { runPreExecGuards } from "./spec-guard.js";

const CONTRACT = `---
contract: POST__api_templates
api-id: api:POST:/api/templates
source: openapi
source-ref: backend/openapi.yaml
auth: bearer
cleanup: api:DELETE:/api/templates/:id
---
# POST /api/templates

## Request
\`\`\`json
{ "type": "object", "required": ["name"], "properties": { "name": { "type": "string", "maxLength": 64 } }, "additionalProperties": false }
\`\`\`

## Response 201
\`\`\`json
{ "type": "object", "required": ["id"], "properties": { "id": { "type": "integer" }, "name": { "type": "string" } } }
\`\`\`

## Response 409
\`\`\`json
{ "type": "object", "properties": { "error": { "type": "string", "enum": ["DUPLICATE_NAME"] } } }
\`\`\`

## Citations
- backend/openapi.yaml:120
`;

test("api contracts", async (t) => {
  await t.test("apiSlug is file-name safe and stable", () => {
    assert.equal(apiSlug("api:POST:/api/templates"), "POST__api_templates");
    assert.equal(apiSlug("api:DELETE:/api/templates/:id"), "DELETE__api_templates_-id");
  });

  await t.test("parse: request, responses per status, cleanup", () => {
    const c = parseContract(CONTRACT);
    assert.deepEqual(c.problems, []);
    assert.equal(c.apiId, "api:POST:/api/templates");
    assert.equal(c.cleanup, "api:DELETE:/api/templates/:id");
    assert.deepEqual(Object.keys(c.responses).sort(), ["201", "409"]);
    assert.ok(c.request);
  });

  await t.test("stamp writes the body hash and the sidecar; the agent never types it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-contract-"));
    const f = path.join(dir, "POST__api_templates.md");
    fs.writeFileSync(f, CONTRACT);
    const c = stampContract(f);
    assert.equal(c.contractHash, contractBodyHash(fs.readFileSync(f, "utf8")));
    assert.ok(fs.existsSync(path.join(dir, "POST__api_templates.schema.json")));
    // Re-stamping an unchanged body is a no-op on the hash.
    assert.equal(stampContract(f).contractHash, c.contractHash);
  });

  await t.test("validate: a fixture that breaks the contract is caught", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-contract-"));
    fs.writeFileSync(path.join(dir, "POST__api_templates.md"), CONTRACT);
    stampContract(path.join(dir, "POST__api_templates.md"));
    assert.deepEqual(validateAgainstContract(dir, "POST__api_templates", "request", { name: "x" }), []);
    assert.equal(validateAgainstContract(dir, "POST__api_templates", "request", { name: "x", extra: 1 })[0].message, "property not allowed by the contract");
    assert.equal(validateAgainstContract(dir, "POST__api_templates", "201", { name: "x" })[0].message, "required property missing");
    assert.match(validateAgainstContract(dir, "POST__api_templates", "500", {})[0].message, /states no response 500/);
  });

  await t.test("validateSchema: types, nullable, enum, anyOf", () => {
    assert.deepEqual(validateSchema({ type: "string", nullable: true }, null), []);
    assert.equal(validateSchema({ type: "integer" }, 1.5).length, 1);
    assert.equal(validateSchema({ enum: ["a", "b"] }, "c").length, 1);
    assert.deepEqual(validateSchema({ anyOf: [{ type: "string" }, { type: "number" }] }, 3), []);
    assert.match(validateSchema({ $ref: "#/components/schemas/X" }, {})[0].message, /unresolved \$ref/);
  });

  await t.test("the runner guard fails a spec whose cited contract changed after design", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-contract-guard-"));
    const qa = path.join(root, "ui-graph-out", "qa");
    fs.mkdirSync(path.join(qa, "api-contracts"), { recursive: true });
    fs.mkdirSync(path.join(qa, "module-packets"), { recursive: true });
    const cf = path.join(qa, "api-contracts", "POST__api_templates.md");
    fs.writeFileSync(cf, CONTRACT);
    const hash = stampContract(cf).contractHash!;
    const body = "## Mission\nx\n";
    const ph = createHash("sha256").update(body).digest("hex");
    fs.writeFileSync(path.join(qa, "module-packets", "app.api.md"), `---\npacket: app.api\n---\n\n# app.api\n${body}`);
    fs.writeFileSync(
      path.join(root, "a.staged.ts"),
      `/** qalc-provenance\n *  packet: app.api\n *  packet-hash: ${ph}\n *  contract: POST__api_templates@${hash}\n */\nit("a", () => { expect(f()).toBe(1); });\n`,
    );
    assert.equal(runPreExecGuards({ root, suite: "unit", files: ["a.staged.ts"] }).ok, true);
    // The backend contract is re-read and the 201 shape changes.
    fs.writeFileSync(cf, fs.readFileSync(cf, "utf8").replace('"id": { "type": "integer" }', '"id": { "type": "string" }'));
    stampContract(cf);
    const r = runPreExecGuards({ root, suite: "unit", files: ["a.staged.ts"] });
    assert.equal(r.ok, false);
    assert.ok(r.findings.some((f) => f.check === "contract-hash"));
  });
});
