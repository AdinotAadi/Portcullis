/**
 * Component packets: §5.11 arrange facts from the source oracle, and the three
 * packet-derivation bugs the oracle confirmed —
 *   - an ancestor `*ngIf` merged into an element's own `[disabled]` condition;
 *   - a role `alert` inferred from `.text-danger` and demanded of `*` markers;
 *   - a cleanup endpoint printed as a bare "refused" next to the live call it undoes.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  apiModeCell,
  buildPacket,
  buildTarget,
  contradiction,
  indexGraph,
  normApiId,
  roleDeclared,
  splitTarget,
  type ComponentConfig,
  type ContractInfo,
} from "./component-backlog.js";
import { contentRoleOf } from "./registry.js";
import { parseSourceAnswers, readSourceAnswers, renderSourceAnswers } from "./source-answers.js";
import type { ComponentNode, ElementNode, UiGraph } from "./types.js";

const cfg: ComponentConfig = { dir: "t", staged: "t/staged", conventions: "t/c.md", kinds: ["overlay", "fragment", "form"] };
const meta = { appName: "a", graphHash: "g", generated: "2026-10-05T00:00:00Z" };

function el(app: string, component: string, id: string, over: Record<string, unknown> = {}): ElementNode {
  return {
    id: `element:${app}:${id}`,
    type: "element",
    label: id,
    app,
    component,
    tag: "button",
    kind: "button",
    role: "button",
    actions: ["click"],
    name: { value: id, source: "text", dynamic: false },
    attrs: {},
    handlers: {},
    states: {},
    visibility: { gates: [], repeated: false, behindOverlay: false },
    scope: { chain: [], portal: false, container: null },
    validation: [],
    locators: [],
    ambiguity: { duplicates: [], strictModeRisk: false },
    fragility: { score: 0, reasons: [] },
    effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
    hints: {
      needsTestId: false, suggestedTestId: null, debounceMs: null, routes: [], preconditionPath: [],
      preconditionSteps: [], preconditionRefs: [], settleOn: [], assertOn: { empty: [], error: [] },
    },
    line: 10,
    ...over,
  } as unknown as ElementNode;
}

// A cut-down PersonalDetail: the lease modal, its reveal button, two `*` markers.
const A = "pd-app";
const FILE = "src/app/pd/personal-detail.component.ts";
const C = `component:${A}:${FILE}#PersonalDetailComponent`;
const LEASE = ["ngIf:leaseModalOpen", "ngIf:leaseModalView === 'result'", "ngIf:!leaseBusy && activeLease", "ngIf:canRevealLease"];
const api = (method: string, p: string) => ({
  id: `api:${method}:${p}`, type: "api", label: `${method} ${p}`, app: A, method, pathTemplate: p, query: [], onMount: false,
});
function graph(): UiGraph {
  const comp: ComponentNode = {
    id: C, type: "component", label: "PersonalDetailComponent", app: A, file: FILE, line: 1,
    name: "PersonalDetailComponent", exportName: "PersonalDetailComponent", exportKind: "named",
    moduleSpecifier: "src/app/pd/personal-detail.component", isDefaultExport: false, kind: "overlay",
    props: ["tagId"], propSpecs: [{ name: "tagId", type: "number", optional: true, source: "input-decorator" }],
    outputs: [],
    content: [
      // Legacy graph row: no `roleFrom`, a plain `<span>` — the class guess.
      { role: "alert", name: "*", tag: "span", line: 212, gates: ["ngIf:overrideModalOpen"], dynamic: false },
      // New graph row: the producer marked it inferred.
      { role: "alert", name: "Value is required", tag: "small", line: 214, gates: ["ngIf:overrideModalOpen"], dynamic: false, roleFrom: "class" },
      // An authored role is still an oracle.
      { role: "alert", name: "Lease failed", tag: "div", line: 960, gates: ["ngIf:leaseModalOpen"], dynamic: false, roleFrom: "attribute" },
    ],
    injects: ["SecretLeaseHttpService"],
    templatePipes: [],
    hookOrigins: [], overlay: null, portal: false, hooks: [],
  };
  return {
    version: "1", generatedAt: "", stats: {}, diagnostics: [],
    nodes: [
      { id: `app:${A}`, type: "app", label: A, app: A, root: ".", baseUrl: null, basename: null, framework: "angular+karma", aliases: {} },
      comp,
      el(A, C, "Reveal Credentials", {
        handlers: { onClick: "openRevealLease()" },
        states: { disabledWhen: "leaseBusy" },
        visibility: { gates: LEASE, repeated: false, behindOverlay: false },
        line: 918,
      }),
      el(A, C, "Generate", {
        handlers: { onClick: "confirmGenerate()" },
        states: { disabledWhen: "leaseBusy || !leaseTtlMinutes" },
        visibility: { gates: ["ngIf:leaseModalOpen", "ngIf:leaseModalView === 'request'"], repeated: false, behindOverlay: false },
        effects: { opens: [], navigatesTo: [], api: ["api:POST:/api/lease/generate"], toasts: [], storage: [], closesOverlay: false },
        line: 956,
      }),
      el(A, C, "Revoke", {
        handlers: { onClick: "confirmRevoke()" },
        visibility: { gates: ["ngIf:leaseModalOpen", "ngIf:leaseModalView === 'result'"], repeated: false, behindOverlay: false },
        effects: { opens: [], navigatesTo: [], api: ["api:POST:/api/lease/revoke"], toasts: [], storage: [], closesOverlay: false },
        line: 972,
      }),
      el(A, C, "Renew", {
        handlers: { onClick: "confirmRenew()" },
        visibility: { gates: ["ngIf:leaseModalOpen"], repeated: false, behindOverlay: false },
        effects: { opens: [], navigatesTo: [], api: ["api:POST:/api/lease/renew"], toasts: [], storage: [], closesOverlay: false },
        line: 967,
      }),
      el(A, C, "Dead", {
        visibility: { gates: ["ngIf:open", "ngIf:!(open)"], repeated: false, behindOverlay: false },
        handlers: { onClick: "never()" },
        line: 1000,
      }),
      api("POST", "/api/lease/generate"),
      api("POST", "/api/lease/revoke"),
      api("POST", "/api/lease/renew"),
    ] as UiGraph["nodes"],
    edges: [],
  };
}
const contract = (id: string): ContractInfo | null => {
  const slug = id.replace(/^api:/, "").replace(/[:/]+/g, "_");
  const base = { slug, file: `api-contracts/${slug}.md`, hash: `h-${slug}`, cleanup: null, statuses: ["200"], problems: [] };
  if (id === "api:POST:/api/lease/generate") return { ...base, cleanup: "api:POST:/api/lease/revoke" };
  if (id.startsWith("api:POST:/api/lease/")) return base;
  return null;
};

describe("bug: an ancestor *ngIf merged into an element's own [disabled]", () => {
  const g = graph();
  const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });

  test("contradiction(): X and !X, through ngIf prefixes, parens and !==", () => {
    assert.deepEqual(contradiction([...LEASE, "leaseBusy"]), { a: "!leaseBusy", b: "leaseBusy" });
    assert.equal(contradiction(LEASE), null);
    assert.ok(contradiction(["ngIf:!(step !== 1)", "ngIf:step !== 1"]));
    assert.ok(contradiction(["ngIf:this.busy", "!busy"]), "`this.` is not part of the member");
    assert.ok(contradiction(["ngIf:!!x", "ngIf:!x"]));
    assert.equal(contradiction(["ngIf:a || b", "!a"]), null, "a disjunction is one opaque atom");
    assert.equal(contradiction(["ngTemplate:#x", "ngIfElse:x", "!x"]), null, "template gates state no boolean");
    assert.equal(contradiction(["ngIf:x; else other", "y"]), null);
    assert.ok(contradiction(["ngIf:x; else other", "!x"]));
    assert.equal(contradiction(["ngIf:view === 'result'", "ngIf:view === 'request'"]), null, "only X and !X is a contradiction");
  });

  test("a state that contradicts its render gates is an `unreachable` gap, not a row", () => {
    assert.ok(!t.oracle.some((r) => r.source === "state" && r.line === 918), "no row for `disabled while leaseBusy` under `!leaseBusy`");
    const g918 = t.oracleGaps.find((x) => x.category === "unreachable" && x.line === 918)!;
    assert.ok(g918, "the contradiction is flagged in §9");
    assert.match(g918.reason, /disabled while `leaseBusy` — unreachable: its render gates require `!leaseBusy`/);
    // The element's other rows are untouched and hold on the gate chain alone.
    const rn = t.oracle.find((r) => r.source === "role+name" && r.line === 918)!;
    assert.deepEqual(rn.when, LEASE);
  });

  test("a reachable state row holds on its gates only; the condition is its subject", () => {
    const st = t.oracle.find((r) => r.source === "state" && r.line === 956)!;
    assert.deepEqual(st.when, ["ngIf:leaseModalOpen", "ngIf:leaseModalView === 'request'"]);
    assert.equal(st.condition, "leaseBusy || !leaseTtlMinutes");
    const gen = t.oracle.find((r) => r.source === "role+name" && r.line === 956)!;
    assert.deepEqual(st.when, gen.when, "a state row shares its element's branch");
  });

  test("a row whose own gates contradict is flagged, never emitted", () => {
    assert.ok(!t.oracle.some((r) => r.line === 1000));
    const dead = t.oracleGaps.filter((x) => x.category === "unreachable" && x.line === 1000);
    assert.equal(dead.length, 1, "one finding per element, not one per would-be row");
    assert.match(dead[0].reason, /contradictory branch: its render conditions require both `open` and `!open`/);
  });

  test("the packet prints no self-contradicting branch", () => {
    const { body } = buildPacket(t, cfg, meta);
    assert.doesNotMatch(body, /!leaseBusy && activeLease && ngIf:canRevealLease && leaseBusy/);
    assert.match(body, /a `state` row's own condition is its subject/);
  });
});

describe("bug: role `alert` inferred from a class and demanded of `*` markers", () => {
  const g = graph();
  const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });

  test("contentRoleOf marks a class-derived role as inferred", () => {
    assert.deepEqual(contentRoleOf("span", undefined, "text-danger mandatory-asterisk"), { role: "alert", roleFrom: "class" });
    assert.deepEqual(contentRoleOf("span", "alert", "text-danger"), { role: "alert", roleFrom: "attribute" });
    assert.deepEqual(contentRoleOf("ngb-alert", undefined, ""), { role: "alert", roleFrom: "tag" });
    assert.deepEqual(contentRoleOf("h2", undefined, ""), { role: "heading", level: 2, roleFrom: "tag" });
  });

  test("roleDeclared: class → no; legacy alert on a plain tag → no; attribute / library tag → yes", () => {
    assert.equal(roleDeclared({ role: "alert", tag: "span", roleFrom: "class" }), false);
    assert.equal(roleDeclared({ role: "alert", tag: "span" }), false);
    assert.equal(roleDeclared({ role: "alert", tag: "span", roleFrom: "attribute" }), true);
    assert.equal(roleDeclared({ role: "alert", tag: "mat-error" }), true);
    assert.equal(roleDeclared({ role: "heading", tag: "h2" }), true);
  });

  test("an inferred-role row queries the text and demands no role", () => {
    for (const name of ["*", "Value is required"]) {
      const r = t.oracle.find((o) => o.name === name)!;
      assert.equal(r.role, "", `${name}: not role-queried`);
      assert.equal(r.query, `getByText(${JSON.stringify(name)})`);
      assert.doesNotMatch(r.assert, /check the role|alert copy/);
      assert.match(r.assert, /assert no role/);
    }
    const declared = t.oracle.find((o) => o.name === "Lease failed")!;
    assert.equal(declared.role, "alert");
    assert.match(declared.assert, /shows alert copy "Lease failed"/);
  });
});

describe("bug: a cleanup endpoint printed as a bare 'refused'", () => {
  const g = graph();
  const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });

  test("normApiId: one endpoint however the cleanup is written", () => {
    assert.equal(normApiId("api:DELETE:/x/:id"), normApiId("DELETE /x/{id}"));
    assert.equal(normApiId("api:POST:/api/lease/revoke"), "POST /api/lease/revoke");
  });

  test("the endpoint a live contract names as cleanup is refused as subject, permitted as cleanup", () => {
    const gen = t.apis.find((a) => a.id === "api:POST:/api/lease/generate")!;
    const rev = t.apis.find((a) => a.id === "api:POST:/api/lease/revoke")!;
    const ren = t.apis.find((a) => a.id === "api:POST:/api/lease/renew")!;
    assert.equal(gen.mode, "live");
    assert.equal(rev.mode, "refused");
    assert.deepEqual(rev.cleanupOf, ["api:POST:/api/lease/generate"]);
    assert.equal(ren.cleanupOf, undefined);
    assert.match(apiModeCell(rev), /^\*\*refused as subject\*\* — no teardown of its own; permitted as cleanup of `api:POST:\/api\/lease\/generate`$/);
    assert.match(apiModeCell(ren), /^\*\*refused\*\* — mutation not permitted/);
    const gap = t.oracleGaps.find((x) => x.surface === "endpoint POST /api/lease/revoke")!;
    assert.match(gap.reason, /refused as a test subject.*permitted as the stated cleanup of `api:POST:\/api\/lease\/generate`/);
    const { body } = buildPacket(t, cfg, meta);
    assert.match(body, /teardown, not a test subject/);
  });
});

describe("§5.11 arrange facts (qa-source-oracle)", () => {
  const answers = (extra = "") =>
    [
      "---",
      "source-answers: pd.app.pd.PersonalDetailComponent",
      "by: qa-source-oracle",
      "run: 2026-10-05-component-01",
      "scope: arrange facts only",
      "---",
      "",
      "ORACLE: PersonalDetailComponent",
      "",
      "Q1: Constructor parameters?",
      "ANSWER: leaseHttp: SecretLeaseHttpService",
      "CITE:   PD.ts:809  `constructor(private leaseHttp: SecretLeaseHttpService) {}`",
      "CONF:   certain",
      "",
      "```",
      "Q2: Is role=\"alert\" on the marker?",
      "ANSWER: Neither." + extra,
      "```",
      "",
    ].join("\n");

  test("parse: frontmatter, verbatim body, question ids", () => {
    const sa = parseSourceAnswers(answers(), "x");
    assert.equal(sa.by, "qa-source-oracle");
    assert.equal(sa.run, "2026-10-05-component-01");
    assert.deepEqual(sa.questions, ["Q1", "Q2"]);
    assert.match(sa.body, /^ORACLE: PersonalDetailComponent/);
    assert.doesNotMatch(sa.body, /^---/m);
    const out = renderSourceAnswers(sa).join("\n");
    assert.match(out, /^## 5\.11 Arrange facts \(qa-source-oracle\)$/m);
    assert.match(out, /never an oracle/);
    assert.match(out, /`§5\.11 Qn`/);
    // the body's own ``` fence is embedded verbatim inside a longer one
    assert.match(out, /^````\nORACLE:/m);
    assert.ok(out.includes("```\nQ2: Is role=\"alert\" on the marker?"));
  });

  test("every split of an answered component carries §5.11; packet hash follows the answers", () => {
    const qa = fs.mkdtempSync(path.join(os.tmpdir(), "cb-sa-"));
    fs.mkdirSync(path.join(qa, "source-answers"));
    const g = graph();
    const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });
    // Force a split so the parent-id fallback is exercised.
    const big = { ...t, oracle: [...t.oracle, ...t.oracle, ...t.oracle, ...t.oracle] };
    const splits = splitTarget(big, cfg);
    assert.ok(splits.length > 1 && splits.every((s) => s.parentId === t.id));
    assert.equal(readSourceAnswers(qa, [splits[0].id, splits[0].parentId]), null, "no file, no section");
    const f = path.join(qa, "source-answers", `${t.id}.md`);
    fs.writeFileSync(f, answers());
    const bodies = splits.map((s) => {
      s.sourceAnswers = readSourceAnswers(qa, [s.id, s.parentId]);
      assert.equal(s.sourceAnswers?.id, t.id, "named by the PARENT id");
      const { text, body } = buildPacket(s, cfg, meta);
      assert.match(text, new RegExp(`^source-answers: \\{file: "source-answers/${t.id.replace(/\./g, "\\.")}\\.md", hash: [0-9a-f]{64}\\}$`, "m"));
      assert.match(body, /## 5\.11 Arrange facts/);
      assert.match(body, /ANSWER: leaseHttp: SecretLeaseHttpService/);
      assert.match(body, /10\. §5\.11 facts are \*\*declared facts for ARRANGE only\*\*/);
      assert.match(body, /unless §5\.11 states the fact it rests on/);
      assert.match(body, /Stub shapes — §5\.11/);
      return body;
    });
    // A changed answer moves every split's packet hash.
    fs.writeFileSync(f, answers(" Every marker is a plain span."));
    splits.forEach((s, i) => {
      s.sourceAnswers = readSourceAnswers(qa, [s.id, s.parentId]);
      assert.notEqual(buildPacket(s, cfg, meta).body, bodies[i]);
    });
    // A file named by the split's own id wins over the parent's.
    fs.writeFileSync(path.join(qa, "source-answers", `${splits[0].id}.md`), answers());
    assert.equal(readSourceAnswers(qa, [splits[0].id, splits[0].parentId])?.id, splits[0].id);
    fs.rmSync(qa, { recursive: true, force: true });
  });

  test("a packet without answers keeps the plain wording", () => {
    const g = graph();
    const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });
    const { text, body } = buildPacket(t, cfg, meta);
    assert.doesNotMatch(text, /^source-answers:/m);
    assert.doesNotMatch(body, /§5\.11/);
    assert.match(body, /state it as a question \(BLOCKERS N17\)\.$/m);
  });

  test("with §5.11, a state row's 'raise a question' points at the arrange facts", () => {
    const g = graph();
    const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });
    assert.match(buildPacket(t, cfg, meta).body, /or raise a question \|/);
    t.sourceAnswers = parseSourceAnswers(answers(), t.id);
    const { body } = buildPacket(t, cfg, meta);
    assert.match(body, /§5\.11 states member types, initial values and guards \(cite `§5\.11 Qn`\)/);
  });
});

