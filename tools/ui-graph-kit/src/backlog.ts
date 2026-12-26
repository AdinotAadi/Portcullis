/**
 * ui:backlog — join the UI graph and the coverage report into a ranked list of
 * testable flow targets, and emit one self-contained work order (a "packet")
 * per target.
 *
 * DRAFT — intended to land at ui-graph-kit/src/backlog.ts (installed as
 * scripts/ui-graph/backlog.ts). All kit-relative imports below are written for
 * that home.
 *
 * Contracts implemented:
 *   e:\QALC\contracts\target-packet.md   (packet format — binding)
 *   e:\QALC\contracts\gate-policy.md     (qa-pipeline.config schema)
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { buildBacklog, renderPacket } from "./backlog.js";
 *   const backlog = buildBacklog({ graph, coverage, specs, config, options });
 *
 * CLI use:
 *
 *   npx tsx scripts/ui-graph/backlog.ts \
 *     [--root .] [--out ui-graph-out] [--qa-out <dir>] \
 *     [--spec-dir client/e2e/qalc] [--config D:\tools\qalc\qa-pipeline.config.yaml] \
 *     [--app idv-admin-frontend] [--exclude-java-only] [--route-filter "/x/**"]
 *     [--maintain e2e/qalc/x.spec.ts,…]   (force a maintenance target after a test-defect verdict)
 *
 * Outputs (under --qa-out, default `<out>/qa`):
 *   qa-backlog.json          machine join: target -> element ids -> keys -> rank
 *   packets/<target-id>.md   the designer-facing work order
 *
 * The locator-key algebra (keys.ts), the tier predicates (tiers.ts) and the
 * corpus parsers (coverage.ts) are imported, never re-implemented: the join
 * that decides "covered" must be the same one coverage.ts used, or the backlog
 * silently disagrees with the report it was built from.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import {
  elementKeys,
  isExactKind,
  keyBare,
  norm,
  prefixOverlaps,
  strong,
  type Key,
} from "./keys.js";
import { isCriticalExcluding, isPrimary } from "./tiers.js";
import { classifyElement } from "./data-needs.js";
import { parseTsSpecs, type CoverageReport, type CoveredElement } from "./coverage.js";
import { coverageContentHash, graphContentHash } from "./provenance.js";
import { parseProvenance as parseProvenanceHeader } from "./spec-guard.js";
import { contractBodyHash, parseContract, type JsonSchema, type ParsedContract } from "./api-contracts.js";
import type {
  ApiNode,
  ComponentNode,
  ContentRow,
  Edge,
  ElementNode,
  GuardNode,
  RouteNode,
  UiGraph,
} from "./types.js";
import { loadLedger, maintenanceRequests } from "./ledger.js";
import {
  attachReevaluations,
  confirmFeedback,
  heldBlockedBy,
  heldForSuite,
  heldKeepFeedback,
  heldListing,
  heldReevalLines,
  reevaluateHeld,
  withoutHeld,
  type HeldListing,
  type HeldReevaluation,
} from "./maintenance.js";
import { automationPacketHash } from "./source-answers.js";

// ==========================================================================
// Public types
// ==========================================================================

export type Lane = "coverage" | "maintenance";
export type Tier = "critical" | "primary";
/** `held-on-bug` (decision 66): the target's spec caught a confirmed bug or an oracle defect. */
export type BlockedReason = "locators" | "unreachable" | "held-on-bug";
export type LocatorHealth = "solid" | "ok" | "weak" | "broken";

/** One role's credential *names* (never values) from qa-pipeline.config. */
export interface RoleConfig {
  email?: string;
  password?: string;
  totp?: string;
  /** Optional, not in gate-policy v0.1 — used when present to answer "which
   *  role satisfies this guard?" instead of listing every role. */
  permissions?: string[];
}

export interface AppConfig {
  short?: string;
  root?: string;
  baseUrlEnv?: string;
  /** `default-base-url` — read for hash-routing detection, never as a target. */
  defaultBaseUrl?: string;
  /** `api-base-url-env` — the QA API host a spec provisions entities against (G29). */
  apiBaseUrlEnv?: string;
  specDir?: string;
  conventions?: string;
  roles: Record<string, RoleConfig>;
}

export interface PipelineConfig {
  apps: Record<string, AppConfig>;
  selectionOrder?: string[];
  routeFilter?: string[];
  /** API path substrings that never confer criticality (integration-decisions §12). */
  infraApiPatterns?: string[];
}

/** One QALC-owned spec file found under `--spec-dir`. */
export interface QalcSpec {
  /** Root-relative, forward slashes. A *test* path — never application source. */
  file: string;
  packet: string | null;
  packetHash: string | null;
  graphHash: string | null;
  specVersion: number | null;
  /** Strong locator keys the spec addresses, via coverage.ts's own parser. */
  keys: Key[];
  hasProvenance: boolean;
}

export interface SpecCorpus {
  /** Root-relative spec dir, forward slashes. */
  dir: string;
  exists: boolean;
  specs: QalcSpec[];
  /** Route paths the corpus navigates to (corpus-wide; parseTsSpecs is not
   *  per-file for `visited`). Informational only. */
  visited: string[];
}

export interface BacklogOptions {
  appKey?: string;
  excludeJavaOnly: boolean;
  /**
   * Spec files (root-relative) to put in the maintenance lane although none of
   * their keys drifted — after a triage `test-defect` verdict, when the spec
   * must be re-designed against a regenerated packet.
   */
  maintain?: string[];
  routeFilter: string[];
  maxElementsPerPacket: number;
  /** Root-relative spec dir (drives `spec-file` in the frontmatter). */
  specDir: string;
  graphHash: string;
  coverageHash: string;
  selectionOrder: string[];
  /** Known-debt entries, already parsed (see `readDebtLedger`). */
  debt: DebtEntry[];
  /** Root-relative dir where a human-authored test-spec doc may live. */
  testSpecDir: string;
  /**
   * Targets held on a confirmed bug or oracle defect (decision 66), keyed by
   * target id — from the run ledger. A held target is blocked
   * (`held-on-bug: ISSUE-n`), ranks last and gets no packet: the one its
   * spec was designed against stays on disk for the no-agent re-execution.
   */
  held?: ReadonlyMap<string, { issue: string }>;
}

export interface DebtEntry {
  id: string;
  summary: string;
  /** Route urlPaths / paths mentioned in the entry body. */
  routes: string[];
}

export interface BacklogElementRef {
  id: string;
  /** Canonical keys this element answers to (keys.ts algebra). */
  keys: Key[];
  health: LocatorHealth;
  tier: Tier;
  covered: "no" | "static-only" | "runtime-proven" | "java-only-discounted";
  fragility: number;
  /** Set when the element needs a test hook — the input `ui:testids` acts on. */
  suggestedTestId: string | null;
}

export interface BacklogTarget {
  id: string;
  lane: Lane;
  tier: Tier;
  rank: number;
  rankReasons: string[];
  score: number;
  route: string | null;
  routeId: string | null;
  cluster: {
    kind: "route" | "overlay" | "unrouted";
    componentIds: string[];
    componentLabels: string[];
    overlayComponentId: string | null;
    openerElementId: string | null;
    openerAlternatives?: string[];
  };
  elementCount: number;
  elements: BacklogElementRef[];
  locatorHealth: Record<LocatorHealth, number>;
  blocked: BlockedReason | null;
  blockedBy: string[];
  specFile: string;
  packet: string | null;
  /** `automationPacketHash` of the packet body (frontmatter and the §5.8
   *  confirm feedback excluded) — what a spec's `qalc-provenance:
   *  packet-hash` must equal. Null when no packet. */
  packetHash: string | null;
  /**
   * Api ids the target's elements TRIGGER, sorted. Always set by
   * `buildBacklog`. `ui:api-contracts --needed` walks these to decide which
   * endpoints the explorer must write a backend contract for (G1).
   */
  apiIds?: string[];
  /** Api ids fetched on mount by the cluster's / route's components (§5.2). */
  onMountApiIds?: string[];
  /** Declared §5.4 oracle gaps in the rendered packet (set when rendered). */
  oracleGaps?: number;
  /** The backend contracts the rendered packet cites (set when rendered). */
  apiContracts?: { id: string; file: string; contractHash: string }[];
  /** `lane: maintenance` only. */
  maintenance?: {
    specFile: string;
    specVersion: number | null;
    declaredPacket: string | null;
    declaredGraphHash: string | null;
    declaredPacketHash: string | null;
    orphanedKeys: Key[];
    liveKeys: Key[];
    driftReasons: string[];
  };
}

export interface Backlog {
  generatedAt: string;
  app: string;
  appShort: string;
  graphHash: string;
  coverageHash: string;
  coverageGraphHash: string;
  graphMatchesCoverage: boolean;
  options: {
    excludeJavaOnly: boolean;
    routeFilter: string[];
    maxElementsPerPacket: number;
    specDir: string;
    configPath: string | null;
    selectionOrder: string[];
  };
  totals: {
    elements: number;
    covered: number;
    uncoveredPrimary: number;
    uncoveredCritical: number;
    javaOnlyCredited: number;
    javaOnlyDiscounted: number;
    routelessUncovered: number;
    weakLocatorUncovered: number;
  };
  lanes: Record<Lane, number>;
  blocked: Record<BlockedReason, number>;
  packets: number;
  /**
   * Every held target of the suite and the spec file its packet names —
   * re-executed every run with no agents (decision 66). Filled by the CLI,
   * which reads the ledger; `buildBacklog` alone leaves it empty.
   */
  held: HeldListing[];
  targets: BacklogTarget[];
  warnings: string[];
}

// ==========================================================================
// Small shared helpers
// ==========================================================================

/**
 * Packets are agent-facing and must not carry application source paths
 * (target-packet §1.1, gate-policy §5.4). Graph free text — diagnostics,
 * validation expressions, notes — sometimes embeds `file.tsx:123`; strip it.
 * Graph node ids are exempt: they are the contract's only allowed identifier
 * and are emitted verbatim (see NOTES.md — ids are path-derived today).
 */
