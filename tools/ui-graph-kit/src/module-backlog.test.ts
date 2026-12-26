/**
 * ui:module-backlog — Wave 5 unit lane (K0.3–K0.5, U1, U2, U4–U9, U12, U14–U16,
 * U18, U21), on small in-memory graphs for BOTH stacks.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  apisByFileOf,
  buildPacket,
  buildPacketBody,
  loadContracts,
  rankModules,
  zodIssuesFor,
  zodMajorOf,
  type ModuleTarget,
  type PacketContext,
  type UnitConfig,
} from "./module-backlog.js";
import { stampContract, neededContracts } from "./api-contracts.js";
import { parseSourceAnswers } from "./source-answers.js";
import type { ApiNode, GraphNode, ModuleNode, UiGraph } from "./types.js";

const CFG: UnitConfig = {
  dir: "src/__tests__/qalc/unit",
  staged: "src/__tests__/qalc/unit/staged",
  conventions: "x.md",
  kinds: ["schema", "api-client", "store", "hooks", "guard", "resolver", "interceptor", "pipe"],
  maxExports: 10,
};

function mod(over: Partial<ModuleNode> & Pick<ModuleNode, "file" | "kind">): ModuleNode {
  return {
    id: `module:app:${over.file}`,
    type: "module",
    label: over.file,
    app: "app",
    exports: [],
    moduleSpecifier: `@/${over.file.replace(/^src\//, "").replace(/\.tsx?$/, "")}`,
    packages: [],
    oracle: "derivable",
    oracleReason: "test",
    oracles: [],
    risk: { score: 10, tier: "low", signals: [] },
    ...over,
  } as ModuleNode;
}

function api(over: Partial<ApiNode> & Pick<ApiNode, "method" | "pathTemplate" | "file">): ApiNode {
  return {
    id: `api:${over.method}:${over.pathTemplate}`,
    type: "api",
    label: `${over.method} ${over.pathTemplate}`,
    app: "app",
    query: [],
    onMount: false,
    ...over,
  } as ApiNode;
}

function graph(nodes: GraphNode[], framework = "react+vite"): UiGraph {
  return {
    version: "t",
    generatedAt: "t",
    nodes: [
      { id: "app:app", type: "app", label: "app", app: "app", root: ".", baseUrl: null, framework } as unknown as GraphNode,
      ...nodes,
    ],
    edges: [],
    diagnostics: [],
    stats: {},
  };
}

function ctxFor(g: UiGraph, extra: Partial<PacketContext> = {}): PacketContext {
  const modules = g.nodes.filter((n): n is ModuleNode => n.type === "module");
  return {
    moduleById: new Map(modules.map((m) => [m.id, m])),
    importNames: new Map(),
    apisByFile: apisByFileOf(g),
    ...extra,
  };
}

function targetsOf(g: UiGraph): ModuleTarget[] {
  return rankModules(g, CFG, { appShort: "app", root: os.tmpdir() }).targets;
}

const CONTRACT = (hashNote: string) => `---
contract: POST__api_auth_refresh
api-id: api:POST:/api/auth/refresh
source: openapi
source-ref: test
auth: bearer
cleanup: none
---
# POST /api/auth/refresh

## Request
\`\`\`json
{ "type": "object", "required": ["refreshToken"], "properties": { "refreshToken": { "type": "string" } } }
\`\`\`

## Response 200
\`\`\`json
{ "type": "object", "required": ["accessToken"], "properties": { "accessToken": { "type": "string", "description": "${hashNote}" } } }
\`\`\`

## Response 401
\`\`\`json
{}
\`\`\`
`;

function tempQa(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "qalc-mb-"));
}

// ---------------------------------------------------------------------------
// React
// ---------------------------------------------------------------------------

const reactApiGraph = () =>
  graph([
    mod({
      file: "src/lib/api.ts",
      kind: "api-client",
      oracles: [
        { kind: "api-client", reason: "issues requests" },
        { kind: "policy", reason: "refuses" },
      ],
      exports: [
        {
          name: "authApi",
          kind: "const",
          arity: null,
          members: [
            { name: "refresh", arity: 1, params: [{ name: "payload", type: "any", optional: false }] },
            { name: "profile", arity: 0 },
            { name: "login", arity: 1 },
          ],
        },
      ],
      policyRules: [
        {
          condition: "response.status === 401 && retry",
          effect: "new ApiError(…)",
          fn: "refresh",
          exported: true,
          reads: [{ name: "response", from: "await fetch(`${API_BASE}/x`)" }],
        },
        {
          condition: "!refreshed?.accessToken",
          effect: "new ApiError(…)",
          fn: "refresh",
          exported: true,
          within: ["response.status === 401 && retry"],
          reads: [{ name: "refreshed", from: "await refreshAccessToken()" }],
        },
        { condition: "!session", effect: "return false", fn: "profile", exported: true, mode: "return" },
      ],
      hazards: { clock: ["Date.now()"], env: ["import.meta.env.VITE_API"] },
      apiGaps: [{ fn: "login", method: "POST", expr: "loginUrl" }],
    }),
    api({ method: "POST", pathTemplate: "/api/auth/refresh", file: "src/lib/api.ts", ownerFn: "refresh", methodExplicit: true, body: "payload" }),
    api({ method: "GET", pathTemplate: "/api/profile", file: "src/lib/api.ts", ownerFn: "profile" }),
  ]);

test("React api-client without contracts: U12 default GET, U14 body, response-shape gap for every row", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  assert.deepEqual(t.apiIds, ["api:GET:/api/profile", "api:POST:/api/auth/refresh"]);
  const body = buildPacketBody(t, CFG, ctxFor(g));
  assert.match(body, /\| `profile` \| `GET` \(default — no method passed\) \|/);
  assert.match(body, /\| `refresh` \| `POST` \|/);
  assert.match(body, /\| `payload` \| none \|/);
  assert.match(body, /init\?\.method/);
  assert.match(body, /Response shapes are NOT stated\*\* for any row in this module/);
  assert.match(body, /For this kind the oracle is method, path template and query params per call\. You may assert that the client issues/);
  // An older graph with no methodExplicit anywhere must not claim "no method passed".
  const old = buildPacketBody(t, CFG, ctxFor(g, { methodExplicitRecorded: false }));
  assert.doesNotMatch(old, /default — no method passed/);
});

test("React api-client WITH a contract: column, frontmatter, full hash in body, hash moves packet-hash (K0.3/K0.5/U1/U14)", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  const qa = tempQa();
  const dir = path.join(qa, "api-contracts");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "POST__api_auth_refresh.md");
  fs.writeFileSync(file, CONTRACT("one"));
  const unstamped = loadContracts(qa).get("api:POST:/api/auth/refresh");
  assert.ok(unstamped?.unusable, "an unstamped contract is not citable");
  const bodyUnstamped = buildPacketBody(t, CFG, ctxFor(g, { contractsByApi: loadContracts(qa) }));
  assert.match(bodyUnstamped, /\*\*unusable\*\*: not stamped/);

  const hash1 = stampContract(file).contractHash!;
  const contracts = loadContracts(qa);
  const c = contracts.get("api:POST:/api/auth/refresh")!;
  assert.equal(c.unusable, null);
  assert.deepEqual(c.statuses, ["200", "401"]);
  assert.equal(c.hasRequestSchema, true);

  const ctx = ctxFor(g, { contractsByApi: contracts });
  const { text, body } = buildPacket(t, CFG, ctx, { appName: "app", graphHash: "g", generated: "now" });
  assert.match(
    text,
    new RegExp(`api-contracts: \\[\\{id: "api:POST:/api/auth/refresh", file: "api-contracts/POST__api_auth_refresh.md", contract-hash: "${hash1}"\\}\\]`),
  );
  assert.ok(body.includes(`contract: POST__api_auth_refresh@${hash1}`), "full hash cited in the body");
  assert.match(body, new RegExp(`@\`${hash1.slice(0, 8)}\` · statuses 200, 401 · request schema: yes · cleanup: none`));
  assert.match(body, /wire shape: `api-contracts\/POST__api_auth_refresh\.md` request schema/);
  // §5.2: the member's body parameter points at the contract (U14).
  assert.match(body, /authApi\.refresh\(payload: any — wire shape: api-contracts\/POST__api_auth_refresh\.md request schema\)/);
  // Guidance switches; the gap bullet names only the uncontracted row.
  assert.match(body, /objectContaining` over the fields its request schema REQUIRES/);
  assert.match(body, /Response shapes are NOT stated\*\* for `GET \/api\/profile` — no backend contract exists for it\./);

  // A contract change moves packet-hash.
  fs.writeFileSync(file, CONTRACT("two"));
  const hash2 = stampContract(file).contractHash!;
  assert.notEqual(hash1, hash2);
  const body2 = buildPacketBody(t, CFG, ctxFor(g, { contractsByApi: loadContracts(qa) }));
  assert.notEqual(body, body2);
  fs.rmSync(qa, { recursive: true, force: true });
});

test("§5.11 arrange facts: embedded verbatim, cited in frontmatter, and they move packet-hash", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  const ctx = ctxFor(g);
  const plain = buildPacket(t, CFG, ctx, { appName: "app", graphHash: "g", generated: "now" });
  assert.doesNotMatch(plain.text, /^source-answers:/m);
  assert.doesNotMatch(plain.body, /§5\.11/);
  const raw = (a: string) => `---\nsource-answers: ${t.id}\nby: qa-source-oracle\n---\n\nQ1: Is refresh exported?\nANSWER: ${a}\nCONF: certain\n`;
  const sa = parseSourceAnswers(raw("Yes."), t.id);
  const { text, body } = buildPacket(t, CFG, ctx, { appName: "app", graphHash: "g", generated: "now" }, { extra: { sourceAnswers: sa } });
  assert.match(text, new RegExp(`^source-answers: \\{file: "source-answers/${t.id.replace(/\./g, "\\.")}\\.md", hash: ${sa.hash}\\}$`, "m"));
  assert.match(body, /## 5\.11 Arrange facts \(qa-source-oracle\)/);
  assert.match(body, /ANSWER: Yes\./);
  assert.match(body, /§5\.11 facts are declared facts for ARRANGE only/);
  assert.ok(body.indexOf("## 5.11") < body.indexOf("## 5.9"), "§5.11 precedes the designer constraints");
  const other = buildPacketBody(t, CFG, ctx, { sourceAnswers: parseSourceAnswers(raw("No."), t.id) });
  assert.notEqual(body, other);
});

test("policy table: mode, only-when, origin columns; backtick-safe cells (U7/U8/U9)", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  const body = buildPacketBody(t, CFG, ctxFor(g));
  assert.match(body, /\| in \| reachable\? \| mode \| only when \| when this holds \| reads \(origin\) \| effect \|/);
  assert.match(
    body,
    /\| `refresh` \| yes \| `throw` \| `response\.status === 401 && retry` \| `!refreshed\?\.accessToken` \| `refreshed` ← `await refreshAccessToken\(\)` \|/,
  );
  assert.match(body, /\| `profile` \| yes \| `return` \| — \| `!session` \|/);
  // A template literal in an origin is wrapped in a double-backtick span.
  assert.ok(body.includes("`response` ← `` await fetch(`${API_BASE}/x`) ``"));
  assert.match(body, /`return` — a \*\*leading guard\*\*/);
  assert.match(body, /`only when` — the rule applies only while/);
});

