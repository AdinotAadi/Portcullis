/**
 * `ui:setup-hold` (G38): a spec whose declared setups are not ALL `active` is
 * held with the blocking ids — `approved` does not satisfy (F1).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { computeSetupHold, parseSetupDependencies, writeSetupHold } from "./setup-hold.js";

const spec = (fm: string) => `---\n${fm}\n---\n\n# spec\n\nbody\n`;

function rec(id: string, status: string, catalogueIds?: string[]) {
  return { id, status, ...(catalogueIds ? { catalogueIds } : {}) };
}

function fixture(opts: { registry?: unknown; specs?: Record<string, string>; componentSpecs?: Record<string, string> }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-hold-"));
  const qa = path.join(root, "ui-graph-out", "qa");
  fs.mkdirSync(path.join(qa, "test-specs"), { recursive: true });
  fs.mkdirSync(path.join(qa, "component-specs"), { recursive: true });
  if (opts.registry !== undefined) fs.writeFileSync(path.join(qa, "test-setup.json"), JSON.stringify(opts.registry));
  for (const [n, t] of Object.entries(opts.specs ?? {})) fs.writeFileSync(path.join(qa, "test-specs", n), t);
  for (const [n, t] of Object.entries(opts.componentSpecs ?? {})) fs.writeFileSync(path.join(qa, "component-specs", n), t);
  return root;
}

test("parseSetupDependencies: inline, empty, block, quoted, absent", () => {
  assert.deepEqual(parseSetupDependencies(spec("setup-dependencies: [email-capture, `totp-generator`]")), [
    "email-capture",
    "totp-generator",
  ]);
  assert.deepEqual(parseSetupDependencies(spec("setup-dependencies: []")), []);
  assert.deepEqual(parseSetupDependencies(spec('setup-dependencies:\n  - "unique-value"\n  - cleanup-teardown # G28\nopen-questions: 0')), [
    "unique-value",
    "cleanup-teardown",
  ]);
  assert.deepEqual(parseSetupDependencies(spec("setup-dependencies: clock-control")), ["clock-control"]);
  assert.equal(parseSetupDependencies(spec("open-questions: 0")), null);
  assert.equal(parseSetupDependencies("no frontmatter at all"), null);
});

test("only `active` satisfies; approved / unknown / absent all block, with their ids", () => {
  const root = fixture({
    registry: {
      app: "x",
      generatedAt: "",
      graphHash: null,
      setups: [
        rec("email-capture", "active", ["email-capture", "mfa-email-otp"]),
        rec("totp-generator", "approved", ["mfa-totp-seed"]),
        rec("playwright-runner", "unknown"),
      ],
    },
    specs: {
      "app.login.md": spec("target: app.login\nsetup-dependencies: [mfa-email-otp]"),
      "app.mfa.md": spec("setup-dependencies: [email-capture, mfa-totp-seed, playwright-runner, sso-idp-sandbox]"),
      "app.plain.md": spec("setup-dependencies: []"),
      "app.old.md": spec("open-questions: 0"),
    },
    componentSpecs: { "cmp.date.md": spec("setup-dependencies: [timezone-locale-pin]") },
  });
  const r = computeSetupHold({ root });
  assert.equal(r.registry, "ui-graph-out/qa/test-setup.json");
  assert.equal(r.specsScanned, 5);
  assert.deepEqual(
    r.clear.map((c) => c.target),
    ["app.login", "app.plain"],
    "a catalogue alias (mfa-email-otp → email-capture) resolves to its record",
  );
  const mfa = r.held.find((h) => h.target === "app.mfa");
  assert.deepEqual(mfa?.blocking, [
    { id: "mfa-totp-seed", record: "totp-generator", status: "approved" },
    { id: "playwright-runner", record: "playwright-runner", status: "unknown" },
    { id: "sso-idp-sandbox", record: null, status: "absent" },
  ]);
  assert.deepEqual(r.held.find((h) => h.target === "cmp.date")?.suite, "component");
  assert.deepEqual(r.undeclared, [{ target: "app.old", spec: "ui-graph-out/qa/test-specs/app.old.md" }]);

  const file = writeSetupHold(path.join(root, "ui-graph-out"), r);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).held.length, 2);
});

test("--suite and --target narrow the scan; no registry blocks everything declared", () => {
  const root = fixture({
    specs: { "a.md": spec("setup-dependencies: [x]"), "b.md": spec("suite: unit\nsetup-dependencies: []") },
    componentSpecs: { "c.md": spec("setup-dependencies: [y]") },
  });
  const all = computeSetupHold({ root });
  assert.equal(all.registry, null);
  assert.deepEqual(all.held.map((h) => [h.target, h.blocking[0]!.status]), [
    ["a", "absent (no test-setup.json)"],
    ["c", "absent (no test-setup.json)"],
  ]);
  assert.deepEqual(computeSetupHold({ root, suite: "component" }).held.map((h) => h.target), ["c"]);
  const unit = computeSetupHold({ root, suite: "unit" });
  assert.deepEqual(unit.clear.map((c) => c.target), ["b"]);
  assert.deepEqual(unit.held.map((h) => h.target), ["a"], "a spec without a suite key is not excluded");
  assert.deepEqual(computeSetupHold({ root, targets: ["b"] }).specsScanned, 1);
});
