/**
 * ui:backlog packet emission — Wave 5 (automation lane): contract-stated API
 * rows (G1/G2/G6), mutation permission (G28/G29), page headings (G3/G4),
 * data-bound row locators (G8/G15), dropdown options (G12), grid and
 * clickable widgets (G10/G11), denied-role rows (G27). Small in-memory
 * graphs only; no filesystem, no application source.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  analyzePacket,
  buildBacklog,
  contractKey,
  indexContracts,
  renderPacket,
  renderPacketBody,
  runCli,
  type Backlog,
  type BacklogOptions,
  type BacklogTarget,
  type PacketContext,
  type PipelineConfig,
} from "./backlog.js";
import { contractBodyHash } from "./api-contracts.js";
import { oracleRowsOf } from "./oracle-rows.js";
import { CONFIRM_FEEDBACK_OPEN, stripConfirmFeedback } from "./source-answers.js";
import { packetBodyHashes } from "./spec-guard.js";
import type { CoverageReport } from "./coverage.js";
import type { ApiNode, ComponentNode, ContentRow, Edge, ElementNode, GraphNode, GuardNode, RouteNode, UiGraph } from "./types.js";

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

const APP = "app";
const COMP = "component:app:src/pages/TemplatesPage.tsx#TemplatesPage";

function el(id: string, over: Partial<ElementNode> = {}): ElementNode {
  return {
    id: `element:app:${id}`,
    type: "element",
    label: id,
    app: APP,
    file: "src/pages/TemplatesPage.tsx",
    component: COMP,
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
    locators: [{ strategy: "getByRole", expression: `page.getByRole('button', { name: '${id}' })`, priority: 1, stable: true }],
    ambiguity: { duplicates: [], strictModeRisk: false },
    fragility: { score: 0, reasons: [] },
    effects: { opens: [], navigatesTo: [], api: [], toasts: [], storage: [], closesOverlay: false },
    hints: {
      needsTestId: false,
      suggestedTestId: null,
      debounceMs: null,
      routes: ["/templates"],
      preconditionPath: [],
      preconditionSteps: [],
      preconditionRefs: [],
      settleOn: [],
      assertOn: { empty: [], error: [] },
    },
    ...over,
  };
}

function comp(id: string, content: ContentRow[] = []): ComponentNode {
  return {
    id,
    type: "component",
    label: id.split("#").pop()!,
    app: APP,
    name: id.split("#").pop()!,
    exportName: null,
    exportKind: "named",
    moduleSpecifier: null,
    hookOrigins: [],
    isDefaultExport: false,
    kind: "page",
    props: [],
    content,
    overlay: null,
    portal: false,
    hooks: [],
  };
}

const api = (method: string, p: string): ApiNode => ({
  id: `api:${method}:${p}`,
  type: "api",
  label: `${method} ${p}`,
  app: APP,
  method,
  pathTemplate: p,
  query: [],
  onMount: false,
});

function route(urlPath: string, guards: string[] = []): RouteNode {
  return {
    id: `route:app:${urlPath}`,
    type: "route",
    label: urlPath,
    app: APP,
    path: urlPath,
    urlPath,
    params: urlPath.split("/").filter((s) => s.startsWith(":")).map((s) => s.slice(1)),
    guards,
    componentName: "TemplatesPage",
  };
}

function graph(parts: {
  elements: ElementNode[];
  components?: ComponentNode[];
  routes?: RouteNode[];
  apis?: ApiNode[];
  guards?: GuardNode[];
  edges?: Omit<Edge, "id">[];
}): UiGraph {
  const routes = parts.routes ?? [route("/templates")];
  const nodes: GraphNode[] = [
    { id: "app:app", type: "app", label: APP, app: APP, root: ".", baseUrl: null, basename: null, framework: "react", aliases: {} },
    ...routes,
    ...(parts.components ?? [comp(COMP)]),
    ...parts.elements,
    ...(parts.apis ?? []),
    ...(parts.guards ?? []),
  ];
  const edges: Edge[] = [
    ...routes.map((r, i) => ({ id: `rr${i}`, type: "ROUTE_RENDERS" as const, from: r.id, to: COMP })),
    ...(parts.edges ?? []).map((e, i) => ({ ...e, id: `x${i}` })),
  ];
  return { version: "1", generatedAt: "t", nodes, edges, diagnostics: [], stats: {} };
}

/** A contract file, stamped the way `ui:api-contracts --stamp` stamps it. */
function contractFile(apiId: string, cleanup: string, sections: Record<string, unknown>, stamp = true): { name: string; text: string } {
  const slug = apiId.replace(/^api:([A-Z]+):\/?/, "$1__").replace(/[^A-Za-z0-9._-]+/g, "_");
  const body =
    `# ${apiId}\n\n` +
    Object.entries(sections)
      .map(([t, s]) => `## ${t}\n\`\`\`json\n${JSON.stringify(s)}\n\`\`\`\n`)
      .join("\n");
  const fm = `contract: ${slug}\napi-id: ${apiId}\nsource: openapi\nauth: bearer\ncleanup: ${cleanup}`;
  const unstamped = `---\n${fm}\n---\n${body}`;
  const text = stamp ? `---\n${fm}\ncontract-hash: ${contractBodyHash(unstamped)}\n---\n${body}` : unstamped;
  return { name: `${slug}.md`, text };
}