test("hazards print recorded facts only (U16); api gaps are declared rows (U18)", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  const body = buildPacketBody(t, CFG, ctxFor(g));
  const haz = body.slice(body.indexOf("## 5.6"), body.indexOf("## 5.7"));
  assert.match(haz, /Reads the clock: `Date\.now\(\)`\. Pin it \(`vi\.useFakeTimers\(\); vi\.setSystemTime/);
  assert.match(haz, /Reads environment: `import\.meta\.env\.VITE_API`.*vi\.stubEnv/);
  assert.doesNotMatch(haz, /Module-scope store|Date library/);
  assert.match(body, /1 request\(s\) whose URL the scanner could not fold/);
  assert.match(body, /\| `login` \| `POST` \| `loginUrl` \|/);
});

test("a store module gets no kind-based hazard any more", () => {
  const g = graph([
    mod({ file: "src/store.ts", kind: "store", oracles: [{ kind: "reducer", reason: "arms" }], exports: [{ name: "reducer", kind: "function", arity: 2 }], reducerArms: ["auth/login", "auth/logout"] }),
  ]);
  const [t] = targetsOf(g);
  const body = buildPacketBody(t, CFG, ctxFor(g));
  assert.match(body, /Reducer arms — 2 action\(s\)/);
  assert.match(body, /\| `auth\/login` \|/);
  assert.doesNotMatch(body, /No oracle could be extracted/);
  assert.match(body.slice(body.indexOf("## 5.6")), /None detected\./);
});

// ---------------------------------------------------------------------------
// U21 — zod issue codes
// ---------------------------------------------------------------------------

test("zodIssuesFor: v3 and v4 codes; messages are never read as rules", () => {
  const pw = 'z.string().min(12, "min 3").regex(/[A-Z]/, "x").regex(/[0-9]/, "y")';
  assert.deepEqual(zodIssuesFor(pw, 3), [
    "`too_small` (minimum 12)",
    "`invalid_string` (validation `regex`) ×2",
    "`invalid_type` (wrong type, or missing)",
  ]);
  assert.deepEqual(zodIssuesFor('z.string().trim().email("Enter .max(3)")', 4), [
    "`invalid_format` (format `email`)",
    "`invalid_type` (wrong type, or missing)",
  ]);
  assert.deepEqual(zodIssuesFor("z.literal(true, { errorMap: () => ({ message: 'x' }) })", 3), ["`invalid_literal`"]);
  assert.deepEqual(zodIssuesFor('z.enum(["a", "b"])', 4), ["`invalid_value`"]);
  assert.deepEqual(zodIssuesFor("z.array(z.string().min(3)).min(1)", 3), [
    "`too_small` (minimum 1)",
    "`invalid_type` (wrong type, or missing)",
  ]);
  assert.deepEqual(zodIssuesFor('z.string().length(6, "x")', 3), ["`too_small` / `too_big` (exactly 6)", "`invalid_type` (wrong type, or missing)"]);
});

test("zodMajorOf reads package.json; the schema table carries the column, or says the version is unknown", () => {
  const root = tempQa();
  assert.equal(zodMajorOf(root), null);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { zod: "^4.1.0" } }));
  assert.equal(zodMajorOf(root), 4);
  fs.rmSync(root, { recursive: true, force: true });

  const g = graph([
    mod({
      file: "src/schemas.ts",
      kind: "schema",
      oracles: [{ kind: "zod-schema", reason: "zod" }],
      exports: [{ name: "loginSchema", kind: "schema", arity: null }],
      schemaRules: { loginSchema: { email: "z.string().email()" } },
    }),
  ]);
  const [t] = targetsOf(g);
  const v4 = buildPacketBody(t, CFG, ctxFor(g, { zodMajor: 4 }));
  assert.match(v4, /\| field \| rule \(verbatim from source\) \| expected issue \(zod v4\) \|/);
  assert.match(v4, /\| `email` \| `z\.string\(\)\.email\(\)` \| `invalid_format` \(format `email`\)/);
  assert.match(v4, /zod v4's default/);
  const unknown = buildPacketBody(t, CFG, ctxFor(g, { zodMajor: null }));
  assert.match(unknown, /expected issue \(zod version unknown\)/);
  assert.match(unknown, /could not be read from the app's `package.json`/);
});

// ---------------------------------------------------------------------------
// U4 — mixed modules split by oracle
// ---------------------------------------------------------------------------

test("a mixed module splits into .schema and .api targets; component exports are dropped (U4, K0.4)", () => {
  const g = graph([
    mod({
      file: "src/features/signup.tsx",
      kind: "mixed",
      oracles: [
        { kind: "zod-schema", reason: "zod" },
        { kind: "api-client", reason: "owns api" },
      ],
      exports: [
        { name: "SignupForm", kind: "component", arity: 1 },
        { name: "signupSchema", kind: "schema", arity: null },
        { name: "submitSignup", kind: "function", arity: 1 },
      ],
      schemaRules: { signupSchema: { email: "z.string().email()" } },
    }),
    api({ method: "POST", pathTemplate: "/api/signup", file: "src/features/signup.tsx", ownerFn: "submitSignup", methodExplicit: true }),
  ]);
  const targets = targetsOf(g);
  assert.deepEqual(targets.map((t) => t.id).sort(), ["app.features.signup.api", "app.features.signup.schema"]);
  const schemaT = targets.find((t) => t.split === "schema")!;
  const apiT = targets.find((t) => t.split === "api")!;
  assert.equal(schemaT.kind, "schema");
  assert.deepEqual(schemaT.exports.map((e) => e.name), ["signupSchema"]);
  assert.deepEqual(schemaT.apiIds, []);
  assert.equal(apiT.kind, "api-client");
  assert.deepEqual(apiT.exports.map((e) => e.name), ["submitSignup"]);
  assert.deepEqual(apiT.apiIds, ["api:POST:/api/signup"]);
  const body = buildPacketBody(apiT, CFG, ctxFor(g));
  assert.match(body, /the \*\*`api` part\*\* of a mixed module/);
  assert.match(body, /\| `submitSignup` \| `POST` \| `\/api\/signup` \|/);
  assert.doesNotMatch(buildPacketBody(schemaT, CFG, ctxFor(g)), /\/api\/signup/);

  // --needed finds the api ids a target reaches.
  const qa = tempQa();
  fs.writeFileSync(path.join(qa, "module-backlog.json"), JSON.stringify({ targets }));
  assert.deepEqual(
    neededContracts(qa).map((n) => n.apiId),
    ["api:POST:/api/signup"],
  );
  fs.rmSync(qa, { recursive: true, force: true });
});

test("a mixed module with nothing but components is non-coverage, without 'split the module' advice", () => {
  const g = graph([
    mod({
      file: "src/pages/Page.tsx",
      kind: "mixed",
      oracles: [{ kind: "policy", reason: "refuses" }],
      exports: [{ name: "Page", kind: "component", arity: 1 }],
    }),
  ]);
  const { targets, nonCoverage } = rankModules(g, CFG, { appShort: "app", root: os.tmpdir() });
  assert.equal(targets.length, 0);
  assert.equal(nonCoverage.length, 1);
  assert.doesNotMatch(nonCoverage[0].mustAssert, /split the module/);
});

test("a row issued from a second module does not inherit the first site's body", () => {
  const g = graph([
    mod({ file: "src/a.ts", kind: "api-client", oracles: [{ kind: "api-client", reason: "x" }], exports: [{ name: "a", kind: "function", arity: 0 }] }),
    mod({ file: "src/b.ts", kind: "api-client", oracles: [{ kind: "api-client", reason: "x" }], exports: [{ name: "b", kind: "function", arity: 0 }] }),
    api({ method: "POST", pathTemplate: "/x", file: "src/a.ts", ownerFn: "a", methodExplicit: true, body: "JSON.stringify(a)", alsoIssuedBy: [{ file: "src/b.ts", fn: "b" }] }),
  ]);
  const tb = targetsOf(g).find((t) => t.file === "src/b.ts")!;
  const body = buildPacketBody(tb, CFG, ctxFor(g));
  assert.match(body, /\| `b` \| `POST` \| `\/x` \| — \| no \| \*not recorded for this call site\* \|/);
  assert.doesNotMatch(body, /JSON\.stringify\(a\)/);
});

// ---------------------------------------------------------------------------
// Angular
// ---------------------------------------------------------------------------

test("Angular interceptor: request-mutation guidance, contract auth, DI table from injected origins (U5/U15)", () => {
  const g = graph(
    [
      mod({
        file: "src/app/auth.interceptor.ts",
        kind: "interceptor",
        oracles: [
          { kind: "request-mutation", reason: "clones" },
          { kind: "policy", reason: "refuses" },
        ],
        exports: [{ name: "AuthInterceptor", kind: "function", arity: null }],
        policyRules: [
          { condition: "the request errors", effect: "this.router.navigate(…)", fn: "intercept", mode: "catchError", exported: true },
          {
            condition: "this.auth.isExpired()",
            effect: "return next.handle(req)",
            fn: "intercept",
            mode: "return",
            exported: true,
            reads: [{ name: "this.auth", from: "injected: AuthService" }],
          },
        ],
        hazards: { timers: ["setTimeout"] },
      }),
    ],
    "angular+karma",
  );
  const [t] = targetsOf(g);
  const qa = tempQa();
  fs.mkdirSync(path.join(qa, "api-contracts"));
  const f = path.join(qa, "api-contracts", "POST__api_auth_refresh.md");
  fs.writeFileSync(f, CONTRACT("x"));
  stampContract(f);
  const body = buildPacketBody(t, CFG, ctxFor(g, { stack: "angular", contractsByApi: loadContracts(qa) }));
  fs.rmSync(qa, { recursive: true, force: true });

  assert.match(body, /Karma \(Jasmine, real Chrome\)/);
  assert.match(body, /\*\*Module kind `interceptor`\.\*\*/);
  assert.match(body, /\*\*Request mutation\.\*\*/);
  assert.match(body, /`bearer` \(1 endpoint\)/);
  assert.match(body, /\| `intercept` \| yes \| `catchError` \|/);
  assert.match(body, /req\.flush\(body, \{ status, statusText \}\)/);
  assert.match(body, /Constructor dependencies \(DI\): not recorded/);
  assert.match(body, /\| `AuthService` \| application service — provide a stub/);
  assert.match(body, /fakeAsync` \+ `tick/);
  assert.doesNotMatch(body, /No oracle could be extracted/);
});

test("Angular module with recorded injects gets a full DI table and plain imports (U15)", () => {
  const m = mod({
    file: "src/app/data.service.ts",
    kind: "api-client",
    oracles: [{ kind: "api-client", reason: "x" }],
    exports: [{ name: "DataService", kind: "function", arity: null }],
  });
  (m as ModuleNode & { injects: string[] }).injects = ["HttpClient", "AuthService"];
  const g = graph(
    [m, api({ method: "GET", pathTemplate: "api/items", file: "src/app/data.service.ts", ownerFn: "list", methodExplicit: true, urlBase: "baseUrl" })],
    "angular+karma",
  );
  const [t] = targetsOf(g);
  const body = buildPacketBody(t, CFG, ctxFor(g, { stack: "angular" }));
  assert.match(body, /\*\*Constructor dependencies \(DI\)\*\* — this is the mock surface/);
  assert.match(body, /\| `HttpClient` \| import `HttpClientTestingModule`/);
  assert.match(body, /\| `list` \| `GET` \| `baseUrl` \| `api\/items` \| — \| — \| none \|/);
  assert.doesNotMatch(body, /default — no method passed/);
});

test("Angular form validators print as error keys (U6); pipe gets policy-only guidance (U5)", () => {
  const g = graph(
    [
      mod({
        file: "src/app/forms.ts",
        kind: "util",
        oracles: [{ kind: "ng-validators", reason: "validators" }],
        exports: [{ name: "buildAgentForm", kind: "function", arity: 1 }],
        formRules: [{ group: "agentForm", fields: [{ name: "name", validators: ["required", "maxlength{requiredLength:255}"] }] }],
      }),
      mod({
        file: "src/app/filter.pipe.ts",
        kind: "pipe",
        oracles: [{ kind: "policy", reason: "refuses" }],
        exports: [{ name: "FilterPipe", kind: "function", arity: null }],
        policyRules: [{ condition: "!items", effect: "return []", fn: "transform", mode: "return", exported: true, reads: [{ name: "items", from: "parameter: any[]" }] }],
      }),
    ],
    "angular+karma",
  );
  const ts = targetsOf(g);
  const form = buildPacketBody(ts.find((t) => t.kind === "util")!, CFG, ctxFor(g, { stack: "angular" }));
  assert.match(form, /\| `agentForm` \| `name` \| `required`, `maxlength\{requiredLength:255\}` \|/);
  assert.match(form, /control\.hasError\(key\)/);
  assert.doesNotMatch(form, /No oracle could be extracted/);
  const pipe = buildPacketBody(ts.find((t) => t.kind === "pipe")!, CFG, ctxFor(g, { stack: "angular" }));
  assert.match(pipe, /only the policy rules its `transform` enforces — never its formatted output/);
  assert.match(pipe, /\| `transform` \| yes \| `return` \| — \| `!items` \| `items` ← `parameter: any\[\]` \| `return \[\]` \|/);
});

test("packet body is deterministic", () => {
  const g = reactApiGraph();
  const [t] = targetsOf(g);
  assert.equal(buildPacketBody(t, CFG, ctxFor(g, { zodMajor: 3 })), buildPacketBody(t, CFG, ctxFor(g, { zodMajor: 3 })));
});