export function sanitize(text: string): string {
  return text
    .replace(/[A-Za-z]:[\\/][^\s"'`)]+/g, "<path>")
    .replace(/\b[\w./@-]*[\w-]\.(tsx|ts|jsx|js|mjs|cjs)(:\d+(:\d+)?)?/g, "<source>")
    .replace(/\s+/g, " ")
    .trim();
}

/** Collapse to a markdown-safe single line, bounded. */
const line = (s: string, max = 220): string => {
  const one = s.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

const cell = (s: string): string => line(s).replace(/\|/g, "\\|");

export const slugify = (s: string): string =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

/** Route slug for a target id: urlPath minus the router basename. */
export function routeSlug(urlPath: string, basename: string | null): string {
  let p = urlPath;
  if (basename && p.startsWith(basename)) p = p.slice(basename.length);
  return slugify(p) || "root";
}

/** `idv-admin-frontend` -> `admin` when the config does not say otherwise. */
export function deriveAppShort(app: string, cfg: AppConfig | null): string {
  if (cfg?.short) return cfg.short;
  const stripped = app.replace(/^idv-/, "").replace(/-frontend$/, "").replace(/-app$/, "");
  return slugify(stripped) || slugify(app);
}

/** Glob -> RegExp for `route-filter` entries such as `/templates/**`. */
export function globToRegExp(glob: string): RegExp {
  const src = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${src}$`);
}

// ==========================================================================
// Locator health + evidence predicates
// ==========================================================================

/**
 * The health ladder the packet frontmatter reports. `weak`/`broken` never reach
 * a designer (target-packet §1.5). Cut per integration-decisions §11: priority 5
 * (`#id` CSS) is STABLE — `id:` is an exact key in the coverage algebra — so
 * weak starts at priority >= 6, or fragility >= 45.
 */
export function locatorHealth(el: ElementNode): LocatorHealth {
  const best = el.locators[0];
  const prio = best?.priority ?? 9;
  const frag = el.fragility.score;
  if (!best || prio >= 7 || frag >= 70) return "broken";
  if (prio >= 6 || frag >= 45) return "weak";
  if (prio <= 1 && frag < 20 && !el.ambiguity.strictModeRisk) return "solid";
  return "ok";
}

export const isWeakLocator = (el: ElementNode): boolean => {
  const h = locatorHealth(el);
  return h === "weak" || h === "broken";
};

/**
 * Runtime proof, per the lead's rule: a runtime origin AND either a route the
 * trace URL actually matched, or an exact (testid:/id:) key contributed by the
 * runtime corpus. `matchedRoutes` and runtime provenance are the only
 * URL-anchored evidence in coverage.json; everything else can be a same-name
 * collision (kit review R1).
 *
 * Kept identical in coverage-diff.ts — hoist into the kit when both land.
 */
export function isRuntimeProven(entry: CoveredElement | undefined): boolean {
  if (!entry || !entry.origins.includes("runtime")) return false;
  if (entry.matchedRoutes.length > 0) return true;
  return (entry.provenance?.runtime ?? []).some(isExactKind);
}

/** Credited only by the Java suite — evidence the new Playwright suite never
 *  exercises (kit review R12). */
export const isJavaOnly = (entry: CoveredElement | undefined): boolean =>
  !!entry && entry.origins.length > 0 && entry.origins.every((o) => o === "java");

// ==========================================================================
// Config (minimal YAML subset)
// ==========================================================================

/**
 * qa-pipeline.config.yaml is read for env var NAMES only (gate-policy §5.6).
 * The kit has no YAML dependency and must not grow one, so this parses the
 * subset the schema uses: indented block maps, `- ` sequences, `[a, b]` and
 * `{k: v}` flow collections, `#` comments, quoted scalars. Anchors, multi-line
 * scalars and multi-document files are NOT supported (see NOTES.md).
 */
export function parseSimpleYaml(text: string): unknown {
  const lines = text.split(/\r?\n/);
  type Frame = { indent: number; value: Record<string, unknown> | unknown[] };
  const root: Record<string, unknown> = {};
  const stack: Frame[] = [{ indent: -1, value: root }];

  const scalar = (raw: string): unknown => {
    const s = raw.trim();
    if (!s) return null;
    if (s.startsWith("{") && s.endsWith("}")) {
      const out: Record<string, unknown> = {};
      for (const part of splitTop(s.slice(1, -1))) {
        const i = part.indexOf(":");
        if (i < 0) continue;
        out[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
      }
      return out;
    }
    if (s.startsWith("[") && s.endsWith("]")) {
      const inner = s.slice(1, -1).trim();
      return inner ? splitTop(inner).map((p) => scalar(p)) : [];
    }
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
      return s.slice(1, -1);
    if (s === "null" || s === "~") return null;
    if (s === "true") return true;
    if (s === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  };

  /** Split on top-level commas (flow collections may nest one level). */
  function splitTop(s: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let buf = "";
    for (const ch of s) {
      if (ch === "[" || ch === "{") depth++;
      if (ch === "]" || ch === "}") depth--;
      if (ch === "," && depth === 0) {
        out.push(buf);
        buf = "";
        continue;
      }
      buf += ch;
    }
    if (buf.trim()) out.push(buf);
    return out.map((p) => p.trim()).filter(Boolean);
  }

  const stripComment = (s: string): string => {
    let out = "";
    let quote: string | null = null;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === "#" && (i === 0 || /\s/.test(s[i - 1]))) break;
      out += ch;
    }
    return out;
  };

  for (const rawLine of lines) {
    const noComment = stripComment(rawLine);
    if (!noComment.trim()) continue;
    if (/^\s*---\s*$/.test(noComment)) continue;
    const indent = noComment.match(/^\s*/)![0].length;
    const body = noComment.trim();

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const top = stack[stack.length - 1].value;

    if (body.startsWith("- ")) {
      const item = body.slice(2).trim();
      if (Array.isArray(top)) top.push(scalar(item));
      continue;
    }

    const colon = body.indexOf(":");
    if (colon < 0) continue;
    const key = body.slice(0, colon).trim().replace(/^["']|["']$/g, "");
    const rest = body.slice(colon + 1).trim();

    if (Array.isArray(top)) continue; // malformed — ignore rather than throw

    if (rest === "") {
      // Peek: a child could be a map or a sequence. Default to a map and swap
      // to an array the first time a `- ` child arrives.
      const child: Record<string, unknown> = {};
      (top as Record<string, unknown>)[key] = child;
      stack.push({ indent, value: child });
    } else {
      (top as Record<string, unknown>)[key] = scalar(rest);
    }
  }
  return root;
}

/** Extract the slice of qa-pipeline.config the packet producer needs. */
export function readConfig(configPath: string | null): {
  config: PipelineConfig | null;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!configPath) return { config: null, warnings };
  if (!fs.existsSync(configPath)) {
    warnings.push(
      `config not found at ${configPath} — packets degrade to generic credential guidance`,
    );
    return { config: null, warnings };
  }
  let raw: Record<string, unknown>;
  try {
    raw = parseSimpleYaml(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
  } catch (err) {
    warnings.push(`config at ${configPath} could not be parsed (${String(err)}) — ignored`);
    return { config: null, warnings };
  }

  const apps: Record<string, AppConfig> = {};
  const rawApps = (raw.apps ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, a] of Object.entries(rawApps)) {
    if (!a || typeof a !== "object") continue;
    const roles: Record<string, RoleConfig> = {};
    const rawRoles = (a["roles"] ?? {}) as Record<string, Record<string, unknown>>;
    for (const [role, r] of Object.entries(rawRoles)) {
      if (!r || typeof r !== "object") continue;
      const perms = r["permissions"];
      roles[role] = {
        email: typeof r["email"] === "string" ? (r["email"] as string) : undefined,
        password: typeof r["password"] === "string" ? (r["password"] as string) : undefined,
        totp: typeof r["totp"] === "string" ? (r["totp"] as string) : undefined,
        permissions: Array.isArray(perms) ? perms.map(String) : undefined,
      };
    }
    apps[name] = {
      short: typeof a["short"] === "string" ? (a["short"] as string) : undefined,
      root: typeof a["root"] === "string" ? (a["root"] as string) : undefined,
      baseUrlEnv: typeof a["base-url-env"] === "string" ? (a["base-url-env"] as string) : undefined,
      defaultBaseUrl: typeof a["default-base-url"] === "string" ? (a["default-base-url"] as string) : undefined,
      apiBaseUrlEnv: typeof a["api-base-url-env"] === "string" ? (a["api-base-url-env"] as string) : undefined,
      specDir: typeof a["spec-dir"] === "string" ? (a["spec-dir"] as string) : undefined,
      conventions: typeof a["conventions"] === "string" ? (a["conventions"] as string) : undefined,
      roles,
    };
  }

  const selection = (raw.selection ?? {}) as Record<string, unknown>;
  const order = Array.isArray(selection["order"]) ? (selection["order"] as unknown[]).map(String) : undefined;
  const rf = Array.isArray(selection["route-filter"])
    ? (selection["route-filter"] as unknown[]).map(String)
    : undefined;
  const infra = Array.isArray(raw["infra-api-patterns"])
    ? (raw["infra-api-patterns"] as unknown[]).map(String)
    : undefined;

  return {
    config: { apps, selectionOrder: order, routeFilter: rf, infraApiPatterns: infra },
    warnings,
  };
}

// ==========================================================================
// Spec corpus (maintenance lane input)
// ==========================================================================

/**
 * Read the `qalc-provenance` header a generated spec must carry (§6). One
 * definition, shared with the runners' pre-execution guard (`spec-guard.ts`),
 * so the backlog and the runner can never disagree about what a header says.
 */
export function parseProvenance(source: string): Omit<QalcSpec, "file" | "keys"> {
  const { packet, packetHash, graphHash, specVersion, hasProvenance } = parseProvenanceHeader(source);
  return { packet, packetHash, graphHash, specVersion, hasProvenance };
}

/**
 * Parse the QALC-owned suite. Locator keys come from coverage.ts's own
 * `parseTsSpecs`, so a spec's keys are reduced exactly the way the coverage
 * join reduces them — drift between "what the spec addresses" and "what
 * coverage counts" is then impossible by construction.
 */
export function readSpecCorpus(root: string, specDirRel: string): SpecCorpus {
  const abs = path.resolve(root, specDirRel);
  const rel = specDirRel.replace(/\\/g, "/");
  if (!fs.existsSync(abs)) return { dir: rel, exists: false, specs: [], visited: [] };

  const corpus = parseTsSpecs(abs);
  const keysByFile = new Map<string, Set<Key>>();
  for (const u of corpus.usages) {
    const file = path.resolve(process.cwd(), u.source);
    let set = keysByFile.get(file);
    if (!set) keysByFile.set(file, (set = new Set()));
    for (const k of u.keys) set.add(k);
  }

  const specs: QalcSpec[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(spec|test)\.ts$/.test(entry.name)) {
        const prov = parseProvenance(fs.readFileSync(full, "utf8"));
        specs.push({
          file: path.relative(root, full).replace(/\\/g, "/"),
          keys: [...(keysByFile.get(path.resolve(full)) ?? [])].sort(),
          ...prov,
        });
      }
    }
  };
  walk(abs);
  specs.sort((a, b) => a.file.localeCompare(b.file));
  return { dir: rel, exists: true, specs, visited: corpus.visited };
}

// ==========================================================================
// Known-debt ledger (optional, format not yet contracted — see NOTES.md)
// ==========================================================================

export function readDebtLedger(file: string | null): DebtEntry[] {
  if (!file || !fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, "utf8");
  const out: DebtEntry[] = [];
  const blocks = text.split(/\n(?=#{2,4}\s)/);
  for (const block of blocks) {
    const head = /^#{2,4}\s+([A-Za-z][\w.-]*)\s*[—:-]\s*(.+)$/m.exec(block);
    if (!head) continue;
    const routes = [...block.matchAll(/(?:^|[\s`"'(])(\/[A-Za-z0-9/:_-]{2,})/g)].map((m) => m[1]);
    out.push({
      id: head[1],
      summary: line(head[2], 160),
      routes: [...new Set(routes)].sort(),
    });
  }
  return out;
}

// ==========================================================================
// Graph indexing
// ==========================================================================

interface GraphIndex {
  app: string;
  basename: string | null;
  elements: ElementNode[];
  elementById: Map<string, ElementNode>;
  order: Map<string, number>;
  components: Map<string, ComponentNode>;
  routes: RouteNode[];
  routeByUrlPath: Map<string, RouteNode>;
  routeByPath: Map<string, RouteNode>;
  apis: Map<string, ApiNode>;
  guards: Map<string, GuardNode>;
  guardsByRoute: Map<string, GuardNode[]>;
  elementsByComponent: Map<string, ElementNode[]>;
  /** OPENS: overlay component -> the element(s) that open it. */
  openersByComponent: Map<string, string[]>;
  /** Component -> nearest enclosing overlay root (itself when it is one). */
  overlayRootOf: Map<string, string>;
  fetchesOnMount: Map<string, string[]>;
  /** RENDERS: parent component -> child components. */
  renders: Map<string, string[]>;
  /** ROUTE_RENDERS: route id -> component ids. */
  routeRenders: Map<string, string[]>;
  diagnosticsByNode: Map<string, { code: string; message: string; level: string }[]>;
}

function indexGraph(graph: UiGraph): GraphIndex {
  const elements: ElementNode[] = [];
  const components = new Map<string, ComponentNode>();
  const routes: RouteNode[] = [];
  const apis = new Map<string, ApiNode>();
  const guards = new Map<string, GuardNode>();
  const order = new Map<string, number>();
  let app = "app";
  let basename: string | null = null;

  for (const n of graph.nodes) {
    if (n.type === "element") {
      order.set(n.id, elements.length);
      elements.push(n);
    } else if (n.type === "component") components.set(n.id, n);
    else if (n.type === "route") routes.push(n);
    else if (n.type === "api") apis.set(n.id, n);
    else if (n.type === "guard") guards.set(n.id, n);
    else if (n.type === "app") {
      app = n.label;
      basename = n.basename;
    }
  }

  const elementById = new Map(elements.map((e) => [e.id, e]));
  const elementsByComponent = new Map<string, ElementNode[]>();
  for (const e of elements) {
    const list = elementsByComponent.get(e.component);
    if (list) list.push(e);
    else elementsByComponent.set(e.component, [e]);
  }

  const routeByUrlPath = new Map<string, RouteNode>();
  const routeByPath = new Map<string, RouteNode>();
  for (const r of routes) {
    if (!routeByUrlPath.has(r.urlPath)) routeByUrlPath.set(r.urlPath, r);
    if (!routeByPath.has(r.path)) routeByPath.set(r.path, r);
  }

  const renders = new Map<string, string[]>();
  const openersByComponent = new Map<string, string[]>();
  const guardsByRoute = new Map<string, GuardNode[]>();
  const fetchesOnMount = new Map<string, string[]>();
  const routeRenders = new Map<string, string[]>();

  for (const edge of graph.edges as Edge[]) {
    if (edge.type === "RENDERS") push(renders, edge.from, edge.to);
    else if (edge.type === "ROUTE_RENDERS") push(routeRenders, edge.from, edge.to);
    else if (edge.type === "OPENS") push(openersByComponent, edge.to, edge.from);
    else if (edge.type === "FETCHES_ON_MOUNT") push(fetchesOnMount, edge.from, edge.to);
    else if (edge.type === "GUARDED_BY") {
      const g = guards.get(edge.to);
      if (g) {
        const list = guardsByRoute.get(edge.from);
        if (list) list.push(g);
        else guardsByRoute.set(edge.from, [g]);
      }
    }
  }

  // Nearest enclosing overlay: BFS out of every OPENS target along RENDERS.
  // Ties break on hop count first, then on component id, so the assignment is
  // stable across runs.
  const overlayRootOf = new Map<string, string>();
  const depth = new Map<string, number>();
  for (const root of [...openersByComponent.keys()].sort()) {
    const queue: { comp: string; d: number }[] = [{ comp: root, d: 0 }];
    const seen = new Set<string>();
    while (queue.length) {
      const { comp, d } = queue.shift()!;
      if (seen.has(comp)) continue;
      seen.add(comp);
      const prev = depth.get(comp);
      const prevRoot = overlayRootOf.get(comp);
      if (prev === undefined || d < prev || (d === prev && prevRoot! > root)) {
        depth.set(comp, d);
        overlayRootOf.set(comp, root);
      }
      for (const child of (renders.get(comp) ?? []).slice().sort()) {
        // Another overlay root owns its own subtree.
        if (openersByComponent.has(child)) continue;
        if (!seen.has(child)) queue.push({ comp: child, d: d + 1 });
      }
    }
  }

  const diagnosticsByNode = new Map<string, { code: string; message: string; level: string }[]>();
  for (const d of graph.diagnostics ?? []) {
    if (!d.nodeId) continue;
    const list = diagnosticsByNode.get(d.nodeId);
    const rec = { code: d.code, message: d.message, level: d.level };
    if (list) list.push(rec);
    else diagnosticsByNode.set(d.nodeId, [rec]);
  }

  return {
    app,
    basename,
    elements,
    elementById,
    order,
    components,
    routes,
    routeByUrlPath,
    routeByPath,
    apis,
    guards,
    guardsByRoute,
    elementsByComponent,
    openersByComponent,
    overlayRootOf,
    fetchesOnMount,
    renders,
    routeRenders,
    diagnosticsByNode,
  };
}

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

// ==========================================================================
// Clustering
// ==========================================================================

const FORM_CONTROL_KINDS = new Set([
  "input",
  "textarea",
  "native-select",
  "select-trigger",
  "date",
  "date-picker",
  "calendar",
  "file",
  "password",
  "form",
  "checkbox",
  "radio",
  "switch",
]);
const FORM_CONTROL_ROLES = new Set(["textbox", "checkbox", "radio", "switch", "combobox"]);
const SUBMIT_NAME_RE = /\b(save|submit|create|update|send|confirm|apply|add|invite|continue)\b/i;
const TABLE_ROLES = new Set(["row", "cell", "columnheader", "grid", "table"]);

/**
 * Exported so the component-suite emitter reads this definition rather than
 * keeping its own copy — "never split mid-form" must have exactly one
 * implementation (decision 51). Same for `isSubmitish` and `chunkElements`.
 */
export const isFormControl = (el: ElementNode): boolean =>
  FORM_CONTROL_KINDS.has(el.kind) || FORM_CONTROL_ROLES.has(el.role ?? "");

export const isSubmitish = (el: ElementNode): boolean =>
  el.actions.includes("submit") ||
  ((el.kind === "button" || el.kind === "confirm") &&
    (el.effects.api.length > 0 || SUBMIT_NAME_RE.test(el.name.value ?? "")));

/**
 * The route a target is written against. An element can be reachable from many
 * routes (shared chrome sits on 8+); covering it once from the cheapest URL
 * beats duplicating it into every route's packet. "Cheapest" = fewest path
 * params (no fixture entity needed), then fewest segments, then lexicographic
 * — deterministic, and it prefers a URL a test can simply `goto`.
 */
export function pickHomeRoute(routes: string[]): string | null {
  const usable = routes.filter((r) => !r.includes("*"));
  if (!usable.length) return null;
  return usable
    .slice()
    .sort((a, b) => {
      const pa = (a.match(/:/g) ?? []).length;
      const pb = (b.match(/:/g) ?? []).length;
      if (pa !== pb) return pa - pb;
      const sa = a.split("/").length;
      const sb = b.split("/").length;
      if (sa !== sb) return sa - sb;
      return a.localeCompare(b);
    })[0];
}

interface Cluster {
  route: string | null;
  routeId: string | null;
  overlayComponentId: string | null;
  openerElementId: string | null;
  /** Other elements that open the same overlay from the same route. */
  openerAlternatives?: string[];
  componentId: string;
  elements: ElementNode[];
}

/** Split a component's elements into <=max chunks, never severing a form from
 *  its submit (target-packet §7.3). */
export function chunkElements(els: ElementNode[], max: number): { chunk: ElementNode[]; atom: boolean }[] {
  const atomIds = new Set<string>();
  const controls = els.filter(isFormControl);
  const submits = els.filter(isSubmitish);
  if (controls.length && submits.length)
    for (const e of [...controls, ...submits]) atomIds.add(e.id);

  const atom = els.filter((e) => atomIds.has(e.id));
  const rest = els.filter((e) => !atomIds.has(e.id));

  const units: ElementNode[][] = [];
  if (atom.length) units.push(atom);
  for (const e of rest) units.push([e]);

  const out: { chunk: ElementNode[]; atom: boolean }[] = [];
  let current: ElementNode[] = [];
  let currentHasAtom = false;
  for (const unit of units) {
    if (unit.length > max) {
      if (current.length) {
        out.push({ chunk: current, atom: currentHasAtom });
        current = [];
        currentHasAtom = false;
      }
      // An indivisible form larger than the bound: §7.3 (never split a form)
      // outranks §1.3 (<=12). Emitted whole and flagged.
      out.push({ chunk: unit, atom: true });
      continue;
    }
    if (current.length + unit.length > max) {
      out.push({ chunk: current, atom: currentHasAtom });
      current = [];
      currentHasAtom = false;
    }
    current.push(...unit);
    if (unit.length > 1) currentHasAtom = true;
  }
  if (current.length) out.push({ chunk: current, atom: currentHasAtom });
  return out;
}

// ==========================================================================
// Ranking
// ==========================================================================

interface Scored {
  score: number;
  reasons: string[];
}

/**
 * Ranking is two-stage, so that the config's stated policy — not a weight
 * table — decides the coarse order (gate-policy §1 `selection.order`):
 *   1. class: maintenance | critical | primary (config order), blocked last;
 *   2. within a class, the score below breaks ties.
 * Every factor that fired is recorded in `rank-reasons` (target-packet §8).
 */
function scoreTarget(input: {
  lane: Lane;
  tier: Tier;
  elements: ElementNode[];
  cluster: Cluster;
  guards: GuardNode[];
  byElement: Record<string, CoveredElement>;
  clusterCovered: ElementNode[];
  javaOnlyDiscounted: string[];
  blocked: BlockedReason | null;
  oversizedAtom: boolean;
  drift?: { orphanedKeys: number; staleGraphHash: boolean };
}): Scored {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(reason);
  };

  if (input.lane === "maintenance") {
    add(0, "maintenance-lane");
    if (input.drift?.orphanedKeys) add(60, `orphaned-locator-keys:${input.drift.orphanedKeys}`);
    if (input.drift?.staleGraphHash) add(10, "spec-graph-hash-stale");
  }

  add(input.tier === "critical" ? 200 : 60, `${input.tier}-tier`);

  for (const g of input.guards)
    add(20, `guarded-route:${slugify(g.permission ?? g.guard)}`);

  const apiEls = input.elements.filter((e) => e.effects.api.length);
  if (apiEls.length) add(Math.min(60, apiEls.length * 12), `${apiEls.length}-api-elements`);
  const navEls = input.elements.filter((e) => e.effects.navigatesTo.length);
  if (navEls.length) add(Math.min(20, navEls.length * 5), `${navEls.length}-navigation-elements`);
  const openEls = input.elements.filter((e) => e.effects.opens.length);
  if (openEls.length) add(Math.min(20, openEls.length * 5), `${openEls.length}-overlay-openers`);

  const oracleEls = input.elements.filter(
    (e) =>
      e.effects.toasts.length ||
      e.hints.settleOn.length ||
      e.hints.assertOn.error.length ||
      e.hints.assertOn.empty.length ||
      e.validation.length,
  );
  if (oracleEls.length) add(Math.min(25, oracleEls.length * 3), `${oracleEls.length}-oracle-elements`);
  else add(-20, "no-oracles");

  const staticOnly = input.clusterCovered.filter(
    (e) => input.byElement[e.id] && !isRuntimeProven(input.byElement[e.id]),
  );
  if (staticOnly.length) add(Math.min(30, staticOnly.length * 6), `runtime-unproven-neighbours:${staticOnly.length}`);

  if (input.javaOnlyDiscounted.length)
    add(Math.min(30, input.javaOnlyDiscounted.length * 6), `java-only-discounted:${input.javaOnlyDiscounted.length}`);
  else {
    const javaOnlyNeighbours = input.clusterCovered.filter((e) => isJavaOnly(input.byElement[e.id]));
    if (javaOnlyNeighbours.length)
      add(Math.min(20, javaOnlyNeighbours.length * 4), `java-only-evidence:${javaOnlyNeighbours.length}`);
  }

  if (input.elements.every((e) => locatorHealth(e) === "solid")) add(15, "locators-all-solid");

  if (input.cluster.route) {
    const params = (input.cluster.route.match(/:/g) ?? []).length;
    if (params) add(-15, `route-requires-entity:${params}`);
    else add(10, "param-free-route");
  }

  if (input.cluster.overlayComponentId) add(10, "overlay-cluster");

  if (input.elements.every((e) => TABLE_ROLES.has(e.role ?? ""))) add(-70, "table-surface-only");

  add(Math.min(10, input.elements.length), `element-count:${input.elements.length}`);

  if (input.oversizedAtom) reasons.push("oversized-form-atom");

  if (input.blocked === "locators") add(-500, "blocked-locators");
  if (input.blocked === "unreachable") add(-1000, "blocked-unreachable");
  if (input.blocked === "held-on-bug") add(-1000, "blocked-held-on-bug");

  return { score: Math.round(score * 10) / 10, reasons };
}

const CLASS_ORDER_DEFAULT = ["maintenance", "critical", "primary"];

function classOf(t: { lane: Lane; tier: Tier }): string {
  return t.lane === "maintenance" ? "maintenance" : t.tier;
}

// ==========================================================================
// buildBacklog — the pure core
// ==========================================================================

export interface BacklogInputs {
  graph: UiGraph;
  coverage: CoverageReport;
  specs: SpecCorpus;
  config: PipelineConfig | null;
  configPath: string | null;
  options: BacklogOptions;
}

export function buildBacklog(input: BacklogInputs): { backlog: Backlog; index: GraphIndex } {
  const { graph, coverage, specs, config, options } = input;
  const idx = indexGraph(graph);
  const warnings: string[] = [];

  const appCfg = config?.apps[options.appKey ?? idx.app] ?? null;
  if (config && !appCfg)
    warnings.push(
      `config has no entry for app "${options.appKey ?? idx.app}" — credential env var names unavailable`,
    );
  const appShort = deriveAppShort(idx.app, appCfg);

  if (coverage.graphHash !== options.graphHash)
    warnings.push(
      `coverage.json was computed against graph ${coverage.graphHash.slice(0, 12)} but ui-graph.json hashes to ${options.graphHash.slice(0, 12)} — re-run coverage before trusting this backlog`,
    );

  // -- coverage view -------------------------------------------------------

  const byElement = coverage.byElement ?? {};
  const coveredIds = new Set(coverage.coveredIds ?? []);
  const javaOnlyIds = new Set(
    [...coveredIds].filter((id) => isJavaOnly(byElement[id])),
  );
  const discountedIds = options.excludeJavaOnly ? javaOnlyIds : new Set<string>();
  const effectivelyCovered = (id: string): boolean =>
    coveredIds.has(id) && !discountedIds.has(id);

  const coveredState = (el: ElementNode): BacklogElementRef["covered"] => {
    if (discountedIds.has(el.id)) return "java-only-discounted";
    if (!coveredIds.has(el.id)) return "no";
    return isRuntimeProven(byElement[el.id]) ? "runtime-proven" : "static-only";
  };

  // -- route filter --------------------------------------------------------

  const filters = options.routeFilter.map(globToRegExp);
  const routeAllowed = (urlPath: string | null): boolean => {
    if (!filters.length) return true;
    if (!urlPath) return false;
    const bare = idx.basename && urlPath.startsWith(idx.basename)
      ? urlPath.slice(idx.basename.length) || "/"
      : urlPath;
    return filters.some((re) => re.test(urlPath) || re.test(bare));
  };

  // -- the uncovered universe ---------------------------------------------

  // Criticality discounts infra APIs (auth interceptor refresh/logout) so an
  // element is never "critical" for an API every element fires transitively.
  const infraRes = (config?.infraApiPatterns ?? []).map(
    (p) => new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"),
  );
  const isCrit = (e: ElementNode): boolean => isCriticalExcluding(e, infraRes);

  // Output-bridge copies serve as reach steps and cleanup paths only.
  const uncovered = idx.elements.filter(
    (e) => isPrimary(e) && !effectivelyCovered(e.id) && !(e.hints as { bridgedFrom?: string }).bridgedFrom,
  );
  const uncoveredCritical = uncovered.filter(isCrit);

  const targets: BacklogTarget[] = [];
  const usedIds = new Map<string, number>();
  const issuedIds = new Set<string>();
  // An id an existing spec already owns — its file name or its declared packet.
  // A new coverage target that took one would name that spec as its own
  // spec-file, and the transcriber would write over tests that already pass.
  const specOwnedIds = new Set<string>();
  for (const s of specs.specs) {
    specOwnedIds.add(path.basename(s.file, ".spec.ts"));
    if (s.packet) specOwnedIds.add(s.packet);
  }
  const uniqueId = (base: string): string => {
    let seen = usedIds.get(base) ?? 0;
    let id: string;
    do {
      seen++;
      id = seen === 1 ? base : `${base}-${seen}`;
    } while (issuedIds.has(id) || specOwnedIds.has(id));
    usedIds.set(base, seen);
    issuedIds.add(id);
    return id;
  };
  /** A maintenance target keeps the id its spec declares, unless another spec already claimed it. */
  const claimSpecId = (id: string): string => {
    if (issuedIds.has(id)) return uniqueId(id);
    issuedIds.add(id);
    return id;
  };

  const tierOf = (els: ElementNode[]): Tier => (els.some(isCrit) ? "critical" : "primary");
  const healthTally = (els: ElementNode[]): Record<LocatorHealth, number> => {
    const t: Record<LocatorHealth, number> = { solid: 0, ok: 0, weak: 0, broken: 0 };
    for (const e of els) t[locatorHealth(e)]++;
    return t;
  };
  const elementRefs = (els: ElementNode[]): BacklogElementRef[] =>
    els.map((e) => ({
      id: e.id,
      keys: elementKeys(e).filter(strong),
      health: locatorHealth(e),
      tier: isCrit(e) ? "critical" : "primary",
      covered: coveredState(e),
      fragility: e.fragility.score,
      suggestedTestId: e.hints.suggestedTestId ?? null,
    }));

  const specFileFor = (targetId: string): string =>
    `${options.specDir.replace(/\/+$/, "")}/${targetId}.spec.ts`;

  // -- lane 1: maintenance (drift) ----------------------------------------

  const liveKeySet = new Set<Key>();
  const livePrefixKeys: Key[] = [];
  for (const el of idx.elements)
    for (const k of elementKeys(el).filter(strong)) {
      liveKeySet.add(k);
      if (k.startsWith("prefix:")) livePrefixKeys.push(k);
    }
  const elementsByKey = new Map<Key, ElementNode[]>();
  for (const el of idx.elements) for (const k of elementKeys(el).filter(strong)) push(elementsByKey, k, el);

  // Oracle copy (empty state, error, settle, toast) is asserted with getByText
  // but is not an element, so its `text:` key never joins one. It is still a
  // live key while the graph records that string; otherwise every spec that
  // asserts an empty state would sit in the maintenance lane forever.
  const oracleTextKeys = new Set<Key>();
  for (const el of idx.elements) {
    const strings = [
      ...el.hints.assertOn.empty,
      ...el.hints.assertOn.error,
      ...el.hints.settleOn,
      ...el.effects.toasts.filter((t) => !t.dynamic).map((t) => t.message),
    ];
    for (const s of strings) if (s) oracleTextKeys.add(`text:${norm(s)}` as Key);
  }

  const keyIsLive = (k: Key): boolean => {
    if (liveKeySet.has(k) || oracleTextKeys.has(k)) return true;
    if (k.startsWith("prefix:"))
      return [...liveKeySet].some((lk) => prefixOverlaps(keyBare(lk), keyBare(k)));
    return livePrefixKeys.some((lk) => prefixOverlaps(keyBare(lk), keyBare(k)));
  };

  const liveTargetIds = new Set<string>(); // filled after the coverage lane

  const maintenanceDrafts: {
    spec: QalcSpec;
    orphaned: Key[];
    live: Key[];
    elements: ElementNode[];
    route: string | null;
  }[] = [];

  for (const spec of specs.specs) {
    if (!spec.hasProvenance) {
      warnings.push(
        `${spec.file} has no qalc-provenance header — it cannot be drift-checked (target-packet §6)`,
      );
      continue;
    }
    const strongKeys = spec.keys.filter(strong);
    const orphaned = strongKeys.filter((k) => !keyIsLive(k));
    const live = strongKeys.filter((k) => keyIsLive(k));
    // A key that joins one element anchors the spec to that element's
    // component and routes. A key that joins many — `role:button|name:close`
    // joins every Close in the app — only counts the ones inside that anchor;
    // otherwise the cluster fills with unrelated screens and the packet cap
    // cuts out the spec's own elements.
    const anchorComponents = new Set<string>();
    const anchorRoutes = new Set<string>();
    for (const k of live) {
      const hits = elementsByKey.get(k) ?? [];
      if (hits.length !== 1) continue;
      anchorComponents.add(hits[0]!.component);
      for (const r of hits[0]!.hints.routes) anchorRoutes.add(r);
    }
    const anchored = (el: ElementNode): boolean =>
      anchorComponents.has(el.component) || el.hints.routes.some((r) => anchorRoutes.has(r));
    const touched = new Map<string, ElementNode>();
    for (const k of live) {
      const hits = elementsByKey.get(k) ?? [];
      const kept = hits.length > 1 && anchorComponents.size ? hits.filter(anchored) : hits;
      for (const el of kept) touched.set(el.id, el);
    }
    const els = [...touched.values()].sort(
      (a, b) => (idx.order.get(a.id) ?? 0) - (idx.order.get(b.id) ?? 0),
    );
    const route = pickHomeRoute([...new Set(els.flatMap((e) => e.hints.routes))]);
    maintenanceDrafts.push({ spec, orphaned, live, elements: els, route });
  }
  // A held target is not re-emitted once its spec covers the cluster; its spec's
  // live keys still name the cluster, so the CLI can list its ids under `held`.
  (idx as GraphIndex & { specClusters?: Map<string, { componentIds: string[]; elementIds: string[] }> }).specClusters = new Map(
    maintenanceDrafts
      .filter((d) => d.spec.packet)
      .map((d) => [
        d.spec.packet!,
        {
          componentIds: [...new Set(d.elements.map((e) => e.component))].sort(),
          elementIds: d.elements.map((e) => e.id),
        },
      ]),
  );

  // -- lane 2: coverage ----------------------------------------------------

  const clusters: Cluster[] = [];
  const routeless: ElementNode[] = [];
  const weakByCluster = new Map<string, ElementNode[]>();

  const clusterKey = (route: string | null, overlay: string | null, component: string) =>
    `${route ?? "<none>"}\u0000${overlay ?? "<route>"}\u0000${component}`;
  /**
   * `hints.routes` is a property of the owning *component* (postprocess.ts
   * computes reachability per component), so the component is the natural
   * cluster unit and every element in it shares one route set.
   *
   * An overlay cluster is anchored on the route its opener lives on: you reach
   * a dialog by going where the button that opens it is, not to the
   * alphabetically first route that happens to render the dialog.
   */
  const homeRouteOfCluster = (componentId: string, overlay: string | null): string | null => {
    const own = idx.elementsByComponent.get(componentId)?.[0]?.hints.routes ?? [];
    const openers = (overlay ? idx.openersByComponent.get(overlay) : undefined) ?? [];
    if (openers.length) {
      const openerRoutes = new Set(
        openers
          .slice()
          .sort()
          .flatMap((id) => idx.elementById.get(id)?.hints.routes ?? []),
      );
      const shared = own.filter((r) => openerRoutes.has(r));
      const anchored = pickHomeRoute(shared.length ? shared : [...openerRoutes]);
      if (anchored) return anchored;
    }
    return pickHomeRoute(own);
  };

  const byComponent = new Map<string, ElementNode[]>();
  for (const el of uncovered) push(byComponent, el.component, el);

  for (const componentId of [...byComponent.keys()].sort()) {
    const els = byComponent.get(componentId)!;
    const overlay = idx.overlayRootOf.get(componentId) ?? null;
    const home = homeRouteOfCluster(componentId, overlay);
    if (!home) {
      // A route-scoped run cannot attribute a route-less element to the scope,
      // so it is out of scope rather than silently in it.
      if (!filters.length) routeless.push(...els);
      continue;
    }
    if (!routeAllowed(home)) continue;

    const healthy: ElementNode[] = [];
    for (const el of els) {
      if (isWeakLocator(el)) push(weakByCluster, clusterKey(home, overlay, componentId), el);
      else healthy.push(el);
    }
    if (!healthy.length) continue;

    // Only an opener that lives on the home route can be the precondition step
    // for it — the same overlay is often opened from several screens.
    const openers = ((overlay ? idx.openersByComponent.get(overlay) : undefined) ?? [])
      .slice()
      .sort();
    const onHome = openers.filter((id) => idx.elementById.get(id)?.hints.routes.includes(home));
    clusters.push({
      route: home,
      routeId: idx.routeByUrlPath.get(home)?.id ?? null,
      overlayComponentId: overlay,
      openerElementId: (onHome.length ? onHome : openers)[0] ?? null,
      openerAlternatives: (onHome.length ? onHome : openers).slice(1),
      componentId,
      elements: healthy,
    });
  }

  // Deterministic element order inside a cluster: form controls first, then
  // submits, then everything else — each group in scan (source) order, which
  // is the closest thing to DOM order the graph offers.
  const kindRank = (el: ElementNode): number => {
    if (isFormControl(el)) return 0;
    if (isSubmitish(el)) return 1;
    if (TABLE_ROLES.has(el.role ?? "")) return 3;
    return 2;
  };
  const sortElements = (els: ElementNode[]): ElementNode[] =>
    els
      .slice()
      .sort(
        (a, b) =>
          kindRank(a) - kindRank(b) || (idx.order.get(a.id) ?? 0) - (idx.order.get(b.id) ?? 0),
      );

  clusters.sort(
    (a, b) =>
      (a.route ?? "").localeCompare(b.route ?? "") ||
      (a.overlayComponentId ?? "").localeCompare(b.overlayComponentId ?? "") ||
      a.componentId.localeCompare(b.componentId),
  );

  interface Draft {
    target: BacklogTarget;
    elements: ElementNode[];
    cluster: Cluster;
    clusterCovered: ElementNode[];
    guards: GuardNode[];
    oversizedAtom: boolean;
    maintenanceSpec?: QalcSpec;
    /**
     * Ids a hold on this draft may be recorded under besides its own: a
     * coverage chunk's pre-suffix base (a held spec owns the base, so the
     * same cluster comes back as `<base>-2`), a maintenance target's declared packet.
     */
    holdIds?: string[];
  }
  const drafts: Draft[] = [];

  const clusterCoveredElements = (cluster: Cluster): ElementNode[] => {
    const siblings = idx.elementsByComponent.get(cluster.componentId) ?? [];
    return siblings.filter((e) => coveredIds.has(e.id));
  };

  const guardsFor = (routeId: string | null): GuardNode[] =>
    routeId ? (idx.guardsByRoute.get(routeId) ?? []).slice().sort((a, b) => a.id.localeCompare(b.id)) : [];

  for (const cluster of clusters) {
    const sorted = sortElements(cluster.elements);
    const chunks = chunkElements(sorted, options.maxElementsPerPacket);
    const comp = idx.components.get(cluster.componentId);
    const compSlug = slugify(comp?.label ?? cluster.componentId.split("#").pop() ?? "cluster");
    const rSlug = routeSlug(cluster.route ?? "", idx.basename);

    chunks.forEach((chunk, i) => {
      const base = `${appShort}.${rSlug}.${compSlug}${chunks.length > 1 ? `-${i + 1}` : ""}`;
      const id = uniqueId(base);
      const els = chunk.chunk;
      const tier = tierOf(els);
      const guards = guardsFor(cluster.routeId);
      const oversized = chunk.atom && els.length > options.maxElementsPerPacket;
      const target: BacklogTarget = {
        id,
        lane: "coverage",
        tier,
        rank: 0,
        rankReasons: [],
        score: 0,
        route: cluster.route,
        routeId: cluster.routeId,
        cluster: {
          kind: cluster.overlayComponentId ? "overlay" : "route",
          componentIds: [cluster.componentId],
          componentLabels: [comp?.label ?? cluster.componentId.split("#").pop() ?? "?"],
          overlayComponentId: cluster.overlayComponentId,
          openerElementId: cluster.openerElementId,
          openerAlternatives: cluster.openerAlternatives ?? [],
        },
        elementCount: els.length,
        elements: elementRefs(els),
        locatorHealth: healthTally(els),
        blocked: null,
        blockedBy: [],
        specFile: specFileFor(id),
        packet: `packets/${id}.md`,
        packetHash: null,
      };
      drafts.push({
        target,
        elements: els,
        cluster,
        clusterCovered: clusterCoveredElements(cluster),
        guards,
        oversizedAtom: oversized,
        holdIds: [base],
      });
      // `base` too: a spec declaring it is still live even when the new
      // target was renamed away from its file.
      liveTargetIds.add(id);
      liveTargetIds.add(base);
    });
  }

  // -- blocked: locators ---------------------------------------------------

  for (const [key, els] of [...weakByCluster.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [route, overlay, componentId] = key.split("\u0000");
    const comp = idx.components.get(componentId);
    const compSlug = slugify(comp?.label ?? componentId.split("#").pop() ?? "cluster");
    const id = uniqueId(`${appShort}.${routeSlug(route, idx.basename)}.${compSlug}.blocked-locators`);
    const sorted = sortElements(els);
    const cluster: Cluster = {
      route,
      routeId: idx.routeByUrlPath.get(route)?.id ?? null,
      overlayComponentId: overlay === "<route>" ? null : overlay,
      openerElementId: null,
      componentId,
      elements: sorted,
    };
    const target: BacklogTarget = {
      id,
      lane: "coverage",
      tier: tierOf(sorted),
      rank: 0,
      rankReasons: [],
      score: 0,
      route,
      routeId: cluster.routeId,
      cluster: {
        kind: cluster.overlayComponentId ? "overlay" : "route",
        componentIds: [componentId],
        componentLabels: [comp?.label ?? componentId.split("#").pop() ?? "?"],
        overlayComponentId: cluster.overlayComponentId,
        openerElementId: null,
      },
      elementCount: sorted.length,
      elements: elementRefs(sorted),
      locatorHealth: healthTally(sorted),
      blocked: "locators",
      blockedBy: [
        ...new Set(sorted.map((e) => `needs-testid:${e.hints.suggestedTestId ?? "unnamed"}`)),
      ].sort(),
      specFile: specFileFor(id),
      packet: null,
      packetHash: null,
    };
    drafts.push({
      target,
      elements: sorted,
      cluster,
      clusterCovered: clusterCoveredElements(cluster),
      guards: guardsFor(cluster.routeId),
      oversizedAtom: false,
    });
  }

  // -- blocked: unreachable (kit review G10) -------------------------------

  const routelessByComponent = new Map<string, ElementNode[]>();
  for (const el of routeless) push(routelessByComponent, el.component, el);
  for (const [componentId, els] of [...routelessByComponent.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const comp = idx.components.get(componentId);
    const compSlug = slugify(comp?.label ?? componentId.split("#").pop() ?? "cluster");
    const id = uniqueId(`${appShort}.unrouted.${compSlug}`);
    const sorted = sortElements(els);
    const cluster: Cluster = {
      route: null,
      routeId: null,
      overlayComponentId: idx.overlayRootOf.get(componentId) ?? null,
      openerElementId: null,
      componentId,
      elements: sorted,
    };
    drafts.push({
      target: {
        id,
        lane: "coverage",
        tier: tierOf(sorted),
        rank: 0,
        rankReasons: [],
        score: 0,
        route: null,
        routeId: null,
        cluster: {
          kind: "unrouted",
          componentIds: [componentId],
          componentLabels: [comp?.label ?? componentId.split("#").pop() ?? "?"],
          overlayComponentId: cluster.overlayComponentId,
          openerElementId: null,
        },
        elementCount: sorted.length,
        elements: elementRefs(sorted),
        locatorHealth: healthTally(sorted),
        blocked: "unreachable",
        blockedBy: ["no-route: no starting URL is derivable from the graph (kit review G10)"],
        specFile: specFileFor(id),
        packet: null,
        packetHash: null,
      },
      elements: sorted,
      cluster,
      clusterCovered: clusterCoveredElements(cluster),
      guards: [],
      oversizedAtom: false,
    });
  }

  // -- maintenance drafts (built last so they can cross-link live targets) --

  for (const draft of maintenanceDrafts) {
    const declared = draft.spec.packet;
    const id = declared && declared.length ? declared : `${appShort}.spec.${slugify(path.basename(draft.spec.file, ".spec.ts"))}`;
    const driftReasons: string[] = [];
    if (draft.orphaned.length) driftReasons.push(`orphaned-locator-keys:${draft.orphaned.length}`);
    if (draft.spec.graphHash && draft.spec.graphHash !== options.graphHash)
      driftReasons.push("graph-hash-changed");
    if (declared && !liveTargetIds.has(declared) && !draft.orphaned.length)
      driftReasons.push("declared-target-not-in-this-run");
    // Drift is only *declared* when the join actually broke; a changed graph
    // hash alone happens on every re-scan and would make every spec a target.
    const forced = (options.maintain ?? []).some(
      (f) => f.replace(/\\/g, "/").replace(/^\.\//, "") === draft.spec.file,
    );
    if (forced) driftReasons.push("maintain-requested");
    const drifted =
      forced ||
      draft.orphaned.length > 0 ||
      (declared !== null && !liveTargetIds.has(declared) && draft.elements.length === 0);
    if (!drifted) continue;

    const els = draft.elements;
    const route = draft.route;
    const cluster: Cluster = {
      route,
      routeId: route ? idx.routeByUrlPath.get(route)?.id ?? null : null,
      overlayComponentId: null,
      openerElementId: null,
      componentId: els[0]?.component ?? "",
      elements: els,
    };
    const capped = sortElements(els).slice(0, options.maxElementsPerPacket);
    // One id for both the target and its packet file. The packet path used to
    // take the pre-suffix id, so a maintenance target renamed `…-2` wrote over
    // the coverage packet of the same name.
    const targetId = claimSpecId(id);
    drafts.push({
      target: {
        id: targetId,
        lane: "maintenance",
        tier: tierOf(els.length ? els : capped),
        rank: 0,
        rankReasons: [],
        score: 0,
        route,
        routeId: cluster.routeId,
        cluster: {
          kind: "route",
          componentIds: [...new Set(els.map((e) => e.component))].sort(),
          componentLabels: [
            ...new Set(els.map((e) => idx.components.get(e.component)?.label ?? "?")),
          ].sort(),
          overlayComponentId: null,
          openerElementId: null,
        },
        elementCount: capped.length,
        elements: elementRefs(sortElements(els)),
        locatorHealth: healthTally(capped),
        blocked: null,
        blockedBy: [],
        specFile: draft.spec.file,
        packet: `packets/${targetId}.md`,
        packetHash: null,
        maintenance: {
          specFile: draft.spec.file,
          specVersion: draft.spec.specVersion,
          declaredPacket: draft.spec.packet,
          declaredGraphHash: draft.spec.graphHash,
          declaredPacketHash: draft.spec.packetHash,
          orphanedKeys: draft.orphaned,
          liveKeys: draft.live,
          driftReasons,
        },
      },
      elements: capped,
      cluster,
      clusterCovered: clusterCoveredElements(cluster),
      guards: guardsFor(cluster.routeId),
      oversizedAtom: false,
      maintenanceSpec: draft.spec,
      holdIds: [id],
    });
  }

  // -- held on bug (decision 66) -------------------------------------------
  // A held target's spec caught a confirmed bug: it is never re-offered as
  // coverage work nor redesigned as maintenance. It takes the blocked band
  // (ranked last, `blockedBy: held-on-bug: ISSUE-n`) and, like every blocked
  // target, no packet — rewriting it would break the packet-hash its spec
  // carries, and the spec is re-executed every run with no agents.

  const held = options.held ?? new Map<string, { issue: string }>();
  for (const d of drafts) {
    if (d.target.blocked) continue;
    const h = [d.target.id, ...(d.holdIds ?? [])].map((x) => held.get(x)).find(Boolean);
    if (!h) continue;
    d.target.blocked = "held-on-bug";
    d.target.blockedBy = [...d.target.blockedBy, heldBlockedBy(h.issue)];
    d.target.packet = null;
  }

  // -- score, order, rank --------------------------------------------------

  for (const d of drafts) {
    d.target.apiIds = [...new Set(d.elements.flatMap((e) => e.effects.api))].sort();
    d.target.onMountApiIds = onMountApiIdsOf(idx, d.target);
    const javaOnlyDiscounted = d.elements.filter((e) => discountedIds.has(e.id)).map((e) => e.id);
    const scored = scoreTarget({
      lane: d.target.lane,
      tier: d.target.tier,
      elements: d.elements,
      cluster: d.cluster,
      guards: d.guards,
      byElement,
      clusterCovered: d.clusterCovered,
      javaOnlyDiscounted,
      blocked: d.target.blocked,
      oversizedAtom: d.oversizedAtom,
      drift: d.target.maintenance
        ? {
            orphanedKeys: d.target.maintenance.orphanedKeys.length,
            staleGraphHash: d.target.maintenance.driftReasons.includes("graph-hash-changed"),
          }
        : undefined,
    });
    d.target.score = scored.score;
    d.target.rankReasons = scored.reasons;
  }

  const order = options.selectionOrder.length ? options.selectionOrder : CLASS_ORDER_DEFAULT;
  const classIndex = (t: BacklogTarget): number => {
    if (t.blocked) return 900 + (t.blocked === "locators" ? 0 : t.blocked === "unreachable" ? 1 : 2);
    const i = order.indexOf(classOf(t));
    return i === -1 ? order.length : i;
  };
  drafts.sort(
    (a, b) =>
      classIndex(a.target) - classIndex(b.target) ||
      b.target.score - a.target.score ||
      a.target.id.localeCompare(b.target.id),
  );
  drafts.forEach((d, i) => {
    d.target.rank = i + 1;
    targets.push(d.target);
  });

  // Cross-link: which target owns a given element, so an overlay packet can
  // name the packet that covers its opener.
  const targetByElement = new Map<string, string>();
  for (const d of drafts)
    for (const el of d.elements) if (!targetByElement.has(el.id)) targetByElement.set(el.id, d.target.id);

  const backlog: Backlog = {
    generatedAt: new Date().toISOString(),
    app: idx.app,
    appShort,
    graphHash: options.graphHash,
    coverageHash: options.coverageHash,
    coverageGraphHash: coverage.graphHash,
    graphMatchesCoverage: coverage.graphHash === options.graphHash,
    options: {
      excludeJavaOnly: options.excludeJavaOnly,
      routeFilter: options.routeFilter,
      maxElementsPerPacket: options.maxElementsPerPacket,
      specDir: options.specDir,
      configPath: input.configPath,
      selectionOrder: order,
    },
    totals: {
      elements: idx.elements.length,
      covered: coveredIds.size,
      uncoveredPrimary: uncovered.length,
      uncoveredCritical: uncoveredCritical.length,
      javaOnlyCredited: javaOnlyIds.size,
      javaOnlyDiscounted: discountedIds.size,
      routelessUncovered: routeless.length,
      weakLocatorUncovered: [...weakByCluster.values()].reduce((n, l) => n + l.length, 0),
    },
    lanes: {
      maintenance: targets.filter((t) => t.lane === "maintenance").length,
      coverage: targets.filter((t) => t.lane === "coverage").length,
    },
    blocked: {
      locators: targets.filter((t) => t.blocked === "locators").length,
      unreachable: targets.filter((t) => t.blocked === "unreachable").length,
      "held-on-bug": targets.filter((t) => t.blocked === "held-on-bug").length,
    },
    packets: targets.filter((t) => t.packet).length,
    held: [],
    targets,
    warnings,
  };

  // Packets are rendered by the caller (they need the index); stash the draft
  // context on the returned index for renderPacket.
  (idx as GraphIndex & { drafts?: Draft[]; targetByElement?: Map<string, string> }).drafts = drafts;
  (idx as GraphIndex & { targetByElement?: Map<string, string> }).targetByElement = targetByElement;

  return { backlog, index: idx };
}

// ==========================================================================
// Packet rendering
// ==========================================================================

export interface PacketContext {
  index: GraphIndex;
  backlog: Backlog;
  coverage: CoverageReport;
  appCfg: AppConfig | null;
  options: BacklogOptions;
  specs: SpecCorpus;
  /** target id -> elements, resolved from the backlog. */
  elementsOf: (target: BacklogTarget) => ElementNode[];
  /** element id -> the target that covers it, for cross-links. */
  targetByElement: Map<string, string>;
  /**
   * Backend contracts from `<qa-out>/api-contracts/` (decision 64), keyed by
   * `contractKey(apiId)`. Absent or empty: every API row stays inferred.
   */
  contracts?: Map<string, ContractRef>;
  /**
   * Decision 66: the §5.8 confirm feedback for a maintenance target — the
   * source-blind oracle judge's finding and the assertions to keep
   * (`confirmFeedback`, maintenance.ts). Absent or null: no block.
   */
  confirmFeedback?: (target: string) => string[] | null;
  /**
   * Decision 68: the `keep` line for a held target whose packet changed but whose recorded oracle
   * rows still stand (`heldKeepFeedback`, maintenance.ts). Absent or null: no block.
   */
  heldKeepFeedback?: (target: string) => string[] | null;
}

const NONE = "None.";

// ==========================================================================
// Backend contracts (decision 64, G1/G2/G6/G28/G29)
// ==========================================================================

/** One contract file as the packet producer sees it. */
export interface ContractRef {
  apiId: string;
  slug: string;
  /** qa-dir-relative: `api-contracts/<slug>.md`. */
  file: string;
  /** The stamped `contract-hash`, or null when never stamped. */
  hash: string | null;
  /** Usable = parses cleanly, is stamped, and the body still matches the stamp. */
  usable: boolean;
  /** Why it is not usable; null when it is. */
  problem: string | null;
  contract: ParsedContract;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Join key between a graph api id and a contract's `api-id`: method + path,
 * leading/trailing slashes dropped, every path parameter collapsed to `:`.
 * The graph writes `smServiceApi/api/x` (no leading slash) and `:id`; a
 * contract may write `/smServiceApi/api/x` and `{userId}` — the same endpoint.
 */
export function contractKey(apiId: string): string {
  const m = /^api:([A-Za-z]+):(.*)$/.exec(apiId);
  if (!m) return apiId;
  const p = m[2]
    .split("?")[0]
    .replace(/^\/+|\/+$/g, "")
    .replace(/\$\{[^}]*\}/g, ":")
    .replace(/\{[^}]*\}/g, ":")
    .replace(/:\w+/g, ":");
  return `${m[1].toUpperCase()}:${p}`;
}

/** Build the contract index from already-read files (pure; the CLI reads the dir). */
export function indexContracts(files: { name: string; text: string }[]): Map<string, ContractRef> {
  const out = new Map<string, ContractRef>();
  for (const f of files.slice().sort((a, b) => a.name.localeCompare(b.name))) {
    const c = parseContract(f.text, f.name);
    if (!c.apiId) continue; // cannot be joined to any endpoint
    const stale = c.contractHash !== null && c.contractHash !== contractBodyHash(f.text);
    const problem = c.problems.length
      ? c.problems.join("; ")
      : !c.contractHash
        ? "never stamped — run `ui:api-contracts --stamp`"
        : stale
          ? "body changed since it was stamped — run `ui:api-contracts --stamp`"
          : null;
    const key = contractKey(c.apiId);
    if (out.has(key)) continue; // first file (sorted) wins; deterministic
    out.set(key, {
      apiId: c.apiId,
      slug: c.slug,
      file: `api-contracts/${f.name.replace(/\\/g, "/").split("/").pop()}`,
      hash: c.contractHash,
      usable: problem === null,
      problem,
      contract: c,
    });
  }
  return out;
}

/** Read `<qaDir>/api-contracts/*.md`. Missing dir = no contracts. */
export function readContracts(qaDir: string): Map<string, ContractRef> {
  const dir = path.join(qaDir, "api-contracts");
  if (!fs.existsSync(dir)) return new Map();
  return indexContracts(
    fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((name) => ({ name, text: fs.readFileSync(path.join(dir, name), "utf8") })),
  );
}

function contractFor(ctx: PacketContext, apiId: string): ContractRef | null {
  return ctx.contracts?.get(contractKey(apiId)) ?? null;
}

const apiMethodOf = (apiId: string): string => (/^api:([A-Za-z]+):/.exec(apiId)?.[1] ?? "").toUpperCase();
const apiPathOf = (apiId: string): string => (/^api:[A-Za-z]+:(.*)$/.exec(apiId)?.[1] ?? apiId);

/** Path segments with parameters removed from the END — the resource a path names. */
function pathSegs(apiPath: string): string[] {
  const segs = apiPath
    .split("?")[0]
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .filter(Boolean);
  while (segs.length && /^[:{$]/.test(segs[segs.length - 1])) segs.pop();
  return segs;
}

/**
 * An RPC-style action segment (`Create`, `GetUsers`, `DeleteDepartment`):
 * a verb followed by the end or an upper-case letter, so `Addresses` is not
 * `Add`. Case-sensitive on purpose — the camel-case boundary is the evidence.
 */
const RPC_VERB_RE =
  /^(?:[Cc]reate|[Aa]dd|[Ss]ave|[Ii]nsert|[Nn]ew|[Mm]odify|[Uu]pdate|[Ee]dit|[Dd]elete|[Rr]emove|[Gg]et|[Ll]ist|[Aa]ll)(?:[A-Z_].*)?$/;
const CREATE_VERB_RE = /^(?:[Cc]reate|[Aa]dd|[Ss]ave|[Ii]nsert|[Nn]ew)([A-Z_].*)?$/;

/**
 * The resource a path addresses: trailing parameters dropped, and on an RPC
 * path the action segment too — so `POST /api/templates`, `GET
 * /api/templates/:id` and `POST .../usergroup/Create`, `GET
 * .../usergroup/GetActualUserGroups` pair up as one resource each.
 */
function resourceBase(apiPath: string): string {
  const segs = pathSegs(apiPath);
  if (segs.length > 1 && RPC_VERB_RE.test(segs[segs.length - 1])) segs.pop();
  return segs.join("/").toLowerCase();
}

/** The resource a create endpoint makes, or null when the path is not a create. */
function createdResource(apiPath: string): string | null {
  const segs = pathSegs(apiPath);
  const last = segs[segs.length - 1] ?? "";
  const m = CREATE_VERB_RE.exec(last);
  if (m) return (m[1] ?? segs[segs.length - 2] ?? "") || null; // `CreateDepartment` → Department
  return RPC_VERB_RE.test(last) || !last ? null : last; // REST: `POST /api/templates`
}

const normRes = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Request field list: required fields first (schema order), then the rest. */
function requestFields(schema: JsonSchema | null): string {
  if (!schema) return "no request body stated";
  const obj =
    schema["type"] === "array" && schema["items"] && typeof schema["items"] === "object"
      ? (schema["items"] as JsonSchema)
      : schema;
  const props = obj["properties"];
  if (!props || typeof props !== "object") return "request schema names no top-level fields — assert none";
  const names = Object.keys(props as Record<string, unknown>);
  const required = ((obj["required"] as string[] | undefined) ?? []).filter((r) => names.includes(r));
  const rest = names.filter((n) => !required.includes(n));
  const list = [...required.map((n) => `\`${n}\` (required)`), ...rest.map((n) => `\`${n}\``)];
  return `${obj === schema ? "" : "array of "}${list.join(", ") || "none"}`;
}

/** Every `enum` a response schema states, with where (G12). */
export function contractEnums(schema: JsonSchema | null | undefined, at = "$"): { at: string; values: unknown[] }[] {
  const out: { at: string; values: unknown[] }[] = [];
  if (!schema || typeof schema !== "object") return out;
  if (Array.isArray(schema["enum"])) out.push({ at, values: schema["enum"] as unknown[] });
  const props = schema["properties"];
  if (props && typeof props === "object")
    for (const [k, v] of Object.entries(props as Record<string, JsonSchema>)) out.push(...contractEnums(v, `${at}.${k}`));
  if (schema["items"] && typeof schema["items"] === "object") out.push(...contractEnums(schema["items"] as JsonSchema, `${at}[]`));
  for (const key of ["allOf", "anyOf", "oneOf"])
    if (Array.isArray(schema[key])) (schema[key] as JsonSchema[]).forEach((s) => out.push(...contractEnums(s, at)));
  return out;
}

/** The success response a read/enum is taken from: the lowest 2xx stated. */
function successSchema(c: ParsedContract): JsonSchema | null {
  const ok = Object.keys(c.responses).filter((s) => /^2\d\d$/.test(s)).sort()[0];
  return ok ? c.responses[ok] : null;
}

/** `METHOD path` for a contract: the graph's own spelling when the endpoint is in the graph. */
function refLabel(idx: GraphIndex, ref: ContractRef): string {
  const key = contractKey(ref.apiId);
  for (const a of idx.apis.values()) if (contractKey(a.id) === key) return apiLabel(idx, a.id);
  return `${apiMethodOf(ref.apiId)} ${apiPathOf(ref.apiId)}`;
}

const contractCite = (ref: ContractRef): string => `\`${ref.file}\` @ \`${ref.hash}\``;

// ==========================================================================
// Packet analysis — every §5.4/§5.5 fact the body AND the frontmatter need,
// computed once from the same inputs so the two can never disagree.
// ==========================================================================

type ApiGrade = "contract-stated" | "inferred" | "mutation-not-permitted";

interface ApiRow {
  apiId: string;
  label: string;
  mutating: boolean;
  grade: ApiGrade;
  /** Usable contract, or null. */
  contract: ContractRef | null;
  /** A contract file exists for the endpoint but cannot be used. */
  unusable: ContractRef | null;
  triggeredBy: string[];
  readBack: ContractRef | null;
}

interface HeadingRow {
  row: ContentRow;
  component: string;
  depth: number;
}

export interface PacketAnalysis {
  apiRows: ApiRow[];
  onMountApiIds: string[];
  headings: HeadingRow[];
  headingsMore: number;
  settle: string[];
  toasts: string[];
  navs: string[];
  opens: string[];
  closes: string[];
  errCopy: string[];
  emptyCopy: string[];
  validations: string[];
  /** Angular show/hide: which click makes which gated block appear or disappear, with witnesses. */
  visibility: string[];
  /** Click-handler service calls, labelled with the request each issues where known. */
  serviceCalls: string[];
  /** The same service calls, unlabelled (`Svc.method`), for verb matching. */
  serviceCallsRaw: string[];
  deniedRoleRows: string[];
  gaps: string[];
  /** Contracts the body cites, by api id (sorted when emitted). */
  cited: Map<string, ContractRef>;
}

const DROPDOWN_KINDS = new Set(["select-trigger", "multiselect-trigger", "combobox", "native-select"]);
const GRID_ROLES = new Set(["columnheader", "row", "cell", "gridcell"]);
const HEADING_CAP = 8;
/** RENDERS hops searched for headings. Deeper children are usually switched
 *  panes (a RENDERS edge carries no render condition), so their headings stop
 *  proving which screen mounted. */
const HEADING_DEPTH = 2;

/** Components a route renders: ROUTE_RENDERS edges, plus the label join. */
function routeComponents(idx: GraphIndex, routeId: string | null): string[] {
  if (!routeId) return [];
  return [...new Set([...(idx.routeRenders.get(routeId) ?? []), ...componentsOfRoute(idx, routeId)])].sort();
}

function onMountApiIdsOf(idx: GraphIndex, t: BacklogTarget): string[] {
  const out = new Set<string>();
  for (const c of new Set([...t.cluster.componentIds, ...routeComponents(idx, t.routeId)]))
    for (const a of idx.fetchesOnMount.get(c) ?? []) out.add(a);
  return [...out].sort();
}

/**
 * The components visible on the surface a packet covers, with their RENDERS
 * depth. An overlay packet's surface is the overlay's own subtree; a route
 * packet's is the route's tree. Other overlays are not on screen until
 * opened, so their subtrees are skipped.
 */
function surfaceComponents(idx: GraphIndex, t: BacklogTarget): { id: string; depth: number }[] {
  const roots = t.cluster.overlayComponentId
    ? [t.cluster.overlayComponentId]
    : [...new Set([...routeComponents(idx, t.routeId), ...t.cluster.componentIds])].sort();
  const seen = new Map<string, number>();
  const queue = roots.map((id) => ({ id, depth: 0 }));
  while (queue.length) {
    const { id, depth } = queue.shift()!;
    if (seen.has(id)) continue;
    seen.set(id, depth);
    if (depth >= HEADING_DEPTH) continue;
    for (const child of (idx.renders.get(id) ?? []).slice().sort())
      if (!idx.openersByComponent.has(child) && !seen.has(child)) queue.push({ id: child, depth: depth + 1 });
  }
  return [...seen.entries()]
    .map(([id, depth]) => ({ id, depth }))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
}

export function analyzePacket(t: BacklogTarget, ctx: PacketContext): PacketAnalysis {
  const idx = ctx.index;
  const els = ctx.elementsOf(t);
  const cited = new Map<string, ContractRef>();
  const cite = (ref: ContractRef) => cited.set(ref.apiId, ref);

  // -- API rows ------------------------------------------------------------
  const triggered = new Map<string, string[]>();
  for (const e of els) for (const a of e.effects.api) push(triggered, a, e.id);
  const allContracts = [...(ctx.contracts?.values() ?? [])].filter((c) => c.usable);
  const apiRows: ApiRow[] = [...triggered.keys()]
    .map((apiId) => {
      const found = contractFor(ctx, apiId);
      const contract = found?.usable ? found : null;
      const method = (idx.apis.get(apiId)?.method ?? apiMethodOf(apiId)).toUpperCase();
      // A backend-declared read that uses POST (`mutates: false`) is not a mutation.
      const mutating = MUTATING_METHODS.has(method) && contract?.contract.mutates !== false;
      const grade: ApiGrade =
        mutating && !contract?.contract.cleanup ? "mutation-not-permitted" : contract ? "contract-stated" : "inferred";
      let readBack: ContractRef | null = null;
      if (contract && mutating && grade === "contract-stated") {
        const base = resourceBase(apiPathOf(contract.apiId));
        readBack =
          allContracts
            .filter((c) => apiMethodOf(c.apiId) === "GET" && resourceBase(apiPathOf(c.apiId)) === base)
            .sort((a, b) => a.apiId.localeCompare(b.apiId))[0] ?? null;
      }
      return {
        apiId,
        label: apiLabel(idx, apiId),
        mutating,
        grade,
        contract,
        unusable: found && !found.usable ? found : null,
        triggeredBy: (triggered.get(apiId) ?? []).slice().sort(),
        readBack,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label) || a.apiId.localeCompare(b.apiId));
  for (const r of apiRows) {
    if (r.contract) cite(r.contract);
    if (r.readBack) cite(r.readBack);
  }

  // -- the observable outcomes (unchanged sources) --------------------------
  const settle = [...new Set(els.flatMap((e) => e.hints.settleOn.map(sanitize)))].sort();
  const toasts = [...new Set(els.flatMap((e) => e.effects.toasts.map((x) => toastLine(x))))].sort();
  const navs = [...new Set(els.flatMap((e) => e.effects.navigatesTo.map((n) => navLabel(idx, n))))].sort();
  const opens = [...new Set(els.flatMap((e) => e.effects.opens.map((o) => componentLabel(idx, o))))].sort();
  const closes = els.filter((e) => e.effects.closesOverlay).map((e) => e.id);
  const errCopy = [...new Set(els.flatMap((e) => e.hints.assertOn.error.map(sanitize)))].filter(Boolean).sort();
  const emptyCopy = [...new Set(els.flatMap((e) => e.hints.assertOn.empty.map(sanitize)))].filter(Boolean).sort();
  const validations = [...new Set(els.flatMap((e) => e.validation.map((v) => line(sanitize(v), 160))))].sort();

  // -- show/hide (Angular) ---------------------------------------------------
  // Which element makes which gated block appear / disappear. The elements
  // behind a gate are named by locator where they are in this packet.
  const locOf = (id: string) => idx.elementById.get(id)?.locators[0]?.expression ?? id;
  // A witness has to be observable. A native `<option>` inside a closed
  // `<select>` has no box, so Playwright never calls it visible; a bare
  // `getByRole('button')` or a CSS-class locator matches half the page. Both
  // used to lead these lists and were handed to designers as proof of a
  // reveal. They are dropped; when none is left the packet says so.
  const usable = (id: string): boolean => {
    const n = idx.elementById.get(id);
    const expr = locOf(id);
    if (n?.tag === "option") return false;
    return !/^page\.getByRole\('[\w-]+'\)$/.test(expr) && !/^page\.locator\(/.test(expr);
  };
  // A witness behind a gate of its own that the click does not set (the
  // create-secret environment dropdown's `!envLocked`) can stay hidden when
  // the click works. Such witnesses go after the clean ones, and say which
  // gate they also need.
  const extraGates = (id: string, gate: string, opener: ElementNode): string[] => {
    const own = idx.elementById.get(id)?.visibility.gates ?? [];
    const openerGates = new Set(opener.visibility.gates);
    return own.filter((g) => g !== gate && !openerGates.has(g));
  };
  const witnesses = (ids: string[], gate: string, opener: ElementNode): string => {
    const good = ids.filter(usable);
    // No usable witness: say so. Listing the generic ones anyway handed designers
    // `getByRole('button')` as "the" witness, which matches half the page.
    if (!good.length)
      return `no usable witness (${ids.length} element(s) behind the gate, all native <option> or generic locators) — use the clicked control's own disappearance (dismiss oracle) or raise a question`;
    const pool = good;
    // A witness inside an *ngFor renders once per data row, so with zero rows
    // it is absent however well the click worked (the create-secret metadata
    // row's Type dropdown). It is as unreliable as an extra gate.
    const rowish = (x: string) => !!idx.elementById.get(x)?.visibility.repeated && !opener.visibility.repeated;
    const clean = pool.filter((x) => !extraGates(x, gate, opener).length && !rowish(x));
    const ordered = [...clean, ...pool.filter((x) => !clean.includes(x))];
    // Designers need the whole usable set to pick a witness whose extra gates they can
    // satisfy; four was too few ("… 15 in all" left the result-view witness out).
    const pick = ordered.slice(0, 12);
    const rest = ids.length - pick.length;
    const shown = pick.map((x) => {
      const extra = extraGates(x, gate, opener);
      const notes = [
        ...(extra.length ? [`also needs ${extra.map((g) => `\`${sanitize(g)}\``).join(" and ")}`] : []),
        ...(rowish(x) ? ["repeats per data row — absent when there are no rows"] : []),
      ];
      return `\`${locOf(x)}\`${notes.length ? ` (${notes.join("; ")})` : ""}`;
    });
    return `${shown.join(", ")}${rest > 0 ? `, … (${ids.length} in all${good.length < ids.length ? `; ${ids.length - good.length} not usable as witnesses: native <option> / generic locators` : ""})` : ""}`;
  };
  const visibility = [
    ...new Set(
      els.flatMap((e) => [
        ...(e.effects.reveals ?? []).map(
          (r) =>
            `clicking \`${e.locators[0]?.expression ?? e.id}\` makes \`${sanitize(r.gate)}\` true → visible: ${witnesses(r.elements, r.gate, e)}`,
        ),
        ...(e.effects.hides ?? []).map(
          (r) =>
            `clicking \`${e.locators[0]?.expression ?? e.id}\` makes \`${sanitize(r.gate)}\` false → hidden: ${witnesses(r.elements, r.gate, e)}`,
        ),
      ]),
    ),
  ].sort();
  const serviceCallsRaw = [...new Set(els.flatMap((e) => e.effects.calls ?? []))].sort();
  const serviceCalls = [...new Set(serviceCallsRaw.map((c) => sanitize(serviceCallLabel(idx, c))))].sort();

  // -- page headings (G4) ----------------------------------------------------
  const allHeadings: HeadingRow[] = [];
  const seenHeading = new Set<string>();
  for (const { id, depth } of surfaceComponents(idx, t))
    for (const row of (idx.components.get(id)?.content ?? []).filter((r) => r.role === "heading")) {
      const k = `${row.level ?? "-"}|${row.name ?? `~${row.expression ?? ""}`}|${row.gates.join("&")}`;
      if (seenHeading.has(k)) continue;
      seenHeading.add(k);
      allHeadings.push({ row, component: id, depth });
    }
  // The surface's own components first, static names before computed ones
  // (a static name is the oracle), then component and line.
  allHeadings.sort(
    (a, b) =>
      a.depth - b.depth ||
      Number(a.row.name === null) - Number(b.row.name === null) ||
      a.component.localeCompare(b.component) ||
      a.row.line - b.row.line,
  );
  const headings = allHeadings.slice(0, HEADING_CAP);

  // -- denied-role rows (G27) ------------------------------------------------
  const roles = Object.entries(ctx.appCfg?.roles ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const permMapped = roles.some(([, r]) => r.permissions !== undefined);
  const guards = t.routeId ? (idx.guardsByRoute.get(t.routeId) ?? []).slice().sort((a, b) => a.id.localeCompare(b.id)) : [];
  const deniedRoleRows: string[] = [];
  const gaps: string[] = [];
  for (const g of guards.filter((x) => x.permission)) {
    const perm = g.permission!;
    if (!permMapped) {
      gaps.push(
        `Denied-role rows for guard \`${g.label}\` (permission \`${perm}\`) need a permission map — qa-pipeline.config gives no role \`roles.<r>.permissions\`, so which role must be refused is unknown. Declared gap (G27); it closes when the config maps permissions for a second role (G23).`,
      );
      continue;
    }
    const denied = roles.filter(([, r]) => !(r.permissions ?? []).includes(perm));
    if (!denied.length) {
      deniedRoleRows.push(
        `Guard \`${g.label}\`: every configured role holds \`${perm}\` — no denied-role row is possible until a role without it is configured (G23).`,
      );
      continue;
    }
    for (const [name, r] of denied)
      deniedRoleRows.push(
        `Log in as \`${name}\` (${credText(r)}), which lacks \`${perm}\`; navigate to the entry URL; expect guard \`${g.label}\` to refuse. ` +
          `The graph records no redirect target for this guard, so the landing URL is a **question** — assert at minimum that no §5.3 element is present.`,
      );
  }

  // -- oracle gaps -------------------------------------------------------------
  const validated = els.filter((e) => e.validation.length);
  if (validated.length && !errCopy.length)
    gaps.push(
      `${validated.length} element(s) declare validation rules but no error-text oracle exists for this cluster — the graph does not model non-interactable error text. Assert the observable proxy (submit stays disabled, request not sent) or raise a question; never invent an error string.`,
    );
  if (
    !settle.length &&
    !toasts.length &&
    !navs.length &&
    !opens.length &&
    !apiRows.length &&
    !visibility.length &&
    !serviceCalls.length
  )
    gaps.push(
      "No observable outcome of any kind is recorded for this cluster. Presence/enabled-state assertions are all the graph supports here; anything stronger is a question for the human.",
    );
  const contractOracles = apiRows.filter((r) => r.grade === "contract-stated");
  if (apiRows.length && !toasts.length && !navs.length && !contractOracles.length)
    gaps.push(
      "The only outcomes are inferred API calls — there is no observed UI oracle and no backend contract. Prefer `waitForResponse` plus a visible state change you can see in the app; if none exists, say so rather than asserting the request body. A contract in `api-contracts/` turns this into status + schema + contract read-back.",
    );
  const dyn = els.filter((e) => e.name.dynamic);
  if (dyn.length)
    gaps.push(
      `${dyn.length} element(s) have a runtime-computed accessible name — the locator string in §5.3 is one of several possible values (kit review R4).`,
    );
  // Per element, not per cluster: "None" was printed while half the elements had no
  // outcome at all (an emit-only Cancel, a native option, a column header).
  const silent = els.filter(
    (e) =>
      !e.effects.api.length &&
      !e.effects.navigatesTo.length &&
      !e.effects.opens.length &&
      !e.effects.toasts.length &&
      !e.effects.closesOverlay &&
      !(e.effects.reveals ?? []).length &&
      !(e.effects.hides ?? []).length &&
      !(e.effects.calls ?? []).length &&
      !e.hints.settleOn.length,
  );
  if (silent.length && silent.length < els.length)
    gaps.push(
      `${silent.length} of ${els.length} element(s) have no recorded outcome of their own: ${silent
        .slice(0, 8)
        .map((e) => `\`${e.locators[0]?.expression ?? e.id}\``)
        .join(", ")}${silent.length > 8 ? ", …" : ""}. For a dismiss/toggle control the dismiss oracle applies (qa-conventions); otherwise assert state (§5.3 states) or raise a question.`,
    );
  if (!allHeadings.some((h) => h.row.name !== null))
    gaps.push(
      allHeadings.length
        ? "Every page heading recorded on this surface is computed at runtime — there is no static heading to prove the right screen mounted. Assert a heading is present by role/level only, or use a §5.3 element's visibility as the mount check."
        : "No page heading is recorded on this surface — the cheapest proof that the right screen mounted is missing. Use the entry URL plus a §5.3 element's visibility as the mount check; never assert an invented title.",
    );

  // Contracts cited outside §5.4: URL-param create endpoints and option enums.
  for (const p of paramEntities(t.route, ctx)) if (p.create) cite(p.create);
  for (const e of els) for (const { ref } of optionContracts(idx, ctx, e)) cite(ref);

  return {
    apiRows,
    onMountApiIds: onMountApiIdsOf(idx, t),
    headings,
    headingsMore: allHeadings.length - headings.length,
    settle,
    toasts,
    navs,
    opens,
    closes,
    errCopy,
    emptyCopy,
    validations,
    visibility,
    serviceCalls,
    serviceCallsRaw,
    deniedRoleRows,
    gaps,
    cited,
  };
}

/**
 * G29: the contract-stated create endpoint for each URL parameter's resource,
 * matched by path prefix — the route's static segments before the parameter
 * (verbs such as `view`/`edit` dropped) against a POST contract's resource.
 */
const ROUTE_VERBS = new Set(["view", "modify", "edit", "clone", "detail", "details", "update", "new", "create", "manage"]);

function paramEntities(
  route: string | null,
  ctx: PacketContext,
): { param: string; create: ContractRef | null }[] {
  if (!route || !route.includes(":")) return [];
  const segs = route.split("/").filter(Boolean);
  const posts = [...(ctx.contracts?.values() ?? [])]
    .filter((c) => c.usable && apiMethodOf(c.apiId) === "POST")
    .sort((a, b) => a.apiId.localeCompare(b.apiId));
  const out: { param: string; create: ContractRef | null }[] = [];
  segs.forEach((s, i) => {
    if (!s.startsWith(":")) return;
    const before = segs.slice(0, i).filter((x) => !x.startsWith(":"));
    while (before.length && ROUTE_VERBS.has(before[before.length - 1].toLowerCase())) before.pop();
    const resource = normRes(before[before.length - 1] ?? "");
    const prefix = before.join("/").toLowerCase();
    const create =
      resource === ""
        ? null
        : posts.find((c) => {
            const made = createdResource(apiPathOf(c.apiId));
            if (made === null) return false;
            const a = normRes(made);
            const base = resourceBase(apiPathOf(c.apiId));
            return (
              a === resource ||
              `${a}s` === resource ||
              a === `${resource}s` ||
              // `usergroupmanagement` names the `UserGroup` resource; a short
              // stem (`user`) would match too much, so the stem must be 5+.
              (a.length >= 5 && resource.startsWith(a)) ||
              (prefix !== "" && (base === prefix || base.endsWith(`/${prefix}`)))
            );
          }) ?? null;
    out.push({ param: s, create });
  });
  return out;
}

/** G12: contracts of on-mount fetches that state an enum, for a dropdown without stated options. */
function optionContracts(idx: GraphIndex, ctx: PacketContext, el: ElementNode): { apiId: string; ref: ContractRef }[] {
  if (el.options?.length || !DROPDOWN_KINDS.has(el.kind) || el.kind === "native-select") return [];
  return (idx.fetchesOnMount.get(el.component) ?? [])
    .slice()
    .sort()
    .map((apiId) => ({ apiId, ref: contractFor(ctx, apiId) }))
    .filter((x): x is { apiId: string; ref: ContractRef } => !!x.ref && x.ref.usable && contractEnums(successSchema(x.ref.contract)).length > 0);
}

/** The §5.3 `options:` line (G12), or null when the element is no dropdown. */
function optionsLine(idx: GraphIndex, ctx: PacketContext, el: ElementNode): string | null {
  const q = (s: string) => `'${s.replace(/'/g, "\\'")}'`;
  if (el.options?.length) {
    const labels = el.options.map((o) => (o.label !== null ? `"${o.label}"` : `value ${o.value ?? "?"}`));
    const first = el.options.find((o) => o.label !== null)?.label;
    return (
      `${labels.join(", ")} (stated in source)` +
      (first ? ` — options are portalled: pick with the page-scoped \`page.getByRole('option', { name: ${q(first)} })\`` : "")
    );
  }
  if (!DROPDOWN_KINDS.has(el.kind) || el.kind === "native-select") return null;
  const withEnum = optionContracts(idx, ctx, el);
  if (withEnum.length)
    return withEnum
      .map(({ apiId, ref: c }) => {
        const en = contractEnums(successSchema(c.contract))
          .slice(0, 2)
          .map((x) => `${x.at} ∈ ${JSON.stringify(x.values)}`)
          .join("; ");
        return `load on mount — contract-stated enum from \`${apiLabel(idx, apiId)}\` (${contractCite(c)}): ${en}`;
      })
      .join(" · ");
  const mount = (idx.fetchesOnMount.get(el.component) ?? []).slice().sort();
  if (mount.length)
    return `not stated in source; they load at runtime (on-mount: ${mount
      .slice(0, 3)
      .map((a) => `\`${apiLabel(idx, a)}\``)
      .join(", ")}${mount.length > 3 ? ", …" : ""}) and no contract states an enum — a value to pick comes from the catalogue \`reference-data\` item or is a question, never guessed`;
  return "not stated in source — a value to pick comes from the catalogue `reference-data` item or is a question, never guessed";
}

/** G8/G15: the data-bound locator template for an element repeated per row. */
function dataBoundLine(el: ElementNode): string {
  const chain = el.scope.chain.map((c) => c.toLowerCase());
  const rowRole = chain.some((c) => /^(row|rowgroup|grid|treegrid|table)$/.test(c)) || GRID_ROLES.has(el.role ?? "")
    ? "row"
    : chain.some((c) => /^(list|listitem)$/.test(c))
      ? "listitem"
      : null;
  const scope = rowRole ? `page.getByRole('${rowRole}')` : "<row>";
  const best = el.locators[0]?.expression ?? "";
  const inner = best.replace(/^page\./, "");
  const single = /^(getBy\w+|locator)\(.*\)$/.test(inner) && !/\)\.(getBy|locator|filter|nth|first|last)/.test(inner);
  const isRow = el.role === "row";
  const template = isRow
    ? `${scope}.filter({ hasText: uid('<label>') })`
    : single
      ? `${scope}.filter({ hasText: uid('<label>') }).${inner}`
      : `${scope}.filter({ hasText: uid('<label>') }) — then the §5.3 locator inside that row`;
  return (
    `${template} — scope by the run-unique value this test created (§5.5)` +
    (rowRole ? "" : "; the graph records no container role for the repeated row, so `<row>` is the row's own role or test id — which one is a question, never a guess")
  );
}

/** G10/G11: widget notes for grid headers/cells and role-less clickables. */
function widgetLine(el: ElementNode): string | null {
  if (el.kind === "clickable")
    return "clickable — a `(click)` on a non-interactive tag: no ARIA role, so locate by visible text or test id (never `getByRole`)";
  if (el.kind === "columnheader" || el.role === "columnheader")
    return "ag-Grid column header — address with `getByRole('columnheader', { name })`; the grid's rows are virtualised (see §5.6)";
  return null;
}

/** `preconditionSteps` are already source-free in the kit; belt and braces. */
const stepText = (s: string): string => sanitize(s);

function apiLabel(idx: GraphIndex, apiId: string): string {
  const api = idx.apis.get(apiId);
  return api ? `${api.method} ${api.pathTemplate}` : apiId;
}

/**
 * `Svc.method` (a click handler's service call) -> the HTTP call(s) that method issues, matched by the
 * api node's owning function and its service file (`http-secret-lease.service.ts` <-> `SecretLeaseHttpService`).
 * Designers used to be told the path was "in that service's unit packet", which they cannot read.
 */
export function serviceCallApis(idx: GraphIndex, call: string): ApiNode[] {
  const dot = call.lastIndexOf(".");
  if (dot < 0) return [];
  const svc = call
    .slice(0, dot)
    .toLowerCase()
    .replace(/httpservice$|service$/, "")
    .replace(/^http|http$/, "")
    .replace(/[^a-z0-9]/g, "");
  const fn = call.slice(dot + 1);
  const out: ApiNode[] = [];
  for (const api of idx.apis.values()) {
    if (api.ownerFn !== fn) continue;
    const base = (api.file ?? "").split(/[\\/]/).pop() ?? "";
    const fileSvc = base
      .replace(/\.service\.ts$/, "")
      .replace(/^http-|-http$/g, "")
      .replace(/[^a-z0-9]/gi, "")
      .toLowerCase();
    if (fileSvc === svc) out.push(api);
  }
  return out;
}

export function serviceCallLabel(idx: GraphIndex, call: string): string {
  const apis = serviceCallApis(idx, call);
  return apis.length ? `${call} → ${apis.map((a) => `${a.method} ${a.pathTemplate}`).join(" | ")}` : call;
}

function navLabel(idx: GraphIndex, target: string): string {
  const byPath = idx.routeByPath.get(target);
  if (byPath) return byPath.urlPath;
  const byUrl = idx.routeByUrlPath.get(target);
  if (byUrl) return byUrl.urlPath;
  return target;
}

function componentLabel(idx: GraphIndex, id: string): string {
  return idx.components.get(id)?.label ?? id.split("#").pop() ?? id;
}

function toastLine(t: { level: string; message: string; dynamic: boolean }): string {
  const interpolated = t.dynamic || /\$\{/.test(t.message);
  const msg = sanitize(t.message);
  // A toast whose text the scanner could not read (a bound summary) must not
  // print as an empty backtick pair — that reads as "assert the empty string".
  if (!msg)
    return `(${t.level} toast; message computed at runtime — assert the toast appears with this level, never its text)`;
  return interpolated
    ? `\`${msg}\` (${t.level}; interpolated — assert a stable substring, never the whole string)`
    : `\`${msg}\` (${t.level})`;
}

/** The contracts a packet cites, sorted by api id — frontmatter `api-contracts`. */
export function citedContracts(a: PacketAnalysis): { id: string; file: string; contractHash: string }[] {
  return [...a.cited.values()]
    .sort((x, y) => x.apiId.localeCompare(y.apiId))
    .map((c) => ({ id: c.apiId, file: c.file, contractHash: c.hash ?? "" }));
}

function frontmatter(t: BacklogTarget, ctx: PacketContext, generated: string): string {
  const L: string[] = [];
  L.push("---");
  L.push(`packet: ${t.id}`);
  L.push(`app: ${ctx.backlog.app}`);
  L.push(`route: ${t.route ?? "null"}`);
  L.push(`lane: ${t.lane}`);
  L.push(`tier: ${t.tier}`);
  L.push(`rank: ${t.rank}`);
  L.push(`rank-reasons: [${t.rankReasons.join(", ")}]`);
  L.push(`generated: ${generated}`);
  L.push(`graph-hash: ${ctx.backlog.graphHash}`);
  L.push(`coverage-hash: ${ctx.backlog.coverageHash}`);
  // The hash a spec's provenance header must carry (§6). It was only in
  // qa-backlog.json, so every designer asked where to get it.
  if (t.packetHash) L.push(`packet-hash: ${t.packetHash}`);
  L.push(`element-count: ${t.elementCount}`);
  const h = t.locatorHealth;
  L.push(
    `locator-health: {solid: ${h.solid}, ok: ${h.ok}, weak: ${h.weak}, broken: ${h.broken}}`,
  );
  L.push(`blocked-by: [${t.blockedBy.join(", ")}]`);
  L.push(`spec-file: ${t.specFile}`);
  const a = analyzePacket(t, ctx);
  L.push(`oracle-gaps: ${a.gaps.length}`);
  L.push(`api-contracts: [${citedContracts(a).map((c) => `{id: "${c.id}", file: "${c.file}", contract-hash: "${c.contractHash}"}`).join(", ")}]`);
  L.push("---");
  return L.join("\n");
}

/**
 * The packet body — everything after the frontmatter. Deterministic by
 * construction: no clock, no run id, every list sorted or in graph order.
 * `automationPacketHash(body)` — sha256 of the body less the §5.8 confirm
 * feedback (decision 66) — is the `packet-hash` a generated spec must carry (§6).
 */
export function renderPacketBody(t: BacklogTarget, ctx: PacketContext): string {
  const idx = ctx.index;
  const els = ctx.elementsOf(t);
  const L: string[] = [];
  const route = t.route;
  const routeNode = t.routeId ? idx.routes.find((r) => r.id === t.routeId) ?? null : null;
  const guards = t.routeId ? idx.guardsByRoute.get(t.routeId) ?? [] : [];
  const baseUrlEnv = ctx.appCfg?.baseUrlEnv ?? "E2E_BASE_URL";
  const roles = Object.entries(ctx.appCfg?.roles ?? {}).sort(([a], [b]) => a.localeCompare(b));

  // -- 5.1 Mission ---------------------------------------------------------

  L.push("## Mission\n");
  const clusterName = t.cluster.componentLabels.join(" + ");
  const apiCount = els.filter(
    (e) => e.effects.api.length || (e.effects.calls ?? []).some((c) => serviceCallApis(idx, c).length),
  ).length;
  const guardText = guards.length
    ? `behind ${guards.map((g) => g.label).join(" + ")}`
    : "on an unguarded route";
  if (t.lane === "maintenance") {
    L.push(
      `Amend the existing spec that covers **${clusterName}**${route ? ` on \`${route}\`` : ""} so it matches the current graph. ` +
        `It drifted: ${t.maintenance?.orphanedKeys.length ?? 0} locator key(s) it uses no longer join to any live element, ` +
        `and ${t.maintenance?.liveKeys.length ?? 0} still do. ` +
        `A drifted spec is either failing for tooling reasons or passing against the wrong element, which is why it outranks new coverage (target-packet §2). ` +
        `"Done" here means: every assertion that is still valid survives the amendment, every assertion that cannot survive is called out explicitly, and the ${t.elementCount} element(s) in §5.3 are addressed by locators that join to the graph again.`,
    );
  } else {
    L.push(
      `Cover the **${clusterName}** ${t.cluster.kind === "overlay" ? "overlay" : "surface"}` +
        `${route ? ` reached from \`${route}\`` : ""}, ${guardText}. ` +
        `It ranked #${t.rank} in this run: tier \`${t.tier}\`, ${apiCount} of ${t.elementCount} element(s) trigger an API, ` +
        `and the ranking factors were [${t.rankReasons.join(", ")}]. ` +
        `"Covered" for this target means every element id listed in §5.3 becomes **runtime-proven** — interacted with by the new spec, on this route, ` +
        `under the tracer (\`UI_TRACE=1\`), so coverage-diff can credit it. A passing test that never touches these ids does not close this target.`,
    );
  }
  L.push("");

  // -- 5.2 Reach & preconditions ------------------------------------------

  L.push("## Reach & preconditions\n");
  if (route) {
    L.push(`- **Entry URL:** \`\${${baseUrlEnv}}${route}\``);
    // Hash routing (`https://host/app/#/`): the route goes after the `#`, and a
    // plain `page.goto(route)` resolves against the host and drops it.
    const baseUrl = (ctx.appCfg?.baseUrlEnv ? process.env[ctx.appCfg.baseUrlEnv] : undefined) ?? ctx.appCfg?.defaultBaseUrl ?? "";
    if (baseUrl.includes("#"))
      L.push(
        `  - This app uses **hash routing** (base URL ends in \`#/\`): the route is \`#${route}\`. Open it through the harness helper named in \`qa-conventions.md\`, never \`page.goto('${route}')\`.`,
      );
    if (route.includes(":"))
      L.push(
        `  - This URL has path parameters (${route
          .split("/")
          .filter((s) => s.startsWith(":"))
          .join(", ")}) — the test must create or look up the entity first (see §5.5).`,
      );
  } else {
    L.push(
      "- **Entry URL:** none derivable — the graph gives this cluster no route (kit review G10).",
    );
  }
  if (guards.length) {
    for (const g of guards) {
      const perm = g.permission;
      // The guard label usually already spells the permission out.
      const permNote = perm && !g.label.includes(perm) ? ` (permission \`${perm}\`)` : "";
      const matching = perm ? roles.filter(([, r]) => (r.permissions ?? []).includes(perm)) : [];
      if (matching.length) {
        L.push(
          `- **Guard:** \`${g.label}\` — satisfied by role \`${matching[0][0]}\` (env: ${credText(matching[0][1])})`,
        );
      } else if (roles.length) {
        L.push(
          `- **Guard:** \`${g.label}\`${permNote} — the config does not map roles to permissions, so pick a role that holds it: ` +
            roles.map(([name, r]) => `\`${name}\` (${credText(r)})`).join(", "),
        );
      } else {
        L.push(
          `- **Guard:** \`${g.label}\`${permNote} — no qa-pipeline.config supplied; use the login fixture and role env vars named in \`qa-conventions.md\`.`,
        );
      }
    }
  } else if (routeNode?.guards.length) {
    // The route names guards the scanner did not turn into guard nodes (no
    // GUARDED_BY edge) — Angular's `canActivate` names — so no permission is
    // known. Say so rather than "none recorded", and name the roles to try.
    L.push(
      `- **Guard:** ${routeNode.guards.map((g) => `\`${g}\``).join(", ")} named on the route, with no guard node in the graph — the permission each checks is unknown; ` +
        (roles.length
          ? `log in with a role that passes it: ${roles.map(([name, r]) => `\`${name}\` (${credText(r)})`).join(", ")}.`
          : "log in with a role from `qa-conventions.md`."),
    );
  } else {
    L.push("- **Guard:** none recorded on this route — an authenticated session may still be required; follow `qa-conventions.md`.");
  }

  const steps: string[] = [];
  if (t.cluster.openerElementId) {
    const opener = idx.elementById.get(t.cluster.openerElementId);
    if (opener) {
      const openerTarget = ctx.targetByElement.get(opener.id);
      const openerEntry = ctx.coverage.byElement[opener.id];
      const openerStatus = openerEntry
        ? isRuntimeProven(openerEntry)
          ? "already runtime-proven"
          : "covered statically only"
        : openerTarget && openerTarget !== t.id
          ? `uncovered — owned by packet \`${openerTarget}\``
          : "uncovered and not owned by another packet";
      steps.push(
        `click \`${opener.locators[0]?.expression ?? "(no locator)"}\` — OPENS ${componentLabel(
          idx,
          t.cluster.overlayComponentId ?? "",
        )} · opener element id: \`${opener.id}\` · opener is ${openerStatus}`,
      );
      const alts = t.cluster.openerAlternatives ?? [];
      if (alts.length)
        steps.push(
          `(alternative openers of the same overlay on this route, if the one above is not present: ${alts
            .map((id) => `\`${id}\``)
            .join(", ")})`,
        );
    }
  }
  // Steps are ORDERED (each opens what the next needs). They used to be sorted
  // alphabetically, which scrambled a multi-step path. Keep first-seen order;
  // each element's own path is repeated in §5.3 as `reach:`.
  const graphSteps = [
    ...new Set(els.flatMap((e) => e.hints.preconditionSteps.map(stepText))),
  ];
  steps.push(...graphSteps);
  if (steps.length) {
    L.push("- **Precondition steps:**");
    steps.forEach((s, i) => L.push(`  ${i + 1}. ${s}`));
    if (!graphSteps.length)
      L.push(
        "  - Derived from the graph's `OPENS` edge, not from `preconditionSteps` (which the scanner leaves empty for this cluster — kit review G9). Treat it as best-effort and raise a question if the overlay does not open.",
      );
  } else {
    L.push(
      "- **Precondition steps:** None recorded. The graph carries no `preconditionPath` for these elements (kit review G9), so reach the surface by navigating to the entry URL; if the elements are not present, that is a question, not a licence to invent steps.",
    );
  }

  const analysis = analyzePacket(t, ctx);
  const onMount = new Set(analysis.onMountApiIds.map((a) => apiLabel(idx, a)));
  L.push(
    onMount.size
      ? `- **On-mount network:** ${[...onMount].sort().map((a) => `\`${a}\``).join(" · ")} — usable as settle waits before interacting.`
      : "- **On-mount network:** None recorded.",
  );
  L.push("");

  // -- 5.3 Elements to cover ----------------------------------------------

  L.push("## Elements to cover\n");
  if (!els.length) L.push(NONE);
  for (const el of els) {
    const best = el.locators[0];
    const fb = el.locators[1];
    const states = Object.entries(el.states)
      .filter(([, v]) => v)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}: ${sanitize(String(v))}`);
    const effects: string[] = [];
    for (const api of el.effects.api) effects.push(`TRIGGERS ${apiLabel(idx, api)}`);
    for (const nav of el.effects.navigatesTo) effects.push(`NAVIGATES_TO ${navLabel(idx, nav)}`);
    for (const open of el.effects.opens) effects.push(`OPENS ${componentLabel(idx, open)}`);
    for (const toast of el.effects.toasts) effects.push(`toast ${toastLine(toast)}`);
    if (el.effects.closesOverlay) effects.push("closes its own overlay");
    // Angular (ng-effects.ts): inferred from the handler in the component class.
    for (const r of el.effects.reveals ?? [])
      effects.push(`REVEALS \`${sanitize(r.gate)}\` (${r.elements.length} element(s) behind it; inferred)`);
    for (const r of el.effects.hides ?? [])
      effects.push(`HIDES \`${sanitize(r.gate)}\` (${r.elements.length} element(s); inferred)`);
    for (const c of el.effects.calls ?? []) effects.push(`CALLS \`${sanitize(serviceCallLabel(idx, c))}\` (inferred)`);
    if (el.effects.sets?.length)
      effects.push(`sets ${el.effects.sets.slice(0, 6).map((s) => `\`${sanitize(s)}\``).join(", ")}${el.effects.sets.length > 6 ? ", …" : ""}`);
    const strict = el.ambiguity.strictModeRisk
      ? `STRICT-MODE RISK${el.ambiguity.duplicates.length ? ` — collides with ${el.ambiguity.duplicates.length} sibling(s): ${el.ambiguity.duplicates.slice(0, 3).join(", ")}${el.ambiguity.duplicates.length > 3 ? ", …" : ""}` : " — repeated instance; scope or .nth() before acting"}`
      : "no collision recorded";
    const coveredRef = t.elements.find((e) => e.id === el.id)?.covered ?? "no";
    const coveredText =
      coveredRef === "no"
        ? "no (this is why it is in the packet)"
        : coveredRef === "java-only-discounted"
          ? "credited by the Java suite only — discounted by --exclude-java-only, treat as uncovered"
          : coveredRef === "static-only"
            ? "matched statically only — not runtime-proven"
            : "runtime-proven";

    L.push("```");
    L.push(`- id: ${el.id}`);
    L.push(`  kind/role: ${el.kind} / ${el.role ?? "—"}   actions: [${el.actions.join(", ")}]`);
    L.push(`  locator: ${best?.expression ?? "(none — element is unlocatable)"}`);
    L.push(`  fallback: ${fb?.expression ?? "none — single candidate (kit review G3)"}`);
    if (best?.notes) L.push(`  locator-notes: ${sanitize(best.notes)}`);
    L.push(`  states: ${states.length ? states.join(" · ") : "none recorded"}`);
    // Which condition this element sits behind — §5.6 used to list the gates
    // for the whole cluster with no element attached.
    L.push(
      `  visible-when: ${(() => {
        const host = (el.visibility as { hostGates?: string[] }).hostGates ?? [];
        const all = [...host.map((g) => `\`${sanitize(g)}\``), ...el.visibility.gates.map((g) => `\`${sanitize(g)}\``)];
        return all.length ? all.join(" and ") : "always (no render condition recorded)";
      })()}`,
    );
    L.push(
      `  validation: ${el.validation.length ? el.validation.map((v) => line(sanitize(v), 160)).join(" · ") : "none recorded"}`,
    );
    L.push(`  debounce: ${el.hints.debounceMs != null ? `${el.hints.debounceMs}ms` : "none recorded"}`);
    if (el.hints.preconditionSteps.length)
      L.push(
        `  reach: ${el.hints.preconditionSteps.map((s, i) => `(${i + 1}) ${stepText(s)}`).join(" → ")}`,
      );
    const opts = optionsLine(idx, ctx, el);
    if (opts) L.push(`  options: ${opts}`);
    const widget = widgetLine(el);
    if (widget) L.push(`  widget: ${widget}`);
    if (el.visibility.repeated) L.push(`  data-bound: ${dataBoundLine(el)}`);
    L.push(`  effects: ${effects.length ? effects.join(" · ") : "none recorded"}`);
    L.push(
      `  settle: ${el.hints.settleOn.length ? el.hints.settleOn.map((s) => `"${sanitize(s)}"`).join(" · ") : "none recorded"}`,
    );
    L.push(`  strict-mode: ${strict}`);
    L.push(
      `  fragility: ${el.fragility.score} (${el.fragility.reasons.length ? el.fragility.reasons.map(sanitize).join("; ") : "no risk factors recorded"})`,
    );
    L.push(`  covered-today: ${coveredText}`);
    L.push("```");
  }
  if (t.elementCount < t.elements.length)
    L.push(
      `\n> ${t.elements.length - t.elementCount} further element(s) matched this target and are listed in \`qa-backlog.json\`; the packet is bounded at ${ctx.options.maxElementsPerPacket} (target-packet §1.3).`,
    );
  if (t.elementCount > ctx.options.maxElementsPerPacket)
    L.push(
      `\n> This packet exceeds the ${ctx.options.maxElementsPerPacket}-element bound because its elements form one form + submit group, and §7.3 forbids splitting a form from its submit. Flagged as \`oversized-form-atom\`.`,
    );
  L.push("");

  // -- 5.4 Oracle inventory ------------------------------------------------

  L.push("## Oracle inventory\n");
  const { settle, toasts, navs, opens, closes, errCopy, emptyCopy, validations, apiRows, visibility, serviceCalls } =
    analysis;

  const bullets = (title: string, items: string[], note?: string) => {
    L.push(`**${title}**`);
    if (!items.length) L.push(NONE);
    else for (const i of items) L.push(`- ${i}`);
    if (note && items.length) L.push(`\n${note}`);
    L.push("");
  };

  bullets("Settle strings (wait for these to disappear)", settle.map((s) => `\`${s}\``));
  bullets("Toasts", toasts);
  bullets("URL changes (NAVIGATES_TO)", navs.map((n) => `\`${n}\``));
  bullets(
    "Overlay open/close",
    [
      ...opens.map((o) => `opens \`${o}\``),
      ...closes.map((id) => `closes its own overlay — element \`${id}\``),
    ].sort(),
  );

  // Page headings (G4): the cheapest proof the right screen mounted.
  const q = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  bullets(
    "Show/hide (a click makes a gated block appear or disappear)",
    visibility,
    "> **Inferred from the handler in the component class, not observed.** A test may assert these with `toBeVisible()` / `toBeHidden()` on the listed locators, checking the before-state first so the assertion can fail.",
  );
  bullets(
    "Page headings (ComponentNode.content)",
    [
      ...analysis.headings.map(({ row, component, depth }) => {
        const lvl = row.level ? `h${row.level}` : row.tag;
        const where = `component \`${componentLabel(idx, component)}\`${depth > 0 ? " (child — the RENDERS edge records no render condition, so it may be absent)" : ""}`;
        const gates = row.gates.length ? ` · gates: ${row.gates.map((g) => `\`${sanitize(g)}\``).join(", ")}` : " · no gate";
        const key = row.i18nKey ? ` · i18n key \`${row.i18nKey}\`` : "";
        if (row.name === null)
          return `${lvl} — name computed at runtime${row.expression ? ` (\`${sanitize(row.expression)}\`)` : ""} — ${where}${gates} — assert presence by role${row.level ? "/level" : ""} only, never a guessed string`;
        return `${lvl} "${row.name}" — ${where}${gates}${key} — \`page.getByRole('heading', { name: ${q(row.name)}${row.level ? `, level: ${row.level}` : ""} })\``;
      }),
      ...(analysis.headingsMore > 0 ? [`(+${analysis.headingsMore} more heading(s) on this surface, not listed)`] : []),
    ],
    "> A gated heading is present only while its gate holds — pick an ungated one for the mount check where one exists.",
  );

  // API calls (G1/G2/G6/G28): contract-stated, inferred, or not permitted.
  const apiLine = (r: (typeof apiRows)[number]): string => {
    const by = ` · triggered by ${r.triggeredBy.map((id) => `\`${id}\``).join(", ")}`;
    if (r.grade === "mutation-not-permitted")
      return `\`${r.label}\` — **mutation not permitted — no teardown stated** (${
        r.contract
          ? `contract ${contractCite(r.contract)} states \`cleanup: none\``
          : r.unusable
            ? `contract \`${r.unusable.file}\` unusable: ${r.unusable.problem}`
            : "no backend contract"
      }) — not an oracle; never fired live (see §5.5)${by}`;
    if (r.grade === "inferred")
      return `\`${r.label}\` — inferred-from-source, not observed — wait condition only${
        r.unusable ? ` (contract \`${r.unusable.file}\` present but unusable: ${r.unusable.problem})` : ""
      }${by}`;
    const c = r.contract!;
    const statuses = Object.keys(c.contract.responses).sort();
    const neg = statuses.filter((s) => /^4\d\d$/.test(s));
    const parts = [
      `\`${r.label}\` — **contract-stated** · contract ${contractCite(c)}`,
      `auth: ${c.contract.auth ?? "unknown"}`,
      `request fields: ${requestFields(c.contract.request)}`,
      `declared statuses: ${statuses.join(", ") || "none"}`,
      `candidate negative rows (4xx): ${neg.length ? neg.join(", ") : "none stated"}`,
    ];
    if (r.mutating) {
      parts.push(`cleanup: \`${c.contract.cleanup}\` — register with the cleanup fixture; values from \`uid()\``);
      parts.push(
        r.readBack
          ? `read-back: \`${refLabel(idx, r.readBack)}\` (${contractCite(r.readBack)}) must return the run-unique value`
          : "read-back: no contract-stated GET for this resource — status + schema only",
      );
    }
    return parts.join(" · ") + by;
  };
  const apiNotes: string[] = [];
  if (apiRows.some((r) => r.grade === "contract-stated"))
    apiNotes.push(
      "> **contract-stated** rows license exactly what the contract states: the request fields listed (`request.postDataJSON()`), the declared status, and the response body validated against the contract schema (`expectApi` in `support/api.ts`, reading `<slug>.schema.json`). " +
        "Each listed 4xx is a candidate negative row only where the UI can trigger it (a server-only rule, a bad URL param, a wrong role); where client validation blocks the request, assert the request is not fired. " +
        "Cite `contract: <slug>@<contract-hash>` in the spec's provenance header.",
    );
  if (apiRows.some((r) => r.grade === "inferred"))
    apiNotes.push(
      "> **Inferred from source, not observed.** Use these as wait conditions (`page.waitForResponse`). Do not assert a request payload this packet does not state.",
    );
  if (apiRows.some((r) => r.grade === "mutation-not-permitted"))
    apiNotes.push(
      "> **Mutation not permitted** rows are not oracles: with no stated teardown, firing them would leave data behind on the shared QA backend.",
    );
  if (apiRows.some((r) => r.grade === "contract-stated") && !toasts.length && !navs.length)
    apiNotes.push(
      "> API-only outcome: the oracle is **status + schema + contract read-back** — the stated status, the body validated against the contract schema, and (where a read-back is listed) a contract-stated GET that returns the run-unique value.",
    );
  bullets("API calls", apiRows.map(apiLine), apiNotes.join("\n\n"));

  bullets(
    "Service calls made by click handlers",
    serviceCalls.map((c) => `\`${c}\``),
    "> **Inferred from the handler, not observed.** Where a call shows `→ METHOD /path`, that is the request the service method issues (from the scanned service): wait for it with `page.waitForResponse(r => r.url().includes('<path up to the first :param>'))`. Never assert a payload this packet does not state.",
  );
  bullets(
    "Error / empty-state copy (hints.assertOn)",
    [...errCopy.map((c) => `error: \`${c}\``), ...emptyCopy.map((c) => `empty: \`${c}\``)],
    "> Scraped from the owning component's text buckets (translated copy on Angular, resolved through the i18n catalogue). Verify the string is the one actually rendered before asserting it verbatim.",
  );
  bullets("Validation rules (zod + html)", validations.map((v) => `\`${v}\``));
  bullets(
    "Dropdown options",
    els.flatMap((e) => {
      const o = optionsLine(idx, ctx, e);
      return o ? [`\`${e.id}\`: ${o}`] : [];
    }),
  );
  bullets("Denied-role rows (guard refusal)", analysis.deniedRoleRows);

  L.push("**Oracle gaps**");
  const gaps = analysis.gaps.length
    ? analysis.gaps
    : ["None — every element in §5.3 has at least one observable outcome above."];
  for (const g of gaps) L.push(`- ${g}`);
  L.push("");

  // -- 5.5 Data requirements ----------------------------------------------

  L.push("## Data requirements\n");
  const data: string[] = [];
  if (roles.length)
    data.push(
      `Credentials (env var **names**, values never appear here): ${roles
        .map(([name, r]) => `\`${name}\` → ${credText(r)}`)
        .join(", ")}`,
    );
  else
    data.push(
      "Credentials: no qa-pipeline.config supplied — take the role env var names from `qa-conventions.md`; never inline a value.",
    );
  const apiBaseEnv = ctx.appCfg?.apiBaseUrlEnv ?? "QA_API_BASE_URL";
  for (const p of paramEntities(route, ctx)) {
    if (!p.create)
      data.push(
        `Entity for URL parameter \`${p.param}\` must exist before navigation — create it in the test (preferred, so the spec is self-contained) or resolve it from a list screen.`,
      );
    else if (!p.create.contract.cleanup)
      data.push(
        `Entity for URL parameter \`${p.param}\`: the contract-stated create endpoint \`${refLabel(idx, p.create)}\` (${contractCite(p.create)}) states no cleanup — mutation not permitted; resolve the entity from a list screen or raise a question.`,
      );
    else
      data.push(
        `Entity for URL parameter \`${p.param}\`: provision it in \`beforeAll\` through the contract-stated create endpoint \`${refLabel(idx, p.create)}\` (${contractCite(p.create)}) with \`request\` against \`\${${apiBaseEnv}}\`; register its cleanup \`${p.create.contract.cleanup}\` with the cleanup fixture; values from \`uid()\`.`,
      );
  }
  const writes = apiRows.filter((r) => r.mutating);
  for (const r of writes) {
    if (r.grade === "mutation-not-permitted")
      data.push(
        `\`${r.label}\` — **mutation not permitted — no teardown stated** (${
          r.contract
            ? "its contract states `cleanup: none`"
            : r.unusable
              ? `its contract is unusable: ${r.unusable.problem}`
              : "no backend contract in `api-contracts/`"
        }). Do not fire it against the shared QA backend: cover ${r.triggeredBy.map((id) => `\`${id}\``).join(", ")} only up to the point the request would be sent, and declare the persisted outcome as non-coverage naming this row. It becomes testable once a contract states its cleanup.`,
      );
    else
      data.push(
        `This flow writes \`${r.label}\` — contract-stated cleanup \`${r.contract!.contract.cleanup}\`: register every created id with the cleanup fixture (it deletes through that endpoint in teardown); every persisted field takes a value from \`uid()\`, so re-runs never collide — **specs re-run against a shared QA environment with no manual reset**.`,
      );
  }
  const uploads = els.filter((e) => e.kind === "file");
  if (uploads.length)
    data.push(
      `${uploads.length} file input(s): a fixture file matching the accepted types (see §5.4 validation) must be committed with the spec.`,
    );
  // Flow-specific credential fields, from the same classifier that builds the
  // published data-requirements manifest — the two can never disagree.
  const flowCreds = els
    .map((e) => classifyElement(e))
    .filter((c): c is NonNullable<typeof c> => c !== null && c.category === "credential");
  if (flowCreds.length)
    data.push(
      `This flow's own inputs include ${flowCreds.length} credential field(s): ${flowCreds
        .map((c) => `"${c.label}"`)
        .join(", ")} — values come from the environment (see the app's ` +
        "`qa/data-requirements.md` for the published env var names). A credential the " +
        "environment does not provide is a question, never an invented value.",
    );
  // Angular writes through injected services, not inline fetches: a click that
  // calls `XHttpService.createBranch` writes even though no API node is linked.
  const WRITE_VERB = /\.(create|add|update|save|delete|remove|revoke|rollback|import|submit|approve|reject|share|generate|renew|modify|set|place|override|merge|configure|reveal|retrieve)\w*$/i;
  const writeCalls = analysis.serviceCallsRaw
    .filter((c) => WRITE_VERB.test(c))
    .map((c) => sanitize(serviceCallLabel(idx, c)));
  if (writeCalls.length)
    data.push(
      `This flow likely writes (from its click handlers' service calls, inferred): ${writeCalls.map((c) => `\`${c}\``).join(", ")}. ` +
        "Any entity it creates must use a run-unique value and be deleted by the test — **specs re-run against a shared QA environment with no manual reset**. Never act on data the test did not create.",
    );
  if (!writes.length && !uploads.length && !writeCalls.length)
    data.push(
      "No write endpoint is recorded for this cluster, so the flow is expected to be read-only — if a real interaction persists something, that is a finding worth raising.",
    );
  for (const d of data) L.push(`- ${d}`);
  L.push("");

  // Cleanup path: for every create/add call, the UI controls anywhere in the
  // graph that delete the same entity through the same service. A test may
  // only save what it can delete again (qa-conventions: create → assert →
  // delete), so a create with no cleanup path is stated as such.
  const CREATE = /^(\w+)\.(?:create|add)(\w+)$/;
  const creates = analysis.serviceCallsRaw
    .map((c) => CREATE.exec(c))
    .filter((m): m is RegExpExecArray => !!m);
  if (creates.length) {
    L.push("**Cleanup path** (UI controls that delete what this flow creates; inferred from service calls)");
    for (const [call, svc, entity] of creates) {
      const del = new RegExp(`^${svc}\\.(?:delete|remove)${entity}$`);
      const deleters = idx.elements.filter((e) => (e.effects.calls ?? []).some((c) => del.test(c)));
      if (!deleters.length) {
        L.push(`- \`${call}\`: **no UI delete path in the graph** — per qa-conventions, a test must not save this entity.`);
        continue;
      }
      for (const d of deleters) {
        const loc = d.locators[0]?.expression ?? d.id;
        const steps = d.hints.preconditionSteps.map((s, i) => `(${i + 1}) ${stepText(s)}`).join(" → ");
        L.push(
          `- \`${call}\` is undone by clicking \`${loc}\` (${d.effects.calls?.find((c) => del.test(c))}); visible-when ${d.visibility.gates.map((g) => `\`${sanitize(g)}\``).join(" and ") || "always"}; reach: ${steps || "none recorded — a question for the designer"}`,
        );
      }
    }
    L.push("");
  }

  // -- 5.6 Hazards ---------------------------------------------------------

  L.push("## Hazards\n");
  const hazards: string[] = [];
  const repeated = els.filter((e) => e.visibility.repeated);
  if (repeated.length)
    hazards.push(
      `${repeated.length} element(s) render once per list row (${[...new Set(repeated.map((e) => e.visibility.iterVar ?? "list"))].sort().join(", ")}) — a bare locator resolves to N nodes. ` +
        "Scope by a run-unique value this test created (§5.5): `page.getByRole('row').filter({ hasText: uid('<label>') })`, then address the element inside that row (the `data-bound` template in §5.3). " +
        "Never pick a row by position (`.nth()`/`.first()`); a row whose values the test did not create is declared non-coverage.",
    );
  const grid = els.filter((e) => e.kind === "columnheader" || GRID_ROLES.has(e.role ?? ""));
  if (grid.length)
    hazards.push(
      `${grid.length} grid element(s) (column headers / rows / cells): the grid's rows are virtualised — only rendered rows exist in the DOM. ` +
        "Filter by the test-created value (`page.getByRole('row').filter({ hasText: uid('<label>') })`) instead of scrolling or indexing; column headers are addressed with `getByRole('columnheader', { name })`.",
    );
  const clickables = els.filter((e) => e.kind === "clickable");
  if (clickables.length)
    hazards.push(
      `${clickables.length} \`clickable\` element(s) — a \`(click)\` on a non-interactive tag: no ARIA role, so locate by visible text or test id, never \`getByRole\`; a missing test id is a testid proposal (G13), not a guessed CSS path.`,
    );
  const portals = els.filter((e) => e.scope.portal);
  if (portals.length)
    hazards.push(
      `${portals.length} element(s) are portalled to \`<body>\` — scope to the overlay role, never to the parent container.`,
    );
  const overlayOnly = els.filter((e) => e.visibility.behindOverlay);
  if (overlayOnly.length)
    hazards.push(
      `${overlayOnly.length} element(s) only exist once an overlay/menu is open — assert the overlay is visible before addressing them.`,
    );
  const dynamicNames = els.filter((e) => e.name.dynamic);
  if (dynamicNames.length)
    hazards.push(
      `${dynamicNames.length} element(s) have a computed accessible name — the printed locator may not match at runtime.`,
    );
  const strictEls = els.filter((e) => e.ambiguity.strictModeRisk);
  if (strictEls.length)
    hazards.push(
      `${strictEls.length} element(s) carry a strict-mode collision: ${strictEls.map((e) => e.id).slice(0, 4).join(", ")}${strictEls.length > 4 ? ", …" : ""}.`,
    );
  const gated = els.filter((e) => e.visibility.gates.length);
  if (gated.length)
    hazards.push(
      `Conditional rendering: ${[...new Set(gated.flatMap((e) => e.visibility.gates.map((g) => sanitize(g))))]
        .sort()
        .slice(0, 6)
        .map((g) => `\`${g}\``)
        .join(", ")} — the element is absent until the condition holds.`,
    );
  const diags = [
    ...new Set(
      els.flatMap((e) =>
        (idx.diagnosticsByNode.get(e.id) ?? []).map((d) => `${d.code}: ${line(sanitize(d.message), 200)}`),
      ),
    ),
  ].sort();
  for (const d of diags) hazards.push(`Scanner diagnostic — ${d}`);
  const debt = ctx.options.debt.filter((d) => route && d.routes.includes(route));
  for (const d of debt) hazards.push(`Known debt \`${d.id}\` — ${d.summary}`);
  if (t.blockedBy.length) hazards.push(`Blocked-by: ${t.blockedBy.join(", ")}`);
  if (!hazards.length) hazards.push(NONE);
  for (const h of hazards) L.push(`- ${h}`);
  L.push("");

  // -- 5.7 Existing coverage in this cluster -------------------------------

  L.push("## Existing coverage in this cluster\n");
  const siblings = t.cluster.componentIds
    .flatMap((c) => idx.elementsByComponent.get(c) ?? [])
    .filter((e) => ctx.coverage.byElement[e.id])
    .sort((a, b) => (idx.order.get(a.id) ?? 0) - (idx.order.get(b.id) ?? 0));
  if (!siblings.length) L.push(`${NONE} No element in this cluster is covered by any corpus today.`);
  else {
    L.push("| element id | covering spec / test | evidence |");
    L.push("|---|---|---|");
    for (const e of siblings) {
      const entry = ctx.coverage.byElement[e.id];
      const evidence = isRuntimeProven(entry)
        ? "runtime-proven"
        : entry.origins.includes("runtime")
          ? "runtime hit, route unconfirmed — treat as static-only"
          : `static-only (${entry.origins.sort().join("+")})`;
      L.push(
        `| \`${e.id}\` | ${entry.sources.slice(0, 3).map((s) => cell(s)).join("<br>") || "—"} | ${evidence} |`,
      );
    }
    L.push(
      "\nStatic-only neighbours can be promoted to runtime-proven for free when the flow already passes through them — do that rather than duplicating their setup.",
    );
  }
  L.push("");

  // -- 5.8 Maintenance context --------------------------------------------

  L.push("## Maintenance context\n");
  if (t.lane !== "maintenance" || !t.maintenance) {
    L.push("Not applicable — `lane: coverage`.");
  } else {
    const m = t.maintenance;
    L.push(`- **Existing spec:** \`${m.specFile}\` (spec-version ${m.specVersion ?? "unset"})`);
    L.push(
      `- **Its provenance header:** packet \`${m.declaredPacket ?? "—"}\`, packet-hash \`${m.declaredPacketHash ?? "—"}\`, graph-hash \`${m.declaredGraphHash ?? "—"}\``,
    );
    L.push(
      `- **Graph it was designed against vs now:** ${m.declaredGraphHash === ctx.backlog.graphHash ? "identical" : `changed (now \`${ctx.backlog.graphHash}\`)`}`,
    );
    L.push("- **Orphaned locator keys** — used by the spec, matching no live element:");
    if (!m.orphanedKeys.length) L.push("  - None.");
    else for (const k of m.orphanedKeys) L.push(`  - \`${k}\``);
    L.push("- **Keys that still join:**");
    if (!m.liveKeys.length) L.push("  - None — the spec no longer addresses any element in the graph.");
    else for (const k of m.liveKeys.slice(0, 20)) L.push(`  - \`${k}\``);
    L.push(`- **Drift reasons:** ${m.driftReasons.join(", ") || "—"}`);
    const doc = `${ctx.options.testSpecDir}/${t.id}.md`;
    L.push(
      `- **Original test-spec document:** ${fs.existsSync(path.resolve(doc)) ? `\`${doc}\`` : "not present — amend against the spec code and this packet alone."}`,
    );
    L.push(
      "- Preserve every assertion that is still valid. Any assertion you must drop is listed explicitly in your output with the reason — a silently dropped assertion is a regression in disguise.",
    );
  }
  L.push("");
  // Decision 66: why the confirm stage sent this spec back — the source-blind
  // oracle judge's finding only, never the code judge's (invariant 10). The
  // ledger keys the verdict by the packet the spec names. Delimited, and
  // `automationPacketHash` strips it, so adding it never stales a spec.
  if (t.lane === "maintenance" && t.maintenance) {
    const fb = ctx.confirmFeedback?.(t.maintenance.declaredPacket ?? t.id) ?? null;
    if (fb) L.push(...fb);
    // Decision 68: a held test kept after its packet changed — same delimited block, same hash exclusion.
    const kp = ctx.heldKeepFeedback?.(t.maintenance.declaredPacket ?? t.id) ?? null;
    if (kp) L.push(...kp);
  }

  // -- 5.9 Designer constraints -------------------------------------------

  L.push("## Designer constraints\n");
  L.push(`- Cover only the elements in §5.3; write only into \`${t.specFile}\`.`);
  L.push(
    "- Locators: use `locator`, fall back to `fallback`; any other strategy requires a raised question, not a silent choice.",
  );
  L.push("- Every assertion cites its oracle from §5.4; an outcome not listed there is a question.");
  L.push(
    "- Data: only §5.5 resources; a needed entity the packet does not provide is a question.",
  );
  L.push(
    "- Never weaken to pass: if an element seems untestable, return it as a non-coverage entry with what a future test must assert once unblocked.",
  );
  L.push(
    "- You have the packet and `qa-conventions.md`. You do not have application source, and you must not ask for it — an element you cannot understand from this packet is a question.",
  );
  L.push("");

  return L.join("\n");
}

