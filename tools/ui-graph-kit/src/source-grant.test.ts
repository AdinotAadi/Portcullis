/**
 * `ui:source-grant` (decision 69).   npx tsx --test src/source-grant.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { sourceGrant, sourceGrantMain } from "./source-grant.js";

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-srcgrant-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put(
    "ui-graph-out/ui-graph.json",
    JSON.stringify({
      nodes: [
        { id: "app.pages.Forgot", type: "component", file: "src/pages/Forgot.tsx" },
        { id: "app.lib.mail", type: "module", file: "src/lib/mail.ts" },
        { id: "app.lib.types", type: "module", file: "src/lib/types.ts" },
      ],
      edges: [
        { from: "app.pages.Forgot", to: "app.lib.mail", type: "IMPORTS" },
        { from: "app.pages.Forgot", to: "app.lib.types", type: "IMPORTS", meta: { typeOnly: true } },
      ],
    }),
  );
  put(
    "ui-graph-out/qa/component-backlog.json",
    JSON.stringify({
      targets: [
        { id: "app.pages.Forgot", component: "app.pages.Forgot" },
        { id: "app.pages.Forgot.b2", component: "app.pages.Forgot", parentId: "app.pages.Forgot", branch: "b2" },
      ],
    }),
  );
  return { root, put };
}

const grantPath = (root: string, t: string) => path.join(root, "runs", "r1", "oracle", "grants", `${t}.json`);

describe("sourceGrant", () => {
  test("writes the target's files plus non-type-only imports", () => {
    const f = fixture();
    const r = sourceGrant({ root: f.root, run: "r1", target: "app.pages.Forgot", suite: "component" });
    assert.equal(r.ok, true);
    assert.equal(r.line, "QALC-SOURCE-GRANT: PASS 2 file(s) for app.pages.Forgot");
    const g = JSON.parse(fs.readFileSync(grantPath(f.root, "app.pages.Forgot"), "utf8"));
    assert.deepEqual(g.files, ["src/pages/Forgot.tsx", "src/lib/mail.ts"]);
    assert.equal(g.run, "r1");
    assert.equal(g.target, "app.pages.Forgot");
    assert.ok(Date.parse(g.expires) > Date.now());
  });

  test("a section-7 split gets its parent's files", () => {
    const f = fixture();
    const r = sourceGrant({ root: f.root, run: "r1", target: "app.pages.Forgot.b2", suite: "component" });
    assert.equal(r.ok, true);
    const g = JSON.parse(fs.readFileSync(grantPath(f.root, "app.pages.Forgot.b2"), "utf8"));
    assert.deepEqual(g.files, ["src/pages/Forgot.tsx", "src/lib/mail.ts"]);
  });

  test("a split missing from the backlog falls back to the id minus its suffix", () => {
    const f = fixture();
    const r = sourceGrant({ root: f.root, run: "r1", target: "app.pages.Forgot.b7.2", suite: "component" });
    assert.equal(r.ok, true);
  });

  test("max files caps the list; ttl sets expiry", () => {
    const f = fixture();
    const now = new Date("2026-01-01T00:00:00Z");
    const r = sourceGrant({ root: f.root, run: "r1", target: "app.pages.Forgot", suite: "component", maxFiles: 1, ttlHours: 2, now });
    assert.deepEqual(r.grant!.files, ["src/pages/Forgot.tsx"]);
    assert.equal(r.grant!.expires, "2026-01-01T02:00:00.000Z");
  });

  test("unknown target fails and writes nothing", () => {
    const f = fixture();
    const r = sourceGrant({ root: f.root, run: "r1", target: "app.nope", suite: "component" });
    assert.equal(r.ok, false);
    assert.match(r.line, /^QALC-SOURCE-GRANT: FAIL /);
    assert.equal(fs.existsSync(path.join(f.root, "runs")), false);
  });

  test("a path-like target id is refused", () => {
    const f = fixture();
    assert.equal(sourceGrant({ root: f.root, run: "r1", target: "../x", suite: "component" }).ok, false);
  });

  test("CLI: usage error exits 2, success exits 0", () => {
    const f = fixture();
    const logs: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (m: string) => void logs.push(String(m));
    console.error = () => {};
    try {
      assert.equal(sourceGrantMain(["--target", "x", "--run", "r1", "--suite", "bogus"]), 2);
      assert.equal(sourceGrantMain(["--target", "app.pages.Forgot", "--run", "r1", "--suite", "component", "--root", f.root]), 0);
    } finally {
      console.log = log;
      console.error = err;
    }
    assert.match(logs.at(-1)!, /^QALC-SOURCE-GRANT: PASS 2 file\(s\) for app\.pages\.Forgot$/);
  });
});
