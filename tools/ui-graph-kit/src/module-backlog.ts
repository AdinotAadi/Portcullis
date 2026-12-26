/**
 * ui:module-backlog — rank the unit suite's targets and emit their packets.
 *
 * Reads `ui-graph.json` (which since T1.2 carries `module` nodes, `IMPORTS`
 * edges and decision 54's `oracle` field), ranks the modules whose oracle is
 * derivable, and writes one packet per target per `contracts/module-packet.md`.
 *
 * THE OTHER HALF OF THE OUTPUT
 * ----------------------------
 * Modules the graph marked `oracle: none` are NOT dropped. They are written to
 * `qa/non-coverage.md` with their reason and what a future test would have to
 * assert. That is what makes the suite's headline number honest: coverage is a
 * fraction of *derivable* modules, and the ruled-out ones are visible with a
 * reason, so "the unit suite covers 80%" cannot quietly mean "of the 20% we
 * felt like testing" (module-packet §9, decision 54).
 *
 * PRODUCER DEFECTS ARE CAUGHT HERE
 * --------------------------------
 * Decision 33: the packet's `import:` is an alias-form specifier, and this
 * emitter resolves it against tsconfig `paths` and confirms the file exists
 * before writing. An unresolvable specifier is a producer defect caught at
 * emission, never a transcriber HALT — which is what keeps the "packet gap =
 * producer defect" loop closed.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { rankModules, buildPacketBody, type ModuleTarget } from "./module-backlog.js";
 *
 * CLI use:
 *
 *   npx tsx module-backlog.ts [--root .] [--out ui-graph-out] [--config <yaml>] [--app <name>]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type {
  ApiNode,
  Edge,
  GraphNode,
  ModuleExport,
  ModuleNode,
  ParamSpec,
  TypeMember,
  UiGraph,
  UrlValueSource,
} from "./types.js";
import { resolveAliasSpecifier } from "./tsconfig-paths.js";
import { parseYaml } from "./preflight.js";
import { graphContentHash } from "./provenance.js";
import { apiSlug } from "./keys.js";
import { contractBodyHash, parseContract } from "./api-contracts.js";
import { providerPlan } from "./component-backlog.js";
import {
  attachReevaluations,
  commitRevision,
  confirmFeedback,
  decideLane,
  factsFrom,
  heldBlockedBy,
  heldForSuite,
  heldKeepFeedback,
  heldListing,
  heldReevalLines,
  indexPriorTests,
  laneFrontmatter,
  laneReason,
  readSnapshot,
  reevaluateHeld,
  renderMaintenanceSection,
  withoutHeld,
  type HeldListing,
  type HeldReevaluation,
  type LaneDecision,
  type OracleFacts,
} from "./maintenance.js";
import { loadLedger, maintenanceRequests } from "./ledger.js";
import { readObservedFacts, refreshObservedFacts, renderObservedBlock } from "./observed-facts.js";
import {
  modulePacketHash,
  readSourceAnswers,
  rejectedAnswersFrontmatter,
  renderSourceAnswers,
  sourceAnswersFrontmatter,
  usableSourceAnswers,
  type SourceAnswers,
} from "./source-answers.js";

const VERSION = "0.1";
const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

// ===========================================================================
// Shapes
// ===========================================================================

export interface UnitConfig {
  dir: string;
  staged: string;
  conventions: string;
  kinds: string[];
  maxExports: number;
}

export interface ModuleTarget {
  id: string;
  app: string;
  moduleId: string;
  file: string;
  kind: ModuleNode["kind"];
  oracleReason: string;
  importSpecifier: string | null;
  exportKind: "named" | "default" | "mixed";
  exports: ModuleExport[];
  /** Local modules this one imports — the candidate mock surface. */
  mockSurface: string[];
  packages: string[];
  rank: number;
  rankReasons: string[];
  blockedBy: string[];
  testFile: string;
  packetHash: string | null;
  /** Part index when a module was split (§7); null when whole. */
  part: number | null;
  /**
   * Which oracle a `mixed` module's part carries (§7 rule 1, U4): its schema
   * exports, the exports that issue its requests, or the rest when a policy
   * rule is reachable through them. Null for a module that was not split.
   */
  split: "schema" | "api" | "policy" | null;
  /**
   * Every api id this target's §5.4 states (K0.4). `ui:api-contracts --needed`
   * reads these, so the backend-contract explorer is sent for exactly the
   * endpoints a unit packet reaches.
   */
  apiIds: string[];
  /** The subset of `apiIds` with no usable backend contract yet (K0.4). */
  contractsMissing: string[];
  /** S2: `maintenance` when a QALC test exists for an older packet revision. Set by the CLI. */
  lane?: "coverage" | "maintenance";
  /** S2: a QALC test exists and was designed against this packet as emitted. Ranked last. */
  coveredCurrent?: boolean;
  /** S2: the QALC test the lane decision rests on (root-relative), or null. */
  priorTest?: string | null;
}

export interface NonCoverageEntry {
  moduleId: string;
  file: string;
  specifier: string | null;
  kind: ModuleNode["kind"];
  reason: string;
  mustAssert: string;
  /** Risk tier from the graph — what separates a gap from a non-target. */
  risk: "high" | "medium" | "low";
  riskScore: number;
  riskSignals: string[];
  /**
   * True when this module has NO derivable oracle but DOES carry risk.
   *
   * That combination is not "no test needed" — it is "someone must write down
   * what this module is supposed to do". Before this flag existed, both landed
   * in the same undifferentiated list and the risky ones were invisible.
   */
  oracleGap: boolean;
}

export interface ModuleBacklog {
  tool: "ui:module-backlog";
  version: string;
  app: string;
  suite: "unit";
  generated: string;
  graphHash: string;
  totals: {
    modules: number;
    derivable: number;
    targets: number;
    nonCoverage: number;
    /** No derivable oracle BUT real risk — someone must declare intent. */
    oracleGaps: number;
    blocked: number;
  };
  /**
   * Targets held on a confirmed bug or oracle defect (decision 66), with the
   * staged file each packet names — re-executed every run with no agents.
   * Each is also in `targets` (when emitted) as `blockedBy: held-on-bug: …`.
   */
  held: HeldListing[];
  targets: ModuleTarget[];
  nonCoverage: NonCoverageEntry[];
}

// ===========================================================================
// Ranking
// ===========================================================================

/**
 * Kind order. `schema` and `api-client` outrank `store` and `hooks` because
 * their oracles are the most completely stated in source: a zod chain and a
 * path template leave nothing to infer, whereas a store's transitions and a
 * hook's state machine still depend on the author having written one.
 */
const KIND_RANK: Record<string, number> = {
  schema: 0,
  "api-client": 1,
  // Angular (U5): a guard is the app's authorization boundary, an interceptor
  // touches every request — both outrank state.
  guard: 1,
  interceptor: 1,
  resolver: 2,
  store: 2,
  hooks: 3,
  pipe: 4,
};

/** Exports that are real test targets — types carry no behaviour. */
export const testableExports = (m: ModuleNode): ModuleExport[] =>
  m.exports.filter((e) => e.kind !== "type" && e.kind !== "component");

export function exportKindOf(m: ModuleNode): "named" | "default" | "mixed" {
  return exportKindOfList(testableExports(m));
}

function exportKindOfList(exports: ModuleExport[]): "named" | "default" | "mixed" {
  const names = exports.map((e) => e.name);
  const hasDefault = names.includes("default");
  const hasNamed = names.some((n) => n !== "default");
  return hasDefault && hasNamed ? "mixed" : hasDefault ? "default" : "named";
}

/**
 * Which components import this module, so a module used on a critical surface
 * ranks above an equally-shaped one nothing renders.
 */
function importerCount(edges: Edge[], moduleId: string): number {
  return edges.filter((e) => e.type === "IMPORTS" && e.to === moduleId).length;
}

/**
 * One request row as a packet states it. `alsoSite` marks a row attributed to
 * a call site OTHER than the one the (deduplicated) ApiNode was built from —
 * its `body` and `methodExplicit` describe that first site, not this one, so
 * the packet must not print them as this member's facts.
 */
export type ApiRow = ApiNode & { alsoSite?: boolean };

/**
 * The ApiNodes each module issues.
 *
 * Not simply "declared in this file". Api nodes are deduplicated app-wide by
 * `api:METHOD:path` and keep the first file scanned, so a request issued from
 * two modules would appear in one packet and vanish from the other with no
 * diagnostic. `onboardingService` presented 10 callable members against 8
 * oracle rows for exactly that reason, and its designer could not recover the
 * missing two — name-matching them onto a leftover row is the guess the
 * `issued by` column exists to prevent. `alsoIssuedBy` carries the other call
 * sites, and each file gets the row attributed to ITS OWN member.
 */
export function apisByFileOf(graph: UiGraph): Map<string, ApiRow[]> {
  const apisByFile = new Map<string, ApiRow[]>();
  const addFor = (
    file: string,
    node: ApiNode,
    fn: string | null,
    alsoSite: boolean,
    site: Partial<ApiNode> = {},
  ): void => {
    const list = apisByFile.get(file) ?? [];
    // Each call site keeps its OWN placeholder names and argument sources —
    // the deduplicated node carries the first site's.
    list.push(alsoSite ? ({ ...node, ...site, ownerFn: fn, alsoSite: true } as ApiRow) : node);
    apisByFile.set(file, list);
  };
  for (const n of graph.nodes as GraphNode[]) {
    if (n.type !== "api" || !n.file) continue;
    const api = n as ApiNode;
    addFor(api.file as string, api, api.ownerFn ?? null, false);
    for (const extra of api.alsoIssuedBy ?? []) {
      const { file, fn, ...site } = extra;
      addFor(file, api, fn, true, site);
    }
  }
  for (const list of apisByFile.values())
    list.sort(
      (a, b) =>
        (a.method + a.pathTemplate).localeCompare(b.method + b.pathTemplate) ||
        String(a.ownerFn ?? "").localeCompare(String(b.ownerFn ?? "")),
    );
  return apisByFile;
}

/** Every name an export answers to: itself and its object-literal members. */
const namesOf = (e: ModuleExport): string[] => [e.name, ...(e.members ?? []).map((m) => m.name)];

/**
 * The request rows a target's §5.4 states — shared by the ranker (for
 * `apiIds`) and the packet body, so the two can never disagree.
 *
 * A module's api table applies when it is an api-client, or carries the
 * api-client oracle without being split. A `.api` part of a split module
 * states only the rows its own exports issue.
 */
export function apiRowsFor(
  t: Pick<ModuleTarget, "file" | "kind" | "split" | "exports">,
  mod: ModuleNode | undefined,
  apisByFile: Map<string, ApiRow[]>,
): ApiRow[] {
  const rows = apisByFile.get(t.file) ?? [];
  if (t.split === "api") {
    const names = new Set(t.exports.flatMap(namesOf));
    return rows.filter((a) => a.ownerFn && names.has(a.ownerFn));
  }
  if (t.split) return [];
  const hasApiOracle = (mod?.oracles ?? []).some((o) => o.kind === "api-client");
  return t.kind === "api-client" || hasApiOracle ? rows : [];
}

interface OraclePart {
  split: ModuleTarget["split"];
  kind: ModuleNode["kind"];
  exports: ModuleExport[];
}

/**
 * §7 rule 1 (U4): a `mixed` module splits by ORACLE, not by size. Schema
 * exports become one part, exports that issue the module's requests another,
 * and component exports are dropped (the component lane owns them). What is
 * left forms a part only when a reachable policy rule sits in it — anything
 * else has no oracle and would HALT its designer.
 */
function oracleParts(m: ModuleNode, exports: ModuleExport[], apisByFile: Map<string, ApiRow[]>): OraclePart[] {
  if (m.kind !== "mixed") return [{ split: null, kind: m.kind, exports }];
  const owners = new Set(
    (apisByFile.get(m.file) ?? []).map((a) => a.ownerFn).filter((f): f is string => Boolean(f)),
  );
  const schema = exports.filter((e) => e.kind === "schema");
  const api = exports.filter((e) => e.kind !== "schema" && namesOf(e).some((n) => owners.has(n)));
  const rest = exports.filter((e) => !schema.includes(e) && !api.includes(e));
  const policyFns = new Set(
    (m.policyRules ?? []).filter((p) => p.exported !== false && p.fn).map((p) => p.fn as string),
  );
  const parts: OraclePart[] = [];
  if (schema.length) parts.push({ split: "schema", kind: "schema", exports: schema });
  if (api.length) parts.push({ split: "api", kind: "api-client", exports: api });
  if (rest.length && rest.some((e) => namesOf(e).some((n) => policyFns.has(n))))
    parts.push({ split: "policy", kind: "mixed", exports: rest });
  // One surviving part needs no suffix: the module simply IS that oracle.
  if (parts.length === 1 && parts[0].split === "policy") parts[0] = { ...parts[0], split: null };
  return parts;
}