describe("sticky splits (gate 010)", () => {
  // Five branches; `sizes[i]` rows in branch i+1. All rows share one template row.
  const target = (sizes: number[]) => {
    const g = graph();
    const t = buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, indexGraph(g), cfg, { appShort: "pd", contract });
    const row = t.oracle[0];
    const oracle = sizes.flatMap((n, i) => Array.from({ length: n }, () => ({ ...row, when: [`cond${i + 1}`] })));
    return { ...t, oracle };
  };
  const suffixes = (xs: { id: string }[], id: string) => xs.map((x) => x.id.slice(id.length + 1));

  test("greedy packing moves later boundaries when an earlier branch grows", () => {
    const before = target([3, 3, 3, 3, 3]);
    assert.deepEqual(suffixes(splitTarget(before, cfg), before.id), ["b1-b2-b3", "b4-b5"]);
    const after = target([5, 3, 3, 3, 3]);
    assert.deepEqual(suffixes(splitTarget(after, cfg), after.id), ["b1-b2", "b3-b4-b5"]);
  });

  test("a pinned layout survives the growth, even over SPLIT_MAX_ROWS", () => {
    const t = target([5, 3, 3, 3, 3]);
    const out = splitTarget(t, cfg, ["b1-b2-b3", "b4-b5"]);
    assert.deepEqual(suffixes(out, t.id), ["b1-b2-b3", "b4-b5"]);
    assert.equal(out[0].oracle.length, 11);
    assert.equal(out[0].branchCondition, "cond1 | cond2 | cond3");
    assert.equal(out[0].testFile, `${cfg.staged}/${t.id}.b1-b2-b3.staged.ts`);
  });

  test("only unpinned branches are re-packed", () => {
    const t = target([5, 3, 3, 3, 3]);
    assert.deepEqual(suffixes(splitTarget(t, cfg, ["b3-b4"]), t.id), ["b1-b2", "b3-b4", "b5"]);
  });

  test("an overlapping later pin, a missing branch and a chunk suffix are ignored", () => {
    const t = target([5, 3, 3, 3, 3]);
    assert.deepEqual(suffixes(splitTarget(t, cfg, ["b1-b2-b3", "b3-b4", "b4-b9", "b5.1"]), t.id), ["b1-b2-b3", "b4-b5"]);
  });

  test("a pin keeps a target split that has shrunk under the limit", () => {
    const t = target([2, 2, 2]);
    assert.deepEqual(suffixes(splitTarget(t, cfg), t.id), [""], "unsplit without pins");
    assert.deepEqual(suffixes(splitTarget(t, cfg, ["b1-b2"]), t.id), ["b1-b2", "b3"]);
  });
});
