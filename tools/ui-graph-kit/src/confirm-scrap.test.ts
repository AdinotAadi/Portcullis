/**
 * `ui:confirm scrap` (decision 68): a human's `scrap` retires the issue, deletes the held staged
 * test, and releases the ledger hold — and every refusal changes nothing.
 *
 *   npx tsx --test src/confirm-scrap.test.ts
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { scrapIssue, scrapMain } from "./confirm-scrap.js";
import { main as confirmMain } from "./confirm.js";
import { emptyLedger, loadLedger, recordVerdict, saveLedger } from "./ledger.js";

const STAGED = "src/__tests__/qalc/unit/staged/app.mod.staged.ts";

function fixture(opts: { stagedFile?: string | null; withFile?: boolean } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-scrap-"));
  const qaOut = path.join(root, "ui-graph-out");
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  const stagedFile = opts.stagedFile === undefined ? STAGED : opts.stagedFile;
  if (stagedFile && opts.withFile !== false) put(stagedFile, "// qalc-provenance\n");
  put("ui-graph-out/qa/known-issues.json", JSON.stringify({
    issues: [
      { id: "ISSUE-3", target: "app.mod", title: "t", error_signature: "s", status: "open", runs: ["r1"] },
      { id: "ISSUE-4", target: "app.other", title: "u", error_signature: "v", status: "open", runs: ["r1"] },
    ],
  }, null, 2) + "\n");
  put("ui-graph-out/qa/module-backlog.json", JSON.stringify({ held: [{ target: "app.mod", issue: "ISSUE-3", since: "r1", stagedFile }] }));
  const l = emptyLedger();
  recordVerdict(l, { target: "app.mod", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-3", now: "t" });
  recordVerdict(l, { target: "app.other", run: "r1", verdict: "product-bug", suite: "unit", held: "ISSUE-4", now: "t" });
  saveLedger(qaOut, l, "t");
  const gate = (over: Record<string, unknown> = {}, name = "ISSUE-3.decision.json"): string => {
    const rel = `ui-graph-out/qa/held-reevaluate/${name}`;
    put(rel, JSON.stringify({ gate: "held-reevaluate", target: "app.mod", decision: "scrap", by: "human", at: "t", notes: "", ...over }));
    return path.join(root, rel);
  };
  /** Everything a refusal must leave alone. */
  const state = () =>
    JSON.stringify([
      fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8"),
      fs.readFileSync(path.join(qaOut, "qa", "run-ledger.json"), "utf8"),
      stagedFile ? fs.existsSync(path.join(root, stagedFile)) : null,
    ]);
  return { root, qaOut, put, gate, state, stagedFile };
}

const issuesOf = (qaOut: string) => JSON.parse(fs.readFileSync(path.join(qaOut, "qa", "known-issues.json"), "utf8")).issues as Record<string, unknown>[];