export function rankModules(
  graph: UiGraph,
  cfg: UnitConfig,
  opts: { appShort: string; root: string; apisByFile?: Map<string, ApiRow[]> },
): { targets: ModuleTarget[]; nonCoverage: NonCoverageEntry[] } {
  const nodes = graph.nodes as GraphNode[];
  const modules = nodes.filter((n): n is ModuleNode => n.type === "module");
  const edges = graph.edges as Edge[];
  const apisByFile = opts.apisByFile ?? apisByFileOf(graph);

  const targets: ModuleTarget[] = [];
  const nonCoverage: NonCoverageEntry[] = [];

  for (const m of modules) {
    const exports = testableExports(m);

    // --- decision 54's boundary, read off the graph ------------------------
    if (m.oracle !== "derivable") {
      nonCoverage.push(nonCoverageRow(m, m.oracleReason));
      continue;
    }
    // A derivable KIND the operator has switched off for this app.
    //
    // `unit.kinds` filters KIND-derived oracles. A `policy` oracle is not
    // kind-derived — it comes from the module refusing something — so a `util`
    // module that enforces a rule still qualifies. Without this carve-out the
    // kinds filter silently undoes decision 62: the classifier would find the
    // policy oracle and the config would throw it away.
    //
    // A `mixed` module is filtered per PART below (U4): its schema part needs
    // `schema` enabled, its api part `api-client`.
    // `ng-validators` is kind-free for the same reason (U6): an exported form
    // factory states its validators whatever its module is classified as.
    const hasKindFreeOracle = (m.oracles ?? []).some((o) => o.kind === "policy" || o.kind === "ng-validators");
    if (m.kind !== "mixed" && !cfg.kinds.includes(m.kind) && !hasKindFreeOracle) {
      nonCoverage.push(nonCoverageRow(m, `kind \`${m.kind}\` is not in this app's \`unit.kinds\``));
      continue;
    }
    // Derivable but nothing to assert against.
    if (!exports.length) {
      nonCoverage.push(nonCoverageRow(m, "no testable exports — the module exposes only types or components"));
      continue;
    }
    const parts = oracleParts(m, exports, apisByFile).filter(
      (p) => p.split === null || p.split === "policy" || cfg.kinds.includes(p.kind),
    );
    if (!parts.length) {
      nonCoverage.push(
        nonCoverageRow(
          m,
          "mixed module — once its components are set aside, no export carries an oracle this app's " +
            "`unit.kinds` admits (no schema export, no export that issues a request, no reachable policy rule)",
        ),
      );
      continue;
    }

    const blockedBy: string[] = [];

    // --- decision 33: the emitter verifies the specifier -------------------
    if (!m.moduleSpecifier) {
      blockedBy.push("unresolvable-import: file lies outside every configured alias root");
    } else if (!resolveAliasSpecifier(opts.root, m.moduleSpecifier)) {
      blockedBy.push(
        `unresolvable-import: \`${m.moduleSpecifier}\` does not resolve against tsconfig paths`,
      );
    }

    const importers = importerCount(edges, m.id);
    // A type-only import has no runtime presence: never a boundary to mock (C13).
    const mockSurface = edges
      .filter((e) => e.type === "IMPORTS" && e.from === m.id && !(e.meta as { typeOnly?: boolean } | undefined)?.typeOnly)
      .map((e) => e.to)
      .sort();

    for (const part of parts) {
      const reasons: string[] = [
        `risk-${m.risk?.tier ?? "low"}(${m.risk?.score ?? 0})`,
        `oracles:${(m.oracles ?? []).map((o) => o.kind).join("+") || "none"}`,
        `${part.exports.length}-exports`,
      ];
      if (part.split) reasons.push(`split:${part.split}`);
      if (importers) reasons.push(`${importers}-importers`);
      if (blockedBy.length) reasons.push("blocked");

      const base: Omit<ModuleTarget, "id" | "exports" | "part" | "testFile" | "apiIds" | "contractsMissing"> = {
        app: graph.nodes.find((n) => n.type === "app")?.label ?? opts.appShort,
        moduleId: m.id,
        file: m.file,
        kind: part.kind,
        oracleReason: m.oracleReason,
        importSpecifier: m.moduleSpecifier,
        exportKind: exportKindOfList(part.exports),
        mockSurface,
        packages: m.packages,
        rank: 0,
        rankReasons: reasons,
        blockedBy,
        packetHash: null,
        split: part.split,
      };

      // --- §7 splitting ----------------------------------------------------
      const partId = part.split ? `${moduleIdSlug(opts.appShort, m)}.${part.split}` : moduleIdSlug(opts.appShort, m);
      const chunks = chunkExports(part.exports, cfg.maxExports);
      chunks.forEach((chunk, i) => {
        const id = chunks.length > 1 ? `${partId}.${i + 1}` : partId;
        const apiIds = [
          ...new Set(apiRowsFor({ ...base, exports: chunk }, m, apisByFile).map((a) => a.id)),
        ].sort();
        targets.push({
          ...base,
          id,
          exports: chunk,
          part: chunks.length > 1 ? i + 1 : null,
          testFile: `${cfg.staged}/${id}.staged.ts`.replace(/\\/g, "/"),
          apiIds,
          contractsMissing: apiIds.slice(),
        });
      });
    }
  }

  // Rank: unblocked first, then kind, then importer count desc, then exports
  // desc, then id — fully deterministic, no filesystem order anywhere.
  // Risk first, then oracle completeness. Kind alone put a low-risk schema
  // module above the app's only authorization control.
  const riskOf = (id: string) =>
    modules.find((m) => m.id === id)?.risk?.score ?? 0;
  targets.sort((a, b) => {
    const ab = a.blockedBy.length ? 1 : 0;
    const bb = b.blockedBy.length ? 1 : 0;
    if (ab !== bb) return ab - bb;
    const ar = riskOf(a.moduleId);
    const br = riskOf(b.moduleId);
    if (ar !== br) return br - ar;
    const ak = KIND_RANK[a.kind] ?? 9;
    const bk = KIND_RANK[b.kind] ?? 9;
    if (ak !== bk) return ak - bk;
    const ai = importerCount(edges, a.moduleId);
    const bi = importerCount(edges, b.moduleId);
    if (ai !== bi) return bi - ai;
    if (a.exports.length !== b.exports.length) return b.exports.length - a.exports.length;
    return a.id.localeCompare(b.id);
  });
  targets.forEach((t, i) => (t.rank = i + 1));

  nonCoverage.sort((a, b) => a.file.localeCompare(b.file));
  return { targets, nonCoverage };
}

/** Build a non-coverage row, separating "no oracle" from "no risk" (§9). */
function nonCoverageRow(m: ModuleNode, reason: string): NonCoverageEntry {
  const risk = m.risk?.tier ?? "low";
  return {
    moduleId: m.id,
    file: m.file,
    specifier: m.moduleSpecifier,
    kind: m.kind,
    reason,
    mustAssert: mustAssertFor(m),
    risk,
    riskScore: m.risk?.score ?? 0,
    riskSignals: m.risk?.signals ?? [],
    oracleGap: risk !== "low",
  };
}

/** What a future human-authored test would have to assert (§9). */
function mustAssertFor(m: ModuleNode): string {
  switch (m.kind) {
    case "util":
      return "the intended output for each helper, once stated in a docstring, a type, or a spec — not whatever it returns today";
    case "barrel":
      return "nothing; a barrel re-exports and has no behaviour of its own";
    // No `mixed` case (U4): the emitter now splits a mixed module by oracle
    // itself, so "split the module" was advice to do what already happened.
    case "model":
      return "nothing; a model file declares types only and has no behaviour";
    default:
      return "state the intended behaviour in source first; until then any assertion would be a characterization test";
  }
}

/**
 * §7 splitting. Never separates a schema from the schemas it derives from —
 * `accountSchema = accountSchemaBase.extend({…})` is one oracle in two
 * bindings, and splitting them hands the designer half a rule set. This is the
 * module suite's equivalent of "never split mid-form".
 */
export function chunkExports(exports: ModuleExport[], max: number): ModuleExport[][] {
  if (exports.length <= max) return [exports];
  const schemas = exports.filter((e) => e.kind === "schema");
  const rest = exports.filter((e) => e.kind !== "schema");
  const out: ModuleExport[][] = [];
  // Schemas travel together even when that overflows `max`.
  if (schemas.length) out.push(schemas);
  for (let i = 0; i < rest.length; i += max) out.push(rest.slice(i, i + max));
  return out.filter((c) => c.length);
}

/** `module:app:src/validation/schemas.ts` + `saas` -> `saas.validation.schemas` */
export function moduleIdSlug(appShort: string, m: ModuleNode): string {
  const fromSpecifier = m.moduleSpecifier?.replace(/^@\//, "").replace(/^@/, "");
  const raw =
    fromSpecifier ??
    m.file
      .replace(/\.(tsx?|jsx?)$/, "")
      .replace(/^(client|src|app)\//, "");
  return `${appShort}.${raw.replace(/[\\/]/g, ".").replace(/^\.+|\.+$/g, "")}`;
}

// ===========================================================================
// Packet body
// ===========================================================================

const ORACLE_GUIDANCE: Record<string, { states: string; mayAssert: string }> = {
  schema: {
    // NOT "every field": the extractor is a text walker, and a field whose
    // value is an identifier cannot be read as a rule. Claiming completeness
    // here is what let a partial table be designed against in good faith.
    // Whatever is unreadable is listed under the table instead.
    states: "each field this packet could read, and the zod rule chain that validates it",
    mayAssert:
      "that a value satisfying the rules parses, and that a value violating each NAMED rule fails on that field",
  },
  "api-client": {
    // The response-shape half of this promise is withdrawn: `ApiNode` records
    // method, path template, query params and on-mount, and nothing about what
    // a call resolves to. An oracle that says less and is true beats one that
    // says more and is not. With a backend contract it comes back — from the
    // other side of the wire, never from the frontend (decision 64).
    states: "method, path template and query params per call",
    mayAssert: "that the client issues that method to that path",
  },
  store: {
    states: "each action arm and the state transition its `case` performs",
    mayAssert: "that dispatching the action produces that transition",
  },
  hooks: {
    states: "the declared state machine: states, transitions, and what triggers each",
    mayAssert: "that each declared transition occurs",
  },
  // --- Angular kinds (U5, decision 65) ---------------------------------------
  guard: {
    states:
      "the leading return guards and throws of its `canActivate` / `canLoad`, verbatim, with the conditions each sits under and where each tested value comes from",
    mayAssert: "that each stated condition produces its stated return (or throw)",
  },
  resolver: {
    states:
      "the leading return guards and throws of its `resolve`, verbatim, with the conditions each sits under and where each tested value comes from",
    mayAssert: "that each stated condition produces its stated return (or throw)",
  },
  interceptor: {
    states:
      "that it rewrites every request (`req.clone({ setHeaders / setParams })`), plus the policy rules its `intercept` enforces",
    mayAssert:
      "that a request passing through carries what the clone adds — where this packet states WHAT it adds — and each stated policy row",
  },
  pipe: {
    // Decision 54 / U3: a pipe's formatted output is not stated anywhere a
    // tool can read. Only its refusals are.
    states: "only the policy rules its `transform` enforces — never its formatted output",
    mayAssert: "each policy row's stated return for its stated condition, and nothing about formatted output",
  },
  util: {
    states: "only the policy rules the module enforces — never what a helper returns otherwise",
    mayAssert: "each policy row's stated effect for its stated condition",
  },
};

/** The api-client guidance when at least one row has a backend contract (U1). */
const API_CLIENT_WITH_CONTRACT = {
  states:
    "method, path template and query params per call, plus — for a row with a backend contract — the request and response schemas that contract states",
  mayAssert:
    "that the client issues that method to that path; for a row with a contract: the request body as `objectContaining` over the fields its request schema REQUIRES, mock-return fixtures that validate against the contract response for the status you use (checked before execution), and a mapped response only where §5.2's declared return type AND the contract schema both state the field",
};

/**
 * A backend contract as a packet cites it (K0.3). Read from the contract
 * file's frontmatter and sections only — never from the frontend.
 */
export interface ContractInfo {
  apiId: string;
  slug: string;
  /** Relative to `qa/`: `api-contracts/<slug>.md`. */
  file: string;
  hash: string | null;
  statuses: string[];
  auth: string | null;
  hasRequestSchema: boolean;
  cleanup: string | null;
  /** Why this contract cannot be cited — malformed or unstamped. Null when usable. */
  unusable: string | null;
}

/**
 * Load every contract under `<qaDir>/api-contracts/`, keyed by api id.
 *
 * A contract with parse problems, no `contract-hash`, or a body that changed
 * since it was stamped is returned with `unusable` set: the packet names it
 * and does NOT license anything from it, because a spec citing an unstamped
 * hash is exactly what the runner guard fails.
 */
export function loadContracts(qaDir: string): Map<string, ContractInfo> {
  const out = new Map<string, ContractInfo>();
  const dir = path.join(qaDir, "api-contracts");
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".md")).sort()) {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const c = parseContract(text, f);
    if (!c.apiId) continue;
    const unusable = c.problems.length
      ? c.problems.join("; ")
      : !c.contractHash
        ? "not stamped — run `ui:api-contracts --stamp`"
        : c.contractHash !== contractBodyHash(text)
          ? "body changed since stamped — run `ui:api-contracts --stamp`"
          : null;
    out.set(c.apiId, {
      apiId: c.apiId,
      slug: c.slug,
      file: `api-contracts/${f}`,
      hash: c.contractHash,
      statuses: Object.keys(c.responses).sort(),
      auth: c.auth,
      hasRequestSchema: c.request !== null,
      cleanup: c.cleanup,
      unusable,
    });
  }
  return out;
}