const CREATE = contractFile("api:POST:/api/templates", "api:DELETE:/api/templates/:id", {
  Request: { type: "object", required: ["name"], properties: { name: { type: "string" }, description: { type: "string" } } },
  "Response 201": { type: "object", properties: { id: { type: "integer" } } },
  "Response 409": { type: "object" },
  "Response 422": { type: "object" },
});
const READ = contractFile("api:GET:/api/templates/:templateId", "none", {
  "Response 200": { type: "object", properties: { name: { type: "string" }, status: { type: "string", enum: ["draft", "live"] } } },
});

const OPTIONS: BacklogOptions = {
  appKey: APP,
  excludeJavaOnly: false,
  routeFilter: [],
  maxElementsPerPacket: 12,
  specDir: "e2e/qalc",
  graphHash: "g",
  coverageHash: "c",
  selectionOrder: [],
  debt: [],
  testSpecDir: "qa/test-specs",
};

function harness(g: UiGraph, opts: { contracts?: { name: string; text: string }[]; config?: PipelineConfig | null } = {}) {
  const coverage = { graphHash: "g", byElement: {}, coveredIds: [] } as unknown as CoverageReport;
  const specs = { dir: "e2e/qalc", exists: false, specs: [], visited: [] };
  const config = opts.config ?? null;
  const { backlog, index } = buildBacklog({ graph: g, coverage, specs, config, configPath: null, options: OPTIONS });
  const idx = index as typeof index & { drafts: { target: BacklogTarget; elements: ElementNode[] }[]; targetByElement: Map<string, string> };
  const byTarget = new Map(idx.drafts.map((d) => [d.target.id, d.elements]));
  const ctx: PacketContext = {
    index,
    backlog,
    coverage,
    appCfg: config?.apps[APP] ?? null,
    options: OPTIONS,
    specs,
    elementsOf: (t) => byTarget.get(t.id) ?? [],
    targetByElement: idx.targetByElement,
    contracts: indexContracts(opts.contracts ?? []),
  };
  const t = backlog.targets.find((x) => x.packet)!;
  return { backlog, ctx, t, packet: renderPacket(t, ctx, "GENERATED"), body: renderPacketBody(t, ctx) };
}

