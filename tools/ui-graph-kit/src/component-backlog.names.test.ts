/**
 * Component rows state the WHOLE accessible name, and carry attribute i18n keys.
 *
 *   npx tsx --test src/component-backlog.names.test.ts
 *
 * Pinned from a live component run:
 *  - a button `{{ 'X.ReviewRequests' | translate }} <span>{{ count }}</span>` was
 *    emitted as role+name "Review requests"; its real name is "Review requests 0".
 *    A descendant interpolation makes the name `dynamic-name` (§9), no static
 *    role+name row is emitted, and its callback rows query the test id.
 *  - a placeholder-named textarea row had no `i18nKey`, so §5.5 prescribed a
 *    bare `TranslateModule.forRoot()` and the placeholder rendered as the key.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { buildPacket, buildTarget, indexGraph, queryFor, rowName, type ComponentConfig } from "./component-backlog.js";
import type { ComponentNode, ElementNode, UiGraph } from "./types.js";

const cfg: ComponentConfig = { dir: "t", staged: "t/staged", conventions: "t/c.md", kinds: ["page", "fragment", "form"] };
const meta = { appName: "a", graphHash: "g", generated: "2026-10-06T00:00:00Z" };
const A = "ng-app";
const FILE = "src/app/pd/pd.component.ts";
const C = `component:${A}:${FILE}#PersonalDetailComponent`;

function el(id: string, over: Record<string, unknown> = {}): ElementNode {
  return {
    id: `element:${A}:${id}`,
    type: "element",
    label: id,
    app: A,
    component: C,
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

const REVIEW = el("review", {
  line: 12,
  attrs: { testId: "pd-review-requests" },
  handlers: { onClick: "openReview()" },
  name: {
    value: "Review requests", source: "text", dynamic: false, continues: true, i18nKey: "X.ReviewRequests",
    content: { value: "Review requests", dynamic: true, expression: "{{ pendingPromotionCount }}", i18nKey: "X.ReviewRequests" },
  },
});
// A graph scanned before `content` existed: only `continues` says child text follows.
const LEGACY = el("legacy", {
  line: 13,
  handlers: { onClick: "openLegacy()" },
  name: { value: "My Projects", source: "text", dynamic: false, continues: true },
});
const DRAFT = el("draft", {
  line: 14,
  handlers: { onClick: "save()" },
  name: { value: "Save", source: "text", dynamic: false, continues: true, content: { value: "Save draft", dynamic: false } },
});
const ARIA = el("aria", {
  line: 15,
  handlers: { onClick: "close()" },
  name: { value: "Close dialog", source: "aria-label", dynamic: false, content: { value: "x", dynamic: true, expression: "{{ n }}" } },
});
const NOTE = el("note", {
  line: 16,
  tag: "textarea",
  kind: "textarea",
  role: "textbox",
  actions: ["fill"],
  name: { value: "Describe why", source: "placeholder", dynamic: false, i18nKey: "X.Hint" },
});

function graph(elements: ElementNode[]): UiGraph {
  const comp: ComponentNode = {
    id: C, type: "component", label: "PersonalDetailComponent", app: A, file: FILE, line: 1,
    name: "PersonalDetailComponent", exportName: "PersonalDetailComponent", exportKind: "named",
    moduleSpecifier: "src/app/pd/pd.component", isDefaultExport: false, kind: "fragment",
    props: [], propSpecs: [], outputs: [], content: [],
    injects: ["TranslateService"],
    templatePipes: ["translate"],
    hookOrigins: [], overlay: null, portal: false, hooks: [],
  } as unknown as ComponentNode;
  return {
    version: "1", generatedAt: "", stats: {}, diagnostics: [],
    nodes: [
      { id: `app:${A}`, type: "app", label: A, app: A, root: ".", baseUrl: null, basename: null, framework: "angular+karma", aliases: {} },
      comp,
      ...elements,
    ] as UiGraph["nodes"],
    edges: [],
  };
}

function target(elements: ElementNode[]) {
  const g = graph(elements);
  const gi = indexGraph(g);
  return buildTarget(g.nodes.find((n) => n.id === C) as ComponentNode, gi, cfg, { appShort: "w", contract: () => null });
}

describe("role+name from every descendant (accname)", () => {
  const t = target([REVIEW, LEGACY, DRAFT, ARIA]);

  test("a descendant interpolation: no static role+name row, a dynamic-name gap instead", () => {
    assert.equal(t.oracle.some((r) => r.source === "role+name" && r.line === 12), false);
    const gap = t.oracleGaps.find((g) => g.line === 12 && g.category === "dynamic-name");
    assert.ok(gap, "the surface is declared dynamic-name in §9");
    assert.match(gap.reason, /pendingPromotionCount/);
    assert.match(gap.reason, /test id/);
  });

  test("its callback rows query the test id, never the partial name", () => {
    assert.equal(queryFor(REVIEW), 'getByTestId("pd-review-requests")');
    const cb = t.oracle.filter((r) => r.source === "callback" && r.line === 12);
    assert.ok(cb.length >= 1, "the click is still a callback row");
    for (const r of cb) assert.equal(r.query, 'getByTestId("pd-review-requests")');
  });

  test("a legacy graph's `continues` name is dynamic too — with no test id, its callback is unaddressable", () => {
    assert.equal(rowName(LEGACY).dynamic, true);
    assert.equal(queryFor(LEGACY), null);
    assert.equal(t.oracle.some((r) => r.line === 13), false);
    const gap = t.oracleGaps.find((g) => g.line === 13);
    assert.equal(gap?.category, "unaddressable");
    assert.match(gap?.reason ?? "", /continues with descendant text/);
  });

  test("static descendant text: the row states the WHOLE name", () => {
    const r = t.oracle.find((x) => x.source === "role+name" && x.line === 14);
    assert.ok(r);
    assert.equal(r.name, "Save draft");
    assert.equal(r.query, 'getByRole("button", { name: "Save draft" })');
  });

  test("a custom host (p-accordionTab) is never named from its body: no-name stays no-name", () => {
    const tab = el("tab", { tag: "p-accordionTab", line: 18, handlers: { onClick: "toggle()" }, name: { value: null, source: null, dynamic: false } });
    const own = el("own", { tag: "app-chip", line: 19, name: { value: "Chip", source: "text", dynamic: false, continues: true } });
    assert.equal(rowName(own).dynamic, false, "a custom host's `continues` is projected body, not part of its name");
    const tt = target([tab, own]);
    assert.equal(tt.oracle.some((r) => r.source === "role+name" && r.line === 18), false);
    const gap = tt.oracleGaps.find((g) => g.line === 18);
    assert.equal(gap?.category, "unaddressable");
    assert.match(gap?.reason ?? "", /no accessible name recorded/);
    assert.equal(tt.oracle.find((r) => r.source === "role+name" && r.line === 19)?.name, "Chip");
  });

  test("an aria-label outranks content text", () => {
    const r = t.oracle.find((x) => x.source === "role+name" && x.line === 15);
    assert.equal(r?.name, "Close dialog");
  });
});

describe("placeholder-named rows carry their i18n key; §5.5 loads the bundle", () => {
  test("the textarea row is a textbox carrying the key, and §5.5 prescribes the real bundle", () => {
    const t = target([NOTE]);
    const r = t.oracle.find((x) => x.source === "role+name" && x.line === 16);
    assert.ok(r);
    assert.equal(r.role, "textbox");
    assert.equal(r.nameFrom, "placeholder");
    assert.equal(r.i18nKey, "X.Hint");
    assert.equal(r.query, 'getByPlaceholderText("Describe why")');
    const { body } = buildPacket(t, cfg, meta);
    const s55 = body.slice(body.indexOf("## 5.5"), body.indexOf("## 5.6"));
    assert.match(s55, /\| `translate` \| `TranslateModule\.forRoot\(\{ loader: \{ provide: TranslateLoader/);
    assert.match(s55, /\| `TranslateService` \| load the real bundle via a static `TranslateLoader`/);
    assert.doesNotMatch(s55, /\| `TranslateModule\.forRoot\(\)` \(@ngx-translate\/core\) \|/);
  });

  test("with no keyed row, §5.5 keeps the bare forRoot()", () => {
    const t = target([el("plain", { line: 17, handlers: { onClick: "go()" } })]);
    assert.equal(t.oracle.some((r) => r.i18nKey), false);
    const { body } = buildPacket(t, cfg, meta);
    const s55 = body.slice(body.indexOf("## 5.5"), body.indexOf("## 5.6"));
    assert.match(s55, /\| `translate` \| `TranslateModule\.forRoot\(\)` \(@ngx-translate\/core\) \|/);
  });
});