/**
 * The zod major version an app uses, from its `package.json` (U21). Null when
 * it cannot be read — issue codes differ between v3 and v4, so a packet then
 * says so rather than guessing.
 */
export function zodMajorOf(root: string): number | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const range = pkg.dependencies?.zod ?? pkg.devDependencies?.zod ?? pkg.peerDependencies?.zod;
    const m = range ? /(\d+)/.exec(range.replace(/^npm:zod@/, "")) : null;
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/**
 * The zod issue each rule in a chain raises when violated (U21), keyed on the
 * zod major version. The MESSAGE stays a declared gap (it is the library's
 * default text); the issue CODE is a stable, failable assertion.
 *
 * Read off the rule text only. String literals are blanked first so a message
 * such as "min 3" cannot be read as a rule.
 */
export function zodIssuesFor(rule: string, major: number): string[] {
  const v4 = major >= 4;
  const text = rule.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""');
  const found: string[] = [];
  const base = /^\s*z\s*\.\s*(\w+)/.exec(text)?.[1] ?? null;
  if (base === "literal") found.push(v4 ? "`invalid_value`" : "`invalid_literal`");
  else if (base === "enum" || base === "nativeEnum") found.push(v4 ? "`invalid_value`" : "`invalid_enum_value`");
  else if (base === "union") found.push("`invalid_union`");
  else if (base === "discriminatedUnion") found.push(v4 ? "`invalid_union`" : "`invalid_union_discriminator`");
  const FORMATS = new Set([
    "email", "url", "uuid", "cuid", "cuid2", "ulid", "emoji", "ip", "ipv4", "ipv6", "datetime", "base64", "nanoid",
  ]);
  // Only the chain OUTSIDE the base call's own parentheses (`z.array(z.string()).min(1)`).
  let depth = 0;
  let outer = "";
  for (const ch of text) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (depth <= 1) outer += ch;
    if (ch === ")" || ch === "]" || ch === "}") depth--;
  }
  const re = /\.\s*(\w+)\s*\(\s*(-?\d+(?:\.\d+)?)?/g;
  for (let m = re.exec(outer); m; m = re.exec(outer)) {
    const [, fn, n] = m;
    if (fn === base && m.index === outer.indexOf(".")) continue;
    if (fn === "min" || fn === "gte") found.push(`\`too_small\` (minimum ${n ?? "?"})`);
    else if (fn === "gt") found.push(`\`too_small\` (minimum ${n ?? "?"}, exclusive)`);
    else if (fn === "positive") found.push("`too_small` (minimum 0, exclusive)");
    else if (fn === "nonnegative") found.push("`too_small` (minimum 0)");
    else if (fn === "nonempty") found.push("`too_small` (minimum 1)");
    else if (fn === "max" || fn === "lte") found.push(`\`too_big\` (maximum ${n ?? "?"})`);
    else if (fn === "lt") found.push(`\`too_big\` (maximum ${n ?? "?"}, exclusive)`);
    else if (fn === "negative") found.push("`too_big` (maximum 0, exclusive)");
    else if (fn === "nonpositive") found.push("`too_big` (maximum 0)");
    else if (fn === "length") found.push(`\`too_small\` / \`too_big\` (exactly ${n ?? "?"})`);
    else if (fn === "regex") found.push(v4 ? "`invalid_format` (format `regex`)" : "`invalid_string` (validation `regex`)");
    else if (FORMATS.has(fn)) found.push(v4 ? `\`invalid_format\` (format \`${fn}\`)` : `\`invalid_string\` (validation \`${fn}\`)`);
    else if (fn === "startsWith" || fn === "endsWith" || fn === "includes")
      found.push(v4 ? `\`invalid_format\` (format \`${fn.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}\`)` : `\`invalid_string\` (validation \`${fn}\`)`);
    else if (fn === "int") found.push(`\`invalid_type\` (expected ${v4 ? "int" : "integer"})`);
    else if (fn === "multipleOf" || fn === "step") found.push("`not_multiple_of`");
    else if (fn === "refine" || fn === "superRefine" || fn === "check") found.push("`custom` (from a refinement)");
  }
  if (base && ["string", "number", "boolean", "bigint", "date", "array", "object"].includes(base))
    found.push("`invalid_type` (wrong type, or missing)");
  // Collapse repeats — four `.regex()` calls are one code, four times.
  const counts = new Map<string, number>();
  for (const f of found) counts.set(f, (counts.get(f) ?? 0) + 1);
  return [...counts.entries()].map(([f, c]) => (c > 1 ? `${f} ×${c}` : f));
}

/** Everything a packet body needs beyond its own target. Built once per run. */
export interface PacketContext {
  moduleById: Map<string, ModuleNode>;
  /** `<from>-><to>` -> the identifiers bound by that IMPORTS edge. */
  importNames: Map<string, string[]>;
  /** app-root-relative file -> the ApiNodes declared in it (api-client oracle). */
  apisByFile: Map<string, ApiRow[]>;
  /** Backend contracts by api id (K0.3). Absent or empty: no contract exists. */
  contractsByApi?: Map<string, ContractInfo>;
  /** Which harness the app runs under; wording of §5.5/§5.6 follows it. Default react. */
  stack?: "react" | "angular";
  /**
   * Zod major version from the app's package.json (U21). `null` = looked for
   * and not readable; `undefined` = not looked for (the column is then omitted).
   */
  zodMajor?: number | null;
  /**
   * Whether the graph records `ApiNode.methodExplicit` at all. An older graph
   * has no such field, and reading its absence as "no method passed" would
   * print a false statement on every GET. Default true.
   */
  methodExplicitRecorded?: boolean;
  /**
   * Existing coverage per module, from `qa/unit-coverage.json` (§5.7).
   * Absent when that file has not been produced yet.
   */
  coverageByModule?: Map<
    string,
    {
      rung: string;
      asserted: number;
      total: number;
      unasserted: string[];
      coveredBy: { file: string; origin: string }[];
      /** A recorded run supplied execution evidence. False = static only. */
      executed: boolean;
    }
  >;
}

/** A value safe inside one markdown table cell. */
const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/**
 * Inline code safe inside one table cell. Source text often holds backticks
 * (template literals), which close a single-backtick span early and garble
 * the row; a padded double-backtick span survives them.
 */
const code = (s: string): string => {
  const c = cell(s);
  return c.includes("`") ? "`` " + c + " ``" : "`" + c + "`";
};

/**
 * A type's members, nested (U13): `account: AccountFormValues = { email: string }`.
 * Bounded like the scanner's expansion, so a recursive type cannot run away.
 */
function renderMembers(ms: TypeMember[], depth = 0): string {
  return ms
    .map(
      (mm) =>
        `${mm.name}${mm.optional ? "?" : ""}${mm.type ? `: ${mm.type}` : ""}` +
        (mm.members?.length && depth < 3 ? ` = { ${renderMembers(mm.members, depth + 1)} }` : ""),
    )
    .join("; ");
}

/**
 * Per-target context that is NOT part of the packet's core (S2/S6): the
 * "observed in runs" block printed at the end of §5.7, and the §5.8
 * maintenance section. Both arrive pre-rendered so the body stays a pure
 * function of its inputs.
 */
export interface BodyExtras {
  observed?: string[];
  maintenance?: string[];
  /**
   * §5.11: the `qa-source-oracle` answers for this module, embedded only when
   * the file passes the answer format. Left out of `packet-hash`
   * (`modulePacketHash`); a spec tracks each answer it uses by its own hash.
   */
  sourceAnswers?: SourceAnswers | null;
  /** Why an answers file on disk was NOT embedded, for the frontmatter; null when none was rejected. */
  sourceAnswersRejected?: string | null;
}

