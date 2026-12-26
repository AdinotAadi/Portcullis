/**
 * `contentHash` — N37.
 *
 * The property under test is the one the old file-hash failed: two artefacts
 * with the same content must hash the same, and two with different content
 * must not. Everything else here is a corollary.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalize, contentHash, graphContentHash } from "./provenance.js";

const graph = (generatedAt: string, apis: number) =>
  JSON.stringify({
    version: 3,
    generatedAt,
    nodes: { apis: Array.from({ length: apis }, (_, i) => ({ id: `a${i}`, method: "POST" })) },
    edges: [{ from: "x", to: "y" }],
  });

test("contentHash", async (t) => {
  await t.test("THE defect: rescanning unchanged source hashes the same", () => {
    // This is N37 in one assertion. The file bytes differ; the content does not.
    const a = graph("2026-09-29T09:13:14.437Z", 3);
    const b = graph("2026-09-29T11:47:02.001Z", 3);
    assert.notEqual(a, b, "the fixture must differ as FILES, or this proves nothing");
    assert.equal(graphContentHash(a), graphContentHash(b));
  });

  await t.test("a real content change still changes the hash", () => {
    const a = graph("2026-09-29T09:13:14.437Z", 3);
    const b = graph("2026-09-29T09:13:14.437Z", 4);
    assert.notEqual(graphContentHash(a), graphContentHash(b));
  });

  await t.test("a single changed value anywhere changes the hash", () => {
    const a = JSON.stringify({ nodes: [{ id: "a", method: "POST" }] });
    const b = JSON.stringify({ nodes: [{ id: "a", method: "GET" }] });
    assert.notEqual(contentHash(a), contentHash(b));
  });

  await t.test("emitter key order does not change the hash", () => {
    // Otherwise reordering a field in scan.ts invalidates every recorded hash
    // without changing a fact — N37 one step removed.
    const a = JSON.stringify({ version: 3, nodes: { apis: [{ id: "a", method: "POST" }] } });
    const b = JSON.stringify({ nodes: { apis: [{ method: "POST", id: "a" }] }, version: 3 });
    assert.equal(contentHash(a), contentHash(b));
  });

  await t.test("ARRAY order IS content and must change the hash", () => {
    // Edges are ordered. Sorting them away would hide a real graph change.
    const a = JSON.stringify({ edges: ["x", "y"] });
    const b = JSON.stringify({ edges: ["y", "x"] });
    assert.notEqual(contentHash(a), contentHash(b));
  });

  await t.test("both timestamp spellings are dropped", () => {
    // `generatedAt` is ui-graph.json and the automation coverage artefact;
    // `generated` is the unit and component coverage emitters.
    const a = JSON.stringify({ generated: "2026-01-01T00:00:00Z", ladder: { asserted: 12 } });
    const b = JSON.stringify({ generated: "2027-06-06T06:06:06Z", ladder: { asserted: 12 } });
    assert.equal(contentHash(a), contentHash(b));
  });

  await t.test("a NESTED generatedAt is content, not a stamp", () => {
    // Dropping it at depth would be silent data loss.
    const a = JSON.stringify({ nodes: [{ id: "a", generatedAt: "1" }] });
    const b = JSON.stringify({ nodes: [{ id: "a", generatedAt: "2" }] });
    assert.notEqual(contentHash(a), contentHash(b));
  });

  await t.test("a Buffer hashes the same as the string it holds", () => {
    // `coverage.ts` reads the graph with `readFileSync(path)` and no encoding.
    // A Buffer is `typeof object`, so it took the object branch and hashed
    // `{type:"Buffer",data:[…]}` — a stable, deterministic, meaningless value
    // that disagreed with every other tool while looking correct. (N50.)
    const text = JSON.stringify({ version: 3, nodes: { apis: [{ id: "a" }] } });
    assert.equal(contentHash(Buffer.from(text, "utf8")), contentHash(text));
  });

  await t.test("raw text and a parsed object hash identically", () => {
    // A caller holding the graph in memory must not need to re-serialise it
    // byte-for-byte to get the same answer as one reading the file.
    const obj = { version: 3, generatedAt: "2026-01-01T00:00:00Z", nodes: { apis: [] } };
    assert.equal(contentHash(JSON.stringify(obj, null, 2)), contentHash(obj));
  });

  await t.test("dropping the stamp does not collide with omitting it", () => {
    // `{generatedAt, x}` and `{x}` SHOULD hash alike — that is the point.
    assert.equal(
      contentHash(JSON.stringify({ generatedAt: "t", x: 1 })),
      contentHash(JSON.stringify({ x: 1 })),
    );
  });

  await t.test("unparseable input hashes its bytes rather than throwing", () => {
    assert.match(contentHash("not json at all"), /^[0-9a-f]{64}$/);
    assert.notEqual(contentHash("not json at all"), contentHash("also not json"));
  });

  await t.test("an empty or absent artefact is still hashable", () => {
    assert.match(contentHash(""), /^[0-9a-f]{64}$/);
    assert.match(contentHash("{}"), /^[0-9a-f]{64}$/);
  });

  await t.test("canonicalize sorts keys at every depth and leaves arrays alone", () => {
    assert.deepEqual(Object.keys(canonicalize({ b: 1, a: 2 }) as object), ["a", "b"]);
    assert.deepEqual(
      Object.keys((canonicalize({ n: { z: 1, y: 2 } }) as { n: object }).n),
      ["y", "z"],
    );
    assert.deepEqual(canonicalize([3, 1, 2]), [3, 1, 2]);
    assert.equal(canonicalize(null), null);
  });
});
