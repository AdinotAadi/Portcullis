/**
 * The setup catalogue as data (G36) and the Wave-7 recipes (G18, G26, G28,
 * G33): every catalogue row is evaluated, a row without a detector is a gate
 * question (`unknown`), applies-to is honoured, and the JSON and the coded
 * recipes can never drift apart.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CATALOG,
  NO_DETECTOR,
  detectSetups,
  findCatalogueFile,
  findSetup,
  loadCatalogue,
  parseCatalogue,
  recipeSplit,
  renderCatalogueMarkdown,
  runLocalActions,
  verifySetup,
  writeRegistry,
  type SetupCatalogue,
  type SetupProbe,
  type TestSetupRegistry,
} from "./test-setup.js";
import type { UiGraph } from "./types.js";
import { parseApiAuth } from "./api-auth.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(HERE, "..");

function catalogue(): SetupCatalogue {
  const loaded = loadCatalogue();
  assert.ok(loaded, "contracts/test-setup-catalogue.json must be findable from the kit");
  return loaded.catalogue;
}

let n = 0;
function el(over: {
  name?: string | null;
  component?: string;
  kind?: string;
  role?: string | null;
  tag?: string;
  attrs?: Record<string, unknown>;
  validation?: string[];
}) {
  n++;
  return {
    id: `el${n}`,
    type: "element",
    label: over.name ?? "",
    app: "demo",
    component: over.component ?? "src/Page.tsx#Page",
    tag: over.tag ?? "button",
    kind: over.kind ?? "button",
    role: over.role === undefined ? "button" : over.role,
    actions: [],
    name: { value: over.name ?? null, source: "text", expression: null },
    attrs: over.attrs ?? {},
    handlers: {},
    validation: over.validation ?? [],
    hints: { routes: ["/page"], needsTestId: false, suggestedTestId: null, debounceMs: null, preconditionPath: [] },
  };
}

function graph(nodes: unknown[], root = os.tmpdir()): UiGraph {
  return {
    version: "3",
    generatedAt: "",
    nodes: [{ id: "app", type: "app", label: "demo", app: "demo", root }, ...nodes],
    edges: [],
    diagnostics: [],
    stats: {},
  } as unknown as UiGraph;
}

function tmpRoot(pkg?: Record<string, unknown>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-cat-"));
  if (pkg) fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
  return root;
}

const probeKind = (p: SetupProbe | null) =>
  !p ? null : "url" in p ? "url" : "files" in p ? "files" : "env" in p ? "env" : "file-contains";

// ---------------------------------------------------------------------------
// The data itself
// ---------------------------------------------------------------------------

test("catalogue JSON: every §4 row, unique ids, every family populated", () => {
  const cat = catalogue();
  assert.equal(cat.items.length, 55, "families A–G (52) + family H (3)");
  const perFamily = Object.fromEntries(cat.families.map((f) => [f.id, cat.items.filter((i) => i.family === f.id).length]));
  assert.deepEqual(perFamily, { A: 10, B: 6, C: 5, D: 8, E: 6, F: 9, G: 8, H: 3 });
  assert.equal(new Set(cat.items.map((i) => i.id)).size, cat.items.length);
  for (const i of cat.items) {
    assert.ok(["local", "remote", "mixed"].includes(i.scope), `${i.id} scope`);
    assert.ok(i.appliesTo.length, `${i.id} applies-to`);
    assert.equal(i.status === "SHIPPED", i.recipe !== null, `${i.id}: SHIPPED ⇔ has a recipe`);
  }
  // Family defaults and the two stated exceptions (catalogue §2).
  const at = (id: string) => cat.items.find((i) => i.id === id)!.appliesTo;
  assert.deepEqual(at("document-image-fixtures"), ["automation", "component"]);
  assert.deepEqual(at("timezone-locale-pin"), ["automation", "component"]);
  assert.deepEqual(at("component-msw-server"), ["component"]);
  for (const i of cat.items.filter((x) => "ABCDEF".includes(x.family) && !["document-image-fixtures", "timezone-locale-pin"].includes(x.id)))
    assert.deepEqual(i.appliesTo, ["automation"], i.id);
});

test("catalogue JSON ⇔ CATALOG: recipes exist, every recipe is named, applies-to / probe / scope agree", () => {
  const cat = catalogue();
  const recipes = new Map(CATALOG.map((r) => [r.id, r]));
  const named = new Set(cat.items.map((i) => i.recipe).filter((r): r is string => !!r));
  for (const r of named) assert.ok(recipes.has(r), `catalogue names recipe ${r}, which CATALOG lacks`);
  for (const r of CATALOG) assert.ok(named.has(r.id), `recipe ${r.id} answers no catalogue row`);

  const cfg = { "api-url": "http://localhost:1" };
  for (const item of cat.items.filter((i) => i.recipe)) {
    const r = recipes.get(item.recipe!)!;
    const union = [...new Set(cat.items.filter((i) => i.recipe === r.id).flatMap((i) => i.appliesTo))].sort();
    assert.deepEqual([...(r.appliesTo ?? ["automation"])].sort(), union, `${r.id} applies-to`);
    assert.equal(probeKind(r.build(cfg, "e2e/qalc").verify), item.probe, `${item.id} probe kind`);
    assert.equal(recipeSplit(r.id, cfg)?.scope, item.scope, `${item.id} scope`);
  }
});

test("every template a recipe copies exists under templates/", () => {
  for (const r of CATALOG) {
    const built = r.build({ "api-url": "http://localhost:1" }, "e2e/qalc");
    const templates = [
      ...(built.helper ? [built.helper.template] : []),
      ...(recipeSplit(r.id)?.localActions ?? []).flatMap((a) => (a.kind === "helper" ? [a.template] : [])),
    ];
    for (const t of templates) assert.ok(fs.existsSync(path.join(KIT, "templates", t)), `${r.id}: templates/${t} missing`);
  }
});

test("renderCatalogueMarkdown: every item, every family, pipes escaped, counts stated", () => {
  const cat = catalogue();
  const md = renderCatalogueMarkdown(cat);
  for (const i of cat.items) assert.ok(md.includes(`| \`${i.id}\` |`), i.id);
  for (const f of cat.families) assert.ok(md.includes(`### Family ${f.id} — ${f.name}`), f.id);
  const recipes = cat.items.filter((i) => i.recipe).length;
  assert.ok(md.includes(`${cat.items.length} items in 8 families · ${recipes} answered by a recipe`));
  // `text~/mfa|2fa/` must not split the table row.
  const row = md.split("\n").find((l) => l.startsWith("| `mfa-totp-seed` |"))!;
  assert.ok(row.includes("mfa\\|2fa"));
  assert.equal(row.split(/(?<!\\)\|/).length, 10, "8 cells + the two outer bars");
});

test("parseCatalogue rejects a malformed file loudly", () => {
  assert.throws(() => parseCatalogue(`{"items": []}`), /not a test-setup catalogue/);
  assert.throws(
    () => parseCatalogue(JSON.stringify({ families: [], items: [{ id: "a", appliesTo: ["unit"], detect: [], recipe: null }, { id: "a", appliesTo: ["unit"], detect: [], recipe: null }] })),
    /duplicate item id a/,
  );
  assert.ok(findCatalogueFile()?.endsWith("test-setup-catalogue.json"));
});

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

test("detectSetups walks every item: detector-less rows are `unknown` with the stated evidence", () => {
  const cat = catalogue();
  const root = tmpRoot({ dependencies: { "@playwright/test": "1.55.0" } });
  const reg = detectSetups(graph([], root), { root, catalogue: cat, catalogueSource: "x.json" });
  const unknownIds = cat.items.filter((i) => !i.recipe).map((i) => i.id);
  const unknown = reg.setups.filter((s) => s.status === "unknown");
  assert.deepEqual(unknown.map((s) => s.id).sort(), [...unknownIds].sort());
  for (const s of unknown) {
    assert.equal(s.evidence[0]!.why, NO_DETECTOR);
    assert.equal(s.need, NO_DETECTOR);
    assert.equal(s.verify, null);
  }
  // A machine-readable predicate on an unknown row becomes a hint, not a verdict.
  const runner = reg.setups.find((s) => s.id === "playwright-runner")!;
  assert.equal(runner.status, "unknown");
  assert.ok(runner.evidence.some((e) => e.label === "dep:@playwright/test" && /present: @playwright\/test@1\.55\.0/.test(e.why)));

  // Every row has exactly one verdict (§5 — ruled-out rows included).
  assert.equal(reg.catalogue?.length, cat.items.length);
  assert.equal(reg.catalogue?.filter((c) => c.verdict === "unknown").length, unknownIds.length);
  assert.equal(reg.catalogue?.filter((c) => c.verdict === "not-required").length, cat.items.length - unknownIds.length);
  assert.equal(reg.catalogueSource, "x.json");
  // Recipes with no evidence still produce no record (behaviour unchanged).
  assert.equal(reg.setups.filter((s) => s.status !== "unknown").length, 0);
});

test("catalogue: null restores the recipes-only evaluation", () => {
  const reg = detectSetups(graph([]), { catalogue: null });
  assert.deepEqual(reg.setups, []);
  assert.equal(reg.catalogue, undefined);
  assert.equal(reg.catalogueSource, null);
});

test("component-session-broker: required only for a session-broker app, naming the automation login fixture", () => {
  const cat = catalogue();
  const auth = parseApiAuth({
    "api-auth": { mode: "session-broker", role: "admin", "login-module": "e2e/qalc/fixtures.ts", "api-prefix": "/xwdapi", "harvest-headers": ["encht"] },
  });
  const reg = detectSetups(graph([]), { catalogue: cat, suite: "component", apiAuth: auth });
  const rec = reg.setups.find((s) => s.id === "component-session-broker");
  assert.ok(rec, "a session-broker app needs it");
  assert.equal(rec.status, "detected");
  assert.match(rec.evidence[0].why, /`encht`.*role `admin` through `e2e\/qalc\/fixtures\.ts#login` — the automation suite's login fixture/);
  // A bearer app, or no app config at all: not required, and never for another suite.
  for (const apiAuth of [parseApiAuth({ "api-token-env": "QA_API_TOKEN" }), null]) {
    const r = detectSetups(graph([]), { catalogue: cat, suite: "component", apiAuth });
    assert.equal(r.setups.find((s) => s.id === "component-session-broker"), undefined);
  }
  const auto = detectSetups(graph([]), { catalogue: cat, suite: "automation", apiAuth: auth });
  assert.equal(auto.catalogue!.find((c) => c.id === "component-session-broker")?.verdict, "not-applicable");
});

test("applies-to: a component run rules families A–F out except the two stated exceptions", () => {
  const cat = catalogue();
  const reg = detectSetups(graph([]), { catalogue: cat, suite: "component" });
  const v = new Map(reg.catalogue!.map((c) => [c.id, c]));
  assert.equal(v.get("email-capture")?.verdict, "not-applicable");
  assert.equal(v.get("email-capture")?.evidence, "not-required — suite component");
  assert.equal(v.get("role-credentials")?.verdict, "not-applicable");
  assert.equal(v.get("timezone-locale-pin")?.verdict, "not-required", "evaluated for component");
  assert.equal(v.get("document-image-fixtures")?.verdict, "not-required", "evaluated for component");
  assert.equal(v.get("component-msw-server")?.verdict, "unknown");
  assert.equal(v.get("kit-installed")?.verdict, "unknown", "kit-installed applies to every suite");
  assert.equal(v.get("playwright-runner")?.verdict, "not-applicable");
  assert.deepEqual(
    reg.setups.map((s) => s.id).sort(),
    ["component-msw-server", "component-render-harness", "kit-installed"],
  );
});

test("a human answer to an unknown row survives re-evaluation; recipes answer by catalogue alias", () => {
  const cat = catalogue();
  const first = detectSetups(graph([]), { catalogue: cat });
  const q = first.setups.find((s) => s.id === "seed-dataset")!;
  q.status = "not-needed";
  q.decidedAt = "2026-09-30T00:00:00Z";
  q.decidedBy = "human";
  const second = detectSetups(graph([]), { catalogue: cat, prior: first });
  assert.equal(second.setups.find((s) => s.id === "seed-dataset")?.status, "not-needed");
  assert.equal(second.setups.find((s) => s.id === "tenant-isolation")?.status, "unknown");

  const mfa = detectSetups(graph([el({ name: "Authenticator code", kind: "text", role: "textbox" })]), { catalogue: cat });
  const rec = findSetup(mfa, "mfa-totp-seed");
  assert.equal(rec?.id, "totp-generator");
  assert.deepEqual(rec?.catalogueIds, ["mfa-totp-seed"]);
  assert.deepEqual(findSetup(mfa, "totp-generator"), rec);
});

// ---------------------------------------------------------------------------
// The Wave-7 recipes
// ---------------------------------------------------------------------------

test("clock-control (G18): element copy, content rows and timer hooks", () => {
  const g = graph([
    el({ name: "Resend code in 30s" }),
    { id: "c1", type: "component", label: "Trial", app: "demo", name: "TrialBanner", hooks: ["useCountdown"], content: [{ role: "status", name: "Your trial expires in 3 days", tag: "p", line: 1, gates: [], dynamic: false }] },
  ]);
  const reg = detectSetups(g, { catalogue: catalogue() });
  const r = reg.setups.find((s) => s.id === "clock-control")!;
  assert.equal(r.status, "detected");
  assert.equal(r.scope, "local");
  assert.ok(r.evidence.some((e) => e.label === "Your trial expires in 3 days"));
  assert.ok(r.evidence.some((e) => e.label === "hook:usecountdown"));
  assert.deepEqual(r.verify, { files: ["e2e/qalc/support/clock.ts"], expect: "the clock helper is in place" });
  assert.deepEqual(r.catalogueIds, ["clock-control"]);
});

test("unique-value + cleanup-teardown (G28): required whenever a contract states a mutating call with cleanup", () => {
  const root = tmpRoot();
  const dir = path.join(root, "ui-graph-out", "qa", "api-contracts");
  fs.mkdirSync(dir, { recursive: true });
  const contract = (apiId: string, cleanup: string, extra = "") =>
    `---\ncontract: x\napi-id: ${apiId}\nsource: openapi\ncleanup: ${cleanup}\n${extra}---\n# x\n## Response 200\n\`\`\`json\n{}\n\`\`\`\n`;
  fs.writeFileSync(path.join(dir, "POST__api_templates.md"), contract("api:POST:/api/templates", "api:DELETE:/api/templates/:id"));
  fs.writeFileSync(path.join(dir, "POST__api_search.md"), contract("api:POST:/api/search", "none", "mutates: false\n"));
  fs.writeFileSync(path.join(dir, "PUT__api_x.md"), contract("api:PUT:/api/x", "none"));

  const reg = detectSetups(graph([], root), { root, catalogue: catalogue() });
  const unique = reg.setups.find((s) => s.id === "unique-value")!;
  const cleanup = reg.setups.find((s) => s.id === "cleanup-teardown")!;
  assert.deepEqual(unique.evidence.map((e) => e.label), ["api:POST:/api/templates"]);
  assert.deepEqual(cleanup.evidence.map((e) => e.label), ["api:POST:/api/templates"]);
  assert.deepEqual(unique.catalogueIds, ["unique-value-strategy"]);
  assert.deepEqual(unique.verify && "files" in unique.verify ? unique.verify.files : null, ["e2e/qalc/support/unique.ts"]);
  assert.deepEqual(cleanup.verify && "files" in cleanup.verify ? cleanup.verify.files : null, ["e2e/qalc/support/cleanup.ts"]);

  // Local: the agent copies the templates itself, and the probe then passes.
  for (const r of [unique, cleanup]) {
    const res = runLocalActions(root, KIT, r, () => ({ code: 0, output: "" }));
    assert.ok(res.every((x) => x.ok), JSON.stringify(res));
  }
  return Promise.all([verifySetup(unique, 1000, root), verifySetup(cleanup, 1000, root)]).then(([a, b]) => {
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
  });
});

test("unique-value also fires on a uniqueness validation rule; nothing fires without evidence", () => {
  const g = graph([el({ name: "Email", kind: "text", role: "textbox", validation: ["email must be unique"] })]);
  const reg = detectSetups(g, { catalogue: catalogue() });
  assert.ok(reg.setups.some((s) => s.id === "unique-value"));
  assert.ok(!reg.setups.some((s) => s.id === "cleanup-teardown"), "no contract, no cleanup requirement");
});

test("timezone-locale-pin: fileContains probe on the QALC config", async () => {
  const root = tmpRoot({ dependencies: { dayjs: "1.11.0" } });
  const reg = detectSetups(graph([], root), { root, catalogue: catalogue(), suite: "component" });
  const r = reg.setups.find((s) => s.id === "timezone-locale-pin")!;
  assert.equal(r.status, "detected");
  assert.deepEqual(r.provides, { E2E_TIMEZONE: "UTC", E2E_LOCALE: "en-US" });
  assert.equal((await verifySetup(r, 1000, root)).ok, false);
  fs.mkdirSync(path.join(root, "e2e", "qalc"), { recursive: true });
  fs.writeFileSync(path.join(root, "e2e", "qalc", "playwright.config.ts"), `use: { locale: "en-US" }`);
  const miss = await verifySetup(r, 1000, root);
  assert.equal(miss.ok, false);
  assert.match(miss.detail, /does not match/);
  fs.copyFileSync(path.join(KIT, "templates", "playwright.config.ts"), path.join(root, "e2e", "qalc", "playwright.config.ts"));
  assert.equal((await verifySetup(r, 1000, root)).ok, true, "the shipped config template pins timezoneId");
});

test("G26: captcha by dep/env only, SSO, lockout, rate limit", () => {
  const root = tmpRoot({ dependencies: { "react-google-recaptcha": "3.1.0", "@azure/msal-browser": "3.0.0" } });
  const g = graph(
    [
      el({ name: "I'm not a robot" }),
      el({ name: "Account locked — too many attempts", role: null, kind: "text" }),
      el({ name: "Too many requests, try again later", role: null, kind: "text" }),
      { id: "api:POST:/api/auth/login", type: "api", label: "", app: "demo", method: "POST", pathTemplate: "/api/auth/login", query: [], onMount: false },
    ],
    root,
  );
  const reg = detectSetups(g, { root, catalogue: catalogue() });
  const get = (id: string) => reg.setups.find((s) => s.id === id)!;
  assert.equal(get("captcha-test-keys").scope, "remote");
  assert.ok(get("captcha-test-keys").remote, "a handover exists");
  assert.ok(get("captcha-test-keys").evidence.some((e) => e.label === "dep:react-google-recaptcha"));
  assert.ok(get("sso-idp-sandbox").evidence.some((e) => e.label === "dep:@azure/msal-browser"));
  assert.deepEqual(get("sso-idp-sandbox").verify && "env" in get("sso-idp-sandbox").verify! ? (get("sso-idp-sandbox").verify as { env: string[] }).env : null, ["E2E_SSO_USER", "E2E_SSO_PASSWORD"]);
  assert.equal(get("account-lockout-reset").scope, "remote");
  const rl = get("rate-limit-exemption");
  assert.equal(rl.scope, "mixed");
  assert.ok(rl.evidence.some((e) => e.label === "api:POST:/api/auth/login"));

  // Captcha text with no captcha dependency is not evidence (the widget is an iframe).
  const noDep = detectSetups(graph([el({ name: "captcha" })], tmpRoot({})), { root: tmpRoot({}), catalogue: catalogue() });
  assert.ok(!noDep.setups.some((s) => s.id === "captcha-test-keys"));
});

test("G33: fake-microphone writes a real .wav; clipboard / print / document fixtures", async () => {
  const root = tmpRoot({ dependencies: { recordrtc: "5.6.2" } });
  const g = graph(
    [
      el({ name: "Copy link" }),
      el({ name: "Print invoice" }),
      el({ name: "Upload passport", kind: "file", role: null, tag: "input", attrs: { type: "file", accept: "image/*" }, component: "src/Kyc.tsx#Kyc" }),
    ],
    root,
  );
  const reg = detectSetups(g, { root, catalogue: catalogue() });
  const get = (id: string) => reg.setups.find((s) => s.id === id)!;

  const mic = get("fake-microphone");
  assert.equal(mic.scope, "local");
  const res = runLocalActions(root, KIT, mic, () => ({ code: 0, output: "" }));
  assert.ok(res.every((r) => r.ok), JSON.stringify(res));
  const wav = fs.readFileSync(path.join(root, "e2e/qalc/fixtures/media/sample.wav"));
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.equal((await verifySetup(mic, 1000, root)).ok, true);

  assert.deepEqual(get("clipboard-permission").helper?.template, "support/clipboard.ts");
  assert.deepEqual(get("print-dialog").helper?.template, "support/print.ts");

  const doc = get("document-image-fixtures");
  assert.equal(doc.scope, "mixed");
  runLocalActions(root, KIT, doc, () => ({ code: 0, output: "" }));
  const empty = await verifySetup(doc, 1000, root);
  assert.equal(empty.ok, false, "empty specimen dirs do not pass — the app team must supply specimens");
  fs.writeFileSync(path.join(root, "e2e/qalc/fixtures/documents/valid/specimen.png"), "x");
  fs.writeFileSync(path.join(root, "e2e/qalc/fixtures/documents/invalid/blurred.png"), "x");
  assert.equal((await verifySetup(doc, 1000, root)).ok, true);
});

test("register: unknown rows are a compact question table plus a full catalogue table", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-reg-"));
  const reg: TestSetupRegistry = detectSetups(graph([el({ name: "Copy link" })]), { catalogue: catalogue(), catalogueSource: "c.json" });
  const { md } = writeRegistry(out, reg);
  const text = fs.readFileSync(md, "utf8");
  assert.match(text, /## Unknown — questions for the gate \(31\)/);
  assert.match(text, /## Catalogue — every item considered \(55\)/);
  assert.match(text, /required 1 · not-required 23 · unknown 31/);
  assert.ok(!/^## Seed dataset$/m.test(text), "unknown rows get no full section");
  assert.match(text, /^## Clipboard permission$/m);
});