describe("scrapIssue", () => {
  test("happy path: issue obsolete, staged file gone, hold released, PASS line last", () => {
    const f = fixture();
    const r = scrapIssue({ root: f.root, qaOut: f.qaOut, issue: "ISSUE-3", gate: f.gate() });
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.match(r.lines.at(-1)!, /^QALC-CONFIRM-SCRAP: PASS ISSUE-3 obsolete \(product changed\); removed src\/__tests__\/qalc\/unit\/staged\/app\.mod\.staged\.ts; hold on app\.mod released$/);
    const i3 = issuesOf(f.qaOut).find((i) => i.id === "ISSUE-3")!;
    assert.equal(i3.status, "obsolete");
    assert.equal(i3.obsolete_reason, "product changed");
    assert.equal(issuesOf(f.qaOut).find((i) => i.id === "ISSUE-4")!.status, "open", "another issue is untouched");
    assert.equal(fs.existsSync(path.join(f.root, STAGED)), false);
    const l = loadLedger(f.qaOut);
    assert.equal(l.targets["app.mod"].held, undefined);
    assert.ok(l.targets["app.other"].held, "another target's hold is untouched");
    // Scrapping again is refused: the issue is no longer open.
    const again = scrapIssue({ root: f.root, qaOut: f.qaOut, issue: "ISSUE-3", gate: f.gate() });
    assert.equal(again.ok, false);
    assert.match(again.lines[0]!, /is obsolete, not open/);
  });

  test("the file comes from the packet when the backlog lists none; with none known the hold is still released", () => {
    const f = fixture({ stagedFile: null });
    f.put("ui-graph-out/qa/module-packets/app.mod.md", `---\npacket: app.mod\ntest-file: ${STAGED}\n---\n\nbody\n`);
    f.put(STAGED, "// qalc-provenance\n");
    const r = scrapIssue({ root: f.root, qaOut: f.qaOut, issue: "ISSUE-3", gate: f.gate() });
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.equal(fs.existsSync(path.join(f.root, STAGED)), false);
    const g = fixture({ stagedFile: null });
    const r2 = scrapIssue({ root: g.root, qaOut: g.qaOut, issue: "ISSUE-3", gate: g.gate() });
    assert.equal(r2.ok, true);
    assert.match(r2.lines.at(-1)!, /no staged file on disk/);
    assert.equal(loadLedger(g.qaOut).targets["app.mod"].held, undefined);
  });

  test("a configured spec-dir (qa-pipeline.config.yaml) is a place a held automation spec may be removed from", () => {
    const f = fixture({ stagedFile: "web/e2e/qalc/app.mod.spec.ts" });
    assert.equal(scrapIssue({ root: f.root, qaOut: f.qaOut, issue: "ISSUE-3", gate: f.gate() }).ok, false, "not in the defaults");
    f.put("qa-pipeline.config.yaml", "apps:\n  app:\n    spec-dir: web/e2e/qalc\n");
    const r = scrapIssue({ root: f.root, qaOut: f.qaOut, issue: "ISSUE-3", gate: f.gate() });
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.equal(fs.existsSync(path.join(f.root, "web/e2e/qalc/app.mod.spec.ts")), false);
  });

  describe("refusals change nothing", () => {
    const refuses = (name: string, setup: (f: ReturnType<typeof fixture>) => { issue?: string; gate: string }, why: RegExp, fx = fixture) =>
      test(name, () => {
        const f = fx();
        const s = setup(f);
        const before = f.state();
        const r = scrapIssue({ root: f.root, qaOut: f.qaOut, issue: s.issue ?? "ISSUE-3", gate: s.gate });
        assert.equal(r.ok, false);
        assert.match(r.lines.at(-1)!, /^QALC-CONFIRM-SCRAP: FAIL /);
        assert.match(r.lines.at(-1)!, why);
        assert.equal(f.state(), before);
      });

    refuses("no decision file", (f) => ({ gate: path.join(f.root, "nope.json") }), /not found/);
    refuses("a decision by policy", (f) => ({ gate: f.gate({ by: "policy" }) }), /not a human decision/);
    refuses("a decision for another target", (f) => ({ gate: f.gate({ target: "app.other" }) }), /is for target app\.other/);
    refuses("a decision for another gate", (f) => ({ gate: f.gate({ gate: "promotion" }) }), /not a `held-reevaluate` decision/);
    refuses("a `keep` decision — the backlog applies that", (f) => ({ gate: f.gate({ decision: "keep" }) }), /records "keep", not scrap/);
    refuses("an issue that is not in the index", (f) => ({ issue: "ISSUE-9", gate: f.gate() }), /ISSUE-9 is not in/);
    refuses("not an issue id", (f) => ({ issue: "3", gate: f.gate() }), /not an issue id/);
    refuses("an issue that is not open", (f) => {
      const file = path.join(f.qaOut, "qa", "known-issues.json");
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      j.issues[0].status = "fixed-verified";
      fs.writeFileSync(file, JSON.stringify(j));
      return { gate: f.gate() };
    }, /is fixed-verified, not open/);
    refuses("a target that is not held", (f) => {
      const l = loadLedger(f.qaOut);
      delete l.targets["app.mod"].held;
      saveLedger(f.qaOut, l, "t");
      return { gate: f.gate() };
    }, /is not held/);
    refuses("a target held on another issue", (f) => {
      const l = loadLedger(f.qaOut);
      l.targets["app.mod"].held = { issue: "ISSUE-8", since: "r1" };
      saveLedger(f.qaOut, l, "t");
      return { gate: f.gate() };
    }, /held on ISSUE-8, not ISSUE-3/);
    for (const [why, file] of [
      ["outside every staged/spec dir", "src/app/secret.ts"],
      ["climbing out of the root", "../outside.ts"],
      ["the promoted dir, not the staged one", "src/__tests__/qalc/unit/app.mod.test.ts"],
      ["a non-test file inside the staged dir", "src/__tests__/qalc/unit/staged/notes.md"],
      ["the staged dir itself", "src/__tests__/qalc/unit/staged"],
    ] as const)
      refuses(`a staged path ${why}`, (f) => {
        f.put(file === "../outside.ts" ? "ui-graph-out/keep-me.ts" : file.endsWith("staged") ? "src/__tests__/qalc/unit/staged/x.ts" : file, "keep me\n");
        f.put("ui-graph-out/qa/module-backlog.json", JSON.stringify({ held: [{ target: "app.mod", issue: "ISSUE-3", since: "r1", stagedFile: file }] }));
        return { gate: f.gate() };
      }, /refusing to delete it/);
  });
});

describe("scrapMain / ui:confirm scrap", () => {
  const run = (main: (a: string[]) => number, argv: string[]): { code: number; out: string[] } => {
    const [log, err] = [console.log, console.error];
    const out: string[] = [];
    console.log = console.error = (...a: unknown[]) => void out.push(a.join(" "));
    try {
      return { code: main(argv), out };
    } finally {
      [console.log, console.error] = [log, err];
    }
  };

  test("usage error exits 2; FAIL exits 1 with the final line; PASS exits 0 — through confirm.ts too", () => {
    const f = fixture();
    assert.equal(run(scrapMain, ["--root", f.root]).code, 2);
    const bad = run(confirmMain, ["scrap", "--root", f.root, "--issue", "ISSUE-3", "--gate", f.gate({ decision: "keep" })]);
    assert.equal(bad.code, 1);
    assert.match(bad.out.at(-1)!, /^QALC-CONFIRM-SCRAP: FAIL /);
    assert.equal(fs.existsSync(path.join(f.root, STAGED)), true);
    const ok = run(confirmMain, ["scrap", "--root", f.root, "--issue", "ISSUE-3", "--gate", f.gate(), "--run", "r7"]);
    assert.equal(ok.code, 0, ok.out.join("\n"));
    assert.match(ok.out.at(-1)!, /^QALC-CONFIRM-SCRAP: PASS ISSUE-3 obsolete/);
    assert.equal(fs.existsSync(path.join(f.root, STAGED)), false);
  });
});