export function buildPacketBody(
  t: ModuleTarget,
  cfg: UnitConfig,
  ctx: PacketContext,
  extra: BodyExtras = {},
): string {
  const L: string[] = [];
  const angular = ctx.stack === "angular";
  const mod = ctx.moduleById.get(t.moduleId);
  const calls = apiRowsFor(t, mod, ctx.apisByFile);
  const contractOf = (a: ApiNode): ContractInfo | undefined => ctx.contractsByApi?.get(a.id);
  const usable = (a: ApiNode): ContractInfo | undefined => {
    const c = contractOf(a);
    return c && !c.unusable ? c : undefined;
  };
  const anyContract = calls.some((a) => usable(a));
  const g =
    t.kind === "api-client" && anyContract
      ? API_CLIENT_WITH_CONTRACT
      : (ORACLE_GUIDANCE[t.kind] ?? {
          states: "the rules that constitute the oracle",
          mayAssert: "only what those rules state",
        });

  L.push(`## 5.1 Mission`, ``);
  L.push(
    `\`${t.file}\` is a \`${t.kind}\` module with ${t.exports.length} testable export(s)` +
      (t.split
        ? ` — the **\`${t.split}\` part** of a mixed module, split by oracle (§7 rule 1); its component exports belong to the component lane`
        : "") +
      `. ` +
      `It ranked #${t.rank} because: ${t.rankReasons.join(", ")}. ` +
      `Its oracle is derivable — ${t.oracleReason}. ` +
      `Your GOAL is \`executed-green\`: every export in §5.3 driven by a test that ran under ` +
      `${angular ? "Karma (Jasmine, real Chrome)" : "vitest"} and asserted this module's stated rules, not its current behaviour. Note that ` +
      `the \`covered:\` flag on each export below is a weaker, measured fact — a test file ` +
      `names that export and contains an assertion — and is NOT a claim that anything passed.`,
    ``,
  );

  L.push(`## 5.2 Import & instantiation`, ``);
  if (t.importSpecifier) {
    const named = t.exports.filter((e) => e.name !== "default").map((e) => e.name);
    const hasDefault = t.exports.some((e) => e.name === "default");
    const parts: string[] = [];
    if (hasDefault) parts.push("Default");
    if (named.length) parts.push(`{ ${named.join(", ")} }`);
    L.push("```ts", `import ${parts.join(", ")} from "${t.importSpecifier}";`, "```", ``);
    L.push(
      `The specifier is alias-form and **this emitter has already resolved it** against ` +
        `tsconfig \`paths\` (decision 33). Copy it verbatim; do not convert it to a relative path.`,
      ``,
    );
  } else {
    L.push(`None. This module has no resolvable alias-form specifier — see \`blocked-by\`.`, ``);
  }
  // Signatures, not just arities.
  //
  // `arity 2` with no parameter names or types is not a call shape, and a
  // designer with no source access must then take the shape from somewhere
  // else. On the first real run that meant a hand-written conventions example
  // asserting a one-argument object call against `apiRequest(path, init?)`, and
  // every api-client assertion in the run was shaped wrong. The scanner has had
  // these in the AST all along.
  // U14: a parameter the member sends as its request body gets its shape from
  // the backend contract — the frontend's own annotation (often implicit
  // `any` on Angular) is not an oracle for what goes over the wire.
  const wireShape = (owner: string | null, pp: ParamSpec): string => {
    if (!owner) return "";
    const a = calls.find((c) => !c.alsoSite && c.ownerFn === owner && c.body === pp.name);
    const c = a && usable(a);
    return c?.hasRequestSchema ? ` — wire shape: ${c.file} request schema` : "";
  };
  const sig = (params: ParamSpec[] | undefined, arity: number | null, owner: string | null = null): string => {
    if (params?.length)
      return params
        .map(
          (pp) =>
            `${pp.name}${pp.optional ? "?" : ""}${pp.type ? `: ${pp.type}` : ""}` +
            wireShape(owner, pp) +
            (pp.properties?.length ? ` /* { ${pp.properties.join(", ")} } */` : "") +
            // A type NAME is not a shape. Expanded where the declaration is local.
            (pp.members?.length
              ? ` /* ${pp.type} = { ${renderMembers(pp.members)} } */`
              : ""),
        )
        .join(", ");
    if (arity === null) return "…";
    return Array.from({ length: arity }, (_, i) => `a${i + 1}`).join(", ");
  };
  L.push(`Export signatures:`, ``);
  for (const e of t.exports) {
    const callable = e.params?.length || e.arity !== null;
    L.push(
      `- \`${e.name}\` — ${e.kind}` +
        (callable ? ` — \`${e.name}(${sig(e.params, e.arity, e.name)})\`` : "") +
        (e.arity !== null && !e.params?.length ? ` — **types not recorded**` : ""),
    );
    const isClass = e.constructorParams !== undefined;
    if (isClass) {
      // An injected dependency is something the test must PROVIDE before the
      // class can be constructed. Stated from the constructor, not the imports.
      const ps = e.constructorParams;
      const via = e.constructorFrom ? ` (inherited from \`${e.constructorFrom}\`)` : "";
      L.push(
        ps === null || ps === undefined
          ? `  - constructor — inherited from \`${e.constructorFrom ?? "a parent class"}\`, which this ` +
              `scanner could not resolve. Its parameters are **NOT stated** — raise it; do not ` +
              `assume it takes none.`
          : ps.length
            ? `  - constructor${via} — \`new ${e.name}(${sig(ps, ps.length)})\`. In Angular these ` +
                `are injected: each type must be provided to \`TestBed\` (real or mocked per §5.5), ` +
                `or construction fails with \`NullInjectorError\`.`
            : `  - constructor${via} — takes no parameters.`,
      );
    }
    if (e.members?.length) {
      L.push(`  - callable members (this is the surface a test invokes):`);
      // A class's methods are called on an instance, not on the class.
      const recv = isClass ? `<${e.name} instance>` : e.name;
      for (const m of e.members)
        L.push(
          `    - \`${m.static ? e.name : recv}.${m.name}(${sig(m.params, m.arity, m.name)})\`` +
            ` → ${m.returns ? `\`${m.returns}\`` : "*return not recorded*"}` +
            `${m.arity === null && !m.params?.length ? " — arity undetermined" : ""}`,
        );
    }
  }
  L.push(
    ``,
    `A parameter shown with a type is stated by the module's own declaration. A parameter shown ` +
      `as \`a1\` is **arity only** — its shape is NOT stated, and inventing one is a guess. If an ` +
      `assertion you intend to write depends on a shape this section does not give, that is a ` +
      `question, not an inference from any other document.`,
    ``,
  );

  L.push(`## 5.3 Exports to cover`, ``);
  {
    const cov = ctx.coverageByModule?.get(t.moduleId);
    for (const e of t.exports) {
      // `covered` was hardcoded false, which contradicted §5.7 the moment that
      // section became real and left the designer unable to scope itself.
      const covered = cov ? cov.asserted > 0 && !cov.unasserted.includes(e.name) : null;
      L.push("```");
      L.push(`- id: ${t.moduleId}`);
      L.push(`  name: ${e.name}`);
      L.push(`  kind: ${e.kind}`);
      L.push(`  arity: ${e.arity === null ? "null" : e.arity}`);
      if (e.members?.length) L.push(`  members: [${e.members.map((m) => m.name).join(", ")}]`);
      if (e.constructorParams?.length)
        L.push(`  injects: [${e.constructorParams.map((p) => p.type ?? p.name).join(", ")}]`);
      L.push(`  covered: ${covered === null ? "unknown — run ui:unit-coverage first" : covered}`);
      L.push("```");
    }
  }
  L.push(``);

  L.push(`## 5.4 Oracle inventory`, ``);
  L.push(
    `**Module kind \`${t.kind}\`.** For this kind the oracle is ${g.states}. ` +
      `You may assert ${g.mayAssert} — and nothing else.`,
    ``,
  );
  // --- the oracle itself, inlined -----------------------------------------
  let stated = false;

  if (t.kind === "schema" && mod?.schemaRules) {
    const names = t.exports.map((e) => e.name).filter((n) => mod.schemaRules?.[n]);
    for (const name of names) {
      const fields = mod.schemaRules[name];
      L.push(`**\`${name}\`**`, ``);
      // U21: the issue CODE each rule raises. A rule with no message cannot be
      // asserted on text, and "fails on that field" alone often cannot fail —
      // the code can. Keyed on the zod major version: v3 and v4 differ.
      const withIssues = ctx.zodMajor !== undefined;
      const major = ctx.zodMajor ?? null;
      L.push(
        withIssues
          ? `| field | rule (verbatim from source) | expected issue (${major === null ? "zod version unknown" : `zod v${major}`}) |`
          : `| field | rule (verbatim from source) |`,
        withIssues ? `|---|---|---|` : `|---|---|`,
      );
      for (const [field, rule] of Object.entries(fields)) {
        const esc = rule.replace(/\|/g, "\\|");
        if (!withIssues) {
          L.push(`| \`${field}\` | \`${esc}\` |`);
          continue;
        }
        const issues = major === null ? [] : zodIssuesFor(rule, major);
        L.push(
          `| \`${field}\` | \`${esc}\` | ` +
            (major === null
              ? "*not stated — zod version unreadable*"
              : issues.length
                ? issues.join("<br>")
                : "*none — this chain states no refusal*") +
            ` |`,
        );
      }
      L.push(``);
      if (withIssues && major === null)
        L.push(
          `> The zod version could not be read from the app's \`package.json\`, and issue codes ` +
            `differ between v3 and v4 (\`invalid_string\` vs \`invalid_format\`). Assert the failing ` +
            `**path** only; an issue code this packet does not state is a question.`,
        );
      // What the walker could NOT read for this schema. Printed directly under
      // its own table, because a gap listed elsewhere is a gap a designer
      // fixtures around without noticing.
      const gap = mod.schemaGaps?.[name];
      const unreadable = Object.entries(gap?.fields ?? {});
      if (unreadable.length) {
        L.push(
          `> ⚠️ **${unreadable.length} further field(s) exist on this schema that the packet ` +
            `cannot state as a rule.** They are real and usually REQUIRED — a fixture that ` +
            `omits them will be rejected wholesale, and every positive row will fail on ` +
            `\`…=Required\` for a reason no table above explains.`,
          ``,
          `| field | written as | what it means |`,
          `|---|---|---|`,
        );
        for (const [field, expr] of unreadable) {
          const isSchema = Boolean(mod.schemaRules?.[expr]) || /Schema\b/.test(expr);
          L.push(
            `| \`${field}\` | \`${expr.replace(/\|/g, "\\|")}\` | ` +
              (isSchema
                ? `a nested schema — its rules are that schema's own table`
                : `not readable as a rule from source text`) +
              ` |`,
          );
        }
        L.push(
          ``,
          `Include these fields in every fixture you expect to PARSE. Do not assert a rule ` +
            `for them that this packet does not state — if you need one, that is a question.`,
          ``,
        );
      }
      if (gap?.derivedFrom)
        L.push(
          `> Derived: \`${name} = ${gap.derivedFrom.base}.${gap.derivedFrom.op}(…)\`. The table ` +
            `above is the resolved result, base included.`,
          ``,
        );
      stated = true;
    }
    const missing = t.exports.map((e) => e.name).filter((n) => !mod.schemaRules?.[n]);
    if (missing.length)
      L.push(
        `> **No rule map extracted for:** ${missing.map((n) => `\`${n}\``).join(", ")}. ` +
          `The scanner knows only that the initializer is not a literal \`z.object({…})\` it ` +
          `could walk — it has NOT established where the fields live. Treat this as a ` +
          `**producer defect** and report it; do not assume the fields appear under another ` +
          `schema in this packet.`,
        ``,
      );
  }

  // --- api-client oracle: the requests, and their backend contracts --------
  if (calls.length) {
    // `issued by` is the join §5.2 and §5.4 previously left to the reader. With
    // ten members against eight rows and three plausible emitters of the same
    // path, name-matching is a guess — which is exactly what the no-source rule
    // forbids, so a designer had to register the row as non-coverage instead.
    // `on mount` is React's question — it is set only by the `useEffect`
    // branch, so on any other stack every row would read "no": true by
    // construction and unfalsifiable. Where the scanner resolved a URL base
    // instead, that is the column a test actually needs, because an app with
    // four bases needs to know which one a path hangs off.
    const hasBase = calls.some((a) => a.urlBase !== undefined);
    const explicitRecorded = ctx.methodExplicitRecorded !== false;
    // U12: fetch's default GET and a written GET differ in a test — the first
    // passes no method option at all.
    const defaultGet = (a: ApiRow): boolean =>
      a.method === "GET" && explicitRecorded && !a.alsoSite && a.methodExplicit !== true;
    const methodCell = (a: ApiRow): string =>
      defaultGet(a) ? "`GET` (default — no method passed)" : `\`${a.method}\``;
    // U14: the body expression as written, and — with a contract — where its
    // wire shape is stated. The expression is the frontend's; the shape is not.
    const bodyCell = (a: ApiRow): string => {
      if (a.alsoSite) return "*not recorded for this call site*";
      // The scanner caps the expression at 80 characters without marking it,
      // so a body at the cap is stated as possibly incomplete.
      const expr = a.body ? `${code(a.body)}${a.body.length >= 80 ? " *(cut at 80 chars)*" : ""}` : "—";
      const c = usable(a);
      return c?.hasRequestSchema ? `${expr}<br>wire shape: \`${c.file}\` request schema` : expr;
    };
    // U1 / K0.5: the contract, with enough of its hash that a reader can match it.
    const contractCell = (a: ApiRow): string => {
      const c = contractOf(a);
      if (!c) return "none";
      if (c.unusable) return `\`${c.file}\` — **unusable**: ${cell(c.unusable)}`;
      return (
        `\`${c.file}\` @\`${(c.hash ?? "").slice(0, 8)}\` · statuses ${c.statuses.join(", ") || "none"} · ` +
        `request schema: ${c.hasRequestSchema ? "yes" : "no"} · cleanup: ${c.cleanup ? `\`${c.cleanup}\`` : "none"}`
      );
    };
    L.push(
      hasBase
        ? `| issued by | method | base | path template | query params | request body | contract |`
        : `| issued by | method | path template | query params | on mount | request body | contract |`,
      `|---|---|---|---|---|---|---|`,
    );
    for (const a of calls) {
      const who = a.ownerFn ? `\`${a.ownerFn}\`` : "*(module scope)*";
      // "none sent" and "not recorded" are different facts, and a designer
      // asserting `expectOne(url)` needs to know which it has. A bare `—` is
      // left only for a stack that does not record completeness at all.
      const q = a.queryParams?.length
        ? a.queryParams
            .map(
              (x) =>
                `\`${x.name}\`${x.conditional ? ` *(only when \`${(x.when ?? "set").replace(/\|/g, "\\|")}\`)*` : ""}`,
            )
            .join(", ") + (a.queryComplete === false ? " *(+ possibly more — not recorded)*" : "")
        : a.query.length
          ? a.query.map((x) => `\`${x}\``).join(", ")
          : a.queryComplete === true
            ? "*none sent*"
            : a.queryComplete === false
              ? "*not recorded*"
              : "—";
      L.push(
        hasBase
          ? `| ${who} | ${methodCell(a)} | ${a.urlBase ? `\`${a.urlBase}\`` : "*(page origin)*"} | \`${a.pathTemplate}\` | ${q} | ${bodyCell(a)} | ${contractCell(a)} |`
          : `| ${who} | ${methodCell(a)} | \`${a.pathTemplate}\` | ${q} | ${a.onMount ? "yes" : "no"} | ${bodyCell(a)} | ${contractCell(a)} |`,
      );
    }
    L.push(``);

    // Per-row detail: where every URL value comes from, and what is sent as the
    // body. A placeholder with no stated source cannot be arranged, and a POST
    // with no stated body cannot have its payload asserted.
    const detail = calls.filter(
      (a) => a.pathParams?.length || a.queryParams?.length || a.bodyShape,
    );
    if (detail.length) {
      L.push(`**Request detail** — where each URL value comes from, and the body:`, ``);
      const srcOf = (v: UrlValueSource) =>
        (v.kind === "argument"
          ? `argument \`${v.from}\``
          : v.kind === "literal"
            ? `literal \`${v.from}\``
            : `${v.kind} \`${v.from}\``) + (v.encoded ? " (URI-encoded)" : "");
      for (const a of detail) {
        L.push(`- ${a.ownerFn ? `\`${a.ownerFn}\`` : "*(module scope)*"} — \`${a.method} ${a.pathTemplate}\``);
        for (const v of a.pathParams ?? [])
          L.push(`  - path \`:${v.name}\` ← ${srcOf(v)}${v.when ? ` — **only when \`${v.when}\`**` : ""}`);
        for (const v of a.queryParams ?? []) {
          // Values sent under one shared condition are sent together or not at
          // all — say so, because "each when set" is a different, wrong rule.
          const together = v.conditional && v.when
            ? (a.queryParams ?? []).filter((o) => o !== v && o.when === v.when).map((o) => `\`${o.name}\``)
            : [];
          L.push(
            `  - query \`${v.name}\` ← ${srcOf(v)}` +
              (v.conditional
                ? ` — **sent only when \`${v.when ?? "set"}\`**` +
                  (together.length ? ` (together with ${together.join(", ")} — both or neither)` : "")
                : ""),
          );
        }
        const b = a.bodyShape;
        if (b)
          L.push(
            b.kind === "none"
              ? `  - body: *none sent*`
              : b.kind === "argument"
                ? `  - body ← argument \`${b.param}\`${b.type ? `: \`${b.type}\`` : " *(type not declared)*"}` +
                  (b.members?.length
                    ? ` = { ${b.members.map((m) => `${m.name}${m.optional ? "?" : ""}${m.type ? `: ${m.type}` : ""}`).join("; ")} }`
                    : "")
                : `  - body ← \`${b.expr}\` *(expression, verbatim)*`,
          );
        for (const n of b?.nested ?? [])
          L.push(
            `    - where \`${n.type}\` = { ${n.members.map((m) => `${m.name}${m.optional ? "?" : ""}${m.type ? `: ${m.type}` : ""}`).join("; ")} }`,
          );
      }
      L.push(``);
    }

    L.push(
      `These are **inferred from source, not observed**. Assert that the client issues this ` +
        `method to this path. Assert a request payload ONLY for a row whose contract states a ` +
        `request schema — as \`objectContaining\` over the fields that schema requires. Without a ` +
        `contract, where **Request detail** states that the body IS a named argument, assert only ` +
        `that identity — the request carries exactly the value the test passed in ` +
        `(\`expect(req.request.body).toBe(arg)\`) — never a field, a shape or a type of it ` +
        `(decision 64, amended 2026-10-14). A parameter marked *only when …* is asserted only for ` +
        `a call where that stated condition holds — and its absence for a call where it does not.`,
      ``,
    );
    if (calls.some(defaultGet))
      L.push(
        `> A method shown as \`GET\` *(default — no method passed)* is issued with NO method ` +
          `option. Assert that the option is absent (\`init?.method\` is \`undefined\`), not that it ` +
          `equals \`"GET"\` — the second passes whether or not the source ever wrote a method.`,
        ``,
      );
    // Every usable contract, with its FULL hash, in the body: a contract change
    // must move `packet-hash`, or the runner guard cannot see a stale spec (K0.5).
    const cited = [...new Map(calls.filter((a) => usable(a)).map((a) => [a.id, usable(a)!])).values()].sort((x, y) =>
      x.apiId.localeCompare(y.apiId),
    );
    if (cited.length) {
      L.push(
        `**Backend contracts cited (decision 64).** You may read each file named here ` +
          `(\`ui-graph-out/qa/<file>\`) and no other document. Cite the one a row relies on in the ` +
          `spec's provenance as \`contract: <slug>@<contract-hash>\`; the runner fails the stage ` +
          `when that hash moves.`,
        ``,
      );
      for (const c of cited)
        L.push(
          `- \`${c.apiId}\` → \`${c.file}\` · \`contract: ${c.slug}@${c.hash}\` · auth \`${c.auth ?? "unknown"}\``,
        );
      L.push(
        ``,
        `A mock-return fixture for a contracted row must validate against that contract's response ` +
          `schema for the status you use — it is checked before execution. A mapped response is ` +
          `assertable only where §5.2's declared return type AND the contract both state the field.`,
        ``,
      );
    }
    if (hasBase)
      L.push(
        `> **\`path template\` is the SUFFIX only, and \`base\` names the property it hangs off.** ` +
          `The host is assembled at runtime and does not exist at build time, so match on the ` +
          `suffix — \`expectOne(req => req.url.endsWith(...))\` — and never on an absolute URL. ` +
          `A row whose base is *(page origin)* is served relative to the page and must NOT have a ` +
          `base prepended.`,
        ``,
      );
    if (calls.some((a) => !a.ownerFn))
      L.push(
        `> A row with no \`issued by\` sits at module scope, or the scanner could not name its ` +
          `enclosing function. Do not guess which export issues it — raise it.`,
        ``,
      );
    if (calls.some((a) => a.alsoSite))
      L.push(
        `> A row whose body reads *not recorded for this call site* issues the same METHOD + path ` +
          `as a call in another module, and the graph kept that other call's body and method ` +
          `option. Assert its method and path; its payload here is not stated.`,
        ``,
      );
    stated = true;
  }

  // --- request mutation: what an Angular interceptor adds (U5) --------------
  if ((mod?.oracles ?? []).some((o) => o.kind === "request-mutation")) {
    const byAuth = new Map<string, number>();
    for (const c of ctx.contractsByApi?.values() ?? [])
      if (!c.unusable && c.auth && c.auth !== "unknown" && c.auth !== "none")
        byAuth.set(c.auth, (byAuth.get(c.auth) ?? 0) + 1);
    L.push(
      `**Request mutation.** This interceptor rewrites every request through ` +
        `\`req.clone({ setHeaders / setParams })\`. The graph records THAT it does, not WHICH ` +
        `headers or params it sets.`,
      ``,
    );
    if (byAuth.size) {
      L.push(
        `The backend contracts state the auth scheme a request must carry: ` +
          [...byAuth.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([auth, n]) => `\`${auth}\` (${n} endpoint${n === 1 ? "" : "s"})`)
            .join(", ") +
          `. That is the contract-stated expectation for what leaves this interceptor — for ` +
          `\`bearer\`, an \`Authorization\` header starting \`Bearer \`. Assert only that; any other ` +
          `header or param it adds is not stated here.`,
        ``,
      );
      stated = true;
    } else
      L.push(
        `No backend contract states an auth scheme, so what the clone adds is **not stated**. Do ` +
          `not name a header or param this packet does not state — that is a question.`,
        ``,
      );
  }

  // --- Angular reactive-form validators (U6) --------------------------------
  if (mod?.formRules?.length) {
    stated = true;
    L.push(
      `**Form validators — the error key each Angular \`Validators\` entry reports.**`,
      ``,
      `| form group | field | validator error keys |`,
      `|---|---|---|`,
    );
    for (const fr of mod.formRules)
      for (const f of fr.fields)
        L.push(
          `| \`${fr.group}\` | \`${f.name}\` | ${f.validators.map((v) => `${code(v)}`).join(", ") || "—"} |`,
        );
    L.push(
      ``,
      `Assert \`control.hasError(key)\` with the key exactly as shown. A key shown with a payload ` +
        `— \`maxlength{requiredLength:255}\` — also states the error's value: ` +
        `\`control.getError('maxlength').requiredLength\` is \`255\`. Never assert a rendered message; ` +
        `the key is the oracle.`,
      ``,
    );
  }

  // --- reducer arms (U2) -----------------------------------------------------
  if (mod?.reducerArms?.length) {
    stated = true;
    L.push(
      `**Reducer arms — ${mod.reducerArms.length} action(s) the reducer declares.**`,
      ``,
      `| action arm |`,
      `|---|`,
      ...mod.reducerArms.map((a) => `| ${code(a)} |`),
      ``,
      `Each arm is a transition the source declares. The graph records the arm, not the state it ` +
        `produces: assert a resulting state only where this packet states it, and treat any other ` +
        `as a question. An action type NOT in this list is not handled by any arm.`,
      ``,
    );
  }

  // --- policy oracle: rules the module enforces by refusing ----------------
  //
  // MUST run before the `!stated` halt below. A module whose ONLY oracle is
  // `policy` — precisely the case the `unit.kinds` carve-out exists to admit —
  // otherwise received "no oracle could be extracted … HALT" immediately
  // followed by a fully populated policy table, and the designer contract
  // honours the HALT.
  //
  // A split part (U4) states only the rules its own exports reach: a rule in
  // an export that went to the OTHER part is that packet's row.
  const foreign = new Set(
    t.split && mod ? testableExports(mod).filter((e) => !t.exports.some((x) => x.name === e.name)).flatMap(namesOf) : [],
  );
  const rules = (mod?.policyRules ?? []).filter((p) => !(p.fn && foreign.has(p.fn)));
  if (rules.length) {
    stated = true;
    // Reachable: on the surface, or — for a thrown refusal — through a public
    // caller it propagates to. A throw its own `catch` swallows is never seen.
    const reachable = rules.filter((p) => (p.exported !== false || p.calledBy?.length) && !p.caught);
    const internal = rules.filter((p) => p.exported === false && !p.calledBy?.length);
    const caught = rules.filter((p) => p.caught);
    const modeOf = (p: (typeof rules)[number]) => p.mode ?? "throw";
    L.push(
      `**Policy rules — ${rules.length} rule(s) this module enforces by refusing, returning early, ` +
        `or handling a request error.**`,
      ``,
      `A guard that refuses states its own oracle: the condition IS the rule. Assert the ` +
        `refusal **and its observable consequence** — not merely that a path was called.`,
      ``,
    );
    L.push(
      `| in | reachable? | mode | only when | when this holds | reads (origin) | effect |`,
      `|---|---|---|---|---|---|---|`,
    );
    for (const p of rules)
      L.push(
        `| \`${p.fn ?? "(module scope)"}\` | ${
          p.caught
            ? "**caught locally** — not observable"
            : p.exported !== false
              ? "yes"
              : p.calledBy?.length
                ? `via ${p.calledBy.map((c) => `\`${c}\``).join(", ")}`
                : "**internal**"
        } | ` +
          `\`${modeOf(p)}\` | ` +
          // U8: the enclosing conditions. Without them two nested rules read
          // as duplicates and the refresh path they guard was unprovable.
          (p.within?.length ? p.within.map((w) => `${code(w)}`).join(" ∧ ") : "—") +
          ` | ${code(p.condition)}${p.truncated ? " *(truncated)*" : ""} | ` +
          // U9: where the guard gets the value it tests. A condition over
          // `session.role` with no stated origin is a rule a designer cannot
          // reach: seeding the wrong shape goes green by accident or red
          // indistinguishably from a real defect.
          (p.reads?.length
            ? p.reads.map((r) => `\`${r.name}\` ← ${code(r.from)}`).join("<br>")
            : "*not recorded*") +
          ` | ${code(p.effect)} |`,
      );
    L.push(``);
    if (rules.some((p) => modeOf(p) === "return"))
      L.push(
        `> \`return\` — a **leading guard**: when the condition holds the function returns the ` +
          `stated value and nothing after it runs. Assert the returned value, and that no effect ` +
          `later in the function happened.`,
        ``,
      );
    if (rules.some((p) => modeOf(p) === "catchError"))
      L.push(
        `> \`catchError\` — **the request errors**: fail it ` +
          (angular
            ? `(\`req.flush(body, { status, statusText })\` through \`HttpTestingController\`)`
            : `(the transport mock rejects, or resolves with an error status)`) +
          ` and assert the stated effect. Where the request has a backend contract, use an error ` +
          `status and body that contract states; otherwise the status is yours to choose and the ` +
          `body is not stated.`,
        ``,
      );
    if (rules.some((p) => p.within?.length))
      L.push(
        `> \`only when\` — the rule applies only while every enclosing condition holds, outermost ` +
          `first (an else-branch is shown negated). A fixture must satisfy those before the row is ` +
          `reachable at all.`,
        ``,
      );
    if (internal.length)
      L.push(
        `> ${internal.length} rule(s) above are marked **internal**: their enclosing function is ` +
          `not in §5.3, so you cannot reach them through this module's declared surface. They ` +
          `are **context, not targets** — do not design for them, and do not treat their ` +
          `presence as a contradiction with §5.9. Reaching one would require calling an ` +
          `unexported symbol.`,
        ``,
      );
    if (rules.some((p) => p.calledBy?.length && p.exported === false))
      L.push(
        `> A rule reached **via** a public member sits in a private function: assert it by ` +
          `calling the named public member with an input that triggers the condition — never ` +
          `by calling the private function.`,
        ``,
      );
    if (caught.length)
      L.push(
        `> ${caught.length} rule(s) are **caught locally**: the throw sits inside a \`try\` whose ` +
          `\`catch\` is in the same function, so no caller ever sees the refusal. They are ` +
          `context only and are not counted as an oracle.`,
        ``,
      );
    if (rules.some((p) => p.truncated))
      L.push(
        `> A rule marked *(truncated)* was cut to fit a length cap — its stated condition or ` +
          `effect is INCOMPLETE. Raise it rather than asserting the fragment.`,
        ``,
      );
    if (!reachable.length)
      L.push(
        `> ⚠️ Every policy rule here is internal. This module states no refusal you can assert ` +
          `through its exports — report it as a producer gap.`,
        ``,
      );
  }

  if (!stated)
    L.push(
      `> ⚠️ **No oracle could be extracted for this module.** That is a **producer defect**, ` +
        `not a licence to improvise: report it and HALT. Do NOT open the module to read its ` +
        `rules — deriving assertions from the implementation is exactly the characterization ` +
        `test decision 54 forbids.`,
      ``,
    );

  // The heading itself printed unconditionally, so a module with no applicable
  // bullet emitted an empty "Declared gaps." section.
  const gapBullets: string[] = [];
  // Only where a zod oracle actually applies. This bullet was printing into
  // api-client packets with no schema and no zod dependency, and two designers
  // each spent a paragraph explaining why they ignored it.
  if (t.kind === "schema" && (mod?.oracles ?? []).some((o) => o.kind === "zod-schema"))
    gapBullets.push(
      ctx.zodMajor
        ? `- A rule with no message (\`z.string().email()\`) states the constraint but not the ` +
            `error text — that is zod v${ctx.zodMajor}'s default, not the app's intent. Assert the ` +
            `failure **on that field** with the **expected issue** code the table states; never ` +
            `invent a message string.`
        : `- A rule with no message (\`z.string().email()\`) states the constraint but not the ` +
            `error text. Assert the failure **on that field**; never invent a message string.`,
    );
  // U1: only the rows that still lack a contract. A contracted row states its
  // response schema, and saying "NOT stated" over it would be false.
  const uncontracted = [...new Map(calls.filter((a) => !usable(a)).map((a) => [a.id, a])).values()];
  if (uncontracted.length)
    gapBullets.push(
      `- **Response shapes are NOT stated** for ${
        !anyContract
          ? "any row in this module"
          : uncontracted.map((a) => `\`${a.method} ${a.pathTemplate}\``).join(", ")
      } — no backend contract exists for ${uncontracted.length === 1 ? "it" : "them"}. The graph ` +
        `records method, path template and query params, not what a call resolves to. Assert ` +
        `the request (method + path) only. Do not assert a mapped response — there is no ` +
        `declared shape to assert against, and asserting the value your own mock resolved with ` +
        `proves nothing (\`not-proven\`, decision 35).`,
    );
  if (t.kind === "hooks")
    gapBullets.push(
      `- Decision 54 admits hooks only where a state machine is declared in source. If this ` +
        `module's hook has none, that is a producer defect: return it as a non-coverage entry.`,
    );
  // U18: request sites whose URL the scanner could not fold. Declared, never
  // dropped: an export that issues one has no path oracle for that call.
  const partNames = new Set(t.exports.flatMap(namesOf));
  const apiGaps = (mod?.apiGaps ?? []).filter((gp) =>
    t.split === "schema" ? false : t.split ? Boolean(gp.fn && partNames.has(gp.fn)) : true,
  );
  if (apiGaps.length) {
    gapBullets.push(
      `- **${apiGaps.length} request(s) whose URL the scanner could not fold to a path.** There ` +
        `is no path oracle for these: do not assert their URL, and raise any row that depends on it.`,
      ``,
      `  | issued by | method | URL expression (as written) |`,
      `  |---|---|---|`,
      ...apiGaps.map(
        (gp) => `  | ${gp.fn ? `\`${gp.fn}\`` : "*(module scope)*"} | \`${gp.method}\` | ${code(gp.expr)} |`,
      ),
    );
  }
  if (gapBullets.length) L.push(`**Declared gaps.**`, ``, ...gapBullets, ``);

  L.push(`## 5.5 Mock surface`, ``);
  // Globals first: a module whose I/O does not travel over an import declares
  // no seam from `IMPORTS` edges alone, and the highest-risk case is the worst
  // affected — an api-client that IS the transport imports no api-client, so
  // its MOCK set is empty by construction and every request-conditioned rule in
  // §5.4 is unobservable. Stubbing a global is only legitimate when the packet
  // names it, which is what this section is for.
  const globals = ctx.moduleById.get(t.moduleId)?.globalIO ?? [];
  if (globals.length) {
    L.push(`**Globals this module performs I/O through** — stub these:`, ``);
    for (const gio of globals)
      L.push(`- \`${gio.name}\` — **MOCK** (${gio.kind} I/O, reached as a global, not an import)`);
    L.push(
      ``,
      `These are a declared seam: stubbing one is bounded by this list, exactly as a \`MOCK\` ` +
        `entry below is. Stubbing a global this packet does NOT name is an assumption about ` +
        `source you have no evidence for — raise it instead.`,
      ``,
    );
  }
  // U15: an Angular class receives its collaborators through the constructor,
  // not through its imports — so on Angular the DI list, not the IMPORTS edges,
  // is the mock surface, and each entry is satisfied the way `TestBed` needs.
  const injects = (mod as (ModuleNode & { injects?: string[] }) | undefined)?.injects;
  const injectedFromReads = [
    ...new Set(
      (mod?.policyRules ?? [])
        .flatMap((p) => p.reads ?? [])
        .map((r) => /^injected:\s*(.+)$/.exec(r.from)?.[1]?.trim())
        .filter((x): x is string => Boolean(x)),
    ),
  ].sort();
  const diKinds = new Set(["api-client", "guard", "resolver", "interceptor", "store"]);
  const diTable = (types: string[]): void => {
    L.push(`| injected type | how a TestBed supplies it |`, `|---|---|`);
    for (const ty of types) L.push(`| ${code(ty)} | ${providerPlan(ty.replace(/<.*$/, ""))} |`);
    L.push(``);
  };
  if (angular && injects?.length) {
    L.push(`**Constructor dependencies (DI)** — this is the mock surface for an Angular class:`, ``);
    diTable(injects);
    L.push(
      `Supply each through \`TestBed.configureTestingModule({ imports, providers })\` as shown. A ` +
        `provider missing from the TestBed fails with \`NullInjectorError\` before any assertion runs.`,
      ``,
    );
  } else if (angular && (injectedFromReads.length || diKinds.has(t.kind))) {
    L.push(
      `**Constructor dependencies (DI): not recorded on this module node.** The graph records ` +
        `constructor injection for components only, so the full provider list is NOT stated here.`,
      ``,
    );
    if (injectedFromReads.length) {
      L.push(`The §5.4 origins name these injected types — a **partial** list:`, ``);
      diTable(injectedFromReads);
    }
    L.push(
      `A TestBed missing a provider fails with \`NullInjectorError\` before any assertion runs. ` +
        `A provider you need that this packet does not name is a question, not a guess.`,
      ``,
    );
  }
  const diNames = new Set(angular ? [...(injects ?? []), ...injectedFromReads] : []);
  if (!t.mockSurface.length && !t.packages.length && !globals.length) {
    L.push(`None. This module imports nothing.`, ``);
  } else {
    if (t.mockSurface.length) {
      L.push(
        angular && injects?.length
          ? `**Plain imports** (from \`IMPORTS\` edges) — context, not the mock surface: a class you ` +
              `receive through DI is replaced by its provider above, never by mocking its module.`
          : `**Local modules** (from \`IMPORTS\` edges):`,
        ``,
      );
      for (const dep of t.mockSurface) {
        const depNode = ctx.moduleById.get(dep);
        const names = ctx.importNames.get(`${t.moduleId}->${dep}`) ?? [];
        // "Pure" used to be asserted from `kind !== "api-client"` alone — a
        // property the emitter never checked. `@/lib/storage` was labelled pure
        // in every packet while reading and writing `localStorage`, and a human
        // hand-patched the conventions file to warn about it rather than the
        // label being corrected. A dependency with a declared global I/O seam
        // is not pure, whatever its kind.
        const depGlobals = depNode?.globalIO ?? [];
        const io = depNode?.kind === "api-client" || depGlobals.length > 0;
        const why = !io
          ? " (pure)"
          : depNode?.kind === "api-client"
            ? " (performs network I/O)"
            : ` (performs ${[...new Set(depGlobals.map((gg) => gg.kind))].join("/")} I/O via ` +
              `${depGlobals.map((gg) => `\`${gg.name}\``).join(", ")} — **stateful across tests**, reset it)`;
        // Bind names alone are not enough for an api-client packet.
        //
        // Every api-client assertion lands on a MOCKED BOUNDARY, and that
        // binding is by construction an export of a DIFFERENT module — so
        // §5.2, which states this module's own signatures, can never describe
        // it. Naming `apiRequest` without its shape is what left a designer
        // with nothing but a hand-written conventions example, and that example
        // was wrong: 16 assertions could not match a client the application was
        // driving correctly. Two designers independently raised this as
        // blocking before it was fixed.
        const bindSig = (n: string): string => {
          const de = depNode?.exports?.find((x) => x.name === n);
          if (!de) return `\`${n}\``;
          if (de.params?.length)
            return (
              `\`${n}(${de.params
                .map(
                  (pp) =>
                    `${pp.name}${pp.optional ? "?" : ""}${pp.type ? `: ${pp.type}` : ""}`,
                )
                .join(", ")})\`` +
              de.params
                .filter((pp) => pp.members?.length)
                .map(
                  (pp) =>
                    ` where \`${pp.type} = { ${renderMembers(pp.members!)} }\``,
                )
                .join("")
            );
          if (de.arity !== null && de.arity > 0)
            return `\`${n}(${Array.from({ length: de.arity }, (_, i) => `a${i + 1}`).join(", ")})\` *(types not recorded)*`;
          return `\`${n}\``;
        };
        const viaDi = names.filter((n) => diNames.has(n));
        L.push(
          `- \`${depNode?.moduleSpecifier ?? dep}\`${names.length ? ` — binds ${names.map(bindSig).join(", ")}` : ""}` +
            (viaDi.length
              ? ` — **provide via DI** (${viaDi.map((n) => `\`${n}\``).join(", ")} — see the DI table; do not mock the module)`
              : ` — **${io ? "MOCK" : "do not mock"}**${why}`),
        );
      }
      L.push(
        ``,
        `A binding shown with a signature is stated by **its own module's declaration** — that is ` +
          `the shape your assertion must match. A binding shown without one has no stated shape: ` +
          `raise it rather than taking a shape from any other document.`,
        ``,
      );
    }
    if (t.packages.length) {
      L.push(`**Packages:** ${t.packages.map((p) => `\`${p}\``).join(", ")}.`, ``);
      L.push(
        `Do not mock a pure library (\`zod\`, \`date-fns\`). Mocking the rules under test is ` +
          `how a schema test comes to assert nothing.`,
        ``,
      );
    }
  }
  L.push(
    `**Never mock the module under test.** A test that mocks its own target executes green ` +
      `and proves nothing — that is \`not-proven\`, not \`executed-green\` (decision 35).`,
    ``,
  );

  L.push(`## 5.6 Hazards`, ``);
  const hazards: string[] = [];
  // An object-literal export has `arity: null` because the binding itself is
  // not callable — but its MEMBERS carry arities, and §5.2 prints them as call
  // expressions. Reporting the binding as a hazard contradicts a section two
  // above it and sends a designer to the question queue over a non-problem.
  const arityUnknown = t.exports.filter((e) => e.arity === null && !e.members?.length);
  if (arityUnknown.length)
    hazards.push(
      `Arity undetermined for: ${arityUnknown.map((e) => `\`${e.name}\``).join(", ")}.`,
    );
  // U16: recorded facts, each naming what the scanner saw. This replaces a
  // kind heuristic ("a store is created at import") and a package-name regex
  // ("a date library is imported"), both of which asserted things about source
  // nobody had checked.
  const hz = mod?.hazards ?? {};
  const list = (xs: string[]) => xs.map((x) => `${code(x)}`).join(", ");
  if (hz.clock?.length)
    hazards.push(
      `Reads the clock: ${list(hz.clock)}. Pin it (` +
        (angular ? "`jasmine.clock().install(); jasmine.clock().mockDate(…)`" : "`vi.useFakeTimers(); vi.setSystemTime(…)`") +
        `) and derive expected values from the pinned time — never assert on "now".`,
    );
  if (hz.random?.length)
    hazards.push(
      `Uses randomness: ${list(hz.random)}. Stub it (` +
        (angular ? "`spyOn(Math, 'random').and.returnValue(…)`" : "`vi.spyOn(Math, 'random').mockReturnValue(…)`") +
        `) or assert only shape-independent facts; never assert a generated value.`,
    );
  if (hz.env?.length)
    hazards.push(
      `Reads environment: ${list(hz.env)}. Set each one explicitly in the test (` +
        (angular
          ? "`environment` is a module object — assign the property and restore it afterwards"
          : "`vi.stubEnv(name, value)`, restored with `vi.unstubAllEnvs()`") +
        `); a value inherited from the machine running the test is not a fixture.`,
    );
  if (hz.moduleState?.length)
    hazards.push(
      `Module-scope state: ${list(hz.moduleState)}. It survives between tests — reset it, or ` +
        (angular ? "isolate the module's state per spec" : "re-import after `vi.resetModules()`") +
        `, or one test's order decides another's result.`,
    );
  if (hz.timers?.length)
    hazards.push(
      `Schedules timers: ${list(hz.timers)}. Drive them with ` +
        (angular ? "`fakeAsync` + `tick(…)` / `flush()`" : "`vi.useFakeTimers()` + `vi.advanceTimersByTime(…)`") +
        ` — never a real wait.`,
    );
  if (hz.streams?.length)
    hazards.push(
      `Opens a server-push channel: ${list(hz.streams)}. Stub its constructor; a unit test never ` +
        `holds a live connection.`,
    );
  L.push(hazards.length ? hazards.map((h) => `- ${h}`).join("\n") : `None detected.`, ``);

  L.push(`## 5.7 Existing coverage`, ``);
  {
    const cov = ctx.coverageByModule?.get(t.moduleId);
    if (!cov) {
      L.push(
        `Not computed — no \`qa/unit-coverage.json\` alongside this backlog. Run ` +
          `\`ui:unit-coverage\` before \`ui:module-backlog\` so this section can be filled.`,
        ``,
      );
    } else {
      L.push(
        `This module is at rung \`${cov.rung}\` — **${cov.asserted} of ${cov.total} exports asserted**.`,
        ``,
      );
      if (cov.coveredBy.length) {
        L.push(`Covered by:`, ``);
        for (const f of cov.coveredBy) L.push(`- \`${f.file}\` (${f.origin})`);
        L.push(``);
      }
      if (cov.unasserted.length) {
        L.push(
          `**Not yet asserted — design for these:** ` +
            cov.unasserted.map((e) => `\`${e}\``).join(", "),
          ``,
        );
      } else if (cov.asserted) {
        // This section is INFORMATIONAL, not a filter.
        //
        // It used to say "do NOT redesign what they cover. Design only for
        // oracle rows in §5.4 that no listed test reaches" — an instruction
        // pitched at oracle-row granularity while the data underneath it is
        // per EXPORT. A designer could not comply even in principle, and the
        // one read that would have resolved it (the human test file) is denied
        // by the read guard. Both designers that met it raised it as blocking.
        //
        // The scope rule is now simply: cover the target. Overlap with a human
        // test is expected and recorded here so it is visible at review, not
        // avoided by guessing which rows are already reached.
        L.push(
          `> **Every export is already asserted by the tests listed above.** That does not ` +
            `narrow your scope: design this module's oracle rows as normal. Human-authored ` +
            `tests are measured, never **amended** (decision 38) — you are writing a separate ` +
            `file, which is not an amendment. Overlap is expected, and recording it here is ` +
            `what makes it visible at review.`,
          ``,
        );
      }
      if (!cov.executed)
        L.push(
          `> ⚠️ **Static coverage — no run supplied execution evidence.** "Asserted" here means ` +
            `a test file names the export and contains an assertion; it does **not** mean any ` +
            `of these tests has been seen to pass.`,
          ``,
        );
    }
  }

  // S6: what earlier runs observed — context, never an oracle.
  if (extra.observed?.length) L.push(...extra.observed);

  // S2: §5.8, maintenance lane only.
  if (extra.maintenance?.length) L.push(...extra.maintenance);

  // §5.11: the source oracle's arrange facts, when it was asked about this module.
  const sa = extra.sourceAnswers ?? null;
  if (sa) L.push(...renderSourceAnswers(sa));

  L.push(`## 5.9 Designer constraints`, ``);
  L.push(
    `- Cover only the exports in §5.3; write only into \`${t.testFile}\`.`,
    `- Every assertion cites its oracle from §5.4. An outcome not listed there is a question.`,
    ...(sa
      ? [
          `- §5.11 facts are declared facts for ARRANGE only — stub shapes, member visibility, guards and`,
          `  literals a fixture needs. Never turn one into an assertion; cite it as \`§5.11 Qn\`. A question`,
          `  §5.11 answers is not open, and a binding §5.11 gives a signature for is no longer unstated.`,
        ]
      : []),
    `- Never mock the module under test, and never mock a pure library to make an assertion pass.`,
    `- Never assert an error *message* this packet did not state; assert the failure and the field.`,
    `- Never weaken to pass. An export that seems untestable comes back as a non-coverage entry`,
    `  naming what a future test must assert once unblocked.`,
    `- You have no access to application source. A gap in this packet is a finding to report,`,
    `  not a reason to go looking.`,
    ``,
  );
  return L.join("\n");
}