function credText(r: RoleConfig): string {
  const parts = [r.email && `\`${r.email}\``, r.password && `\`${r.password}\``, r.totp && `\`${r.totp}\``]
    .filter(Boolean)
    .join(" / ");
  return parts || "no env var names configured";
}

function componentsOfRoute(idx: GraphIndex, routeId: string): string[] {
  const route = idx.routes.find((r) => r.id === routeId);
  if (!route) return [];
  const out: string[] = [];
  for (const [id, c] of idx.components)
    if (c.label === route.componentName) out.push(id);
  return out;
}

export function renderPacket(t: BacklogTarget, ctx: PacketContext, generated: string): string {
  const body = renderPacketBody(t, ctx);
  t.packetHash ??= automationPacketHash(body);
  return `${frontmatter(t, ctx, generated)}\n\n${body}`;
}

// ==========================================================================
// CLI
// ==========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);
function argList(name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < process.argv.length; i++)
    if (process.argv[i] === `--${name}` && process.argv[i + 1] && !process.argv[i + 1].startsWith("--"))
      out.push(...process.argv[i + 1].split(",").map((s) => s.trim()).filter(Boolean));
  return out;
}

export function runCli(): void {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const qaOut = path.resolve(arg("qa-out", path.join(outDir, "qa"))!);
  const graphPath = path.resolve(arg("graph", path.join(outDir, "ui-graph.json"))!);
  const coveragePath = path.resolve(arg("coverage", path.join(outDir, "coverage.json"))!);
  const configPath = arg("config", null);
  const debtPath = arg("debt", null);
  const maxElements = Number(arg("max-elements", "12")) || 12;

  for (const [label, p] of [
    ["ui-graph.json", graphPath],
    ["coverage.json", coveragePath],
  ] as const) {
    if (!fs.existsSync(p)) {
      console.error(`[backlog] no ${label} at ${p} — run the scan and coverage first`);
      process.exit(1);
    }
  }

  const graphRaw = fs.readFileSync(graphPath);
  const coverageRaw = fs.readFileSync(coveragePath);
  const graph: UiGraph = JSON.parse(graphRaw.toString("utf8"));
  const coverage: CoverageReport = JSON.parse(coverageRaw.toString("utf8"));
  const graphHash = graphContentHash(graphRaw);
  const coverageHash = coverageContentHash(coverageRaw);

  const { config, warnings: cfgWarnings } = readConfig(
    configPath ? path.resolve(configPath) : null,
  );
  const appNode = graph.nodes.find((n) => n.type === "app");
  const appKey = arg("app", appNode?.label ?? null) ?? undefined;
  const appCfg = (appKey && config?.apps[appKey]) || null;

  const specDir = arg("spec-dir", appCfg?.specDir ?? "client/e2e/qalc")!.replace(/\\/g, "/");
  const specs = readSpecCorpus(root, specDir);
  const debt = readDebtLedger(debtPath ? path.resolve(root, debtPath) : null);

  // The run ledger forces maintenance by itself (test-defect verdicts,
  // quarantine escalations); `--maintain` stays for a human override recorded at a gate.
  // Held wins over both (decision 66): a held target's spec caught a
  // confirmed bug, so an earlier cycle's test-defect or a quarantine
  // escalation must not send it back to a designer.
  const ledger = loadLedger(outDir);
  const held = heldForSuite(ledger, "automation");
  const requests = withoutHeld(maintenanceRequests(ledger, "automation"), held);
  const fromLedger = specs.specs
    .filter((s) => !(s.packet && held.has(s.packet)))
    .filter((s) => requests.files.has(s.file) || (!!s.packet && requests.targets.has(s.packet)))
    .map((s) => s.file);
  for (const f of fromLedger)
    console.log(`[backlog] maintenance requested by the run ledger: ${f}`);

  const routeFilter = argList("route-filter");
  const options: BacklogOptions = {
    appKey,
    excludeJavaOnly: flag("exclude-java-only"),
    maintain: [...new Set([...argList("maintain"), ...fromLedger])],
    routeFilter: routeFilter.length ? routeFilter : config?.routeFilter ?? [],
    maxElementsPerPacket: maxElements,
    specDir,
    graphHash,
    coverageHash,
    selectionOrder: config?.selectionOrder ?? CLASS_ORDER_DEFAULT,
    debt,
    testSpecDir: arg("test-spec-dir", path.join(path.relative(root, qaOut) || "qa", "test-specs").replace(/\\/g, "/"))!,
    held,
  };

  const contracts = readContracts(qaOut);
  const reevals = new Map<string, HeldReevaluation>();
  const assemble = (opts: BacklogOptions) => {
    const built = buildBacklog({
      graph,
      coverage,
      specs,
      config,
      configPath: configPath ? path.resolve(configPath) : null,
      options: opts,
    });
    const { backlog, index } = built;
    const drafts = (index as GraphIndex & { drafts: { target: BacklogTarget; elements: ElementNode[] }[] })
      .drafts as { target: BacklogTarget; elements: ElementNode[]; holdIds?: string[] }[];
    const elementsByTarget = new Map(drafts.map((d) => [d.target.id, d.elements]));
    const ctx: PacketContext = {
      index,
      backlog,
      coverage,
      appCfg,
      options: opts,
      specs,
      elementsOf: (t) => elementsByTarget.get(t.id) ?? [],
      targetByElement:
        (index as GraphIndex & { targetByElement: Map<string, string> }).targetByElement ?? new Map(),
      contracts,
      confirmFeedback: (id) => confirmFeedback(root, outDir, id),
      heldKeepFeedback: (id) => {
        const ev = reevals.get(id);
        const h = held.get(id);
        return ev?.verdict === "keep" && h ? heldKeepFeedback(h.issue, ev) : null;
      },
    };
    return { backlog, index, drafts, ctx };
  };

  // Decision 68: a held target is blocked and gets no packet, so the packet it WOULD get is built
  // once with the holds off (a probe) and compared with the held spec's provenance `packet-hash`.
  // A `keep` verdict lifts the target out of the blocked band into the maintenance lane — the spec
  // file joins `maintain` — while the ledger hold stays. Nothing is written by the probe.
  let finalOptions = options;
  if (held.size) {
    const stagedOf = heldListing(
      ledger,
      "automation",
      (id) => path.join(qaOut, "packets", `${id}.md`),
      "spec-file",
      (id) => specs.specs.find((s) => s.packet === id)?.file ?? null,
    );
    const probe = assemble({ ...options, held: new Map() });
    const keepFiles: string[] = [];
    for (const hl of stagedOf) {
      const d = probe.drafts.find((x) => x.target.id === hl.target) ?? probe.drafts.find((x) => x.holdIds?.includes(hl.target));
      if (!d?.target.packet || !hl.stagedFile) continue;
      const body = renderPacketBody(d.target, probe.ctx);
      d.target.packetHash = automationPacketHash(body);
      d.target.apiContracts = citedContracts(analyzePacket(d.target, probe.ctx));
      const ev = reevaluateHeld({
        root,
        qaOut: outDir,
        target: hl.target,
        issue: hl.issue,
        stagedFile: hl.stagedFile,
        packetText: `${frontmatter(d.target, probe.ctx, probe.backlog.generatedAt)}\n\n${body}`,
        newHashes: () => [automationPacketHash(body)],
      });
      if (!ev) continue;
      reevals.set(hl.target, ev);
      if (ev.verdict === "keep") keepFiles.push(specs.specs.find((s) => s.packet === hl.target)?.file ?? hl.stagedFile);
    }
    finalOptions = {
      ...options,
      held: new Map([...held].filter(([id]) => reevals.get(id)?.verdict !== "keep")),
      maintain: [...new Set([...options.maintain, ...keepFiles])],
    };
  }

  const { backlog, index, drafts, ctx } = assemble(finalOptions);
  backlog.warnings.unshift(...cfgWarnings);
  if (!specs.exists)
    backlog.warnings.push(
      `spec dir ${specDir} does not exist yet — the maintenance lane is empty by definition, not by failure`,
    );

  fs.mkdirSync(path.join(qaOut, "packets"), { recursive: true });
  const generated = backlog.generatedAt;
  let written = 0;
  for (const t of backlog.targets) {
    if (!t.packet) continue;
    const body = renderPacketBody(t, ctx);
    t.packetHash = automationPacketHash(body);
    const analysis = analyzePacket(t, ctx);
    t.oracleGaps = analysis.gaps.length;
    t.apiContracts = citedContracts(analysis);
    const text = `${frontmatter(t, ctx, generated)}\n\n${body}`;
    fs.writeFileSync(path.join(qaOut, "packets", `${t.id}.md`), text, "utf8");
    written++;
  }
  // Read after the packets are written; a held target's own packet was not
  // rewritten (it has none this emission), so its `spec-file` is the one its spec carries.
  backlog.held = heldListing(
    ledger,
    "automation",
    (id) => path.join(qaOut, "packets", `${id}.md`),
    "spec-file",
    (id) => specs.specs.find((s) => s.packet === id)?.file ?? null,
    (id) => {
      // A draft held under this id (the target itself, or its `-2` rename) carries
      // the ids a normal target does; otherwise the cluster its spec's live keys name.
      const d = drafts.find((x) => x.target.id === id) ?? drafts.find((x) => x.holdIds?.includes(id));
      if (d)
        return { componentIds: [...d.target.cluster.componentIds], elementIds: d.target.elements.map((e) => e.id) };
      const sc = (index as GraphIndex & { specClusters?: Map<string, { componentIds: string[]; elementIds: string[] }> }).specClusters;
      return sc?.get(id) ?? { componentIds: [], elementIds: [] };
    },
  );
  backlog.held = attachReevaluations(backlog.held, reevals);

  fs.writeFileSync(path.join(qaOut, "qa-backlog.json"), JSON.stringify(backlog, null, 2), "utf8");

  const top = backlog.targets.filter((t) => !t.blocked).slice(0, 5);
  console.log(
    `[backlog] ${backlog.targets.length} targets — maintenance ${backlog.lanes.maintenance}, coverage ${backlog.lanes.coverage}; blocked: locators ${backlog.blocked.locators}, unreachable ${backlog.blocked.unreachable}` +
      (backlog.blocked["held-on-bug"] ? `, held-on-bug ${backlog.blocked["held-on-bug"]}` : ""),
  );
  console.log(
    `[backlog] uncovered primary ${backlog.totals.uncoveredPrimary}, uncovered critical ${backlog.totals.uncoveredCritical}, java-only credited ${backlog.totals.javaOnlyCredited}${backlog.options.excludeJavaOnly ? " (discounted)" : ""}`,
  );
  for (const t of top)
    console.log(`  #${t.rank} ${t.id} [${t.lane}/${t.tier}] ${t.elementCount} els — ${t.rankReasons.join(", ")}`);
  if (backlog.held.length) {
    console.log(`[backlog] HELD ${backlog.held.length} target(s) — re-execute their staged files with no agents (decision 66):`);
    for (const h of backlog.held) {
      console.log(`  [BLOCKED] ${heldBlockedBy(h.issue)}  ${h.target}  since ${h.since}  staged: ${h.stagedFile ?? "unknown"}`);
      for (const l of heldReevalLines(h)) console.log(l);
    }
  }
  console.log(`[backlog] wrote ${written} packets + qa-backlog.json to ${qaOut}`);
  const contractsN = ctx.contracts?.size ?? 0;
  const unusable = [...(ctx.contracts?.values() ?? [])].filter((c) => !c.usable);
  console.log(
    `[backlog] api contracts: ${contractsN} read${unusable.length ? `, ${unusable.length} unusable (${unusable.map((c) => `${c.slug}: ${c.problem}`).join("; ")})` : ""}`,
  );
  for (const w of backlog.warnings) console.warn(`[backlog] warn: ${w}`);
}

/** Run the CLI only when this file is the entry script, never on import. */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const self = import.meta.url;
    const invoked = pathToFileURL(path.resolve(entry)).href;
    return process.platform === "win32"
      ? self.toLowerCase() === invoked.toLowerCase()
      : self === invoked;
  } catch {
    return false;
  }
}

if (isMainModule()) runCli();
