/**
 * ui:data-needs — derives the test-data manifest for an app from the graph:
 * which credentials, entity data and file fixtures its E2E tests will need,
 * classified purely from element facts (labels, placeholders, input types,
 * accept attributes, validation). Emits a publishable markdown document plus
 * machine JSON under `ui-graph-out/qa/`.
 *
 *   npx tsx scripts/ui-graph/data-needs.ts [--root .] [--out ui-graph-out]
 *                                          [--app-short admin]
 *
 * What this CAN say: the SHAPE of required data — "the CI integration needs a
 * SCIM username, password, secret key and an RSA public key" — with evidence.
 * What it CANNOT say: values, or which sandbox account to provision. That is
 * exactly why the output is meant to be published: it is the checklist a
 * human fills in once per environment.
 *
 * `classifyElement` is also imported by ui:backlog so packet §5.5 and this
 * manifest can never disagree.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import type { ElementNode, UiGraph } from "./types.js";
import { graphContentHash } from "./provenance.js";

// --- classification --------------------------------------------------------

const CRED_RE =
  /secret|token|password|passcode|api.?key|client.?id|private.?key|public.?key|credential|access.?key|passphrase|webhook.?(secret|url)|username/i;
/** Base64 DER prefix — a PEM key pasted as a placeholder example. */
const PEM_RE = /MII[A-Za-z0-9+/]{8,}/;
/** Value-bearing controls a test must supply data for. */
const DATA_KINDS = /^(input|textarea|password|email|number|url|tel|search|file|native-select|select-trigger|combobox|date)$/;

export type DataCategory = "credential" | "file-fixture" | "entity-data";

export interface DataItem {
  category: DataCategory;
  /** Cleaned, human-readable field label. */
  label: string;
  elementId: string;
  component: string;
  routes: string[];
  kind: string;
  inputType: string | null;
  accept: string | null;
  validation: string[];
  /** Which signals classified it — auditable, never a black box. */
  evidence: string[];
  /** Credentials only: proposed env var name for the published checklist. */
  suggestedEnvVar: string | null;
}

/**
 * Strip a dynamic-expression label down to its best literal:
 * `{isEditing ? "Leave blank to keep current value" : "SCIM username"}` →
 * `SCIM username`. Prefers a credential-looking literal, then the last one
 * (ternary alternatives usually end with the empty-state label).
 */
export function cleanLabel(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith("{")) return raw.replace(/\s+/g, " ").trim() || null;
  const literals = [...raw.matchAll(/["']([^"']{2,80})["']/g)]
    .map((m) => m[1].trim())
    .filter((s) => s && !/^leave blank/i.test(s));
  if (!literals.length) return null;
  return literals.find((s) => CRED_RE.test(s)) ?? literals[literals.length - 1];
}

/** Placeholder-speak that carries no identity — dropped from env var names. */
const ENV_NOISE =
  /^(ENTER|YOUR|THE|A|AN|PLEASE|LEAVE|EMPTY|BLANK|TO|KEEP|CURRENT|NEW|CONFIRM|EG|E_G)$/;
/** A body this generic needs its component's name to be unambiguous. */
const ENV_GENERIC = /^(PASSWORD|USERNAME|SECRET|KEY|TOKEN|API_KEY|CLIENT_ID|EMAIL)$/;

/**
 * `SCIM secret key` + `admin` → `E2E_ADMIN_SCIM_SECRET_KEY`. Suggestions are
 * drafts for a human to confirm — noise words are stripped, a pasted PEM
 * placeholder becomes PUBLIC_KEY, and a body too generic to stand alone
 * (`PASSWORD`) is prefixed with its component so SMTP and login never collide.
 */