export function buildPacket(
  t: ModuleTarget,
  cfg: UnitConfig,
  ctx: PacketContext,
  meta: { appName: string; graphHash: string; generated: string },
  opts: { extra?: BodyExtras; lane?: LaneDecision; body?: string } = {},
): { text: string; body: string } {
  // `opts.body`: a frozen body (S2) — re-emitted verbatim for a current test.
  const body = opts.body ?? buildPacketBody(t, cfg, ctx, opts.extra);
  // module-packet §6 requires the generated test's provenance header to carry
  // `packet-hash`. The hash covers the BODY, so frontmatter can carry it
  // without being self-referential — and the transcriber reads the packet, not
  // the backlog, so this is the only place it can come from.
  // §5.11 is left out (modulePacketHash): its answers are tracked one by one.
  const bodyHash = modulePacketHash(body);
  // K0.5: the contracts this packet's §5.4 cites. The body cites each full
  // hash too, so a contract change moves `packet-hash` — this list is for
  // tools, the body is what the hash covers.
  const cited = [
    ...new Map(
      apiRowsFor(t, ctx.moduleById.get(t.moduleId), ctx.apisByFile)
        .map((a) => ctx.contractsByApi?.get(a.id))
        .filter((c): c is ContractInfo => Boolean(c && !c.unusable))
        .map((c) => [c.apiId, c]),
    ).values(),
  ].sort((a, b) => a.apiId.localeCompare(b.apiId));
  const fm = [
    `---`,
    `packet: ${t.id}`,
    `app: ${meta.appName}`,
    `suite: unit`,
    ...(opts.lane ? laneFrontmatter(opts.lane, opts.body !== undefined) : [`lane: coverage`]),
    `module-kind: ${t.kind}`,
    `oracle: derivable`,
    `oracle-source: ${t.oracleReason.split(" —")[0]}`,
    `import: ${t.importSpecifier ? `"${t.importSpecifier}"` : "null"}`,
    `export-kind: ${t.exportKind}`,
    `rank: ${t.rank}`,
    `rank-reasons: [${t.rankReasons.join(", ")}]`,
    `generated: ${meta.generated}`,
    `graph-hash: ${meta.graphHash}`,
    `packet-hash: ${bodyHash}`,
    `export-count: ${t.exports.length}`,
    `mock-surface: [${t.mockSurface.map((s) => `"${s}"`).join(", ")}]`,
    `packages: [${t.packages.map((s) => `"${s}"`).join(", ")}]`,
    `blocked-by: [${t.blockedBy.map((s) => `"${s}"`).join(", ")}]`,
    `api-contracts: [${cited
      .map((c) => `{id: "${c.apiId}", file: "${c.file}", contract-hash: "${c.hash}"}`)
      .join(", ")}]`,
    ...sourceAnswersFrontmatter(opts.extra?.sourceAnswers),
    ...rejectedAnswersFrontmatter(opts.extra?.sourceAnswersRejected),
    `test-file: ${t.testFile}`,
    `---`,
    ``,
    `# ${t.id}`,
    ``,
  ].join("\n");
  return { text: fm + body, body };
}