const section = (packet: string, title: string): string => {
  const i = packet.indexOf(`**${title}`);
  assert.ok(i > -1, `section ${title} present`);
  const rest = packet.slice(i + 2);
  const j = rest.search(/\n\*\*|\n## /);
  return rest.slice(0, j === -1 ? undefined : j);
};

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

// ---------------------------------------------------------------------------
// G1 / G2 / G6 — contract-stated API rows
// ---------------------------------------------------------------------------

const saveEl = () => el("Save", { effects: { opens: [], navigatesTo: [], api: ["api:POST:/api/templates"], toasts: [], storage: [], closesOverlay: false } });
const apiGraph = () =>
  graph({
    elements: [saveEl()],
    apis: [api("POST", "/api/templates"), api("GET", "/api/templates/:id")],
    edges: [{ type: "TRIGGERS", from: "element:app:Save", to: "api:POST:/api/templates" }],
  });

test("G1: a contract turns the API row contract-stated, with pointer, hash, request fields, statuses and 4xx rows", () => {
  const { packet, t } = harness(apiGraph(), { contracts: [CREATE, READ] });
  const rows = section(packet, "API calls");
  assert.match(rows, /`POST \/api\/templates` — \*\*contract-stated\*\*/);
  assert.match(rows, /api-contracts\/POST__api_templates\.md/);
  const createHash_ = /contract-hash: (\w+)/.exec(CREATE.text)![1];
  assert.ok(rows.includes(createHash_), "the body cites the contract-hash");
  assert.match(rows, /request fields: `name` \(required\), `description`/);
  assert.match(rows, /declared statuses: 201, 409, 422/);
  assert.match(rows, /candidate negative rows \(4xx\): 409, 422/);
  assert.ok(!rows.includes("inferred-from-source"));
  // Frontmatter names every contract the body cites; the target lists its api ids.
  assert.match(packet, /^api-contracts: \[\{id: "api:GET:\/api\/templates\/:templateId", file: "api-contracts\/GET__api_templates_templateId\.md", contract-hash: "\w{64}"\}, \{id: "api:POST:\/api\/templates"/m);
  assert.deepEqual(t.apiIds, ["api:POST:/api/templates"]);
});

test("G1: without a contract the row keeps the inferred label — wait condition only", () => {
  const g = graph({
    elements: [el("Refresh", { effects: { opens: [], navigatesTo: [], api: ["api:GET:/api/templates"], toasts: [], storage: [], closesOverlay: false } })],
    apis: [api("GET", "/api/templates")],
  });
  const { packet } = harness(g);
  assert.match(section(packet, "API calls"), /`GET \/api\/templates` — inferred-from-source, not observed — wait condition only/);
  assert.match(packet, /^api-contracts: \[\]$/m);
  // G6: API-only outcome with no contract stays a declared gap.
  assert.match(section(packet, "Oracle gaps"), /The only outcomes are inferred API calls/);
});

test("G6: an API-only outcome with a contract is status + schema + contract read-back, not a gap", () => {
  const { packet } = harness(apiGraph(), { contracts: [CREATE, READ] });
  assert.match(packet, /status \+ schema \+ contract read-back/);
  assert.doesNotMatch(section(packet, "Oracle gaps"), /only outcomes are inferred API calls/);
  assert.match(section(packet, "API calls"), /read-back: `GET \/api\/templates\/:id`/);
});

test("the packet hash moves when a cited contract changes", () => {
  const a = harness(apiGraph(), { contracts: [CREATE, READ] }).body;
  const changed = contractFile("api:POST:/api/templates", "api:DELETE:/api/templates/:id", {
    Request: { type: "object", required: ["name"], properties: { name: { type: "string" } } },
    "Response 201": { type: "object" },
  });
  const b = harness(apiGraph(), { contracts: [changed, READ] }).body;
  assert.notEqual(sha(a), sha(b));
  // …and is byte-stable when nothing changed (determinism, target-packet §1.2).
  assert.equal(sha(a), sha(harness(apiGraph(), { contracts: [CREATE, READ] }).body));
});

// ---------------------------------------------------------------------------
// G28 / G29 — mutation permission and URL-param entities
// ---------------------------------------------------------------------------

test("G28: a mutating endpoint with no contract is 'mutation not permitted', a data row not a test row", () => {
  const { packet } = harness(apiGraph());
  assert.match(section(packet, "API calls"), /`POST \/api\/templates` — \*\*mutation not permitted — no teardown stated\*\* \(no backend contract\)/);
  const data = packet.slice(packet.indexOf("## Data requirements"), packet.indexOf("## Hazards"));
  assert.match(data, /mutation not permitted — no teardown stated.*Do not fire it/);
  assert.match(data, /element:app:Save/);
  assert.doesNotMatch(data, /This flow writes/);
});

test("G28: a contract that states cleanup: none still forbids the mutation; a stated cleanup permits it", () => {
  const none = contractFile("api:POST:/api/templates", "none", { "Response 201": {} });
  const denied = harness(apiGraph(), { contracts: [none] }).packet;
  assert.match(section(denied, "API calls"), /mutation not permitted.*states `cleanup: none`/);

  const allowed = harness(apiGraph(), { contracts: [CREATE] }).packet;
  assert.match(section(allowed, "API calls"), /cleanup: `api:DELETE:\/api\/templates\/:id` — register with the cleanup fixture; values from `uid\(\)`/);
  assert.match(allowed, /This flow writes `POST \/api\/templates` — contract-stated cleanup `api:DELETE:\/api\/templates\/:id`/);
});

test("an unstamped or stale contract is not usable and says why", () => {
  const unstamped = contractFile("api:POST:/api/templates", "api:DELETE:/api/templates/:id", { "Response 201": {} }, false);
  const p = harness(apiGraph(), { contracts: [unstamped] }).packet;
  assert.match(section(p, "API calls"), /mutation not permitted.*unusable: never stamped/);
  const stale = { name: CREATE.name, text: CREATE.text.replace('"description"', '"summary"') };
  assert.match(section(harness(apiGraph(), { contracts: [stale] }).packet, "API calls"), /body changed since it was stamped/);
});

test("G29: a URL-param route names the contract-stated create endpoint for its resource", () => {
  const g = graph({
    routes: [route("/templates/:id/edit")],
    elements: [el("Rename", { hints: { ...el("x").hints, routes: ["/templates/:id/edit"] } })],
  });
  const withCreate = harness(g, { contracts: [CREATE] }).packet;
  assert.match(withCreate, /Entity for URL parameter `:id`: provision it in `beforeAll` through the contract-stated create endpoint `POST \/api\/templates`.*register its cleanup `api:DELETE:\/api\/templates\/:id`/);
  assert.match(withCreate, /^api-contracts: \[\{id: "api:POST:\/api\/templates"/m);
  const without = harness(g).packet;
  assert.match(without, /Entity for URL parameter `:id` must exist before navigation — create it in the test/);
});

test("contractKey joins graph and contract spellings of one endpoint", () => {
  assert.equal(contractKey("api:GET:smUserApi/api/user/:param"), contractKey("api:GET:/smUserApi/api/user/{userId}"));
  assert.equal(contractKey("api:POST:/api/templates/"), "POST:api/templates");
});

// ---------------------------------------------------------------------------
// G3 / G4 — page headings and the oracle-gaps count
// ---------------------------------------------------------------------------

test("G4: page headings come from ComponentNode.content with name, level, gates and i18n key", () => {
  const g = graph({
    elements: [el("Save")],
    components: [
      comp(COMP, [
        { role: "heading", name: "Templates", level: 1, tag: "h1", line: 3, gates: [], dynamic: false, i18nKey: "TPL.Title" },
        { role: "heading", name: null, level: 2, tag: "h2", line: 9, gates: ["ngIf:item"], dynamic: true, expression: "item.name" },
      ]),
    ],
  });
  const { packet } = harness(g);
  const h = section(packet, "Page headings");
  assert.match(h, /h1 "Templates" — component `TemplatesPage` · no gate · i18n key `TPL.Title` — `page.getByRole\('heading', \{ name: 'Templates', level: 1 \}\)`/);
  assert.match(h, /h2 — name computed at runtime \(`item.name`\).*gates: `ngIf:item`/);
  assert.doesNotMatch(section(packet, "Oracle gaps"), /page heading/);
});

test("G4: a surface with no static heading declares the gap and oracle-gaps counts it", () => {
  const { packet, ctx, t } = harness(graph({ elements: [el("Save", { hints: { ...el("x").hints, settleOn: ["Loading"] } })] }));
  assert.match(section(packet, "Oracle gaps"), /No page heading is recorded on this surface/);
  const n = analyzePacket(t, ctx).gaps.length;
  assert.equal(n, 1);
  assert.match(packet, /^oracle-gaps: 1$/m);
});

test("G3: translated error copy is listed as error bullets", () => {
  const g = graph({
    elements: [el("Email", { kind: "input", role: "textbox", validation: ["required"], hints: { ...el("x").hints, assertOn: { error: ["Email is required"], empty: [] } } })],
  });
  const { packet } = harness(g);
  assert.match(section(packet, "Error / empty-state copy"), /error: `Email is required`/);
  assert.doesNotMatch(section(packet, "Oracle gaps"), /no error-text oracle/);
});

// ---------------------------------------------------------------------------
// G8 / G15 — data-bound locators for repeated rows
// ---------------------------------------------------------------------------

test("G8/G15: a repeated element gets a data-bound template scoped by a run-unique value", () => {
  const inTable = el("Edit", { visibility: { gates: [], repeated: true, iterVar: "row", behindOverlay: false }, scope: { chain: ["table"], portal: false, container: null } });
  const p = harness(graph({ elements: [inTable] })).packet;
  assert.match(p, /data-bound: page\.getByRole\('row'\)\.filter\(\{ hasText: uid\('<label>'\) \}\)\.getByRole\('button', \{ name: 'Edit' \}\)/);
  assert.match(p, /Scope by a run-unique value this test created/);

  const bare = el("Edit", { visibility: { gates: [], repeated: true, iterVar: "item", behindOverlay: false } });
  const q = harness(graph({ elements: [bare] })).packet;
  assert.match(q, /data-bound: <row>\.filter\(\{ hasText: uid\('<label>'\) \}\)/);
  assert.match(q, /no container role for the repeated row/);
});

// ---------------------------------------------------------------------------
// G12 — dropdown options
// ---------------------------------------------------------------------------

test("G12: stated options are listed; runtime options point at the contract enum", () => {
  const stated = el("Status", {
    kind: "select-trigger",
    role: "combobox",
    options: [
      { label: "Active", value: "1" },
      { label: "Inactive", value: "2" },
    ],
  });
  const p = harness(graph({ elements: [stated] })).packet;
  assert.match(p, /options: "Active", "Inactive" \(stated in source\).*page\.getByRole\('option', \{ name: 'Active' \}\)/);
  assert.match(section(p, "Dropdown options"), /"Active", "Inactive"/);

  const runtime = el("Kind", { kind: "select-trigger", role: "combobox" });
  const g = graph({
    elements: [runtime],
    apis: [api("GET", "/api/templates/:id")],
    edges: [{ type: "FETCHES_ON_MOUNT", from: COMP, to: "api:GET:/api/templates/:id" }],
  });
  const withEnum = harness(g, { contracts: [READ] }).packet;
  assert.match(withEnum, /options: load on mount — contract-stated enum from `GET \/api\/templates\/:id`.*\$\.status ∈ \["draft","live"\]/);
  assert.match(withEnum, /^api-contracts: \[\{id: "api:GET:\/api\/templates\/:templateId"/m);
  const noEnum = harness(g).packet;
  assert.match(noEnum, /options: not stated in source; they load at runtime \(on-mount: `GET \/api\/templates\/:id`\) and no contract states an enum/);
});

// ---------------------------------------------------------------------------
// G10 / G11 — Angular widgets
// ---------------------------------------------------------------------------

test("G10/G11: column headers carry the virtualised-grid hazard; clickables say no role", () => {
  const header = el("Agent Name", {
    tag: "ag-grid-column",
    kind: "columnheader",
    role: "columnheader",
    locators: [{ strategy: "getByRole", expression: "page.getByRole('columnheader', { name: 'Agent Name', exact: true })", priority: 1, stable: true }],
  });
  const clickable = el("Open", {
    tag: "div",
    kind: "clickable",
    role: null,
    locators: [{ strategy: "getByText", expression: "page.getByText('Open')", priority: 4, stable: true }],
  });
  const p = harness(graph({ elements: [header, clickable] })).packet;
  assert.match(p, /widget: ag-Grid column header/);
  assert.match(p, /rows are virtualised — only rendered rows exist in the DOM/);
  assert.match(p, /widget: clickable — .*no ARIA role, so locate by visible text or test id/);
  assert.match(p, /1 `clickable` element\(s\)/);
});

// ---------------------------------------------------------------------------
// G27 — denied-role rows
// ---------------------------------------------------------------------------

const guardGraph = () =>
  graph({
    routes: [route("/templates", ["RequirePermission"])],
    elements: [el("Save")],
    guards: [{ id: "guard:app:templates.write", type: "guard", label: "RequirePermission templates.write", app: APP, guard: "RequirePermission", permission: "templates.write" }],
    edges: [{ type: "GUARDED_BY", from: "route:app:/templates", to: "guard:app:templates.write" }],
  });
const cfg = (roles: PipelineConfig["apps"][string]["roles"]): PipelineConfig => ({ apps: { [APP]: { roles } } });

test("G27: with a permission map, a role lacking the guard's permission gets a denied-role row", () => {
  const p = harness(guardGraph(), {
    config: cfg({
      admin: { email: "E2E_ADMIN", password: "E2E_PW", permissions: ["templates.write"] },
      viewer: { email: "E2E_VIEWER", password: "E2E_PW", permissions: ["templates.read"] },
    }),
  }).packet;
  const rows = section(p, "Denied-role rows");
  assert.match(rows, /Log in as `viewer` \(`E2E_VIEWER` \/ `E2E_PW`\), which lacks `templates.write`/);
  assert.match(rows, /landing URL is a \*\*question\*\*/);
  assert.doesNotMatch(rows, /`admin`/);
});

test("G27: without a permission map, denied-role rows are a declared gap", () => {
  const { packet } = harness(guardGraph(), { config: cfg({ admin: { email: "E2E_ADMIN", password: "E2E_PW" } }) });
  assert.match(section(packet, "Oracle gaps"), /Denied-role rows for guard .* need a permission map/);
  assert.match(section(packet, "Denied-role rows"), /None\./);
});

// ---------------------------------------------------------------------------
// Decision 66 — held on bug: blocked, ranked last, never re-offered
// ---------------------------------------------------------------------------

const COMP2 = "component:app:src/pages/TemplatesPage.tsx#Toolbar";
const twoClusters = () =>
  graph({
    components: [comp(COMP), comp(COMP2)],
    elements: [saveEl(), el("Delete", { component: COMP2 })],
    apis: [api("POST", "/api/templates")],
    edges: [{ type: "TRIGGERS", from: "element:app:Save", to: "api:POST:/api/templates" }],
  });
type Specs = Parameters<typeof buildBacklog>[0]["specs"];
const noSpecs: Specs = { dir: "e2e/qalc", exists: false, specs: [], visited: [] };
const build = (g: UiGraph, opts: Partial<BacklogOptions> = {}, specs: Specs = noSpecs) =>
  buildBacklog({
    graph: g,
    coverage: { graphHash: "g", byElement: {}, coveredIds: [] } as unknown as CoverageReport,
    specs,
    config: null,
    configPath: null,
    options: { ...OPTIONS, ...opts },
  }).backlog;
const strip = (b: ReturnType<typeof build>) => ({ ...b, generatedAt: "" });

test("decision 66: a held target is blocked with its issue, ranked last, and gets no packet", () => {
  const free = build(twoClusters());
  assert.equal(free.targets.length, 2);
  const first = free.targets[0].id;
  const b = build(twoClusters(), { held: new Map([[first, { issue: "ISSUE-4" }]]) });
  const t = b.targets.find((x) => x.id === first)!;
  assert.equal(b.targets.at(-1)!.id, first, "ranked last");
  assert.equal(t.rank, 2);
  assert.equal(t.blocked, "held-on-bug");
  assert.deepEqual(t.blockedBy, ["held-on-bug: ISSUE-4"]);
  assert.ok(t.rankReasons.includes("blocked-held-on-bug"));
  assert.equal(t.packet, null, "its spec's packet is not rewritten");
  assert.equal(b.blocked["held-on-bug"], 1);
  assert.deepEqual(b.held, [], "buildBacklog alone lists nothing — the CLI reads the ledger");
  // The other target is untouched.
  const other = free.targets[1];
  assert.deepEqual({ ...b.targets[0], rank: 0 }, { ...other, rank: 0 });
});

test("decision 66: no hold → the output is unchanged", () => {
  assert.deepEqual(strip(build(twoClusters(), { held: new Map() })), strip(build(twoClusters())));
  assert.equal(build(twoClusters()).blocked["held-on-bug"], 0);
});

test("decision 66: a held spec's cluster is not re-offered as `<id>-2`, nor redesigned under --maintain", () => {
  const id = build(twoClusters()).targets.find((t) => t.cluster.componentIds[0] === COMP)!.id;
  const spec = { file: `e2e/qalc/${id}.spec.ts`, keys: [], packet: id, packetHash: "h", graphHash: "g", specVersion: 1, hasProvenance: true };
  const specs: Specs = { dir: "e2e/qalc", exists: true, specs: [spec], visited: [] };
  const held = new Map([[id, { issue: "ISSUE-7" }]]);
  const dup = build(twoClusters(), { held }, specs).targets.find((t) => t.id === `${id}-2`)!;
  assert.equal(dup.blocked, "held-on-bug", "the held spec owns the base id, so the cluster came back renamed — still held");
  assert.equal(dup.packet, null);
  const forced = build(twoClusters(), { held, maintain: [spec.file] }, specs);
  const m = forced.targets.find((t) => t.lane === "maintenance")!;
  assert.equal(m.id, id);
  assert.equal(m.blocked, "held-on-bug");
  assert.deepEqual(m.blockedBy, ["held-on-bug: ISSUE-7"]);
  assert.equal(m.packet, null);
  assert.ok(forced.targets.filter((t) => !t.blocked).every((t) => t.id !== id && t.id !== `${id}-2`));
});

test("decision 66 CLI: the ledger's test-defect never reaches a held spec; `held` lists the spec file its packet names", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-held-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, "utf8");
  };
  put("ui-graph-out/ui-graph.json", JSON.stringify(twoClusters()));
  put("ui-graph-out/coverage.json", JSON.stringify({ graphHash: "x", byElement: {}, coveredIds: [] }));
  const cli = () => {
    const argv = process.argv;
    const [log, warn, err] = [console.log, console.warn, console.error];
    const out: string[] = [];
    process.argv = ["node", "cli", "--root", root, "--spec-dir", "e2e/qalc"];
    console.log = (...a: unknown[]) => void out.push(a.join(" "));
    console.warn = console.error = () => {};
    try {
      runCli();
    } finally {
      process.argv = argv;
      [console.log, console.warn, console.error] = [log, warn, err];
    }
    return { out, json: JSON.parse(fs.readFileSync(path.join(root, "ui-graph-out", "qa", "qa-backlog.json"), "utf8")) as Backlog };
  };
  const first = cli();
  assert.deepEqual(first.json.held, [], "no ledger: nothing held");
  assert.ok(!first.out.some((l) => /HELD|held-on-bug/.test(l)));
  const id = first.json.targets.find((t) => t.cluster.componentIds[0] === COMP)!.id;

  // The held spec and the packet it was designed against.
  const specFile = `e2e/qalc/${id}.spec.ts`;
  put(specFile, `/** qalc-provenance\n *  packet: ${id}\n *  packet-hash: h\n *  graph-hash: g\n *  spec-version: 1\n */\nimport { test } from "@playwright/test";\ntest("x", async () => {});\n`);
  const packetFile = path.join(root, "ui-graph-out", "qa", "packets", `${id}.md`);
  const packetText = `---\npacket: ${id}\nspec-file: ${specFile}\n---\n\ndesigned against this\n`;
  fs.writeFileSync(packetFile, packetText, "utf8");
  const ledger = (held: boolean) =>
    put("ui-graph-out/qa/run-ledger.json", JSON.stringify({
      tool: "ui:ledger", version: "0.1", updated: null, runsRecorded: [], quarantine: {},
      targets: { [id]: {
        id, suite: "automation", status: "active", designAttempts: 1, totalDispatches: 1, lastVerdict: "test-defect",
        dispatches: [], verdicts: [], results: [], parked: null, ...(held ? { held: { issue: "ISSUE-2", since: "r9" } } : {}),
      } },
    }));

  // Control: the same ledger without the hold sends the spec to maintenance.
  ledger(false);
  const control = cli();
  assert.ok(control.out.some((l) => l.includes(`maintenance requested by the run ledger: ${specFile}`)));
  assert.equal(control.json.targets.find((t) => t.id === id)?.lane, "maintenance");
  fs.writeFileSync(packetFile, packetText, "utf8");

  ledger(true);
  const e = cli();
  assert.ok(!e.out.some((l) => l.includes("maintenance requested by the run ledger")), "held wins over the ledger's request");
  assert.ok(!e.json.targets.some((t) => t.lane === "maintenance"), "not offered for maintenance");
  for (const t of e.json.targets.filter((x) => x.id === id || x.id === `${id}-2`)) {
    assert.equal(t.blocked, "held-on-bug");
    assert.deepEqual(t.blockedBy, ["held-on-bug: ISSUE-2"]);
  }
  assert.equal(e.json.targets.at(-1)!.blocked, "held-on-bug", "ranked last");
  assert.equal(fs.readFileSync(packetFile, "utf8"), packetText, "the held spec's packet is left as designed against");
  const heldT = e.json.targets.find((t) => t.id === id) ?? e.json.targets.find((t) => t.id === `${id}-2`)!;
  assert.deepEqual(e.json.held, [{
    target: id, issue: "ISSUE-2", since: "r9", stagedFile: specFile,
    // Decision 68: the fixture spec's hash is stale and no issue recorded oracle rows.
    reevaluation: { verdict: "unclear", rows: [] },
    componentIds: heldT.cluster.componentIds, elementIds: heldT.elements.map((x) => x.id),
  }]);
  assert.deepEqual(e.json.held[0]!.componentIds, [COMP]);
  assert.ok(e.json.held[0]!.elementIds!.length > 0, "the same ids a normal target carries");
  assert.ok(e.out.some((l) => l.includes("[backlog] HELD 1 target(s)")));
  assert.ok(e.out.some((l) => l.includes(`[BLOCKED] held-on-bug: ISSUE-2  ${id}`) && l.includes(specFile)));
});

// ---------------------------------------------------------------------------
// Decision 66 — a confirmed test-defect carries the oracle judge's finding into §5.8
// ---------------------------------------------------------------------------

const CANARY = "CANARY-SRC-7f3a";
const RUN = "20261014-0900-app-automation";
const ORACLE_SUMMARY = 'The spec waits for the toast "Saved!" but §5.4 states "Saved".';

/**
 * A confirm run for `target` laid out as `ui:confirm` writes it. Every sealed
 * or triager file (`confirm/code/`, `confirm/grants/`, `issues/`,
 * `jira-drafts/`, `triage/`) carries the canary, and so does a vote reachable
 * only through a tally key that climbs into `confirm/code/` (invariant 10).
 */
function writeConfirmRun(put: (rel: string, text: string) => void, target: string): void {
  const td = `${target}--aaaa1111`;
  const bug = `${target}--cccc3333`;
  const climb = `../code/${td}`;
  const c = `runs/${RUN}/confirm`;
  const row = (key: string, status: string, outcome: string) => ({ key, target, status, outcome, inherited_from: null, needs_gate: false });
  put(`${c}/tally.json`, JSON.stringify({
    run: RUN, gate_on: "split",
    rows: [row(td, "case", "TEST_DEFECT"), row(bug, "case", "PRODUCT_BUG"), row(climb, "case", "TEST_DEFECT")],
    targets: [{ target, next: "test-defect", ledger_verdict: "test-defect", issue_keys: [bug], keep: [bug], unconfirmed: false }],
  }));
  put(`${c}/index.json`, JSON.stringify({ run: RUN, failures: [
    { key: td, target, title: "saves the template", status: "case" },
    { key: bug, target, title: "rejects a duplicate name", status: "case" },
  ] }));
  const vote = (key: string, lens: string, summary: string) =>
    JSON.stringify({ key, lens, verdict: "TEST_DEFECT", citations: ["spec:12"], plain_summary: summary });
  put(`${c}/judgements/${td}-oracle.json`, vote(td, "oracle", ORACLE_SUMMARY));
  put(`${c}/code/${td}.json`, JSON.stringify({ key: td, lens: "code", verdict: "TEST_DEFECT", citations: [`src/${CANARY}.tsx:9`], plain_summary: `code judge: ${CANARY}`, divergence: `src/${CANARY}.tsx:9` }));
  put(`${c}/code/${td}-oracle.json`, vote(climb, "oracle", `climbed into confirm/code: ${CANARY}`));
  put(`${c}/grants/${td}.json`, JSON.stringify({ key: td, files: [`src/${CANARY}.tsx`] }));
  put(`runs/${RUN}/issues/ISSUE-6.md`, `# ISSUE-6\nLikely cause: src/${CANARY}.tsx:9\n`);
  put(`runs/${RUN}/jira-drafts/ISSUE-6.md`, `Likely cause: ${CANARY}\n`);
  put(`runs/${RUN}/triage/${td}.json`, JSON.stringify({ test_key: td, target, verdict: "test-defect", file: "x", bundle: { title: CANARY } }));
  put("ui-graph-out/qa/known-issues.json", JSON.stringify({ issues: [
    { id: "ISSUE-6", target, title: "Duplicate name accepted", error_signature: "e", status: "open", runs: [RUN] },
  ] }));
}

const allFiles = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]))
    : [];

test("decision 66 CLI: a confirmed test-defect puts the oracle judge's finding in §5.8 — outside packet-hash, never the code judge's", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-confirm-fb-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, "utf8");
  };
  put("ui-graph-out/ui-graph.json", JSON.stringify(twoClusters()));
  put("ui-graph-out/coverage.json", JSON.stringify({ graphHash: "x", byElement: {}, coveredIds: [] }));
  const cli = () => {
    const argv = process.argv;
    const [log, warn, err] = [console.log, console.warn, console.error];
    const out: string[] = [];
    process.argv = ["node", "cli", "--root", root, "--spec-dir", "e2e/qalc"];
    console.log = console.warn = console.error = (...a: unknown[]) => void out.push(a.join(" "));
    try {
      runCli();
    } finally {
      process.argv = argv;
      [console.log, console.warn, console.error] = [log, warn, err];
    }
    return { out, json: JSON.parse(fs.readFileSync(path.join(root, "ui-graph-out", "qa", "qa-backlog.json"), "utf8")) as Backlog };
  };
  const id = cli().json.targets.find((t) => t.cluster.componentIds[0] === COMP)!.id;
  const specFile = `e2e/qalc/${id}.spec.ts`;
  put(specFile, `/** qalc-provenance\n *  packet: ${id}\n *  packet-hash: h\n *  graph-hash: g\n *  spec-version: 1\n */\nimport { test } from "@playwright/test";\ntest("x", async () => {});\n`);
  writeConfirmRun(put, id);
  const ledger = (record: boolean) =>
    put("ui-graph-out/qa/run-ledger.json", JSON.stringify({
      tool: "ui:ledger", version: "0.1", updated: null, runsRecorded: [], quarantine: {},
      targets: { [id]: {
        id, suite: "automation", status: "active", designAttempts: 1, totalDispatches: 1, lastVerdict: "test-defect",
        dispatches: [], verdicts: record ? [{ run: RUN, at: "2026-10-14T09:30:00.000Z", verdict: "test-defect" }] : [], results: [], parked: null,
      } },
    }));
  const packetFile = path.join(root, "ui-graph-out", "qa", "packets", `${id}.md`);
  const bodyOf = (text: string) => text.slice(text.indexOf("\n---\n") + 5);

  // Control: the ledger's test-defect with no verdict record naming a run — maintenance, no block.
  ledger(false);
  const control = cli();
  const t0 = control.json.targets.find((t) => t.id === id)!;
  assert.equal(t0.lane, "maintenance");
  const controlText = fs.readFileSync(packetFile, "utf8");
  assert.doesNotMatch(controlText, /confirm-feedback|Confirmed test defect/);

  ledger(true);
  const e = cli();
  const text = fs.readFileSync(packetFile, "utf8");
  const at = text.indexOf(CONFIRM_FEEDBACK_OPEN);
  assert.ok(at > text.indexOf("## Maintenance context") && at < text.indexOf("## Designer constraints"), "inside §5.8");
  assert.ok(text.includes(`**Confirmed test defect (decision 66, run ${RUN})** — ${ORACLE_SUMMARY}`));
  assert.ok(text.includes(`Keep these assertions — they caught ISSUE-6: "rejects a duplicate name"`));
  // Outside packet-hash, the way §5.11 is for module packets: stamp, backlog JSON and guard all agree.
  const t1 = e.json.targets.find((t) => t.id === id)!;
  assert.equal(t1.packetHash, t0.packetHash, "feedback never moves packet-hash");
  assert.match(text, new RegExp(`^packet-hash: ${t0.packetHash}$`, "m"));
  assert.ok(packetBodyHashes(text, "automation").includes(t0.packetHash!), "the runner guard reads the same hash");
  assert.equal(stripConfirmFeedback(bodyOf(text)), bodyOf(controlText), "the block is the only difference");
  // Firewall canary: nothing under the out dir, and no CLI line, carries it.
  for (const f of allFiles(path.join(root, "ui-graph-out")))
    assert.ok(!fs.readFileSync(f, "utf8").includes(CANARY), `canary leaked into ${f}`);
  for (const l of [...control.out, ...e.out]) assert.ok(!l.includes(CANARY), `canary leaked into CLI output: ${l}`);

  // No tally → no block, and the body is the control's.
  fs.rmSync(path.join(root, "runs", RUN, "confirm", "tally.json"));
  cli();
  assert.equal(bodyOf(fs.readFileSync(packetFile, "utf8")), bodyOf(controlText));
});

