/**
 * The component emitter's oracle sources (C1–C17), pinned on BOTH stacks.
 *
 *   npx tsx --test src/component-backlog.test.ts
 *
 * Every row source is pinned on a small in-memory graph, once in React idiom
 * and once in Angular idiom, because the two producers record the same facts
 * in different shapes (a prop identifier vs a class method, `{prop}` vs
 * `{{ prop }}`), and a fix that lands on one stack only is the failure the
 * stack-parity rule exists to catch.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  angularCalls,
  buildPacket,
  buildTarget,
  contractLookup,
  eventName,
  indexGraph,
  isTyped,
  joinWhen,
  oracleFor,
  packagesFor,
  reactCallback,
  rowsBySource,
  untargetableReason,
  type ComponentConfig,
  type ContractInfo,
} from "./component-backlog.js";
import { stampContract } from "./api-contracts.js";
import type { ComponentNode, ElementNode, UiGraph } from "./types.js";

const cfg: ComponentConfig = { dir: "t", staged: "t/staged", conventions: "t/c.md", kinds: ["page", "fragment", "form"] };
const meta = { appName: "a", graphHash: "g", generated: "2026-09-30T00:00:00Z" };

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

// ---------------------------------------------------------------------------
// React fixture
// ---------------------------------------------------------------------------
const RA = "r-app";
const RC = `component:${RA}:src/components/ItemCard.tsx#ItemCard`;
const RP = `component:${RA}:src/pages/HomePage.tsx#HomePage`;
function reactGraph(): UiGraph {
  const card: ComponentNode = {
    id: RC, type: "component", label: "ItemCard", app: RA, file: "src/components/ItemCard.tsx", line: 1,
    name: "ItemCard", exportName: "ItemCard", exportKind: "named", moduleSpecifier: "@/components/ItemCard",
    isDefaultExport: false, kind: "fragment", props: ["title", "onAdd", "locked", "onRemove"],
    propSpecs: [
      { name: "title", type: "string", optional: false, source: "annotation" },
      { name: "onAdd", type: "() => void", optional: false, source: "annotation" },
      { name: "locked", type: "boolean", optional: true, source: "annotation" },
      { name: "onRemove", type: "(id: string) => void", optional: true, source: "annotation" },
    ],
    content: [
      { role: "heading", name: "Items", level: 2, tag: "h2", line: 3, gates: [], dynamic: false },
      { role: "heading", name: null, level: 3, tag: "h3", line: 4, gates: [], dynamic: true, expression: "title" },
      { role: "heading", name: null, level: 4, tag: "h4", line: 5, gates: [], dynamic: true, expression: "user.name" },
    ],
    hookOrigins: [], overlay: null, portal: false, hooks: [],
  };
  const page: ComponentNode = {
    ...card, id: RP, label: "HomePage", file: "src/pages/HomePage.tsx", name: "HomePage", exportName: "HomePage",
    moduleSpecifier: "@/pages/HomePage", kind: "page", props: [], propSpecs: [], content: [],
    hookOrigins: [{ name: "useNavigate", origin: "package", module: "react-router-dom", wrapper: "MemoryRouter" }],
    hooks: ["useNavigate"],
  };
  return {
    version: "1", generatedAt: "", stats: {}, diagnostics: [],
    nodes: [
      { id: `app:${RA}`, type: "app", label: RA, app: RA, root: ".", baseUrl: null, basename: null, framework: "react+vite", aliases: {} },
      card,
      page,
      el(RA, RC, "Add", { handlers: { onClick: "onAdd" }, effects: { opens: [], navigatesTo: [], api: ["api:POST:/api/items"], toasts: [{ level: "success", message: "Item added", dynamic: false }], storage: [], closesOverlay: false } }),
      el(RA, RC, "t", { name: { value: null, source: null, dynamic: true, expression: "title" }, line: 11 }),
      el(RA, RC, "Email", { tag: "input", role: "textbox", name: { value: "you@x.com", source: "placeholder", dynamic: false }, states: { disabledWhen: "locked" }, validation: ["html: type=email"], line: 12 }),
      el(RA, RC, "Save", { states: { disabledWhen: "saving || !dirty" }, visibility: { gates: ["open"], repeated: false, behindOverlay: false }, line: 13 }),
      el(RA, RC, "Home", { tag: "a", role: "link", effects: { opens: [], navigatesTo: ["/home"], api: [], toasts: [], storage: [], closesOverlay: false }, hints: { needsTestId: false, suggestedTestId: null, debounceMs: 300, routes: [], preconditionPath: [], preconditionSteps: [], preconditionRefs: [], settleOn: ["Loading items..."], assertOn: { empty: ["No items yet"], error: ["Could not load items", "*"] } }, line: 14 }),
      el(RA, RC, "Remove", { handlers: { onClick: "() => onRemove(item.id)" }, visibility: { gates: [], repeated: true, iterVar: "item", behindOverlay: false }, line: 15 }),
      el(RA, RP, "Go", {}),
      { id: "route:r-app:/home", type: "route", label: "/home", app: RA, path: "/home", urlPath: "/home", params: [], guards: [], componentName: "HomePage" },
      { id: "api:GET:/api/items", type: "api", label: "GET /api/items", app: RA, method: "GET", pathTemplate: "/api/items", query: [], onMount: true },
      { id: "api:POST:/api/items", type: "api", label: "POST /api/items", app: RA, method: "POST", pathTemplate: "/api/items", query: [], onMount: false },
    ] as UiGraph["nodes"],
    edges: [
      { id: "e1", type: "FETCHES_ON_MOUNT", from: RC, to: "api:GET:/api/items" },
      { id: "e2", type: "ROUTE_RENDERS", from: "route:r-app:/home", to: RP },
    ],
  };
}

const contracts = (over: Record<string, Partial<ContractInfo>> = {}) => (id: string): ContractInfo | null => {
  const base: Record<string, ContractInfo> = {
    "api:GET:/api/items": { slug: "GET__api_items", file: "api-contracts/GET__api_items.md", hash: "h-get", cleanup: null, statuses: ["200", "500"], problems: [] },
    "api:POST:/api/items": { slug: "POST__api_items", file: "api-contracts/POST__api_items.md", hash: "h-post", cleanup: null, statuses: ["201"], problems: [] },
  };
  const b = base[id];
  return b ? { ...b, ...(over[id] ?? {}) } : null;
};

describe("component packet — React", () => {
  const g = reactGraph();
  const gi = indexGraph(g);
  const card = g.nodes.find((n) => n.id === RC) as ComponentNode;
  const page = g.nodes.find((n) => n.id === RP) as ComponentNode;
  const t = buildTarget(card, gi, cfg, { appShort: "r", contract: contracts() });
  const by = rowsBySource(t.oracle);

  test("every React row source is emitted from the graph facts", () => {
    assert.equal(gi.stack, "react");
    assert.equal(by["role+name"] >= 3, true);
    assert.equal(by["heading"], 1);
    assert.equal(by["prop→text"], 2, "name expression `title` and heading `{title}` are both prop→text");
    assert.equal(by["callback"], 1);
    assert.equal(by["prop→attr"], 1, "disabled={locked} is a prop→attr row");
    assert.equal(by["state"], 1);
    assert.equal(by["validation"], 1);
    assert.equal(by["effect-nav"], 1);
    assert.equal(by["text"], 1, "a literal toast is a text row");
    assert.equal(by["status-copy"], 3, "empty + error + loading copy; `*` is not copy");
    assert.equal(by["effect-api"], 2, "live GET on mount + its mock-only 500");
  });

  test("callback rows come from prop identifiers, and the argument is a shape, not a guess", () => {
    const cb = t.oracle.find((r) => r.source === "callback")!;
    assert.equal(cb.name, "onAdd");
    assert.match(cb.assert, /DOM event/);
    assert.deepEqual(reactCallback("() => onSelect(tenant.id)", new Set(["onSelect"])), { prop: "onSelect", args: ["tenant.id"] });
    assert.equal(reactCallback("() => toggle(x)", new Set(["onSelect"])), null);
  });

  test("a state row's `when` is its render gates only; its condition is the subject", () => {
    const st = t.oracle.find((r) => r.source === "state")!;
    assert.deepEqual(st.when, ["open"]);
    assert.equal(st.condition, "saving || !dirty");
    assert.match(st.assert, /is disabled while `saving \|\| !dirty` holds/);
    assert.equal(joinWhen(["open", "saving || !dirty"]), "open && (saving || !dirty)");
  });

  test("repeated and dynamic surfaces are gaps, never rows (C4/C16)", () => {
    const cats = t.oracleGaps.map((g) => g.category);
    assert.ok(cats.includes("repeated"));
    assert.ok(t.oracleGaps.some((g) => g.category === "dynamic-name" && /user\.name/.test(g.reason)));
    assert.ok(!t.oracle.some((r) => r.name === "Remove"), "a repeated element yields no row");
    // onRemove IS wired, only on a repeated element: not a second 'unwired' finding
    assert.ok(!t.oracleGaps.some((g) => g.category === "callback-unwired"));
  });

  test("effect-api: live GET with contract, mutation without cleanup refused (§5.10)", () => {
    const live = t.oracle.find((r) => r.api?.mode === "live")!;
    assert.equal(live.api!.id, "api:GET:/api/items");
    assert.equal(live.trigger, "on mount");
    const refused = t.apis.find((a) => a.id === "api:POST:/api/items")!;
    assert.equal(refused.mode, "refused");
    assert.ok(t.oracleGaps.some((g) => g.category === "api-no-cleanup" && /mutation not permitted — no teardown stated/.test(g.reason)));
  });

  test("packages: user-event for interactions, msw only because a mock-only row exists (C17)", () => {
    assert.deepEqual(t.packages, ["@testing-library/user-event", "msw"]);
    const noMock = buildTarget(card, gi, cfg, { appShort: "r", contract: contracts({ "api:GET:/api/items": { statuses: ["200"] } }) });
    assert.deepEqual(noMock.packages, ["@testing-library/user-event"]);
    assert.deepEqual(packagesFor("react", []), []);
  });

  test("frontmatter: typed props, api-contracts, empty sources; body carries contract hashes (C5/C7/C12)", () => {
    const { text, body } = buildPacket(t, cfg, meta);
    assert.match(text, /^prop-types-available: true$/m);
    assert.match(text, /^api-contracts: \[\{id: "api:GET:\/api\/items", file: "api-contracts\/GET__api_items.md", contract-hash: h-get\}, \{id: "api:POST:\/api\/items".*contract-hash: h-post\}\]$/m);
    assert.match(text, /^oracle-sources-empty: \[\]$/m);
    assert.match(text, /^packages: \["@testing-library\/user-event", "msw"\]$/m);
    assert.match(body, /`h-get`/);
    assert.doesNotMatch(body, /2026-09-30/, "no timestamp in the body");
    assert.match(body, /\| `title` \| `string` \| no \| annotation \|/);
    assert.match(body, /yes — §5\.4 rows? \d/, "§5.3 cites §5.4 row numbers");
    // the packet hash moves when a contract changes
    const t2 = buildTarget(card, gi, cfg, { appShort: "r", contract: contracts({ "api:GET:/api/items": { hash: "h-get-2" } }) });
    t2.rank = t.rank;
    t2.rankReasons = t.rankReasons;
    assert.notEqual(buildPacket(t2, cfg, meta).body, body);
  });

  test("hazards: mount fetch, debounce, loading copy", () => {
    assert.ok(t.hazards.some((h) => /Fetches on mount/.test(h) && /GET \/api\/items/.test(h)));
    assert.ok(t.hazards.some((h) => /Debounced input\*\* \(300 ms\)/.test(h)));
    assert.ok(t.hazards.some((h) => /Loading items\.\.\./.test(h)));
  });

  test("a zero-prop page renders `<Name />` inside the route's MemoryRouter (C12)", () => {
    const tp = buildTarget(page, gi, cfg, { appShort: "r" });
    const { body } = buildPacket(tp, cfg, meta);
    assert.match(body, /<Route path="\/home" element=\{<HomePage \/>\} \/>/);
    assert.match(body, /initialEntries=\{\["\/home"\]\}/);
    assert.doesNotMatch(body, /\{\.\.\.props\}/);
    assert.match(body, /import \{ MemoryRouter, Routes, Route \} from "react-router-dom";/);
  });

  test("oracleFor still works with (component, elements) only", () => {
    const { rows, gaps } = oracleFor(card, gi.elsByComponent.get(RC) ?? []);
    assert.ok(rows.length > 0 && gaps.length > 0);
    assert.ok(rows.every((r) => typeof r.role === "string" && typeof r.name === "string"));
  });
});

// ---------------------------------------------------------------------------
// Angular fixture
// ---------------------------------------------------------------------------
const NA = "ng-app";
const NFILE = "src/app/agent-edit/agent-edit.component.ts";
const NC = `component:${NA}:${NFILE}#AgentEditComponent`;
function angularGraph(): UiGraph {
  const comp: ComponentNode = {
    id: NC, type: "component", label: "AgentEditComponent", app: NA, file: NFILE, line: 1,
    name: "AgentEditComponent", exportName: "AgentEditComponent", exportKind: "named",
    moduleSpecifier: "src/app/agent-edit/agent-edit.component", isDefaultExport: false, kind: "form",
    props: ["agent", "heading"],
    propSpecs: [
      { name: "agent", type: "any", optional: false, source: "input-decorator" },
      { name: "heading", type: "string", optional: true, source: "input-decorator" },
    ],
    outputs: ["closed", "saved"],
    content: [
      { role: "heading", name: "Modify Agent", level: 2, tag: "h2", line: 5, gates: [], dynamic: false, i18nKey: "AGENT.Modify" },
      { role: "heading", name: null, level: 3, tag: "h3", line: 6, gates: [], dynamic: true, expression: "{{ heading }}" },
      { role: "alert", name: "Name is required", tag: "span", line: 30, gates: ["ngIf:name.invalid && name.touched"], dynamic: false },
      { role: "status", name: null, tag: "span", line: 31, gates: [], dynamic: true, expression: "{{ 'AGENT.Missing' | translate }}" },
    ],
    injects: ["FormBuilder", "TranslateService"],
    templatePipes: ["translate"],
    hookOrigins: [], overlay: null, portal: false, hooks: [],
  };
  return {
    version: "1", generatedAt: "", stats: {}, diagnostics: [],
    nodes: [
      { id: `app:${NA}`, type: "app", label: NA, app: NA, root: ".", baseUrl: null, basename: null, framework: "angular+karma", aliases: {} },
      comp,
      el(NA, NC, "Close", { handlers: { onClick: "closed.emit(true)" }, name: { value: "Close", source: "text", dynamic: false, i18nKey: "COMMON.Close" } }),
      el(NA, NC, "Save", { handlers: { onClick: "save($event)" }, line: 20 }),
      el(NA, NC, "Name", { tag: "input", role: "textbox", name: { value: "Enter name", source: "placeholder", dynamic: false }, states: { requiredWhen: "true", disabledWhen: "isSaving" }, handlers: { onNgModelChange: "name = $event" }, line: 21 }),
      el(NA, NC, "Next", { effects: { opens: [], navigatesTo: ["/agents"], api: [], toasts: [], storage: [], closesOverlay: false }, line: 22 }),
      el(NA, NC, "dyn", { name: { value: null, source: null, dynamic: true, expression: "{{ isSaving ? 'Saving' : 'Modify' }}" }, handlers: { onClick: "onModify()" }, line: 23 }),
      {
        id: `module:${NA}:${NFILE}`, type: "module", label: "agent-edit.component.ts", app: NA, file: NFILE,
        exports: [], kind: "mixed", moduleSpecifier: null, packages: [], oracle: "none", oracleReason: "", oracles: [],
        risk: { score: 0, tier: "low", signals: [] },
        hazards: { timers: ["setTimeout"] },
        formRules: [{ group: "agentForm", fields: [{ name: "name", validators: ["required", "maxlength{requiredLength:255}"] }] }],
      },
      { id: "route:ng-app:/agents/edit", type: "route", label: "/agents/edit", app: NA, path: "/agents/edit", urlPath: "/agents/edit", params: [], guards: [], componentName: "AgentEditComponent" },
      { id: "api:GET:/DV/GetAgentById", type: "api", label: "GET /DV/GetAgentById", app: NA, method: "GET", pathTemplate: "/DV/GetAgentById", query: [], onMount: false },
    ] as UiGraph["nodes"],
    edges: [
      { id: "e1", type: "FETCHES_ON_MOUNT", from: NC, to: "api:GET:/DV/GetAgentById" },
      { id: "e2", type: "ROUTE_RENDERS", from: "route:ng-app:/agents/edit", to: NC },
    ],
  };
}

describe("component packet — Angular", () => {
  const g = angularGraph();
  const gi = indexGraph(g);
  const comp = g.nodes.find((n) => n.id === NC) as ComponentNode;
  const t = buildTarget(comp, gi, cfg, { appShort: "w", contract: () => null });
  const by = rowsBySource(t.oracle);

  test("every Angular row source is emitted from the graph facts", () => {
    assert.equal(gi.stack, "angular");
    assert.equal(by["heading"], 1);
    assert.equal(by["prop→text"], 1, "`{{ heading }}` over an @Input is prop→text");
    assert.equal(by["callback"], 2, "an @Output emit and a class-method call");
    assert.equal(by["state"], 2, "always-required + disabled while isSaving");
    assert.equal(by["validation"], 3, "one alert gated on `.invalid` + two formRules validator keys");
    assert.equal(by["effect-nav"], 1);
    assert.equal(by["effect-api"], 0, "no contract → no row");
  });

  test("callback rows: `(click)` invokes a method; `@Output` emit is its own row (C2/C8)", () => {
    const m = t.oracle.find((r) => r.nameFrom === "method")!;
    assert.equal(m.name, "save");
    assert.match(m.assert, /spyOn\(fixture\.componentInstance, "save"\)/);
    assert.match(m.assert, /\$event/);
    const o = t.oracle.find((r) => r.nameFrom === "output")!;
    assert.equal(o.name, "closed");
    assert.match(o.assert, /literal true/);
    assert.ok(t.oracleGaps.some((g) => g.category === "callback-unwired" && /saved/.test(g.reason)), "an @Output nothing emits is declared");
    assert.deepEqual(angularCalls("$event.stopPropagation(); this.save(x)").map((c) => c.name), ["save"]);
    assert.equal(eventName("onKeydownEnter"), "keydown.enter");
    assert.equal(eventName("onNgModelChange"), "ngModelChange");
  });

  test("formRules become one validation row per validator key, with the error detail", () => {
    const rows = t.oracle.filter((r) => r.ref === "form:agentForm.name");
    assert.deepEqual(rows.map((r) => r.nameFrom).sort(), ["validator:maxlength", "validator:required"]);
    const ml = rows.find((r) => r.nameFrom === "validator:maxlength")!;
    assert.match(ml.assert, /hasError\("maxlength"\)/);
    assert.match(ml.assert, /\{requiredLength:255\}/);
    assert.match(ml.trigger ?? "", /longer than 255/);
  });

  test("i18n keys ride on the row, and the provider plan loads the real bundle (C6)", () => {
    assert.equal(t.oracle.find((r) => r.name === "Close" && r.source === "role+name")?.i18nKey, "COMMON.Close");
    assert.equal(t.oracle.find((r) => r.source === "heading")?.i18nKey, "AGENT.Modify");
    const { body } = buildPacket(t, cfg, meta);
    assert.match(body, /static `TranslateLoader`/);
    assert.match(body, /i18n key `AGENT\.Modify`/);
  });

  test("gaps: untyped (`any`) input, unaddressable handler, translate key, missing contract", () => {
    assert.equal(isTyped({ name: "agent", type: "any", optional: false, source: "input-decorator" }), false);
    assert.ok(t.oracleGaps.some((g) => g.category === "untyped-prop" && /agent/.test(g.reason)));
    assert.ok(t.oracleGaps.some((g) => g.category === "unaddressable" && /onModify/.test(g.reason)));
    assert.ok(t.oracleGaps.some((g) => /AGENT\.Missing/.test(g.reason)));
    assert.ok(t.oracleGaps.some((g) => g.category === "api-no-contract" && /GET__DV_GetAgentById\.md/.test(g.reason)));
  });

  test("frontmatter + snippet: prop-types false, dom package, RouterTestingModule, typed inputs, hazards", () => {
    const { text, body } = buildPacket(t, cfg, meta);
    assert.match(text, /^prop-types-available: false$/m);
    assert.match(text, /^packages: \["@testing-library\/dom"\]$/m);
    assert.match(text, /^api-contracts: \[\]$/m);
    assert.match(text, /^stack: angular$/m);
    assert.match(body, /RouterTestingModule\.withRoutes\(\[\{ path: "agents\/edit", component: AgentEditComponent \}\]\)/);
    assert.match(body, /fixture\.componentInstance\.heading = \/\* string \*\/;/);
    assert.match(body, /\| `closed` \| yes \|/);
    assert.match(body, /\| `saved` \| no — §9 \|/);
    assert.ok(t.hazards.some((h) => /Timers/.test(h) && /fakeAsync/.test(h)));
    assert.ok(t.hazards.some((h) => /Fetches on mount/.test(h) && /wait-only/.test(h)));
    assert.match(t.testFile, /\.staged\.ts$/);
  });
});

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------
describe("component packet — shared rules", () => {
  test("C11: exportKind none and moduleSpecifier null get different reasons", () => {
    const base = { exportKind: "named", moduleSpecifier: "@/x" } as unknown as ComponentNode;
    assert.equal(untargetableReason(base), null);
    const none = untargetableReason({ ...base, exportKind: "none" } as ComponentNode, ["Parent"])!;
    assert.match(none.reason, /^exportKind: none/);
    assert.match(none.reason, /`Parent` packet/);
    const alias = untargetableReason({ ...base, moduleSpecifier: null } as ComponentNode)!;
    assert.match(alias.reason, /^moduleSpecifier: null — file outside every alias root/);
    assert.equal(alias.risk, "medium");
  });

  test("contractLookup reads a stamped contract file and its cleanup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-contracts-"));
    const cdir = path.join(dir, "api-contracts");
    fs.mkdirSync(cdir);
    const f = path.join(cdir, "POST__api_items.md");
    fs.writeFileSync(
      f,
      [
        "---", "contract: POST__api_items", "api-id: api:POST:/api/items", "source: openapi",
        "cleanup: api:DELETE:/api/items/:id", "---", "# POST /api/items",
        "## Response 201", "```json", '{"type":"object"}', "```", "",
      ].join("\n"),
    );
    const stamped = stampContract(f);
    const info = contractLookup(dir)("api:POST:/api/items")!;
    assert.equal(info.file, "api-contracts/POST__api_items.md");
    assert.equal(info.hash, stamped.contractHash);
    assert.equal(info.cleanup, "api:DELETE:/api/items/:id");
    assert.deepEqual(info.statuses, ["201"]);
    assert.equal(contractLookup(dir)("api:GET:/nope"), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("a mutating call WITH a stated cleanup runs live, and cites its teardown", () => {
    const g = reactGraph();
    const gi = indexGraph(g);
    const card = g.nodes.find((n) => n.id === RC) as ComponentNode;
    const t = buildTarget(card, gi, cfg, {
      appShort: "r",
      contract: contracts({ "api:POST:/api/items": { cleanup: "api:DELETE:/api/items/:id" } }),
    });
    const post = t.oracle.find((r) => r.api?.id === "api:POST:/api/items" && r.api.mode === "live")!;
    assert.match(post.assert, /afterwards call `api:DELETE:\/api\/items\/:id`/);
    assert.match(post.trigger ?? "", /getByRole\("button", \{ name: "Add" \}\)/);
  });
});