// ===========================================================================
// Oracle snapshot (S2) — the §5.4-relevant facts a maintenance diff compares
// ===========================================================================

/**
 * The facts §5.4 states for one target, keyed stably so a later emission can
 * say what was added, removed or changed: exports (§5.3's surface), schema
 * rules and unreadable fields, request rows with their contract hashes, policy
 * rules, reducer arms, form validators, unfolded request URLs, and the
 * interceptor's contract-stated auth. Computed from the same selections the
 * body prints (a split part states only its own rows).
 */
export function unitOracleFacts(t: ModuleTarget, ctx: PacketContext): OracleFacts {
  const mod = ctx.moduleById.get(t.moduleId);
  const pairs: [string, string][] = [];
  for (const e of t.exports)
    pairs.push([
      `export:${e.name}`,
      `${e.kind}; arity ${e.arity === null ? "?" : e.arity}` +
        (e.params?.length ? `; (${e.params.map((pp) => `${pp.name}${pp.optional ? "?" : ""}${pp.type ? `: ${pp.type}` : ""}`).join(", ")})` : "") +
        (e.members?.length ? `; members [${e.members.map((m) => m.name).join(", ")}]` : ""),
    ]);
  if (t.kind === "schema" && mod?.schemaRules)
    for (const e of t.exports) {
      for (const [field, rule] of Object.entries(mod.schemaRules[e.name] ?? {})) pairs.push([`schema:${e.name}.${field}`, rule]);
      const gap = mod.schemaGaps?.[e.name];
      for (const [field, expr] of Object.entries(gap?.fields ?? {})) pairs.push([`schema-unreadable:${e.name}.${field}`, expr]);
      if (gap?.derivedFrom) pairs.push([`schema-derived:${e.name}`, `${gap.derivedFrom.base}.${gap.derivedFrom.op}`]);
    }
  for (const a of apiRowsFor(t, mod, ctx.apisByFile)) {
    const c = ctx.contractsByApi?.get(a.id);
    pairs.push([
      `api:${a.ownerFn ?? "(module scope)"}|${a.method} ${a.pathTemplate}`,
      [
        a.urlBase !== undefined ? `base ${a.urlBase ?? "(page origin)"}` : null,
        `query [${a.query.join(", ")}]`,
        a.alsoSite ? "body not recorded for this site" : `body ${a.body ?? "—"}`,
        a.alsoSite || a.methodExplicit === undefined ? null : `method ${a.methodExplicit ? "explicit" : "default"}`,
        `contract ${!c ? "none" : c.unusable ? `unusable (${c.unusable})` : `${c.slug}@${c.hash}`}`,
      ]
        .filter(Boolean)
        .join("; "),
    ]);
  }
  const foreign = new Set(
    t.split && mod ? testableExports(mod).filter((e) => !t.exports.some((x) => x.name === e.name)).flatMap(namesOf) : [],
  );
  for (const p of (mod?.policyRules ?? []).filter((r) => !(r.fn && foreign.has(r.fn))))
    pairs.push([
      `policy:${p.fn ?? "(module scope)"}|${(p.within ?? []).join(" ∧ ")}|${p.condition}`,
      `${p.mode ?? "throw"}; ${p.exported === false ? "internal" : "reachable"}; effect ${p.effect}` +
        (p.reads?.length ? `; reads ${p.reads.map((r) => `${r.name}←${r.from}`).join(", ")}` : ""),
    ]);
  for (const arm of mod?.reducerArms ?? []) pairs.push([`reducer:${arm}`, "declared"]);
  for (const fr of mod?.formRules ?? [])
    for (const f of fr.fields) pairs.push([`form:${fr.group}.${f.name}`, f.validators.join(", ") || "—"]);
  const partNames = new Set(t.exports.flatMap(namesOf));
  for (const gp of mod?.apiGaps ?? [])
    if (t.split === "schema" ? false : t.split ? Boolean(gp.fn && partNames.has(gp.fn)) : true)
      pairs.push([`api-unfolded:${gp.fn ?? "(module scope)"}|${gp.method}|${gp.expr}`, "no path oracle"]);
  if ((mod?.oracles ?? []).some((o) => o.kind === "request-mutation")) {
    const auths = [
      ...new Set(
        [...(ctx.contractsByApi?.values() ?? [])]
          .filter((c) => !c.unusable && c.auth && c.auth !== "unknown" && c.auth !== "none")
          .map((c) => c.auth as string),
      ),
    ].sort();
    pairs.push([`request-mutation`, auths.length ? `auth ${auths.join(", ")}` : "auth not stated"]);
  }
  return factsFrom(pairs);
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : fallback;
}