// ---------------------------------------------------------------------------
// Decision 68 — a held spec whose packet changed is re-evaluated against the bug index
// ---------------------------------------------------------------------------

test("decision 68 CLI: keep leaves the blocked band for maintenance; obsolete and unclear stay held; a human keep overrides", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-reeval-"));
  const put = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text, "utf8");
  };
  put("ui-graph-out/ui-graph.json", JSON.stringify(twoClusters()));
  put("ui-graph-out/coverage.json", JSON.stringify({ graphHash: "x", byElement: {}, coveredIds: [] }));
  const cli = () => {
    const argv = process.argv;
    const [log, warn, err] = [console.log, console.warn, console.error];
    const out: string[] = [];
    process.argv = ["node", "cli", "--root", root, "--spec-dir", "e2e/qalc"];
    console.log = (...a: unknown[]) => void out.push(a.join(" "));
    console.warn = console.error = () => {};
    try {
      runCli();
    } finally {
      process.argv = argv;
      [console.log, console.warn, console.error] = [log, warn, err];
    }
    return { out, json: JSON.parse(fs.readFileSync(path.join(root, "ui-graph-out", "qa", "qa-backlog.json"), "utf8")) as Backlog };
  };
  const id = cli().json.targets.find((t) => t.cluster.componentIds[0] === COMP)!.id;
  const packetFile = path.join(root, "ui-graph-out", "qa", "packets", `${id}.md`);
  const rows = oracleRowsOf(fs.readFileSync(packetFile, "utf8"));
  assert.ok(rows.length >= 2, "the fixture's packet states §5.4 rows");

  // The held spec was designed against a DIFFERENT packet (its header hash is stale).
  const specFile = `e2e/qalc/${id}.spec.ts`;
  put(specFile, `/** qalc-provenance\n *  packet: ${id}\n *  packet-hash: h\n *  graph-hash: g\n *  spec-version: 1\n */\nimport { test } from "@playwright/test";\ntest("x", async () => {});\n`);
  put("ui-graph-out/qa/run-ledger.json", JSON.stringify({
    tool: "ui:ledger", version: "0.1", updated: null, runsRecorded: [], quarantine: {},
    targets: { [id]: {
      id, suite: "automation", status: "active", designAttempts: 1, totalDispatches: 1, lastVerdict: "product-bug",
      dispatches: [], verdicts: [], results: [], parked: null, held: { issue: "ISSUE-2", since: "r9" },
    } },
  }));
  const issues = (oracle_rows: unknown) =>
    put("ui-graph-out/qa/known-issues.json", JSON.stringify({ issues: [{ id: "ISSUE-2", target: id, title: "t", error_signature: "s", status: "open", runs: ["r9"], oracle_rows }] }));
  const heldT = (b: Backlog) => b.targets.find((t) => t.id === id) ?? b.targets.find((t) => t.id === `${id}-2`)!;

  // unclear — the issue recorded no rows.
  issues(null);
  let e = cli();
  assert.equal(e.json.held[0]!.reevaluation?.verdict, "unclear");
  assert.equal(heldT(e.json).blocked, "held-on-bug");
  assert.ok(e.out.some((l) => l.includes("re-evaluation: unclear")));

  // unclear — some rows stand, one is gone.
  issues([rows[0], { id: "gone: row", text: "| gone |" }]);
  e = cli();
  assert.equal(e.json.held[0]!.reevaluation?.verdict, "unclear");
  assert.equal(heldT(e.json).blocked, "held-on-bug");

  // proposed-obsolete — every recorded row changed or gone; nothing else moves.
  issues(rows.slice(0, 2).map((r) => ({ id: r.id, text: `${r.text} OLD` })));
  e = cli();
  const ob = e.json.held[0]!.reevaluation!;
  assert.equal(ob.verdict, "proposed-obsolete");
  assert.deepEqual(ob.rows.map((r) => r.id), rows.slice(0, 2).map((r) => r.id));
  assert.equal(ob.rows[0]!.now, rows[0]!.text, "was/now are verbatim");
  assert.equal(heldT(e.json).blocked, "held-on-bug");
  assert.ok(e.out.some((l) => l.includes("re-evaluation: proposed-obsolete")));

  // keep — every recorded row stands.
  issues(rows.slice(0, 2));
  e = cli();
  assert.equal(e.json.held[0]!.reevaluation?.verdict, "keep");
  assert.ok(!heldT(e.json).blocked, "left the blocked band");
  assert.equal(heldT(e.json).lane, "maintenance");
  const text = fs.readFileSync(packetFile, "utf8");
  assert.match(text, /Held test kept \(decision 68\)/);
  assert.ok(text.includes(rows[0]!.id), "the keep line names the oracle rows");
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, "ui-graph-out/qa/run-ledger.json"), "utf8")).targets[id].held, "the hold stays");

  // A human keep overrides a proposed-obsolete.
  issues(rows.slice(0, 2).map((r) => ({ id: r.id, text: `${r.text} OLD` })));
  put("ui-graph-out/qa/held-reevaluate/ISSUE-2.decision.json", JSON.stringify({ gate: "held-reevaluate", target: id, decision: "keep", by: "human", at: "t", notes: "" }));
  e = cli();
  assert.equal(e.json.held[0]!.reevaluation?.verdict, "keep");
  assert.equal(heldT(e.json).lane, "maintenance");

  // The same decision by policy is ignored.
  put("ui-graph-out/qa/held-reevaluate/ISSUE-2.decision.json", JSON.stringify({ gate: "held-reevaluate", target: id, decision: "keep", by: "policy", at: "t", notes: "" }));
  e = cli();
  assert.equal(e.json.held[0]!.reevaluation?.verdict, "proposed-obsolete");
  assert.equal(heldT(e.json).blocked, "held-on-bug");
});