export function suggestEnvVar(appShort: string, label: string, component?: string): string {
  let body: string;
  if (PEM_RE.test(label)) {
    body = "PUBLIC_KEY";
  } else {
    body = label
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .split("_")
      .filter((w) => w && !ENV_NOISE.test(w))
      .join("_")
      .slice(0, 32)
      .replace(/_+$/g, "");
  }
  if ((!body || ENV_GENERIC.test(body)) && component) {
    const comp = component
      .replace(/(ConnectionModal|ConfigForm|Dialog|Modal|Form|Page)$/i, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (comp) body = `${comp}_${body || "VALUE"}`;
  }
  return `E2E_${appShort.toUpperCase()}_${body || "VALUE"}`;
}

/**
 * Classify one element as a data requirement, or null when it carries no
 * test data (buttons, links, toggles).
 */
export function classifyElement(el: ElementNode): Omit<DataItem, "suggestedEnvVar"> | null {
  if (!DATA_KINDS.test(el.kind) && el.attrs.type !== "password") return null;

  const haystack = [
    el.name.value,
    el.attrs.placeholder,
    el.attrs.name,
    el.attrs.id,
    el.name.expression,
  ]
    .filter(Boolean)
    .join(" ");
  const label =
    cleanLabel(el.name.value) ??
    cleanLabel(el.attrs.placeholder ?? null) ??
    el.attrs.name ??
    el.attrs.id ??
    "(unlabelled)";

  const evidence: string[] = [];
  let category: DataCategory = "entity-data";

  if (el.attrs.accept || el.kind === "file") {
    category = "file-fixture";
    if (el.attrs.accept) evidence.push(`accept=${el.attrs.accept}`);
    else evidence.push("file input");
  } else {
    if (el.attrs.type === "password" || el.kind === "password") {
      category = "credential";
      evidence.push("password input");
    }
    const m = CRED_RE.exec(haystack);
    if (m) {
      category = "credential";
      evidence.push(`name-pattern:"${m[0].toLowerCase()}"`);
    }
    if (PEM_RE.test(haystack)) {
      category = "credential";
      evidence.push("PEM key placeholder");
    }
  }

  const component = el.component.split("#").pop() ?? el.component;
  return {
    category,
    label,
    elementId: el.id,
    component,
    routes: el.hints.routes,
    kind: el.kind,
    inputType: el.attrs.type ?? null,
    accept: el.attrs.accept ?? null,
    validation: el.validation,
    evidence,
  };
}

// --- manifest --------------------------------------------------------------

export interface ConnectionAction {
  label: string;
  component: string;
  routes: string[];
  apis: string[];
  /** True when the button exists but no API effect was attributed (kit gap). */
  unattributed: boolean;
}

export interface DataNeeds {
  app: string;
  appShort: string;
  generatedAt: string;
  graphHash: string | null;
  credentials: DataItem[];
  fileFixtures: DataItem[];
  entityData: DataItem[];
  /** "Test connection"-style actions: real credentials needed for happy path. */
  connectionActions: ConnectionAction[];
}

export function buildDataNeeds(
  graph: UiGraph,
  opts: { appShort?: string; graphHash?: string | null } = {},
): DataNeeds {
  const els = graph.nodes.filter((n): n is ElementNode => n.type === "element");
  const app = graph.nodes.find((n) => n.type === "app")?.label ?? "app";
  const appShort =
    opts.appShort ??
    app.replace(/^idv[-_]/i, "").replace(/[-_](frontend|onboarding)$/i, "");

  const seenEnv = new Map<string, number>();
  const uniqueEnv = (name: string): string => {
    const n = seenEnv.get(name) ?? 0;
    seenEnv.set(name, n + 1);
    return n === 0 ? name : `${name}_${n + 1}`;
  };

  const credentials: DataItem[] = [];
  const fileFixtures: DataItem[] = [];
  const entityData: DataItem[] = [];
  // One credential per distinct label+component — a field repeated across
  // routes is one requirement, not many.
  const credKeys = new Set<string>();

  for (const el of els) {
    const base = classifyElement(el);
    if (!base) continue;
    if (base.category === "credential") {
      const key = `${base.component}\u0000${base.label.toLowerCase()}`;
      if (credKeys.has(key)) continue;
      credKeys.add(key);
      credentials.push({
        ...base,
        suggestedEnvVar: uniqueEnv(suggestEnvVar(appShort, base.label, base.component)),
      });
    } else if (base.category === "file-fixture") {
      fileFixtures.push({ ...base, suggestedEnvVar: null });
    } else {
      entityData.push({ ...base, suggestedEnvVar: null });
    }
  }

  const connectionActions: ConnectionAction[] = [];
  for (const el of els) {
    const name = el.name.value ?? "";
    if (!/^(test|verify|validate|check)\b|connection/i.test(name)) continue;
    if (!/button/.test(el.kind) && el.role !== "button") continue;
    connectionActions.push({
      label: name,
      component: el.component.split("#").pop() ?? el.component,
      routes: el.hints.routes,
      apis: el.effects.api,
      unattributed: el.effects.api.length === 0,
    });
  }

  return {
    app,
    appShort,
    generatedAt: new Date().toISOString(),
    graphHash: opts.graphHash ?? null,
    credentials,
    fileFixtures,
    entityData,
    connectionActions,
  };
}

// --- emission --------------------------------------------------------------

export function writeDataNeeds(outDir: string, needs: DataNeeds): { json: string; md: string } {
  const qaDir = path.join(outDir, "qa");
  fs.mkdirSync(qaDir, { recursive: true });
  const jsonPath = path.join(qaDir, "data-requirements.json");
  fs.writeFileSync(jsonPath, JSON.stringify(needs, null, 2), "utf8");

  const L: string[] = [];
  L.push(`# Test-data requirements — ${needs.app}\n`);
  L.push(
    `Generated ${needs.generatedAt}${needs.graphHash ? ` · graph \`${needs.graphHash.slice(0, 12)}\`` : ""}. ` +
      `Derived from the UI graph: this is the SHAPE of the data E2E tests need. ` +
      `Values live only in the environment — publish this list, never the values.\n`,
  );

  L.push(`## Credentials (${needs.credentials.length})\n`);
  if (needs.credentials.length) {
    L.push(`| credential | suggested env var | used in | evidence |`);
    L.push(`|---|---|---|---|`);
    for (const c of needs.credentials)
      L.push(
        `| ${c.label} | \`${c.suggestedEnvVar}\` | ${c.component}${c.routes.length ? ` (${c.routes.join(", ")})` : ""} | ${c.evidence.join("; ")} |`,
      );
    L.push("");
    L.push(
      `Wire these into \`qa-pipeline.config.yaml\` (names only) so preflight can verify ` +
        `presence before any run, and packets can reference them in §5.5.\n`,
    );
  } else L.push(`None found — this app's flows carry no credential-shaped inputs.\n`);

  L.push(`## Connection-proving actions (${needs.connectionActions.length})\n`);
  if (needs.connectionActions.length) {
    L.push(
      `A flow with a test/verify-connection action needs REAL credentials for its happy ` +
        `path (well-formed fakes only cover the negative path):\n`,
    );
    for (const a of needs.connectionActions)
      L.push(
        `- **${a.label}** (${a.component}${a.routes.length ? ` — ${a.routes.join(", ")}` : ""}): ` +
          (a.unattributed
            ? "no API effect attributed by the scanner — treat as connection-proving until shown otherwise"
            : a.apis.join(", ")),
      );
    L.push("");
  } else L.push(`None detected.\n`);

  L.push(`## File fixtures (${needs.fileFixtures.length})\n`);
  if (needs.fileFixtures.length) {
    L.push(`| accepted formats | used in | suggested fixture |`);
    L.push(`|---|---|---|`);
    for (const f of needs.fileFixtures) {
      const fmt = f.accept && !f.accept.startsWith("{") ? f.accept : "(dynamic — see component)";
      L.push(
        `| ${fmt} | ${f.component}${f.routes.length ? ` (${f.routes.join(", ")})` : ""} | \`e2e/fixtures/files/\` + a committed sample |`,
      );
    }
    L.push("");
  } else L.push(`None.\n`);

  L.push(`## Entity data by flow (${needs.entityData.length} fields)\n`);
  const byComp = new Map<string, DataItem[]>();
  for (const d of needs.entityData)
    byComp.set(d.component, [...(byComp.get(d.component) ?? []), d]);
  for (const [comp, items] of [...byComp.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const routes = [...new Set(items.flatMap((i) => i.routes))];
    L.push(`- **${comp}**${routes.length ? ` (${routes.join(", ")})` : ""}: ${items
      .map((i) => `${i.label}${i.validation.length ? ` [${i.validation.join("; ")}]` : ""}`)
      .join(" · ")}`);
  }
  L.push("");

  const mdPath = path.join(qaDir, "data-requirements.md");
  fs.writeFileSync(mdPath, L.join("\n"), "utf8");
  return { json: jsonPath, md: mdPath };
}

// --- CLI -------------------------------------------------------------------

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url.toLowerCase() === pathToFileURL(path.resolve(entry)).href.toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const root = path.resolve(arg("root", null) ?? process.cwd());
  const outDir = path.resolve(root, arg("out", null) ?? "ui-graph-out");
  const graphPath = path.join(outDir, "ui-graph.json");
  if (!fs.existsSync(graphPath)) {
    console.error(`[data-needs] no graph at ${graphPath} — run ui:graph first`);
    process.exit(1);
  }
  const raw = fs.readFileSync(graphPath);
  const graph: UiGraph = JSON.parse(raw.toString("utf8"));
  const needs = buildDataNeeds(graph, {
    appShort: arg("app-short", null) ?? undefined,
    graphHash: graphContentHash(raw),
  });
  const out = writeDataNeeds(outDir, needs);
  console.log(
    `[data-needs] ${needs.credentials.length} credentials · ${needs.fileFixtures.length} file fixtures · ` +
      `${needs.entityData.length} entity fields · ${needs.connectionActions.length} connection actions`,
  );
  console.log(`[data-needs] wrote ${path.relative(root, out.md)}`);
}