function unitConfigFor(configPath: string | null, appName: string | null): {
  cfg: UnitConfig;
  appShort: string;
  resolvedApp: string | null;
} {
  const fallback: UnitConfig = {
    dir: "src/__tests__/qalc/unit",
    staged: "src/__tests__/qalc/unit/staged",
    conventions: "src/__tests__/qalc/unit/unit-conventions.md",
    kinds: ["schema", "api-client", "store", "hooks"],
    maxExports: 10,
  };
  if (!configPath || !fs.existsSync(configPath))
    return { cfg: fallback, appShort: "app", resolvedApp: null };

  const parsed = parseYaml(fs.readFileSync(configPath, "utf8")) as {
    apps?: Record<string, Record<string, unknown>>;
  };
  const apps = parsed.apps ?? {};
  const key =
    (appName && appName in apps && appName) ||
    Object.keys(apps).find((k) => (apps[k] as { short?: string }).short === appName) ||
    null;
  if (!key) return { cfg: fallback, appShort: appName ?? "app", resolvedApp: null };

  const app = apps[key] as { short?: string; unit?: Record<string, unknown> };
  const u = app.unit ?? {};
  return {
    resolvedApp: key,
    appShort: app.short ?? key,
    cfg: {
      dir: String(u.dir ?? fallback.dir),
      staged: String(u.staged ?? fallback.staged),
      conventions: String(u.conventions ?? fallback.conventions),
      kinds: Array.isArray(u.kinds) ? (u.kinds as string[]).map(String) : fallback.kinds,
      maxExports: Number(u["max-exports"] ?? fallback.maxExports),
    },
  };
}

function nonCoverageDoc(entries: NonCoverageEntry[], appName: string, generated: string): string {
  const gaps = entries.filter((e) => e.oracleGap).sort((a, b) => b.riskScore - a.riskScore);
  const fine = entries.filter((e) => !e.oracleGap);
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  const L: string[] = [];

  L.push(`# Unit suite — modules with no derivable oracle`, ``);
  L.push(`app: ${appName}  ·  generated: ${generated}`, ``);
  L.push(
    "Two different things live in this file, and keeping them apart is the point. A module can " +
      "lack a derivable oracle because **nothing in it matters**, or because **nobody has written " +
      "down what it is supposed to do**. The first needs no test. The second is a gap, and " +
      "collapsing the two is how a module that decides which tenant's data gets overwritten ends " +
      "up in the same list as an icon set.",
    ``,
  );

  // --- the actionable half -------------------------------------------------
  L.push(`## Oracle gaps — risk with no stated intent (${gaps.length})`, ``);
  if (!gaps.length) {
    L.push(`None. Every module carrying risk has a derivable oracle.`, ``);
  } else {
    L.push(
      "These carry real risk and cannot be tested deterministically today, because what they are " +
        "supposed to do is not stated anywhere a tool can read. **This is not \"no test needed\".** " +
        "Each needs one of: a docstring declaring the invariant, a type that encodes it, or a " +
        "product decision recorded. Once that exists, the module becomes an ordinary target.",
      ``,
    );
    L.push(`| module | risk | why it matters | what to declare |`);
    L.push(`|---|---|---|---|`);
    for (const e of gaps)
      L.push(
        `| \`${e.specifier ?? e.file}\` | **${e.risk}** (${e.riskScore}) | ` +
          `${esc(e.riskSignals.join("; ")) || "—"} | ${esc(e.mustAssert)} |`,
      );
    L.push(``);
    L.push(
      "> The suite's coverage percentage is computed over a denominator that **excludes** these, " +
        "so a rising number does not mean this list got shorter. Read both.",
      ``,
    );
  }

  // --- the genuinely-fine half ---------------------------------------------
  L.push(`## Declared non-coverage — no oracle, no material risk (${fine.length})`, ``);
  L.push(
    "Shown so the register stays closed: every module was considered, and these were ruled out " +
      "with a reason (decision 45, gate-policy invariant §1).",
    ``,
  );
  L.push(`| module | kind | reason |`);
  L.push(`|---|---|---|`);
  for (const e of fine) L.push(`| \`${e.specifier ?? e.file}\` | ${e.kind} | ${esc(e.reason)} |`);
  L.push(
    ``,
    `**${entries.length} module(s) have no derivable oracle; ${gaps.length} of them carry risk.**`,
    ``,
  );
  return L.join("\n");
}

