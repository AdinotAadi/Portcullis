/**
 * §5.4 rows as the bug index records them (decision 68).
 *
 *   npx tsx --test src/oracle-rows.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { citedOracleRows, compareOracleRows, oracleRowsOf } from "./oracle-rows.js";

const SCHEMA_PACKET = [
  "---",
  "packet: m",
  "---",
  "",
  "## 5.3 Surface",
  "| export | kind |",
  "|---|---|",
  "| `accountSchema` | schema |",
  "",
  "## 5.4 Oracle inventory",
  "",
  "**Module kind `schema`.** For this kind the oracle is the rule chain.",
  "",
  "**`accountSchema`**",
  "",
  "| field | rule (verbatim from source) |",
  "|---|---|",
  "| `email` | `z.string().email()` |",
  "| `password` | `z.string().min(12)` |",
  "",
  "**`otherSchema`**",
  "",
  "| field | rule (verbatim from source) |",
  "|---|---|",
  "| `email` | `z.string()` |",
  "",
  "## 5.5 Mock surface",
  "| `zod` | do not mock |",
  "",
].join("\n");

describe("oracleRowsOf", () => {
  test("table rows are keyed by their schema and first cell; headers, separators and other sections are not rows", () => {
    assert.deepEqual(oracleRowsOf(SCHEMA_PACKET), [
      { id: "accountSchema.email", text: "| `email` | `z.string().email()` |" },
      { id: "accountSchema.password", text: "| `password` | `z.string().min(12)` |" },
      { id: "otherSchema.email", text: "| `email` | `z.string()` |" },
    ]);
  });

  test("bullets are keyed by context and first backticked token; `none` markers are skipped; duplicates get #2", () => {
    const p = "## Oracle inventory\n\n**Toasts**\n- `Saved`\n- `Saved` again\n\n**URL changes**\n- _none_\n\n## Data\n";
    assert.deepEqual(oracleRowsOf(p).map((r) => r.id), ["Toasts: Saved", "Toasts: Saved#2"]);
  });

  test("CRLF packets read the same; no §5.4 section → no rows", () => {
    assert.deepEqual(oracleRowsOf(SCHEMA_PACKET.replace(/\n/g, "\r\n")), oracleRowsOf(SCHEMA_PACKET));
    assert.deepEqual(oracleRowsOf("# nothing\n"), []);
  });
});

describe("citedOracleRows", () => {
  const SPEC = [
    "| test | input | expected | oracle |",
    "|---|---|---|---|",
    "| rejects a short password | `password: 'short'` | fails on password | (§5.4 oracle: `accountSchema.password`) |",
    "| rejects a bad email | `email: 'x'` | fails on email | (§5.4 oracle: `email`) |",
    "",
  ].join("\n");

  test("resolves the rows the named test cites — by id or by backticked key — and not its neighbours'", () => {
    assert.deepEqual(citedOracleRows(SPEC, "rejects a short password", SCHEMA_PACKET), [
      { id: "accountSchema.password", text: "| `password` | `z.string().min(12)` |" },
    ]);
    const byKey = citedOracleRows(SPEC, "rejects a bad email", SCHEMA_PACKET)!;
    assert.deepEqual(byKey.map((r) => r.id), ["accountSchema.email", "otherSchema.email"], "a bare key matches every row with it");
  });

  test("a backend contract counts as contract:<slug>@<hash> when the test names it and the packet still states it", () => {
    const packet = '---\napi-contracts: [{id: "a", file: "api-contracts/tpl-post.md", contract-hash: "abcdef0123456789"}]\n---\n\n## 5.4 Oracle inventory\n\n- `POST /t`\n';
    const spec = "- creates a template — status 201 per tpl-post\n\ncontract: tpl-post@abcdef0123456789\n";
    assert.deepEqual(citedOracleRows(spec, "creates a template", packet), [
      { id: "contract:tpl-post@abcdef0123456789", text: "contract:tpl-post@abcdef0123456789" },
    ]);
    assert.equal(citedOracleRows(spec, "creates a template", packet.replace("abcdef0123456789", "ffffffffffffffff")), null, "the packet moved on");
    assert.equal(citedOracleRows("- creates a template\n\ncontract: tpl-post@abcdef0123456789\n", "creates a template", packet), null, "the test never names it");
  });

  test("unresolvable → null", () => {
    assert.equal(citedOracleRows(SPEC, "no such test", SCHEMA_PACKET), null);
    assert.equal(citedOracleRows(SPEC, "", SCHEMA_PACKET), null);
    assert.equal(citedOracleRows("| rejects a short password | x | y | nothing cited |", "rejects a short password", SCHEMA_PACKET), null);
  });
});

describe("compareOracleRows", () => {
  const rows = oracleRowsOf(SCHEMA_PACKET);
  test("identical → keep; every row changed or gone → proposed-obsolete; a mix or no rows → unclear", () => {
    assert.equal(compareOracleRows(rows, SCHEMA_PACKET).verdict, "keep");
    assert.equal(compareOracleRows(rows.slice(0, 2), SCHEMA_PACKET.replace("min(12)", "min(8)").replace(".email()", ".trim()")).verdict, "proposed-obsolete");
    const mixed = compareOracleRows(rows.slice(0, 2), SCHEMA_PACKET.replace("min(12)", "min(8)"));
    assert.equal(mixed.verdict, "unclear");
    assert.deepEqual(mixed.rows.map((r) => r.now === r.was), [true, false]);
    assert.equal(compareOracleRows(null, SCHEMA_PACKET).verdict, "unclear");
    assert.equal(compareOracleRows([], SCHEMA_PACKET).verdict, "unclear");
  });

  test("was is the recorded text, now the new text or null when the row is gone", () => {
    const r = compareOracleRows([{ id: "accountSchema.password", text: "old" }, { id: "gone", text: "x" }], SCHEMA_PACKET);
    assert.deepEqual(r.rows, [
      { id: "accountSchema.password", was: "old", now: "| `password` | `z.string().min(12)` |" },
      { id: "gone", was: "x", now: null },
    ]);
  });

  test("a contract row: same hash → present; hash moved → gone", () => {
    const p = '---\napi-contracts: [{id: "a", file: "api-contracts/tpl-post.md", contract-hash: "abcdef0123456789"}]\n---\n';
    const row = { id: "contract:tpl-post@abcdef0123456789", text: "contract:tpl-post@abcdef0123456789" };
    assert.equal(compareOracleRows([row], p).verdict, "keep");
    assert.equal(compareOracleRows([row], p.replace("abcdef0123456789", "1111111111111111")).verdict, "proposed-obsolete");
  });
});