export function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const graphFile = path.join(outDir, "ui-graph.json");
  const configPath = arg("config", null);
  const appArg = arg("app", null);

  if (!fs.existsSync(graphFile)) {
    console.error(`[module-backlog] no graph at ${graphFile}. Run \`ui:graph\` first.`);
    return 2;
  }
  const raw = fs.readFileSync(graphFile, "utf8");
  const graph = JSON.parse(raw) as UiGraph;
  const graphHash = graphContentHash(raw);

  const modules = (graph.nodes as GraphNode[]).filter(
    (n): n is ModuleNode => n.type === "module",
  );
  if (!modules.length) {
    console.error(
      `[module-backlog] the graph has no \`module\` nodes. This graph predates T1.2 — re-run \`ui:graph\`.`,
    );
    return 2;
  }

  const appName = graph.nodes.find((n) => n.type === "app")?.label ?? "app";
  const { cfg, appShort } = unitConfigFor(configPath, appArg ?? appName);
  const generated = new Date().toISOString();

  // api-client oracle: the ApiNodes each module issues (see apisByFileOf).
  const apisByFile = apisByFileOf(graph);
  const { targets, nonCoverage } = rankModules(graph, cfg, { appShort, root, apisByFile });

  // K0.3: backend contracts, keyed by api id. Read from the contract files
  // only — the unit lane never calls a backend.
  const contractsByApi = loadContracts(path.join(outDir, "qa"));
  for (const t of targets)
    t.contractsMissing = t.apiIds.filter((id) => {
      const c = contractsByApi.get(id);
      return !c || c.unusable !== null;
    });
  const framework = String((graph.nodes.find((n) => n.type === "app") as { framework?: string } | undefined)?.framework ?? "");
  const stack: "react" | "angular" = /^angular/i.test(framework) ? "angular" : "react";
  // U21: only an app with a zod oracle needs the version; otherwise omit the column.
  const zodMajor = modules.some((m) => (m.oracles ?? []).some((o) => o.kind === "zod-schema")) ? zodMajorOf(root) : undefined;
  const methodExplicitRecorded = (graph.nodes as GraphNode[]).some(
    (n) => n.type === "api" && (n as ApiNode).methodExplicit !== undefined,
  );

  // Edge-name lookup for §5.5, built once.
  const moduleById = new Map(modules.map((m) => [m.id, m]));
  const importNames = new Map<string, string[]>();
  for (const e of graph.edges as Edge[])
    if (e.type === "IMPORTS")
      importNames.set(`${e.from}->${e.to}`, ((e.meta?.names as string[]) ?? []).slice());

  // §5.7 — existing coverage, when ui:unit-coverage has already run.
  const coverageByModule = new Map<
    string,
    { rung: string; asserted: number; total: number; unasserted: string[]; coveredBy: { file: string; origin: string }[]; executed: boolean }
  >();
  {
    const covFile = path.join(outDir, "qa", "unit-coverage.json");
    if (fs.existsSync(covFile))
      try {
        const cov = JSON.parse(fs.readFileSync(covFile, "utf8")) as {
          executionEvidence?: boolean;
          modules?: {
            moduleId: string;
            rung: string;
            exports: string[];
            assertedExports: string[];
            unassertedExports?: string[];
            coveredBy: { file: string; origin: string }[];
            greenFiles?: string[];
          }[];
        };
        for (const m of cov.modules ?? [])
          coverageByModule.set(m.moduleId, {
            rung: m.rung,
            asserted: m.assertedExports.length,
            total: m.exports.length,
            unasserted: m.unassertedExports ?? [],
            coveredBy: m.coveredBy ?? [],
            // Per-module truth, falling back to the file-level flag: the
            // packet must not print `asserted` as if anyone had run it.
            executed: Boolean(m.greenFiles?.length) || cov.executionEvidence === true,
          });
      } catch {
        /* a stale or unparseable coverage file leaves §5.7 blank, never wrong */
      }
  }

  const packetsDir = path.join(outDir, "qa", "module-packets");
  fs.mkdirSync(packetsDir, { recursive: true });

  const ctx: PacketContext = { moduleById, importNames, apisByFile, coverageByModule, contractsByApi, stack, zodMajor, methodExplicitRecorded };
  // The CORE context: no coverage (§5.3 `covered:` flags, §5.7). Coverage
  // moves when the QALC test itself is promoted; the oracle does not (S2).
  const coreCtx: PacketContext = { ...ctx, coverageByModule: undefined };

  // S6 — what earlier runs observed, refreshed on disk every time.
  refreshObservedFacts({ root, qaOut: outDir, searchDirs: [cfg.staged, cfg.dir] });

  // S2 — lane per target. Decided before the final ranking (maintenance
  // first, covered-current last), against a rank-free core body.
  const priorsById = indexPriorTests(
    root,
    [
      { dir: cfg.dir, location: "promoted" },
      { dir: cfg.staged, location: "staged" },
    ],
    "unit",
  );
  const decided = new Map<
    string,
    {
      d: LaneDecision;
      facts: OracleFacts;
      coreHash: string;
      observed: string[];
      sourceAnswers: SourceAnswers | null;
      rejected: string | null;
    }
  >();
  const saDir = path.join(outDir, "qa");
  // What the run ledger says must be re-designed (test-defect verdicts, quarantine escalations).
  // A held target is never one of them (decision 66): its test caught a
  // confirmed bug, so held wins — no forced redesign, and with no force the
  // lane decision re-emits the frozen body the held test was designed against.
  const ledger = loadLedger(outDir);
  const held = heldForSuite(ledger, "unit");
  const ledgerRequests = withoutHeld(maintenanceRequests(ledger, "unit"), held);
  // Decision 68: a held target whose packet changed, re-evaluated against the bug index.
  const reevals = new Map<string, HeldReevaluation>();
  for (const t of targets) {
    // §5.11 — `qa/source-answers/<target-id>.md`, when the source oracle was asked.
    // A file that breaks the answer format is never embedded (validateSourceAnswers).
    const { use: sourceAnswers, rejected } = usableSourceAnswers(readSourceAnswers(saDir, [t.id]));
    if (rejected)
      console.error(`[module-backlog] WARN: source answers NOT embedded — ${rejected}. Re-ask the qa-source-oracle; its questions stay open.`);
    const facts = unitOracleFacts(t, coreCtx);
    if (sourceAnswers) facts["source-answers"] = `${sourceAnswers.file}@${sourceAnswers.hash}`;
    const coreBody = buildPacketBody({ ...t, rank: 0, rankReasons: [] }, cfg, coreCtx, { sourceAnswers });
    const observed = renderObservedBlock(readObservedFacts(outDir, t.id));
    const freshBody = buildPacketBody(t, cfg, ctx, { observed, sourceAnswers });
    const forced = ledgerRequests.targets.get(t.id) ?? null;
    const d = decideLane({
      id: t.id,
      priors: priorsById.get(t.id) ?? [],
      store: readSnapshot(outDir, t.id),
      facts,
      coreBody,
      freshBody,
      forceMaintenance: forced,
    });
    decided.set(t.id, { d, facts, coreHash: modulePacketHash(coreBody), observed, sourceAnswers, rejected });
    t.lane = d.lane;
    t.coveredCurrent = d.coveredCurrent;
    t.priorTest = d.prior?.file ?? null;
    const why = laneReason(d);
    if (why) t.rankReasons = [why, ...t.rankReasons];
    if (forced && d.lane === "maintenance") t.rankReasons = [`maintenance requested — ${forced}`, ...t.rankReasons];
    // Decision 66 "Held on bug": the existing blocked band carries it, so a
    // held target ranks last and is never offered as work. `blocked-by` is
    // frontmatter only — the packet body (and its hash) is untouched.
    const h = held.get(t.id);
    if (h) {
      // Decision 68: `keep` leaves the blocked band for the maintenance lane (the hold stays);
      // `proposed-obsolete` and `unclear` change nothing but the held[] entry.
      const packetBody = d.frozenBody ?? freshBody;
      const ev = reevaluateHeld({
        root,
        qaOut: outDir,
        target: t.id,
        issue: h.issue,
        stagedFile: (priorsById.get(t.id) ?? []).find((p) => p.location === "staged")?.file ?? null,
        packetText: packetBody,
        newHashes: () => [modulePacketHash(packetBody)],
      });
      if (ev) reevals.set(t.id, ev);
      if (ev?.verdict !== "keep") t.blockedBy.push(heldBlockedBy(h.issue));
    }
  }
  // Contract §2/§10: a drifted test outranks an uncovered module (it is
  // currently lying); a current test needs nothing and goes last. Stable
  // within each band, so the existing order is otherwise untouched.
  const band = (t: ModuleTarget): number => (t.blockedBy.length ? 3 : t.coveredCurrent ? 2 : t.lane === "maintenance" ? 0 : 1);
  targets.sort((a, b) => band(a) - band(b) || a.rank - b.rank);
  targets.forEach((t, i) => (t.rank = i + 1));

  for (const t of targets) {
    const { d, facts, coreHash, observed, sourceAnswers, rejected } = decided.get(t.id)!;
    const maintenance = renderMaintenanceSection(d, { suite: "unit", id: t.id, qaOut: outDir, graphHash });
    // Decision 66: a confirmed test-defect carries the source-blind oracle
    // judge's finding into §5.8 — never the code judge's (invariant 10). The
    // block is delimited and `modulePacketHash` strips it, like §5.11.
    if (maintenance.length) maintenance.push(...(confirmFeedback(root, outDir, t.id) ?? []));
    // Decision 68: a kept held test names the assertions to keep, in the same hash-stripped block.
    const keep = reevals.get(t.id);
    if (maintenance.length && keep?.verdict === "keep") maintenance.push(...heldKeepFeedback(held.get(t.id)!.issue, keep));
    const { text, body } = buildPacket(
      t,
      cfg,
      ctx,
      { appName, graphHash, generated },
      {
        lane: d,
        extra: { observed, maintenance, sourceAnswers, sourceAnswersRejected: rejected },
        ...(d.frozenBody !== null ? { body: d.frozenBody } : {}),
      },
    );
    t.packetHash = modulePacketHash(body);
    fs.writeFileSync(path.join(packetsDir, `${t.id}.md`), text, "utf8");
    commitRevision(
      outDir,
      "unit",
      t.id,
      readSnapshot(outDir, t.id),
      { packetHash: t.packetHash, coreHash, graphHash, lane: d.lane, facts, body },
      { keep: d.priors.map((p) => p.packetHash).filter((h): h is string => !!h), pins: d.pins },
    );
  }

  const qaDir = path.join(outDir, "qa");
  fs.writeFileSync(
    path.join(qaDir, "non-coverage.md"),
    nonCoverageDoc(nonCoverage, appName, generated),
    "utf8",
  );

  const backlog: ModuleBacklog = {
    tool: "ui:module-backlog",
    version: VERSION,
    app: appName,
    suite: "unit",
    generated,
    graphHash,
    totals: {
      modules: modules.length,
      derivable: modules.filter((m) => m.oracle === "derivable").length,
      targets: targets.length,
      nonCoverage: nonCoverage.length,
      oracleGaps: nonCoverage.filter((n) => n.oracleGap).length,
      blocked: targets.filter((t) => t.blockedBy.length).length,
    },
    // Read after the packets are written: the staged file is what the packet names now.
    held: attachReevaluations(
      heldListing(
        ledger,
        "unit",
        (id) => path.join(packetsDir, `${id}.md`),
        "test-file",
        (id) => (priorsById.get(id) ?? []).find((p) => p.location === "staged")?.file ?? null,
      ),
      reevals,
    ),
    targets,
    nonCoverage,
  };
  fs.writeFileSync(path.join(qaDir, "module-backlog.json"), JSON.stringify(backlog, null, 2), "utf8");

  const T = backlog.totals;
  console.log(
    `[module-backlog] ${T.modules} modules · ${T.derivable} derivable · ${T.targets} packets · ${T.nonCoverage} declared non-coverage`,
  );
  if (T.blocked) console.log(`[module-backlog] ${T.blocked} target(s) BLOCKED — see blocked-by`);
  {
    const maint = targets.filter((t) => t.lane === "maintenance").length;
    const current = targets.filter((t) => t.coveredCurrent).length;
    console.log(`[module-backlog] lanes: ${targets.length - maint} coverage (${current} covered-current) · ${maint} maintenance`);
  }
  for (const t of targets.slice(0, 10)) {
    const heldBy = t.blockedBy.find((b) => b.startsWith("held-on-bug:"));
    console.log(
      `[module-backlog]   #${String(t.rank).padStart(2)} ${t.lane === "maintenance" ? "maint" : "cover"} ${t.kind.padEnd(11)} ${t.id}${t.blockedBy.length ? `  [BLOCKED]${heldBy ? ` ${heldBy}` : ""}` : ""}`,
    );
  }
  if (backlog.held.length) {
    console.log(`[module-backlog] HELD ${backlog.held.length} target(s) — re-execute their staged files with no agents (decision 66):`);
    for (const h of backlog.held) {
      console.log(`[module-backlog]   [BLOCKED] ${heldBlockedBy(h.issue)}  ${h.target}  since ${h.since}  staged: ${h.stagedFile ?? "unknown"}`);
      for (const l of heldReevalLines(h)) console.log(`[module-backlog] ${l}`);
    }
  }
  console.log(`[module-backlog] wrote ${path.relative(root, packetsDir).replace(/\\/g, "/")}`);
  console.log(
    `[module-backlog] wrote ${path.relative(root, path.join(qaDir, "non-coverage.md")).replace(/\\/g, "/")}`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
