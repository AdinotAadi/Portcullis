/**
 * `ui:component-backlog` — the `component` suite's packet emitter (TASKS T5).
 *
 * Nothing generated a component packet before this file. `module-backlog.ts` is
 * unit-only and hardcodes `suite: "unit"`; `backlog.ts` is E2E-only with no
 * suite axis. Neither is reusable, so this is a third emitter that deliberately
 * copies their *discipline* rather than their code.
 *
 * THE ONE RULE THIS FILE EXISTS TO ENFORCE
 * ----------------------------------------
 * A component's oracle is not declared anywhere. There is no `z.string()` to
 * read off. So the temptation — and the failure that produced 26 dead rows in
 * the unit lane's first run — is to print a confident table over data the
 * producer never had.
 *
 * Every table here therefore states its SOURCE, and every fact the graph does
 * not hold is emitted as a named gap rather than omitted.
 *
 * ORACLE SOURCES (C1). `oracleFor` is a dispatcher: one extractor per source,
 * each returning rows AND gaps. The sources are
 *
 *   role+name | text | prop→attr | prop→text | callback | state | validation
 *   | effect-nav | effect-api | status-copy | heading
 *
 * An earlier version of this header claimed (BLOCKERS N23) that the React
 * producer captures no event handlers and no attributes, so `callback` and
 * `prop→attr` were printed DEAD in every React packet. That premise was false:
 * `ElementNode.handlers` and brace-wrapped dynamic `attrs` were in the graph
 * the whole time (C2). The §5.4 source table is now a per-source COUNT
 * computed from the data, on both stacks — never a hardcoded status.
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseYamlFile, resolveApp } from "./preflight.js";
import type {
  UiGraph,
  GraphNode,
  ComponentNode,
  AccessibleName,
  ElementNode,
  ModuleNode,
  ApiNode,
  RouteNode,
  PropSpec,
  ContentRow,
} from "./types.js";
import { graphContentHash } from "./provenance.js";
import { apiSlug } from "./keys.js";
import { parseContract } from "./api-contracts.js";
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
  type HeldReevaluation,
  type LaneDecision,
  type OracleFacts,
  type PriorTest,
  type SnapshotStore,
} from "./maintenance.js";
import { loadLedger, maintenanceRequests } from "./ledger.js";
import { readObservedFacts, refreshObservedFacts, renderObservedBlock } from "./observed-facts.js";
import {
  componentPacketHash,
  readSourceAnswers,
  rejectedAnswersFrontmatter,
  renderSourceAnswers,
  sourceAnswersFrontmatter,
  unknownSections,
  usableSourceAnswers,
  type SourceAnswers,
} from "./source-answers.js";
import { COMPONENT_PACKET_HASH_VERSION } from "./spec-guard.js";

const esc = (s: string): string => String(s).replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
/** An inline code span that survives backticks inside the text. */
const code = (s: string): string => {
  // Raw: a table cell escapes its pipes once, with `esc`, at the cell.
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.includes("`") ? `\`\` ${t} \`\`` : `\`${t}\``;
};
const q = (s: string): string => JSON.stringify(String(s).replace(/\s+/g, " ").trim());
const clip = (s: string, n = 160): string => {
  const t = String(s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export interface ComponentConfig {
  dir: string;
  staged: string;
  conventions: string;
  /** Component kinds the lane may target. Everything else is declared non-coverage. */
  kinds: string[];
  maxProviders?: number;
}

// ===========================================================================
// Oracle rows
// ===========================================================================

/** Which of the contract's §5.4 sources licensed a row. */
export type OracleSource =
  | "role+name"
  | "text"
  | "prop→attr"
  | "prop→text"
  | "callback"
  | "state"
  | "validation"
  | "effect-nav"
  | "effect-api"
  | "status-copy"
  | "heading";

/** Printing order, and what each source licenses — the §5.4 source table. */
export const ORACLE_SOURCES: { source: OracleSource; licenses: string }[] = [
  { source: "role+name", licenses: "an element exposes this role with this static accessible name" },
  { source: "heading", licenses: "a heading (level stated) with this text" },
  { source: "text", licenses: "literal copy the component shows (a toast, a closed-set label)" },
  { source: "prop→text", licenses: "a prop's value is rendered as this element's text / name" },
  { source: "prop→attr", licenses: "a prop is forwarded verbatim to a DOM attribute or state" },
  { source: "callback", licenses: "an interaction invokes a callback prop / class method / `@Output`" },
  { source: "state", licenses: "an element is disabled / required / read-only / checked under a printed condition" },
  { source: "validation", licenses: "a stated validation rule or message" },
  { source: "effect-nav", licenses: "an interaction navigates to a stated path" },
  { source: "effect-api", licenses: "a request is issued, checked against its backend contract (§5.10)" },
  { source: "status-copy", licenses: "loading / empty / error / status copy the component owns" },
];

/** One oracle row: a fact about the rendered output that the GRAPH states. */
export interface ComponentOracleRow {
  source: OracleSource;
  /**
   * Structural conditions that must hold for this row to exist (C4). `[]`
   * means unconditional.
   *
   * Without this the table reads as a list of things the component renders,
   * and a designer asserts them all in one fixture state. On the first real
   * Angular component run that was exactly wrong: four links, four MUTUALLY
   * EXCLUSIVE `*ngIf`s, so no single state can satisfy more than one — and
   * three of three assertions failed against a component that was working.
   */
  when: string[];
  /** Same as `when`; kept for readers written against the first row shape. */
  gates?: string[];
  /** The accessible role the row is queried by, or `""` when it is not role-queried. */
  role: string;
  /** The name / text / prop / method / path the fact is about. Never a guess. */
  name: string;
  /** `text` | `placeholder` | `aria-label` | `prop` | `method` | … — how `name` was read. */
  nameFrom: string;
  tag: string;
  line: number;
  /** What the row is about: an element id, `prop:<p>`, `content:<line>`, an api id, `form:<g>.<f>`. */
  ref: string;
  /** How to locate the element, stack-neutral Testing Library form. `null` when not element-bound. */
  query: string | null;
  /** The observable fact, stated in words a designer turns into one assertion. */
  assert: string;
  /** The interaction that precedes the assertion, when there is one. */
  trigger?: string;
  /** The translation key the text was resolved from (C6). */
  i18nKey?: string;
  /** The other literals a closed-set name can take. */
  alternates?: string[];
  /** Set when the name is only partly a label — e.g. it is the placeholder (N28.4). */
  partial?: string;
  /** Steps that make the element reachable (overlay first). */
  precondition?: string[];
  /**
   * `state` rows only: the condition the state holds under. It is the row's
   * SUBJECT, never one of its gates: `when` is the element's render-gate chain
   * alone. Folding it into `when` printed `ngIf:!leaseBusy && … && leaseBusy`.
   */
  condition?: string;
  /** effect-api rows only. */
  api?: {
    id: string;
    method: string;
    path: string;
    mode: "live" | "mock-only";
    contract: string;
    contractHash: string;
    cleanup: string | null;
    status?: string;
  };
}

/** Why a surface yielded no row — the C16 categories. */
export type GapCategory =
  | "no-role"
  | "no-name"
  | "dynamic-name"
  | "repeated"
  | "unaddressable"
  | "untyped-prop"
  | "callback-unwired"
  | "api-no-contract"
  | "api-no-cleanup"
  | "api-contract-unusable"
  | "unreachable"
  | "empty-sources";

/**
 * A surface that yielded no row (contract §9): `{surface, why, unblock-by}`.
 * `tag`/`line`/`reason` stay for readers of the first shape; `reason` IS the why.
 */
export interface OracleGap {
  tag: string;
  line: number;
  reason: string;
  surface?: string;
  unblockBy?: string;
  category?: GapCategory;
}

export interface ContractInfo {
  slug: string;
  /** Relative to `qa/`: `api-contracts/<slug>.md`. */
  file: string;
  hash: string | null;
  cleanup: string | null;
  /** `false` when the backend states the call changes nothing (a POST read). */
  mutates?: boolean | null;
  /** Response statuses the contract states. */
  statuses: string[];
  problems: string[];
}

/** What an extractor may need beyond the component and its elements. */
export interface OracleContext {
  stack?: "react" | "angular";
  /** The module node for the component's own file (Angular `formRules`). */
  ownModule?: ModuleNode | null;
  /** FETCHES_ON_MOUNT targets of this component. */
  mountApis?: string[];
  /** TRIGGERS edges: element id → api ids. */
  triggers?: Map<string, string[]>;
  apis?: Map<string, ApiNode>;
  /** api id → contract, or null when none exists. Absent: nothing was looked up. */
  contract?: (apiId: string) => ContractInfo | null;
}

export interface ApiUse {
  id: string;
  method: string;
  path: string;
  onMount: boolean;
  /** Queries of addressable elements that issue it. */
  from: string[];
  contract: ContractInfo | null;
  mode: "live" | "wait-only" | "refused";
  why: string;
  /**
   * The live endpoints whose contract names THIS one as their `cleanup:`. A
   * refused endpoint listed here is teardown, not a test subject: refused as
   * the subject of a row, permitted as the stated cleanup of these.
   */
  cleanupOf?: string[];
}

export interface ComponentTarget {
  id: string;
  node: ComponentNode;
  kind: string;
  importSpecifier: string | null;
  exportKind: "named" | "default";
  props: string[];
  /** Typed props / inputs (C7/C8), parallel to `props` where known. */
  propSpecs: PropSpec[];
  /** Angular `@Output()` names. */
  outputs: string[];
  oracle: ComponentOracleRow[];
  /** Every surface that yielded no row, and why (§9). */
  oracleGaps: OracleGap[];
  mockSurface: string[];
  providers: string[];
  /** Which stack's idioms this packet should speak. */
  stack: "react" | "angular";
  /** Constructor-injected types — what a TestBed must provide. */
  injects: string[];
  /** Pipes the template uses -- each needs a declaring module in `imports`. */
  pipes: string[];
  hazards: string[];
  /** Routes that render this component (ROUTE_RENDERS), primary first. */
  routes: { path: string; urlPath: string; params: string[] }[];
  /** Every endpoint the component reaches, with its contract status (§5.10). */
  apis: ApiUse[];
  /** Packages a test for this target needs (C17). */
  packages: string[];
  /** Package the router primitives come from (React). */
  routerPackage?: string;
  rank: number;
  rankReasons: string[];
  packetHash: string | null;
  testFile: string;
  /** §7 split (C15): the unsplit id this packet was split from. */
  parentId?: string;
  /** §7 split: `base` (unconditional rows) or `b<N>` (branch N of the parent), `.k` when chunked. */
  branch?: string;
  /** §7 split: the branch condition this packet's rows hold under; null for `base`. */
  branchCondition?: string | null;
  /** §7 split: every sibling packet id, this one included, in order. */
  siblings?: string[];
  /** §5.11: the `qa-source-oracle` answers for this component (the parent's, for a split). */
  sourceAnswers?: SourceAnswers | null;
  /** Why an answers file on disk was NOT embedded (it breaks the answer format), or null. */
  sourceAnswersRejected?: string | null;
  /** S2: set by the CLI. */
  lane?: "coverage" | "maintenance";
  coveredCurrent?: boolean;
  priorTest?: string | null;
  /**
   * Why no test can be designed now — the packet's `blocked-by`: no import
   * specifier, and (decision 66) `held-on-bug: ISSUE-n`. Set by the CLI;
   * derived from `importSpecifier` when absent. A blocked packet ranks last.
   */
  blockedBy?: string[];
}

/** The packet's `blocked-by` list (see `ComponentTarget.blockedBy`). */
export function blockedByOf(t: ComponentTarget): string[] {
  return t.blockedBy ?? (t.importSpecifier ? [] : ["no-import-specifier"]);
}

export interface ComponentNonCoverage {
  component: string;
  kind: string;
  reason: string;
  risk: "high" | "medium" | "low";
}

// ===========================================================================
// Selection
// ===========================================================================

/**
 * A component is targetable only if a test can IMPORT it. `exportKind: none`
 * means no import specifier can name it (decision 33) — that is a declared
 * non-coverage entry, never a silent drop.
 */
export const targetable = (c: ComponentNode): boolean =>
  c.exportKind !== "none" && !!c.moduleSpecifier;

/**
 * Why a component is not targetable (C11). The two causes need different
 * fixes and used to share one label: a file-local component needs an export,
 * a file outside every alias root needs a tsconfig `paths` entry.
 */
export function untargetableReason(
  c: ComponentNode,
  parents: string[] = [],
): { reason: string; risk: ComponentNonCoverage["risk"] } | null {
  if (c.exportKind === "none") {
    const via = parents.length
      ? ` — reachable through the ${parents.map((p) => `\`${p}\``).join(", ")} packet${parents.length > 1 ? "s" : ""}`
      : "";
    return {
      reason: `exportKind: none — not exported, so no import specifier can name it (decision 33)${via}`,
      risk: "low",
    };
  }
  if (!c.moduleSpecifier)
    return {
      reason: "moduleSpecifier: null — file outside every alias root; a test has no import specifier to name it by (decision 33)",
      risk: "medium",
    };
  return null;
}

export function componentIdSlug(appShort: string, c: ComponentNode): string {
  const rel = String(c.id).split(":")[2] ?? "";
  const dotted = rel
    .replace(/^src\//, "")
    .replace(/\.[tj]sx?$/, "")
    .split("/")
    .slice(0, -1)
    .join(".");
  return [appShort, dotted, c.name].filter(Boolean).join(".");
}

// ===========================================================================
// Oracle extraction — the load-bearing part
// ===========================================================================

const IDENT = /^[A-Za-z_$][\w$]*$/;
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** A prop type that states something: present, and not `any`/`unknown`. */
export const isTyped = (sp: PropSpec | undefined): boolean =>
  !!sp?.type && !/^(any|unknown|object|Object)$/.test(sp.type.trim());

/** Branch conditions joined — an operand with its own `||` / `?:` is parenthesised. */
export const joinWhen = (ws: string[]): string =>
  ws.map((w) => (ws.length > 1 && /\|\||\?/.test(w) && !/^\(.*\)$/.test(w) ? `(${w})` : w)).join(" && ");

/**
 * An api id in a comparable form: `api:POST:/x/:id`, `POST /x/{id}` and
 * `api:POST:/x/{id}` are one endpoint. Contracts state `cleanup:` by hand.
 */
export function normApiId(s: string): string {
  const m = /^(?:api:)?([A-Za-z]+)[:\s]\s*(\S+)/.exec(String(s).trim());
  if (!m) return String(s).trim();
  const p = m[2].replace(/\/:[A-Za-z_$][\w$]*/g, "/{}").replace(/\{[^}]*\}/g, "{}").replace(/\/+$/, "");
  return `${m[1].toUpperCase()} ${p}`;
}

/** Split `s` on `op` at paren/bracket depth 0, outside string literals. */
function splitTop(s: string, op: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote && s[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    else if (depth === 0 && s.startsWith(op, i)) {
      out.push(cur);
      cur = "";
      i += op.length - 1;
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** `(x)` → `x`, only when the outer parens enclose the whole expression. */
function unwrapParens(s: string): string {
  let t = s.trim();
  while (t.startsWith("(") && t.endsWith(")")) {
    let depth = 0;
    let whole = true;
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "(") depth++;
      else if (t[i] === ")") depth--;
      if (depth === 0 && i < t.length - 1) {
        whole = false;
        break;
      }
    }
    if (!whole) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

/**
 * The boolean conjuncts a condition list asserts, each with its polarity.
 * Only plain conditions and `ngIf:` gates state a boolean; `ngTemplate:` /
 * `ngIfElse:` gates name a template and are skipped. A conjunct that is itself
 * a disjunction or a ternary is one opaque atom.
 */
function conjuncts(conds: string[]): { key: string; neg: boolean; text: string }[] {
  const out: { key: string; neg: boolean; text: string }[] = [];
  const walk = (expr: string) => {
    const e = unwrapParens(expr);
    const parts = splitTop(e, "||").length > 1 || /\?/.test(e) ? [e] : splitTop(e, "&&");
    if (parts.length > 1) {
      for (const p of parts) walk(p);
      return;
    }
    let atom = parts[0] ?? "";
    let neg = false;
    for (let m = /^!(?!=)\s*/.exec(atom); m; m = /^!(?!=)\s*/.exec(atom)) {
      neg = !neg;
      atom = unwrapParens(atom.slice(m[0].length));
    }
    let key = atom.replace(/\bthis\./g, "").replace(/\s+/g, "");
    // `a !== b` is the negation of `a === b` (and `!=` of `==`).
    const ne = /^([^=!<>&|?]+)!==?([^=!<>&|?]+)$/.exec(key);
    if (ne) {
      key = `${ne[1]}===${ne[2]}`;
      neg = !neg;
    } else key = key.replace(/^([^=!<>&|?]+)==([^=!<>&|?]+)$/, "$1===$2");
    if (key) out.push({ key, neg, text: (neg ? "!" : "") + atom.trim() });
  };
  for (const raw of conds) {
    const m = /^([A-Za-z]+):([\s\S]*)$/.exec(String(raw).trim());
    if (m && m[1] !== "ngIf") continue;
    // `*ngIf="x as y"` / `*ngIf="x; else tpl"` — the boolean is the part before.
    const expr = (m ? m[2] : String(raw)).split(/;\s*(?:else|then)\b/)[0].replace(/\s+as\s+[A-Za-z_$][\w$]*\s*$/, "");
    walk(expr);
  }
  return out;
}

/**
 * A pair of conjuncts that cannot both hold (`X` and `!X`) across `conds`, or
 * null. A row whose conditions contradict each other describes a state no
 * fixture can reach: it is a finding, never a row.
 */
export function contradiction(conds: string[]): { a: string; b: string } | null {
  const seen = new Map<string, { neg: boolean; text: string }>();
  for (const c of conjuncts(conds)) {
    const prior = seen.get(c.key);
    if (prior && prior.neg !== c.neg) return { a: prior.text, b: c.text };
    if (!prior) seen.set(c.key, c);
  }
  return null;
}

/** The stack, when a caller did not say: Angular components carry `injects`. */
const stackOf = (c: ComponentNode, ctx?: OracleContext): "react" | "angular" =>
  ctx?.stack ?? (Array.isArray(c.injects) || Array.isArray(c.templatePipes) ? "angular" : "react");

/** Strip `{…}` / `{{…}}` wrapping and a leading `this.` / `props.`. */
function bareExpr(v: string): string {
  let s = String(v).trim();
  for (let i = 0; i < 3; i++) {
    const m = /^\{([\s\S]*)\}$/.exec(s);
    if (!m) break;
    s = m[1].trim();
  }
  return s.replace(/^(?:this|props)\./, "");
}

/** The prop a bare expression names, if it names one. */
function propOf(expr: string | undefined, props: Set<string>): string | null {
  if (!expr) return null;
  const b = bareExpr(expr);
  return IDENT.test(b) && props.has(b) ? b : null;
}

const PATH = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$/;

/**
 * A prop, or a member path rooted at one (`tier.name`), that a bare
 * expression names. The fixture controls either, so what renders from it is
 * the fixture's value — a stated fact once the fixture is written.
 */
export function propPath(expr: string | undefined, props: Set<string>): { root: string; path: string } | null {
  if (!expr) return null;
  const b = bareExpr(expr);
  if (!PATH.test(b)) return null;
  const root = b.split(/\??\./)[0];
  return props.has(root) ? { root, path: b } : null;
}
const fixtureOf = (p: { root: string; path: string }): string =>
  p.path === p.root ? `the \`${p.root}\` prop's fixture value` : `\`${p.path}\` of the \`${p.root}\` prop's fixture`;
const slot = (p: { path: string }): string => `<${p.path} fixture value>`;

/**
 * The accessible name a component row may state — accname's "name from
 * content", computed from EVERY descendant text node.
 *
 * The graph's `name.value` is the element's OWN text (E2E locators match its
 * fixed start). A component row asserts the whole name, so it reads
 * `name.content` when the scanner recorded one: a static content name
 * replaces the own text, and an interpolated descendant makes the name
 * dynamic. A graph scanned before `content` existed flags child text only as
 * `continues`; that name cannot be stated either, so it reads as dynamic too.
 * An author name (`aria-label`, `aria-labelledby`) outranks content.
 */
export function rowName(e: ElementNode): AccessibleName {
  const nm: AccessibleName = e.name ?? { value: null, source: null, dynamic: false };
  if (nm.source === "aria-label" || nm.source === "aria-labelledby") return nm;
  const c = nm.content;
  if (c?.dynamic)
    return { ...nm, value: c.value ?? nm.value, source: "text", dynamic: true, expression: c.expression, alternates: undefined };
  if (c?.value) {
    const i18nKey = nm.i18nKey ?? c.i18nKey;
    return { ...nm, value: c.value, source: "text", dynamic: false, alternates: undefined, ...(i18nKey ? { i18nKey } : {}) };
  }
  // Native elements only: a custom host's inner text is projected body, never
  // read for its name, so its `continues` says nothing about the name.
  if (!c && nm.continues && nm.value && !nm.dynamic && !String(e.tag ?? "").includes("-"))
    return { ...nm, dynamic: true, alternates: undefined, expression: "child-element text the graph did not record (rescan)" };
  return nm;
}

/** How a test finds this element — role + static name first, a test id as the fallback. */
export function queryFor(e: ElementNode): string | null {
  const nm = rowName(e);
  const role = e.role ?? null;
  const staticName = nm.value && (!nm.dynamic || (nm.alternates ?? []).length) ? String(nm.value) : null;
  if (staticName && nm.source === "placeholder") return `getByPlaceholderText(${q(staticName)})`;
  if (staticName && role) return `getByRole(${q(role)}, { name: ${q(staticName)} })`;
  const tid = e.attrs?.testId;
  if (tid && !/^\{/.test(tid)) return `getByTestId(${q(tid)})`;
  return null;
}

/** `onClick` → `click`, `onNgModelChange` → `ngModelChange`, `onKeydownEnter` → `keydown.enter`. */
export function eventName(handlerKey: string): string {
  const k = handlerKey.replace(/^on(?=[A-Z])/, "");
  const ev = k.charAt(0).toLowerCase() + k.slice(1);
  return ev.replace(/^(keydown|keyup)([A-Z]\w*)$/, (_m, a: string, b: string) => `${a}.${b.toLowerCase()}`);
}

/** What a test can say about one call argument. */
function argShape(arg: string, props: Set<string>): string {
  const a = arg.trim();
  if (!a) return "no argument";
  if (/^(['"`]).*\1$|^-?\d+(\.\d+)?$|^(true|false|null|undefined)$/.test(a)) return `literal ${a}`;
  if (a === "$event") return "the event payload (`$event`) — its shape is a QUESTION";
  const p = propPath(a, props);
  if (p) return fixtureOf(p);
  return `${code(a)} — a runtime value; its shape is a QUESTION`;
}

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** A React handler that invokes a callback prop: `onAdd`, `props.onAdd`, `() => onSelect(x)`. */
export function reactCallback(expr: string, props: Set<string>): { prop: string; args: string[] | null } | null {
  const s = String(expr).trim();
  const direct = propOf(s, props);
  if (direct) return { prop: direct, args: null };
  const m =
    /^(?:async\s+)?\(?\s*[\w$\s,{}:]*\)?\s*=>\s*\{?\s*(?:props\.)?([A-Za-z_$][\w$]*)\s*(?:\?\.)?\s*\(([\s\S]*)\)\s*;?\s*\}?$/.exec(s);
  if (!m || !props.has(m[1])) return null;
  return { prop: m[1], args: splitArgs(m[2]) };
}

/** Angular handler statements: `save()`, `this.close($event)`, `closed.emit(x)`. */
export function angularCalls(expr: string): { kind: "method" | "emit"; name: string; args: string[] }[] {
  const out: { kind: "method" | "emit"; name: string; args: string[] }[] = [];
  for (const stmt of String(expr).split(";")) {
    const s = stmt.trim();
    if (!s) continue;
    const em = /^(?:this\.)?([A-Za-z_$][\w$]*)\.emit\(([\s\S]*)\)$/.exec(s);
    if (em) {
      out.push({ kind: "emit", name: em[1], args: splitArgs(em[2]) });
      continue;
    }
    const mm = /^(?:this\.)?([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/.exec(s);
    if (mm) out.push({ kind: "method", name: mm[1], args: splitArgs(mm[2]) });
  }
  return out;
}

const STATE_ATTR: Record<string, string> = {
  disabledWhen: "disabled",
  requiredWhen: "required",
  readOnlyWhen: "read-only",
  checkedWhen: "checked",
};
const STATE_MATCHER: Record<string, string> = {
  disabledWhen: "toBeDisabled()",
  requiredWhen: "toBeRequired()",
  readOnlyWhen: 'toHaveAttribute("readonly")',
  checkedWhen: "toBeChecked()",
};
/**
 * How a state row's condition is reached. A packet carrying §5.11 rewrites
 * the tail at render time to point at the arrange facts first.
 */
const STATE_DRIVE = "; drive the condition through props, an interaction or an API response, or raise a question";
const STATE_DRIVE_ARRANGE =
  "; drive the condition through props, an interaction or an API response — §5.11 states member types, initial values and guards (cite `§5.11 Qn`); a condition it does not cover is a question";

/** A validator key (`maxlength{requiredLength:255}`) as the input that trips it. */
function validatorTrigger(key: string): { name: string; detail: string; trigger: string } {
  const m = /^(\w+)(\{.*\})?$/.exec(key);
  const name = m?.[1] ?? key;
  const detail = m?.[2] ?? "";
  const n = /:(\-?\d+(?:\.\d+)?)/.exec(detail)?.[1];
  const T: Record<string, string> = {
    required: "the control is empty",
    requiredTrue: "the control is not checked",
    email: "the value is not an email address",
    maxlength: n ? `the value is longer than ${n} characters` : "the value exceeds the max length",
    minlength: n ? `the value is shorter than ${n} characters` : "the value is under the min length",
    max: n ? `the value is greater than ${n}` : "the value exceeds the max",
    min: n ? `the value is less than ${n}` : "the value is under the min",
    pattern: "the value does not match the pattern",
  };
  return { name, detail, trigger: T[name] ?? `the \`${name}\` validator fails — trigger not stated` };
}

/** Copy worth asserting: carries at least one letter (drops `*`, `...`). */
const assertableCopy = (s: string | null | undefined): s is string => !!s && /\p{L}/u.test(s);

/**
 * Whether a content row's role is DECLARED by its markup — an authored
 * `role=`, or a tag that carries the role (`<h2>`, `ngb-alert`). A role
 * guessed from a class name (`.text-danger`) is not: the DOM has no such role,
 * so a row demanding it fails against a working component (every required
 * `*` marker in a `<span class="text-danger">` was printed as an `alert`).
 * A graph written before `roleFrom` existed cannot tell an authored
 * `role="alert"` on a plain HTML tag from that guess, so such a row is read as
 * inferred — the reading that never demands a role the markup may lack.
 */
export function roleDeclared(r: Pick<ContentRow, "role" | "tag" | "roleFrom">): boolean {
  if (r.roleFrom) return r.roleFrom !== "class";
  return !(r.role === "alert" && /^[a-z][a-z0-9]*$/.test(r.tag));
}

/**
 * Turn one component — its elements, its content, its effects — into oracle
 * rows plus the gaps each extractor could not turn into a row.
 *
 * The rule every extractor keeps: a row states a fact the graph HOLDS. A
 * dynamic expression is not a fact (it becomes a gap); a repeated element is
 * a fact only about a non-empty collection the packet cannot supply (gap);
 * an element with no stable query cannot carry an interaction row (gap).
 */
export function oracleFor(
  c: ComponentNode,
  elements: ElementNode[],
  ctx: OracleContext = {},
): { rows: ComponentOracleRow[]; gaps: OracleGap[]; apis: ApiUse[] } {
  const stack = stackOf(c, ctx);
  const props = new Set<string>(c.props ?? []);
  const rows: ComponentOracleRow[] = [];
  const gaps: OracleGap[] = [];
  // A row whose own conditions contradict (`X` and `!X`) holds in no fixture
  // state. It is flagged in §9 as `unreachable`, never emitted as a row.
  const unreachable = (r: { tag: string; line: number; name: string }, why: string) =>
    gaps.push({
      tag: r.tag,
      line: r.line,
      reason: why,
      surface: `<${r.tag}>${r.name ? ` "${clip(r.name, 60)}"` : ""} line ${r.line}`,
      unblockBy: "nothing a fixture can do — the template never renders this state; if it is meant to be observable, the template must keep the element rendered while the condition holds",
      category: "unreachable",
    });
  const deadBranches = new Set<string>();
  const add = (r: Omit<ComponentOracleRow, "gates">) => {
    const bad = contradiction(r.when);
    if (bad) {
      // One finding per surface and branch, however many rows it would have had.
      const key = `${r.ref}|${joinWhen(r.when)}`;
      if (deadBranches.has(key)) return;
      deadBranches.add(key);
      unreachable(
        { tag: r.tag, line: r.line, name: r.source === "role+name" || r.source === "status-copy" ? r.name : "" },
        `contradictory branch: its render conditions require both ${code(bad.a)} and ${code(bad.b)}, so no fixture state renders it — its ${r.source} row and any sibling rows are not emitted`,
      );
      return;
    }
    rows.push({ ...r, gates: r.when });
  };

  // ---- element-bound extractors ------------------------------------------
  const apiFrom = new Map<string, string[]>();
  for (const e of elements) {
    const tag = e.tag ?? e.label ?? "?";
    const line = e.line ?? 0;
    const when = [...(e.visibility?.gates ?? [])];
    const pre = e.visibility?.behindOverlay ? [...(e.hints?.preconditionSteps ?? [])] : undefined;
    const precondition = pre && pre.length ? pre : undefined;
    const role = e.role ?? null;
    // The whole name from content (accname), not only the element's own text.
    const nm = rowName(e);
    const reasons: { why: string; cat: GapCategory; unblock: string; declare?: boolean }[] = [];
    const before = rows.length;
    const query = queryFor(e);
    const surface = `<${tag}>${nm.value ? ` "${clip(String(nm.value), 60)}"` : ""} line ${line}`;

    if (e.visibility?.repeated) {
      gaps.push({
        tag,
        line,
        reason: `rendered once per item of \`${e.visibility.iterVar ?? "?"}\` — needs a non-empty collection the packet cannot supply`,
        surface,
        unblockBy: "a stated element type for the iterated collection (C7) and a fixture that fills it",
        category: "repeated",
      });
      continue;
    }

    // role + name (and the C6 closed-set / prop-name refinements)
    // Only a name that IS the expression is the prop's value: `Save {{ count }}`
    // holds static text too, so it is never "the fixture value".
    const nameProp = nm.dynamic && !nm.value ? propPath(nm.expression, props) : null;
    if (!role) {
      reasons.push({ why: "no role recorded", cat: "no-role", unblock: "an explicit `role`/semantic tag in the component" });
    } else if (nameProp) {
      add({
        source: "prop→text", when, role, name: nameProp.path, nameFrom: "prop", tag, line, ref: `prop:${nameProp.root}`,
        query: `getByRole(${q(role)}, { name: ${slot(nameProp)} })`,
        assert: `${fixtureOf(nameProp)} is this ${role}'s accessible name`,
        precondition,
      });
    } else if (!nm.value) {
      reasons.push({
        why: nm.dynamic
          ? `role \`${role}\` name is a dynamic expression${nm.expression ? ` ${code(clip(nm.expression, 80))}` : ""} — not a stated fact`
          : `role \`${role}\` but no accessible name recorded`,
        cat: nm.dynamic ? "dynamic-name" : "no-name",
        unblock: nm.dynamic ? "a literal / aria-label, or a prop the fixture controls" : "an accessible name (text, aria-label, label)",
      });
    } else if (nm.dynamic && !(nm.alternates ?? []).length) {
      const fromContent = !!nm.content?.dynamic || (!!nm.continues && !nm.content && !tag.includes("-"));
      const byTestId = !!e.attrs?.testId && !/^\{/.test(e.attrs.testId);
      reasons.push({
        why: fromContent
          ? `role \`${role}\` name ${q(String(nm.value))} continues with descendant text${nm.expression ? ` ${code(clip(nm.expression, 80))}` : ""} that is a runtime value — its full accessible name is not a stated fact${byTestId ? "; its interaction rows query the test id" : ""}`
          : `role \`${role}\` name is a dynamic expression — not a stated fact`,
        cat: "dynamic-name",
        unblock: fromContent
          ? "an aria-label naming the control (its interactions need a data-testid meanwhile)"
          : "a literal / aria-label, or a prop the fixture controls",
        // Declared even when the element yields other rows: the static name was withheld on purpose.
        declare: fromContent,
      });
    } else {
      const alt = nm.alternates ?? [];
      const href = e.attrs?.href ?? e.attrs?.to;
      add({
        source: "role+name", when, role, name: String(nm.value), nameFrom: String(nm.source ?? "text"), tag, line,
        ref: e.id, query,
        assert:
          `exposes role \`${role}\` named ${q(String(nm.value))}` +
          (alt.length ? ` at rest (closed set — also ${alt.map((a) => q(a)).join(", ")} while its condition holds)` : "") +
          (href && !/^\{/.test(href) ? `, linking to ${code(href)}` : ""),
        ...(nm.i18nKey ? { i18nKey: nm.i18nKey } : {}),
        ...(alt.length ? { alternates: alt } : {}),
        ...(nm.source === "placeholder" ? { partial: "the name is the placeholder — the field has no programmatic label" } : {}),
        precondition,
      });
    }

    // Anything below needs to find the element and act on it. The interaction
    // is the element's own recorded handler — a textbox that navigates on
    // Enter is not "clicked".
    const hkeys = Object.keys(e.handlers ?? {});
    const act = hkeys.some((k) => /^on(Click|Submit)$/.test(k)) || !hkeys.length
      ? (hkeys.includes("onSubmit") && !hkeys.includes("onClick") ? "submit the form" : "click the element")
      : `fire \`${eventName(hkeys[0])}\` on the element (${hkeys.map(eventName).join(", ")} recorded)`;
    const needQuery = (what: string) =>
      reasons.push({
        why: `${what} — but the element has no stable query (no static accessible name, no test id)`,
        cat: "unaddressable",
        unblock: "an aria-label or data-testid on the element",
      });

    // callback wiring (C2)
    for (const [hk, expr] of Object.entries(e.handlers ?? {})) {
      const ev = eventName(hk);
      if (stack === "react") {
        const cb = reactCallback(expr, props);
        if (!cb) continue;
        if (!query) {
          needQuery(`\`${ev}\` calls the \`${cb.prop}\` prop`);
          continue;
        }
        const args = cb.args === null ? "the DOM event (passed by reference)" : cb.args.length ? cb.args.map((a) => argShape(a, props)).join("; ") : "no argument";
        add({
          source: "callback", when, role: role ?? "", name: cb.prop, nameFrom: "prop", tag, line, ref: `prop:${cb.prop}`,
          query, trigger: `${ev} the element`,
          assert: `the \`${cb.prop}\` callback prop is called once — argument: ${args}`,
          precondition,
        });
      } else {
        for (const call of angularCalls(expr)) {
          const isOut = call.kind === "emit" && (c.outputs ?? []).includes(call.name);
          if (call.kind === "emit" && !isOut) continue;
          if (!query) {
            needQuery(`\`(${ev})\` ${isOut ? `emits \`@Output ${call.name}\`` : `invokes \`${call.name}()\``}`);
            continue;
          }
          const args = call.args.length ? call.args.map((a) => argShape(a, props)).join("; ") : "no argument";
          add({
            source: "callback", when, role: role ?? "", name: call.name, nameFrom: isOut ? "output" : "method", tag, line,
            ref: e.id, query, trigger: `\`(${ev})\` on the element`,
            assert: isOut
              ? `\`@Output() ${call.name}\` emits once — \`spyOn(component.${call.name}, "emit")\`; payload: ${args}`
              : `invokes \`${call.name}()\` — \`spyOn(fixture.componentInstance, ${q(call.name)})\`; arguments: ${args}`,
            precondition,
          });
        }
      }
    }

    // prop → attribute (C2): attrs whose value is `{<prop>}`
    for (const [attr, v] of Object.entries(e.attrs ?? {})) {
      if (typeof v !== "string" || !/^\{/.test(v)) continue;
      const p = propPath(v, props);
      if (!p) continue;
      if (!query) {
        needQuery(`\`${attr}\` is bound to \`${p.path}\``);
        continue;
      }
      add({
        source: "prop→attr", when, role: role ?? "", name: p.path, nameFrom: "prop", tag, line, ref: `prop:${p.root}`, query,
        assert: `the \`${attr}\` attribute equals ${fixtureOf(p)}`,
        precondition,
      });
    }

    // states (C5): a prop identifier → prop→attr; a literal true → state; a condition → state with its condition
    for (const [k, v] of Object.entries(e.states ?? {})) {
      if (!STATE_ATTR[k] || typeof v !== "string") continue;
      const cond = v.replace(/\s+/g, " ").trim();
      if (cond === "false") continue;
      const neg = /^!\s*(?!!)/.test(cond);
      const p = propPath(neg ? cond.replace(/^!\s*/, "") : cond, props);
      if (!query) {
        needQuery(`${STATE_ATTR[k]} when ${code(clip(cond, 60))}`);
        continue;
      }
      if (p) {
        add({
          source: "prop→attr", when, role: role ?? "", name: p.path, nameFrom: "prop", tag, line, ref: `prop:${p.root}`, query,
          assert: `is ${STATE_ATTR[k]} exactly when \`${p.path}\` (${p.path === p.root ? "a prop" : `from the \`${p.root}\` prop`}) is ${neg ? "false" : "true"} — \`${STATE_MATCHER[k]}\` / \`not.${STATE_MATCHER[k]}\``,
          precondition,
        });
      } else {
        // The state's condition is the row's SUBJECT, not a gate: `holds when`
        // is the element's render-gate chain alone. A condition that
        // contradicts that chain (`[disabled]="busy"` under `*ngIf="!busy"`)
        // can never be observed — the element is gone whenever it holds.
        const clash = cond === "true" || contradiction(when) ? null : contradiction([...when, cond]);
        if (clash) {
          unreachable(
            { tag, line, name: nm.value ? String(nm.value) : "" },
            `${STATE_ATTR[k]} while ${code(clip(cond, 80))} — unreachable: its render gates require ${code(clash.a)}, so the element is not rendered whenever ${code(clash.b)} holds (contradictory branch)`,
          );
          continue;
        }
        add({
          source: "state", when, role: role ?? "", name: STATE_ATTR[k], nameFrom: k,
          tag, line, ref: e.id, query,
          assert:
            cond === "true"
              ? `is always ${STATE_ATTR[k]} — \`${STATE_MATCHER[k]}\``
              : `is ${STATE_ATTR[k]} while ${code(clip(cond, 120))} holds — \`${STATE_MATCHER[k]}\`${STATE_DRIVE}`,
          ...(cond === "true" ? {} : { condition: cond }),
          precondition,
        });
      }
    }
    if (e.states?.loadingText && assertableCopy(e.states.loadingText)) {
      add({
        source: "status-copy", when: [...when, "loading"], role: "", name: e.states.loadingText, nameFrom: "loadingText",
        tag, line, ref: e.id, query: `getByText(${q(e.states.loadingText)})`,
        assert: `shows ${q(e.states.loadingText)} while its data loads`,
        precondition,
      });
    }

    // validation (C5): literal messages and html constraints
    for (const v of e.validation ?? []) {
      const html = /^html:\s*(.*)$/.exec(v);
      if (!query) {
        needQuery(`validation ${code(clip(v, 60))}`);
        continue;
      }
      add({
        source: "validation", when, role: role ?? "", name: html ? html[1] : v, nameFrom: html ? "html-constraint" : "message",
        tag, line, ref: e.id, query, trigger: html ? "enter a value that violates it" : "submit with an invalid value",
        assert: html
          ? `the native constraint ${code(html[1])} holds — \`toBeInvalid()\` for a violating value, \`toBeValid()\` for a conforming one`
          : `shows ${q(v)} for an invalid value`,
        precondition,
      });
    }

    // effects: navigation (C5) and literal toasts. Several targets, or an
    // effect that follows a request, is a branch whose choosing condition the
    // graph does not hold — printed as such, never asserted as unconditional.
    const elApis = [...new Set([...(e.effects?.api ?? []), ...(ctx.triggers?.get(e.id) ?? [])])];
    const navs = e.effects?.navigatesTo ?? [];
    const branchOf = (what: string, many: boolean): string[] =>
      many
        ? [`${what} — one of several outcomes; the condition choosing it is not recorded`]
        : elApis.length
          ? [`${what} — after the element's request settles; which outcome leads here is not recorded`]
          : [];
    for (const to of navs) {
      if (!query) {
        needQuery(`navigates to ${code(to)}`);
        continue;
      }
      add({
        source: "effect-nav", when: [...when, ...branchOf(`navigates to ${to}`, navs.length > 1)], role: role ?? "", name: to, nameFrom: "navigatesTo", tag, line, ref: e.id, query,
        trigger: act,
        assert:
          stack === "angular"
            ? `navigates to ${code(to)} — with \`RouterTestingModule\`, \`TestBed.inject(Location).path()\` after \`fixture.whenStable()\``
            : `navigates to ${code(to)} — inside a \`MemoryRouter\`, a sentinel \`<Route path=${q(to.split("?")[0])}>\` renders`,
        precondition,
      });
    }
    const toasts = e.effects?.toasts ?? [];
    for (const t of toasts) {
      if (t.dynamic || !assertableCopy(t.message)) continue;
      if (!query) {
        needQuery(`shows toast ${q(t.message)}`);
        continue;
      }
      add({
        source: "text", when: [...when, ...branchOf(`${t.level} toast`, toasts.length > 1)], role: "", name: t.message, nameFrom: `toast:${t.level}`, tag, line, ref: e.id, query,
        trigger: act,
        assert:
          stack === "angular"
            ? `raises a ${t.level} toast ${q(t.message)} — spy on the injected toast service`
            : `shows a ${t.level} toast ${q(t.message)} — the toaster must be mounted, or spy on the toast function`,
        precondition,
      });
    }

    // api effects are collected here and turned into rows once per endpoint below
    for (const id of elApis) {
      const l = apiFrom.get(id) ?? [];
      l.push(query ?? "");
      apiFrom.set(id, l);
    }

    if (rows.length === before || reasons.some((r) => r.cat === "unaddressable" || r.declare)) {
      if (reasons.length)
        gaps.push({
          tag,
          line,
          reason: reasons.map((r) => r.why).join("; "),
          surface,
          unblockBy: [...new Set(reasons.map((r) => r.unblock))].join("; "),
          category: (reasons.find((r) => r.cat === "unaddressable") ?? reasons[0]).cat,
        });
    }
  }

  // ---- content: headings, alerts, status regions (C3) ----------------------
  const contentNames = new Set<string>();
  for (const r of (c.content ?? []) as ContentRow[]) {
    const when = [...(r.gates ?? [])];
    const surface = `<${r.tag}> ${r.role}${r.name ? ` "${clip(r.name, 60)}"` : ""} line ${r.line}`;
    const pExpr = r.dynamic ? propPath(r.expression, props) : null;
    const isValidation = r.role === "alert" && when.some((g) => /invalid|errors|hasError|touched|dirty/.test(g));
    const declared = roleDeclared(r);
    const source: OracleSource = r.role === "heading" ? "heading" : isValidation ? "validation" : "status-copy";
    const lvl = r.role === "heading" && r.level ? `, level: ${r.level}` : "";
    if (pExpr) {
      add({
        source: "prop→text", when, role: r.role, name: pExpr.path, nameFrom: "prop", tag: r.tag, line: r.line,
        ref: `prop:${pExpr.root}`,
        query:
          r.role === "heading"
            ? `getByRole("heading", { name: ${slot(pExpr)}${lvl} })`
            : `getByText(${slot(pExpr)})`,
        assert: `renders ${fixtureOf(pExpr)} as ${r.role === "heading" ? `a heading${r.level ? ` (h${r.level})` : ""}` : `its ${r.role}`}`,
      });
      continue;
    }
    if (r.dynamic || !r.name) {
      const key = /^\{*\s*['"]([^'"]+)['"]\s*\|\s*translate\s*\}*$/.exec(String(r.expression ?? "").trim())?.[1];
      gaps.push({
        tag: r.tag,
        line: r.line,
        reason: key
          ? `${r.role} text is the translation key \`${key}\`, not resolved in the bundle the scanner read`
          : `${r.role} text is a dynamic expression${r.expression ? ` ${code(clip(r.expression, 80))}` : ""} — not a stated fact`,
        surface,
        unblockBy: key ? "the key in the app's i18n bundle" : "literal copy, or a prop the fixture controls",
        category: "dynamic-name",
      });
      continue;
    }
    contentNames.add(r.name);
    add({
      source, when, role: declared ? r.role : "", name: r.name, nameFrom: "text", tag: r.tag, line: r.line, ref: `content:${r.line}`,
      query: r.role === "heading" ? `getByRole("heading", { name: ${q(r.name)}${lvl} })` : `getByText(${q(r.name)})`,
      assert:
        r.role === "heading"
          ? `shows heading ${q(r.name)}${r.level ? ` (h${r.level})` : ""}`
          : !declared
            ? `shows copy ${q(r.name)} — query the text only; assert no role: \`${r.role}\` was inferred${r.roleFrom === "class" ? " from a class name" : ""}, not read from a \`role=\` in the markup`
            : `shows ${r.role} copy ${q(r.name)}${r.role === "alert" ? " (role `alert` has no name-from-content: query the text, then check the role)" : ""}`,
      ...(isValidation ? { trigger: "make the control invalid and touched" } : {}),
      ...(r.i18nKey ? { i18nKey: r.i18nKey } : {}),
    });
  }

  // ---- component-owned status copy: hints.assertOn / settleOn (C5) ---------
  {
    const seen = new Set<string>();
    const emit = (text: string, state: string, verb: string) => {
      const k = `${state}|${text}`;
      if (seen.has(k) || contentNames.has(text) || !assertableCopy(text)) return;
      seen.add(k);
      add({
        source: "status-copy", when: [`${state} state — its condition is not recorded in the graph`], role: "",
        name: text, nameFrom: `assertOn.${state}`, tag: "—", line: 0, ref: `copy:${state}`,
        query: `getByText(${q(text)})`, assert: `${verb} ${q(text)}`,
      });
    };
    for (const e of elements) {
      for (const s of e.hints?.assertOn?.empty ?? []) emit(s, "empty", "shows empty-state copy");
      for (const s of e.hints?.assertOn?.error ?? []) emit(s, "error", "shows error copy");
      for (const s of e.hints?.settleOn ?? []) emit(s, "loading", "shows, then removes, the loading copy");
    }
  }

  // ---- Angular reactive-form rules from the component's own module (C5/U6) -
  for (const g of ctx.ownModule?.formRules ?? []) {
    for (const f of g.fields) {
      for (const key of f.validators) {
        const v = validatorTrigger(key);
        add({
          source: "validation", when: [], role: "", name: `${g.group}.${f.name}`, nameFrom: `validator:${v.name}`,
          tag: "FormControl", line: 0, ref: `form:${g.group}.${f.name}`, query: null,
          trigger: `${v.trigger}`,
          assert: `\`component.${g.group}.get(${q(f.name)})?.hasError(${q(v.name)})\` is true${v.detail ? ` with error ${code(v.detail)}` : ""}, and false for a conforming value`,
        });
      }
    }
  }

  // ---- callbacks / @Output()s no handler references (C2/C8) ---------------
  // "Wired" means ANY recorded handler mentions it — on a repeated or
  // unaddressable element too. Those have their own gap; claiming the
  // callback is unwired as well would be a second, false, finding.
  const handlerWords = new Set(
    elements.flatMap((e) => Object.values(e.handlers ?? {})).flatMap((h) => String(h).match(/[A-Za-z_$][\w$]*/g) ?? []),
  );
  const mentioned = (n: string) => handlerWords.has(n);
  if (stack === "angular") {
    for (const o of c.outputs ?? [])
      if (!mentioned(o))
        gaps.push({
          tag: "@Output", line: c.line ?? 0,
          reason: `\`@Output() ${o}\` — no template handler emits it directly; the method that emits it is not in the graph`,
          surface: `@Output ${o}`, unblockBy: "a template `(event)=\"" + o + ".emit(…)\"` binding, or a graph fact naming the emitting method", category: "callback-unwired",
        });
  } else {
    const callbackProps = (c.propSpecs ?? []).filter((p) => /=>|Function\b/.test(p.type ?? "") || (!p.type && /^on[A-Z]/.test(p.name)));
    for (const p of callbackProps)
      if (!mentioned(p.name))
        gaps.push({
          tag: "prop", line: c.line ?? 0,
          reason: `callback prop \`${p.name}\` is referenced by no recorded handler — it may be called from an internal function or an effect, or passed down`,
          surface: `prop ${p.name}`, unblockBy: "a stated handler, or the child packet that receives it", category: "callback-unwired",
        });
  }

  // ---- untyped props (C7/C16) --------------------------------------------
  const specs = new Map((c.propSpecs ?? []).map((p) => [p.name, p] as const));
  for (const p of c.props ?? []) {
    const sp = specs.get(p);
    if (isTyped(sp)) continue;
    gaps.push({
      tag: stack === "angular" ? "@Input" : "prop", line: c.line ?? 0,
      reason: sp ? `${stack === "angular" ? "input" : "prop"} \`${p}\` ${sp.type ? `is typed \`${sp.type}\`, which states nothing` : "has no type in source"}` : `${stack === "angular" ? "input" : "prop"} \`${p}\` — the scanner read no type for it`,
      surface: `${stack === "angular" ? "input" : "prop"} ${p}`,
      unblockBy: "a type annotation on the prop / `@Input()`", category: "untyped-prop",
    });
  }

  // ---- effect-api (C5, contract §5.10) ------------------------------------
  const apis: ApiUse[] = [];
  const refusedGap = new Map<string, OracleGap>();
  const mount = new Set(ctx.mountApis ?? []);
  for (const id of [...new Set([...mount, ...apiFrom.keys()])].sort()) {
    const node = ctx.apis?.get(id);
    const m = /^api:([A-Z]+):(.*)$/.exec(id);
    const method = node?.method ?? m?.[1] ?? "?";
    const p = node?.pathTemplate ?? m?.[2] ?? id;
    const from = [...new Set((apiFrom.get(id) ?? []).filter(Boolean))].sort();
    const onMount = mount.has(id);
    const contract = ctx.contract ? ctx.contract(id) : null;
    const use: ApiUse = { id, method, path: p, onMount, from, contract, mode: "wait-only", why: "" };
    apis.push(use);
    const label = `${method} ${p}`;
    const slug = apiSlug(id);
    const gap = (why: string, cat: GapCategory, unblock: string) =>
      gaps.push({ tag: "api", line: 0, reason: why, surface: `endpoint ${label}`, unblockBy: unblock, category: cat });
    if (!contract) {
      use.why = `no backend contract at \`qa/api-contracts/${slug}.md\``;
      gap(`${use.why} — wait-only: a test may wait for the call to settle but asserts nothing about it`, "api-no-contract", "run the `qa-api-contract-explorer` on this endpoint (`ui:api-contracts --needed`)");
      continue;
    }
    if (contract.problems.length || !contract.hash) {
      use.why = contract.problems.length ? `contract unusable: ${contract.problems.join("; ")}` : "contract not stamped (no contract-hash)";
      gap(`${use.why} — wait-only`, "api-contract-unusable", contract.hash ? "fix the contract file" : "`ui:api-contracts --stamp`");
      continue;
    }
    // A backend-declared read that uses POST (`mutates: false`) is not a mutation.
    const mutating = MUTATING.has(method) && contract.mutates !== false;
    const trigger = onMount ? "on mount" : from[0] ? `interact with ${code(from[0])}` : null;
    if (!trigger) {
      use.why = "issued only from elements with no stable query";
      gap(`${label} is ${use.why}`, "unaddressable", "an aria-label or data-testid on the issuing element");
      continue;
    }
    const apiBase = { id, method, path: p, contract: contract.file, contractHash: contract.hash, cleanup: contract.cleanup };
    if (mutating && !contract.cleanup) {
      use.mode = "refused";
      use.why = "mutation not permitted — no teardown stated";
      gap(`${label}: mutation not permitted — no teardown stated (contract \`cleanup: none\`)`, "api-no-cleanup", "a `cleanup:` call stated in the contract");
      refusedGap.set(id, gaps[gaps.length - 1]);
    } else {
      use.mode = "live";
      use.why = mutating ? `live; teardown via \`${contract.cleanup}\`` : "live";
      add({
        source: "effect-api", when: [], role: "", name: label, nameFrom: onMount ? "FETCHES_ON_MOUNT" : "effects.api",
        tag: "—", line: 0, ref: id, query: null, trigger,
        assert:
          `issues ${code(label)} against \`api-base-url-env\` and the response validates against the contract's ` +
          `${contract.statuses.filter((s) => /^2/.test(s)).map((s) => `\`Response ${s}\``).join(" / ") || "stated response"}` +
          (mutating ? `; afterwards call \`${contract.cleanup}\`` : "") + " — evidence `executed-green-live`",
        api: { ...apiBase, mode: "live" },
      });
    }
    for (const st of contract.statuses.filter((s) => /^5/.test(s)))
      add({
        source: "effect-api", when: [`${label} responds ${st}`], role: "", name: `${label} → ${st}`, nameFrom: "contract",
        tag: "—", line: 0, ref: id, query: null, trigger,
        assert:
          `with ${code(label)} answering ${st} (a state the live API cannot be driven into), the component shows its error copy (status-copy rows) — ` +
          (stack === "angular" ? "`HttpClientTestingModule`, `req.flush(body, { status: " + st + " })`" : "`msw`") +
          ", and the mocked body validates against the contract's `Response " + st + "`",
        api: { ...apiBase, mode: "mock-only", status: st },
      });
  }

  // An endpoint a live row's contract names as its `cleanup:` is TEARDOWN,
  // not a test subject. Refused as a subject (it has no teardown of its own),
  // it is still the call that undoes the live one — say both, so §5.10 does
  // not read as "revoke is refused, and generate is cleaned up by revoke".
  const byApi = new Map(apis.map((a) => [normApiId(a.id), a] as const));
  for (const a of apis) {
    if (a.mode !== "live" || !a.contract?.cleanup) continue;
    const c = byApi.get(normApiId(a.contract.cleanup));
    if (!c || c === a) continue;
    (c.cleanupOf ??= []).push(a.id);
  }
  for (const a of apis) {
    if (!a.cleanupOf?.length) continue;
    a.cleanupOf.sort();
    const of = a.cleanupOf.map(code).join(", ");
    if (a.mode !== "refused") continue;
    a.why = `refused as subject — permitted as cleanup of ${a.cleanupOf.join(", ")}`;
    const g = refusedGap.get(a.id);
    if (g)
      g.reason =
        `${a.method} ${a.path}: refused as a test subject — mutation with no teardown of its own (contract \`cleanup: none\`); ` +
        `permitted as the stated cleanup of ${of}: call it only as that teardown, never assert it`;
  }

  // Deterministic order: unconditional first, then by branch, then by source.
  const srcIdx = new Map(ORACLE_SOURCES.map((s, i) => [s.source, i] as const));
  const bkey = (r: ComponentOracleRow) => (r.when.length ? `1${joinWhen(r.when)}` : "0");
  rows.sort(
    (a, b) =>
      bkey(a).localeCompare(bkey(b)) ||
      (srcIdx.get(a.source)! - srcIdx.get(b.source)!) ||
      a.line - b.line ||
      a.name.localeCompare(b.name) ||
      a.ref.localeCompare(b.ref),
  );
  return { rows, gaps, apis };
}

/** Rows per source, every source present (zeros included) — the §5.4 source table. */
export function rowsBySource(rows: ComponentOracleRow[]): Record<OracleSource, number> {
  const out = Object.fromEntries(ORACLE_SOURCES.map((s) => [s.source, 0])) as Record<OracleSource, number>;
  for (const r of rows) out[r.source]++;
  return out;
}

/** Packages a test for this target needs (C17), computed from its rows. */
export function packagesFor(stack: "react" | "angular", rows: ComponentOracleRow[]): string[] {
  const out = new Set<string>();
  if (stack === "react") {
    if (rows.some((r) => ["callback", "state", "effect-nav", "validation"].includes(r.source) || (r.trigger && r.query)))
      out.add("@testing-library/user-event");
    if (rows.some((r) => r.api?.mode === "mock-only")) out.add("msw");
  } else {
    if (rows.some((r) => (r.query ?? "").startsWith("getByRole"))) out.add("@testing-library/dom");
  }
  return [...out].sort();
}

// ===========================================================================
// Ranking
// ===========================================================================

/**
 * Contract §10 ranking inputs beyond the component's own facts (C15).
 *
 * Each input is tri-state: `undefined` = the caller did not supply it (the
 * input is silently absent — library callers and tests); `null` = looked for
 * and unavailable (the rank reasons SAY so, so an ordering is never presented
 * as if it had weighed something it could not read).
 */
export interface ComponentRankInputs {
  /** component id → who covers it, from `qa/component-coverage.json`. */
  coverage?: Map<string, { by: string; coveredBy: string[] }> | null;
  /** Components reachable (ROUTE_RENDERS + RENDERS) from a route automation covers, from `coverage.json`. */
  reach?: { reachable: Set<string>; coveredRoutes: number } | null;
}

/** Callback surface: callback rows, `@Output()`s, and function-typed / `on*` props. */
export function callbackCount(t: ComponentTarget): number {
  const names = new Set<string>(t.oracle.filter((r) => r.source === "callback").map((r) => r.name));
  for (const o of t.outputs) names.add(o);
  if (t.stack === "react")
    for (const p of t.propSpecs.length ? t.propSpecs : t.props.map((name) => ({ name, type: null as string | null })))
      if (/=>|Function\b/.test(p.type ?? "") || (!p.type && /^on[A-Z]/.test(p.name))) names.add(p.name);
  return names.size;
}

export function rankComponents(targets: ComponentTarget[], inputs: ComponentRankInputs = {}): void {
  for (const t of targets) {
    let score = 0;
    const why: string[] = [];
    if (t.oracle.length) {
      score += Math.min(t.oracle.length, 20) * 3;
      why.push(`${t.oracle.length} oracle row(s)`);
    }
    if (t.kind === "form" || t.kind === "overlay") {
      score += 6;
      why.push(`kind:${t.kind}`);
    }
    if (t.kind === "page") {
      score += 3;
      why.push("kind:page");
    }
    if (t.props.length) {
      score += Math.min(t.props.length, 6);
      why.push(`${t.props.length} prop(s)`);
    }
    const cbRows = t.oracle.filter((r) => r.source === "callback").length;
    if (cbRows) why.push(`${cbRows} callback row(s)`);
    const cb = callbackCount(t);
    if (cb) {
      score += Math.min(cb, 5);
      why.push(`${cb} callback(s)`);
    }
    // hooks.length on React; constructor injections play that part on Angular.
    const deps = t.stack === "angular" ? t.injects.length : (t.node.hooks ?? []).length;
    if (deps) {
      score += Math.min(deps, 5);
      why.push(t.stack === "angular" ? `${deps} inject(s)` : `${deps} hook(s)`);
    }
    if (inputs.coverage === null) why.push("human-coverage:n/a(no qa/component-coverage.json)");
    else if (inputs.coverage) {
      const row = inputs.coverage.get(String(t.node.id));
      if (!row) why.push("human-coverage:n/a(no row)");
      else if (row.by === "human" || row.by === "both") why.push("human-covered");
      else {
        score += 4;
        why.push("uncovered-by-humans");
      }
    }
    if (inputs.reach === null) why.push("covered-route:n/a(no coverage.json)");
    else if (inputs.reach) {
      if (!inputs.reach.coveredRoutes) why.push("covered-route:none(coverage.json covers no route)");
      else if (inputs.reach.reachable.has(String(t.node.id))) {
        score += 5;
        why.push("reachable-from-covered-route");
      }
    }
    if (!t.oracle.length) why.push("NO oracle — will halt");
    t.rank = score;
    t.rankReasons = why;
  }
  targets.sort((a, b) => b.rank - a.rank || a.id.localeCompare(b.id));
}

// ===========================================================================
// Packet body
// ===========================================================================

/**
 * The module that declares a pipe, so a TestBed can import it.
 *
 * Angular's built-ins come with `CommonModule`, which `TestBed` has already.
 * Everything else needs naming, and an unknown pipe is reported as unknown
 * rather than guessed — a wrong module name sends a designer to import
 * something that does not exist.
 */
export function pipeModule(pipe: string, opts: { i18nRows?: boolean } = {}): string {
  const BUILT_IN = new Set([
    "async", "date", "uppercase", "lowercase", "titlecase", "currency",
    "decimal", "percent", "json", "slice", "keyvalue", "i18nPlural",
    "i18nSelect",
  ]);
  if (BUILT_IN.has(pipe)) return '`CommonModule` — already present in a TestBed';
  if (pipe === "translate")
    return opts.i18nRows
      ? "`TranslateModule.forRoot({ loader: { provide: TranslateLoader, useValue: <static loader returning the app's real bundle> } })` (@ngx-translate/core) — §5.4 names are the RESOLVED English"
      : "`TranslateModule.forRoot()` (@ngx-translate/core)";
  if (/^safe|sanitiz/i.test(pipe))
    return 'the app module that declares it — usually a shared `PipesModule`';
  return 'UNKNOWN — find the module whose `declarations` list it, and import that';
}

/**
 * How a TestBed satisfies one injected dependency.
 *
 * Angular's own services are NOT stubbed — they arrive with a testing module,
 * and telling a designer to write `{ provide: FormBuilder, useValue: … }` sends
 * them to hand-build a framework class. Only what the application owns needs a
 * stub, and the difference is not something a designer can infer from a name.
 *
 * `i18nRows` (C6): when any §5.4 name was resolved from a bundle, stubbing
 * `instant` renders the KEY and every such row goes red — the plan must load
 * the real bundle instead.
 */
export function providerPlan(type: string, opts: { i18nRows?: boolean } = {}): string {
  const FRAMEWORK: Record<string, string> = {
    HttpClient: 'import `HttpClientTestingModule`; assert requests through `HttpTestingController`',
    Router: 'import `RouterTestingModule`',
    ActivatedRoute: 'import `RouterTestingModule`, or provide a stub with the `params`/`snapshot` this component reads',
    FormBuilder: 'import `ReactiveFormsModule` — it provides this; do not stub it',
    DomSanitizer: 'provided by the testing platform already; do not stub it',
    ChangeDetectorRef: 'provided by the fixture; do not stub it',
    ElementRef: 'provided by the fixture; do not stub it',
    NgZone: 'provided by the testing platform; do not stub it',
    TranslateService: opts.i18nRows
      ? "load the real bundle via a static `TranslateLoader` in `TranslateModule.forRoot(...)` — do NOT stub `instant`/`get`: a stub renders the key, and §5.4's names are the resolved English"
      : 'import `TranslateModule.forRoot()`, or stub `instant`/`get` — labels come from it',
  };
  if (FRAMEWORK[type]) return FRAMEWORK[type];
  if (/^MAT_|^MatDialogRef$/.test(type)) return 'Angular Material token — provide a stub value';
  if (/Service$|Store$|Facade$/.test(type))
    return `application service — provide a stub: \`{ provide: ${type}, useValue: … }\``;
  return `provide a stub: \`{ provide: ${type}, useValue: … }\``;
}

/** Row numbers as `1–3, 7`. */
function ranges(ns: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(i === j ? `${ns[i]}` : `${ns[i]}–${ns[j]}`);
    i = j;
  }
  return out.join(", ");
}

function renderSnippet(t: ComponentTarget, imp: string): string[] {
  const name = t.node.name;
  const route = t.routes[0];
  const paramNote = route?.params.length
    ? [`// ${route.params.map((p) => `:${p}`).join(", ")} — a fixture value; the graph does not state one`]
    : [];
  if (t.stack === "angular") {
    const imports: string[] = [];
    if (route) imports.push(`RouterTestingModule.withRoutes([{ path: ${q(route.path.replace(/^\/+/, ""))}, component: ${name} }])`);
    imports.push("/* + §5.5 */");
    const typed = (p: string) => t.propSpecs.find((s) => s.name === p)?.type;
    return [
      "```ts",
      imp,
      "",
      "await TestBed.configureTestingModule({",
      `  declarations: [${name}],`,
      `  imports: [${imports.join(", ")}],`,
      "  providers: [/* see §5.5 */],",
      "}).compileComponents();",
      ...(route
        ? [...paramNote, `await TestBed.inject(Router).navigateByUrl(${q(route.urlPath)});`]
        : []),
      "",
      `const fixture = TestBed.createComponent(${name});`,
      t.props.length
        ? "// @Input()s are assigned to the instance BEFORE the first change detection."
        : "// This component declares no @Input().",
      ...t.props.map((p) => `fixture.componentInstance.${p} = /* ${typed(p) ?? "type not stated"} */;`),
      "fixture.detectChanges();",
      "```",
    ];
  }
  const el = t.props.length ? `<${name} {...props} />` : `<${name} />`;
  const others = t.providers.filter((p) => p !== "MemoryRouter");
  const inner = route
    ? [
        `  <MemoryRouter initialEntries={[${q(route.urlPath)}]}>`,
        `    <Routes>`,
        `      <Route path=${q(route.path)} element={${el}} />`,
        `    </Routes>`,
        `  </MemoryRouter>`,
      ]
    : t.providers.includes("MemoryRouter")
      ? [`  <MemoryRouter>`, `    ${el}`, `  </MemoryRouter>`]
      : [`  ${el}`];
  const required = t.propSpecs.filter((p) => !p.optional);
  const routerImp = route
    ? `import { MemoryRouter, Routes, Route } from "${t.routerPackage ?? "react-router-dom"}";`
    : t.providers.includes("MemoryRouter")
      ? `import { MemoryRouter } from "${t.routerPackage ?? "react-router-dom"}";`
      : null;
  return [
    "```tsx",
    imp,
    ...(routerImp ? [routerImp] : []),
    "",
    ...(t.props.length
      ? [
          "const props = {",
          ...(required.length
            ? required.map((p) => `  ${p.name}: /* ${p.type ?? "type not stated"} — required */,`)
            : t.propSpecs.length
              ? ["  // every prop is optional"]
              : t.props.map((p) => `  ${p}: /* type not stated */,`)),
          "};",
        ]
      : []),
    ...paramNote,
    ...others.map((p) => `// wrap in \`${p}\` — see §5.5 providers`),
    inner.length === 1 ? `render(${inner[0].trim()});` : `render(\n${inner.join("\n")},\n);`,
    "```",
  ];
}

/**
 * Per-target context outside the packet's core (C15/S2/S6), pre-rendered:
 * §5.7 existing coverage, the "observed in runs" block, and §5.8.
 * `coverage` undefined prints "not computed" — that is the core form.
 */
export interface BodyExtras {
  coverage?: string[];
  observed?: string[];
  maintenance?: string[];
}

export function buildPacketBody(t: ComponentTarget, cfg: ComponentConfig, extra: BodyExtras = {}): string {
  void cfg;
  const L: string[] = [];
  const has = t.oracle.length > 0;
  const ng = t.stack === "angular";
  const bySrc = rowsBySource(t.oracle);
  const gated = t.oracle.some((o) => o.when.length);
  // §5.11: the source oracle's arrange facts, when it was asked about this component.
  const sa = t.sourceAnswers ?? null;

  L.push(`## 5.1 Mission`, ``);
  L.push(
    has
      ? `Drive \`${t.node.name}\` (kind \`${t.kind}\`) to \`executed-green\` against the ${t.oracle.length} fact(s) the graph states about it (§5.4). A green test proves exactly those facts for the fixture states it renders — **a bare render proves only the unconditional branch**; every gated row needs its own fixture state.`
      : `**HALT — no derivable oracle.** The graph states nothing assertable about \`${t.node.name}\`. See §5.4 for exactly which sources were checked and came back empty. This component is a declared non-coverage entry; no spec is to be written for it.`,
    ``,
  );
  if (t.parentId)
    L.push(
      `**§7 split \`${t.branch}\` of \`${t.parentId}\`.** ` +
        (t.branchCondition
          ? `This packet carries only the rows that hold when ${code(clip(t.branchCondition, 240))}; `
          : `This packet carries only the rows that hold unconditionally; `) +
        `the render snippet, providers, hazards and §5.10 endpoints are the component's and are shared by every split. ` +
        `Sibling packets: ${(t.siblings ?? []).filter((x) => x !== t.id).map((x) => `\`${x}\``).join(", ") || "none"}. ` +
        `Design only for §5.4 below; a sibling's rows are that packet's.`,
      ``,
    );

  // ---- 5.2 Import & render -------------------------------------------------
  L.push(`## 5.2 Import & render`, ``);
  if (!t.importSpecifier) {
    L.push(`**BLOCKED** — no alias-form import specifier. A test cannot name this component.`, ``);
  } else {
    const imp =
      t.exportKind === "default"
        ? `import ${t.node.name} from "${t.importSpecifier}";`
        : `import { ${t.node.name} } from "${t.importSpecifier}";`;
    // Angular does not render a component by calling it. `TestBed` compiles a
    // declaration into a host fixture, and everything a React test passes as
    // props is assigned to the instance AFTER creation and before the first
    // `detectChanges()` — an ordering that has no React equivalent.
    L.push(...renderSnippet(t, imp), ``);
    if (t.routes.length)
      L.push(
        `Rendered by route${t.routes.length > 1 ? "s" : ""} ${t.routes.map((r) => code(r.urlPath)).join(", ")} (\`ROUTE_RENDERS\`) — the snippet mounts it at the first.`,
        ``,
      );
  }

  L.push(ng ? `### Inputs` : `### Props`, ``);
  const specs = new Map(t.propSpecs.map((p) => [p.name, p] as const));
  if (!t.props.length) {
    L.push(ng ? `This component declares no \`@Input()\`.` : `This component declares no props.`, ``);
  } else {
    L.push(`| ${ng ? "input" : "prop"} | type | optional | source |`, `|---|---|---|---|`);
    for (const p of t.props) {
      const s = specs.get(p);
      L.push(
        `| \`${esc(p)}\` | ${s?.type ? esc(code(s.type)) : "*not stated*"} | ${s ? (s.optional ? "yes" : "no") : "*not stated*"} | ${s ? s.source : ng ? "`@Input()` decorator (name only)" : "destructuring pattern (name only)"} |`,
      );
    }
    L.push(``);
  }
  const untyped = t.props.filter((p) => !isTyped(specs.get(p)));
  if (untyped.length)
    L.push(
      `> **Declared gap — ${untyped.length} ${ng ? "input" : "prop"}(s) without a type:** ${untyped.map((p) => `\`${p}\``).join(", ")}.`,
      `> **Do not infer a type from a name.** \`error\` may be a string, a boolean or a node; \`onChange\` may`,
      `> take an event or a value. Each such inference is a QUESTION, not an assumption.`,
      ``,
    );
  if (ng && t.outputs.length) {
    L.push(`### Outputs`, ``, `| \`@Output()\` | wired in §5.4? |`, `|---|---|`);
    for (const o of t.outputs)
      L.push(`| \`${esc(o)}\` | ${t.oracle.some((r) => r.nameFrom === "output" && r.name === o) ? "yes" : "no — §9"} |`);
    L.push(``);
  }

  // ---- 5.3 Surface ---------------------------------------------------------
  L.push(`## 5.3 Surface to cover`, ``);
  if (has) {
    L.push(`| # | surface | stated? |`, `|---|---|---|`);
    L.push(`| 1 | renders without throwing given its declared ${ng ? "inputs" : "props"} | yes |`);
    let n = 2;
    for (const { source, licenses } of ORACLE_SOURCES) {
      const idx = t.oracle.map((r, i) => (r.source === source ? i + 1 : 0)).filter(Boolean);
      if (!idx.length) continue;
      L.push(`| ${n++} | ${source}: ${licenses} | yes — §5.4 row${idx.length > 1 ? "s" : ""} ${ranges(idx)} |`);
    }
    L.push(``);
  } else {
    L.push(`Nothing is stated. See §5.4.`, ``);
  }

  // ---- 5.4 Oracle ----------------------------------------------------------
  L.push(`## 5.4 Oracle inventory`, ``);
  L.push(`Rows per source, counted from this component's graph facts:`, ``, `| source | rows | licenses |`, `|---|---|---|`);
  for (const { source, licenses } of ORACLE_SOURCES) L.push(`| ${source} | ${bySrc[source]} | ${licenses} |`);
  L.push(``);
  if (has) {
    const branches = [...new Set(t.oracle.filter((o) => o.when.length).map((o) => joinWhen(o.when)))];
    L.push(
      `| # | source | fact | query | trigger | holds when | line |`,
      `|---|---|---|---|---|---|---|`,
    );
    t.oracle.forEach((o, i) => {
      const w = o.when.length ? `B${branches.indexOf(joinWhen(o.when)) + 1}` : "always";
      const said = sa && o.assert.endsWith(STATE_DRIVE) ? o.assert.slice(0, -STATE_DRIVE.length) + STATE_DRIVE_ARRANGE : o.assert;
      const fact = said + (o.i18nKey ? ` (i18n key \`${o.i18nKey}\`)` : "") + (o.partial ? ` — ${o.partial}` : "") +
        (o.precondition?.length ? ` — first: ${o.precondition.join(" → ")}` : "");
      L.push(
        `| ${i + 1} | ${o.source} | ${esc(fact)} | ${o.query ? esc(code(o.query)) : "—"} | ${o.trigger ? esc(o.trigger) : "—"} | ${w} | ${o.line || "—"} |`,
      );
    });
    L.push(``);
    if (branches.length) {
      L.push(
        `Branches (C4) — a row holds only in a fixture state where its branch holds. A branch is the element's render-gate chain; a \`state\` row's own condition is its subject (in the fact column), not part of its branch:`,
        ``,
        `| branch | condition | rows |`,
        `|---|---|---|`,
      );
      branches.forEach((b, i) => {
        const idx = t.oracle.map((r, j) => (joinWhen(r.when) === b ? j + 1 : 0)).filter(Boolean);
        L.push(`| B${i + 1} | ${esc(code(clip(b, 240)))} | ${ranges(idx)} |`);
      });
      L.push(``);
    }
    L.push(
      ng
        ? `Queries are Testing Library form: root them at the fixture — \`within(fixture.nativeElement).getByRole(…)\` (\`@testing-library/dom\`).`
        : `Queries are Testing Library form: \`screen.getByRole(…)\`.`,
      `A name whose \`name from\` is \`placeholder\` is the field's *placeholder*, not its label.`,
      ...(t.oracle.some((o) => o.i18nKey)
        ? [`Rows with an i18n key show the RESOLVED text — true only when the real bundle is loaded (§5.5).`]
        : []),
      ...(gated
        ? [
            ``,
            `> **Gated rows need their own fixture state.** A row with a condition does not exist`,
            `> until that condition holds, and sibling conditions here are routinely MUTUALLY`,
            `> EXCLUSIVE — asserting two of them against one fixture cannot pass. Arrange the`,
            ng
              ? `> component's inputs and state per branch, re-run \`detectChanges()\`, then assert.`
              : `> component's props and state per branch, re-render, then assert.`,
          ]
        : []),
      ``,
    );
  } else {
    L.push(
      `**Empty — the packet halts (§1.4: a halt and a populated table never coexist).**`,
      ``,
    );
  }
  if (t.oracleGaps.length) L.push(`${t.oracleGaps.length} surface(s) yielded no row — each is listed with its unblock in §9.`, ``);

  // ---- 5.5 Mock surface ----------------------------------------------------
  L.push(`## 5.5 Mock surface`, ``);
  const i18nRows = t.oracle.some((o) => o.i18nKey);
  if (ng && t.pipes.length) {
    // Pipes are TEMPLATE dependencies and appear in no injection list: without
    // the declaring module the TestBed fails at COMPILE time with NG0302.
    L.push(`### Required imports — template pipes`, ``);
    L.push(`| pipe | module |`, `|---|---|`);
    for (const p of t.pipes) L.push(`| \`${esc(p)}\` | ${pipeModule(p, { i18nRows })} |`);
    L.push(
      ``,
      `Without these the TestBed fails at COMPILE time with \`NG0302\`, before a single`,
      `assertion runs — and the message names the pipe, not the missing import.`,
      ``,
    );
  }

  if (ng) {
    // Angular's boundary is the INJECTOR, not the import graph (N33).
    L.push(`### Providers — constructor injection`, ``);
    if (!t.injects.length) {
      L.push(
        `This component injects nothing through its constructor, so \`providers: []\` is correct`,
        `rather than merely untested.`,
        ``,
      );
    } else {
      L.push(`| injected | plan |`, `|---|---|`);
      for (const i of t.injects) L.push(`| \`${esc(i)}\` | ${providerPlan(i, { i18nRows })} |`);
      L.push(
        ``,
        ...(sa
          ? [
              `> **Stub shapes — §5.11.** The source oracle stated this component's declared constructor`,
              `> parameters and the members it reaches; build each \`useValue\` from those facts and cite`,
              `> \`§5.11 Qn\`. A member §5.11 does not state has no stated shape: raise it.`,
              ``,
            ]
          : []),
        `> **HTTP interceptors.** Mock mode (\`HttpClientTestingModule\`): register none. Live mode`,
        `> (§5.10): the auth/token interceptor only — never \`cache.interceptor\`, which memoises GETs by`,
        `> URL, so a second GET never reaches the backend and \`expectOne\` fails for an unrelated reason.`,
        ``,
      );
    }
    if (t.mockSurface.length)
      L.push(
        `<details><summary>${t.mockSurface.length} file(s) this component imports — context only, not a provider list</summary>`,
        ``,
        ...t.mockSurface.map((m) => `- \`${esc(m)}\``),
        ``,
        `</details>`,
        ``,
      );
  } else {
    // N27.4: providers and mock boundaries are different questions.
    L.push(`### Providers`, ``);
    if (!t.providers.length && !t.routes.length) L.push(`None — no hook in this component needs a wrapping provider.`, ``);
    else {
      L.push(`| provider | why | plan |`, `|---|---|---|`);
      if (t.routes.length && !t.providers.includes("MemoryRouter"))
        L.push(`| MemoryRouter | \`ROUTE_RENDERS\` | wrap as in §5.2 |`);
      for (const p of t.providers) L.push(`| ${esc(p)} | hook origin | wrap as in §5.2 |`);
      L.push(``);
    }
    L.push(`### Mock boundaries`, ``);
    if (!t.mockSurface.length) L.push(`None — this component imports no local module a test would control.`, ``);
    else {
      L.push(`| boundary | why it is here | plan |`, `|---|---|---|`);
      for (const m of t.mockSurface)
        L.push(`| \`${esc(m)}\` | \`IMPORTS\` edge | live per §5.10 where a contract row exists; otherwise mock |`);
      L.push(``);
    }
    L.push(
      ...(sa
        ? [
            `- A binding shown **without** a signature takes its shape from §5.11 when the source oracle`,
            `  stated it there (cite \`§5.11 Qn\`); otherwise it has no stated shape: raise it rather than`,
            `  taking a shape from any other document.`,
          ]
        : [
            `- A binding shown **without** a signature has no stated shape: raise it rather than taking a`,
            `  shape from any other document.`,
          ]),
      `- **Never mock \`${t.importSpecifier ?? t.node.name}\`** — the component under test.`,
      `- **Never mock a pure library.** Mocking the thing that does the work yields \`not-proven\`.`,
      ``,
    );
  }

  // ---- 5.6 Hazards ---------------------------------------------------------
  L.push(`## 5.6 Hazards`, ``);
  if (!t.hazards.length) L.push(`None recorded for this component.`, ``);
  else {
    for (const h of t.hazards) L.push(`- ${h}`);
    L.push(``);
  }

  // ---- 5.7 Existing coverage (C15) -----------------------------------------
  L.push(`## 5.7 Existing coverage`, ``);
  if (extra.coverage?.length) L.push(...extra.coverage);
  else
    L.push(
      `Not computed — no \`qa/component-coverage.json\` was read for this packet. Run \`ui:component-coverage\` before \`ui:component-backlog\` to fill it. Informational only either way: it never narrows scope.`,
      ``,
    );
  if (extra.observed?.length) L.push(...extra.observed);

  // ---- 5.8 Maintenance context (S2) ----------------------------------------
  if (extra.maintenance?.length) L.push(...extra.maintenance);

  // ---- 5.10 Live API -------------------------------------------------------
  L.push(`## 5.10 Live API`, ``);
  if (!t.apis.length) L.push(`This component reaches no endpoint (no \`effects.api\`, no \`FETCHES_ON_MOUNT\`).`, ``);
  else {
    L.push(`| endpoint | reached | contract | contract-hash | mode | cleanup |`, `|---|---|---|---|---|---|`);
    for (const a of t.apis)
      L.push(
        `| \`${esc(a.id)}\` | ${[a.onMount ? "on mount" : "", a.from.length ? `${a.from.length} element(s)` : ""].filter(Boolean).join(", ") || "unaddressable element"} | ${a.contract ? `\`${a.contract.file}\`` : "*none*"} | ${a.contract?.hash ? `\`${a.contract.hash}\`` : "—"} | ${apiModeCell(a)} | ${a.contract?.cleanup ? `\`${esc(a.contract.cleanup)}\`` : "—"} |`,
      );
    const teardown = t.apis.filter((a) => a.mode === "refused" && a.cleanupOf?.length);
    L.push(
      ``,
      ...(teardown.length
        ? [
            `An endpoint marked *refused as subject; permitted as cleanup of X* is **teardown, not a test subject**: it has no teardown of its own, so no row asserts it, but it is the contract-stated call that undoes X — run it only as X's cleanup, after X's live row.`,
          ]
        : []),
      ng
        ? `Live calls run in real Chrome: through Karma \`proxies\` to \`api-base-url-env\`, with the real \`HttpClientModule\`. Mocked rows use \`HttpClientTestingModule\`; every \`req.flush(body)\` must validate against the contract.`
        : `Live calls use Node \`fetch\` in jsdom against \`api-base-url-env\`. Mocked rows use \`msw\`, and every mocked body must validate against the contract.`,
      `A \`wait-only\` endpoint may be waited on (\`findBy*\`/\`waitFor\`); nothing about it is asserted. The staged file's provenance header cites each live contract as \`contract: <slug>@<hash>\`.`,
      ``,
    );
  }

  // ---- 5.11 Arrange facts (qa-source-oracle) -------------------------------
  if (sa) L.push(...renderSourceAnswers(sa));

  // ---- 9 Non-coverage — surfaces -------------------------------------------
  L.push(`## 9 Non-coverage — surfaces`, ``);
  if (!t.oracleGaps.length) L.push(`None — every surface the graph records yielded a row.`, ``);
  else {
    L.push(`| surface | category | why | unblock by |`, `|---|---|---|---|`);
    for (const g of t.oracleGaps)
      L.push(`| ${esc(g.surface ?? `<${g.tag}> line ${g.line}`)} | ${g.category ?? "—"} | ${esc(g.reason)} | ${esc(g.unblockBy ?? "—")} |`);
    L.push(``);
  }

  // ---- 5.9 Designer constraints -------------------------------------------
  L.push(
    `## 5.9 Designer constraints`,
    ``,
    `1. Every assertion cites its §5.4 row. An outcome not listed there is a **question**.`,
    `2. Never invent a prop type, a rendered string, or a callback argument shape.`,
    `3. You have no access to application source. A gap here is a finding, **not** a reason to look.`,
    `4. Query by role and accessible name. A CSS-class or DOM-structure query is not an oracle.`,
    `5. **No assertion may be one that cannot fail** — no \`expect.any(...)\` as a value's sole`,
    `   constraint, no \`toBeDefined()\`/\`toBeTruthy()\` as a row's terminal assertion (BLOCKERS N21).`,
    `6. A stub value you believe is inert is an **assumption**; if any row's reachability depends on`,
    sa
      ? `   it, state it as a question (BLOCKERS N17) — unless §5.11 states the fact it rests on: cite \`§5.11 Qn\`.`
      : `   it, state it as a question (BLOCKERS N17).`,
    `7. \`open-questions\` is the **literal count of open rows**, advisory included.`,
    `8. A row with a \`holds when\` branch is asserted only in a fixture state where that branch holds.`,
    `9. An \`effect-api\` row runs live only as §5.10 states; a \`wait-only\` or refused endpoint is never asserted.`,
    ...(sa
      ? [
          `10. §5.11 facts are **declared facts for ARRANGE only**: provider stubs, member visibility, element`,
          `    tags, openers and guards. Never turn one into an assertion. A question §5.11 answers is not open.`,
        ]
      : []),
    ``,
  );
  return L.join("\n");
}

/** The §5.10 `mode` cell. */
export function apiModeCell(a: Pick<ApiUse, "mode" | "cleanupOf">): string {
  if (a.mode === "live") return "live";
  if (a.mode !== "refused") return "wait-only";
  if (a.cleanupOf?.length)
    return `**refused as subject** — no teardown of its own; permitted as cleanup of ${a.cleanupOf.map((x) => `\`${esc(x)}\``).join(", ")}`;
  return "**refused** — mutation not permitted, no teardown stated";
}

const yamlList = (xs: string[]) => `[${xs.map((s) => `"${s}"`).join(", ")}]`;

export function buildPacket(
  t: ComponentTarget,
  cfg: ComponentConfig,
  meta: { appName: string; graphHash: string; generated: string },
  opts: { extra?: BodyExtras; lane?: LaneDecision; body?: string } = {},
): { text: string; body: string } {
  // `opts.body`: a frozen body (S2) — re-emitted verbatim for a current test.
  const body = opts.body ?? buildPacketBody(t, cfg, opts.extra);
  // Every section must be classified as hashed or context before it can ship.
  const unknown = unknownSections(body);
  if (unknown.length)
    throw new Error(
      `component packet ${t.id} has section(s) the packet-hash rules do not classify: ${unknown.join("; ")}. ` +
        `Add each to HASHED_SECTIONS or CONTEXT_SECTIONS_UNHASHED (source-answers.ts) and to the scope table in contracts/component-packet.md §5.8.`,
    );
  // gate 008: packet-hash-version 2 — the allowlisted sections only (see source-answers.ts).
  const bodyHash = componentPacketHash(body);
  const bySrc = rowsBySource(t.oracle);
  const specs = new Map(t.propSpecs.map((p) => [p.name, p] as const));
  const contracts = t.apis.filter((a) => a.contract?.hash);
  const fm = [
    `---`,
    `packet: ${t.id}`,
    `app: ${meta.appName}`,
    `suite: component`,
    `stack: ${t.stack}`,
    ...(opts.lane ? laneFrontmatter(opts.lane, opts.body !== undefined) : [`lane: coverage`]),
    ...(t.parentId ? [`split-of: ${t.parentId}`, `split-branch: ${t.branch}`] : []),
    `component-kind: ${t.kind}`,
    `oracle: ${t.oracle.length ? "observable" : "none"}`,
    `import: ${t.importSpecifier ? `"${t.importSpecifier}"` : "null"}`,
    `export-kind: ${t.exportKind}`,
    `render-arity: ${t.props.length ? 1 : 0}`,
    `rank: ${t.rank}`,
    `rank-reasons: [${t.rankReasons.join(", ")}]`,
    `generated: ${meta.generated}`,
    `graph-hash: ${meta.graphHash}`,
    `packet-hash: ${bodyHash}`,
    `packet-hash-version: ${COMPONENT_PACKET_HASH_VERSION}`,
    `prop-count: ${t.props.length}`,
    `prop-types-available: ${t.props.every((p) => isTyped(specs.get(p)))}`,
    `oracle-rows: ${t.oracle.length}`,
    `oracle-rows-by-source: {${ORACLE_SOURCES.filter((s) => bySrc[s.source]).map((s) => `"${s.source}": ${bySrc[s.source]}`).join(", ")}}`,
    `oracle-sources-empty: ${yamlList(ORACLE_SOURCES.filter((s) => !bySrc[s.source]).map((s) => s.source))}`,
    `non-coverage-surfaces: ${t.oracleGaps.length}`,
    `providers: ${yamlList(t.providers)}`,
    `packages: ${yamlList(t.packages)}`,
    `injects: ${yamlList(t.injects)}`,
    `template-pipes: ${yamlList(t.pipes)}`,
    `mock-surface: ${yamlList(t.mockSurface)}`,
    `api-contracts: [${contracts.map((a) => `{id: "${a.id}", file: "${a.contract!.file}", contract-hash: ${a.contract!.hash}}`).join(", ")}]`,
    ...sourceAnswersFrontmatter(t.sourceAnswers),
    ...rejectedAnswersFrontmatter(t.sourceAnswersRejected),
    `blocked-by: [${blockedByOf(t).map((s) => `"${s}"`).join(", ")}]`,
    `test-file: ${t.testFile}`,
    `---`,
    ``,
    `# ${t.id}`,
    ``,
  ].join("\n");
  return { text: fm + body, body };
}

// ===========================================================================
// §7 split (C15)
// ===========================================================================

/** Rows per split packet before a group is chunked. */
export const SPLIT_MAX_ROWS = 10;

/**
 * Contract §7: split a target whose oracle exceeds `SPLIT_MAX_ROWS` rows or
 * spans two or more render branches (the C4 `B1..Bn` of §5.4). One packet for
 * the unconditional rows (`<id>.base`) and one per branch (`<id>.b<N>`, N as
 * §5.4 of the unsplit packet numbers it); a group still over the limit is
 * chunked in row order (`<id>.b2.1`, `<id>.b2.2`). Every split shares the
 * render snippet, providers, hazards and endpoints — only §5.4 narrows.
 *
 * Deterministic: groups follow the (already sorted) oracle order. A target
 * that needs no split is returned alone and unchanged.
 *
 * Sticky splits (gate 010): `pins` are the split suffixes of existing promoted
 * or staged tests (`b4-b5-b6`, `base`, …). Packing is greedy, so rows added to
 * one branch shift every later boundary and orphan tests whose split id
 * vanishes. A pin whose branches all still exist (none chunked) is kept as one
 * part even when it now exceeds `SPLIT_MAX_ROWS`; only unpinned branches are
 * packed. Earlier pins win an overlap — pass promoted before staged. Chunk
 * suffixes (`b24.1`) are not pinnable: chunk boundaries follow row counts.
 */
export function splitTarget(t: ComponentTarget, cfg: ComponentConfig, pins: readonly string[] = []): ComponentTarget[] {
  // Split only when the oracle is too large for one spec. Splitting on branch
  // COUNT alone produced one packet per branch — 1,561 websm packets, 867 of
  // them a single row — which is fragmentation, not focus: a packet already
  // tells the designer each gated row needs its own fixture state.
  if (!t.oracle.length || (t.oracle.length <= SPLIT_MAX_ROWS && !pins.length)) return [t];
  const branches = [...new Set(t.oracle.filter((o) => o.when.length).map((o) => joinWhen(o.when)))];
  const groups: { suffix: string; cond: string | null; rows: ComponentOracleRow[] }[] = [];
  const base = t.oracle.filter((o) => !o.when.length);
  if (base.length) groups.push({ suffix: "base", cond: null, rows: base });
  branches.forEach((b, i) => groups.push({ suffix: `b${i + 1}`, cond: b, rows: t.oracle.filter((o) => joinWhen(o.when) === b) }));
  // Sticky pins: keyed by the pin's earliest group in oracle order.
  const order = new Map(groups.map((g, i) => [g.suffix, i] as const));
  const bySuffix = new Map(groups.map((g) => [g.suffix, g] as const));
  const pinnedAt = new Map<string, string[]>();
  const pinned = new Set<string>();
  for (const pin of pins) {
    if (pin.includes(".")) continue;
    const members = pin.split("-");
    if (!members.every((m) => bySuffix.has(m) && bySuffix.get(m)!.rows.length <= SPLIT_MAX_ROWS && !pinned.has(m))) continue;
    for (const m of members) pinned.add(m);
    pinnedAt.set([...members].sort((a, b) => order.get(a)! - order.get(b)!)[0], members);
  }
  if (t.oracle.length <= SPLIT_MAX_ROWS && !pinnedAt.size) return [t];
  // Pack WHOLE branches into packets of at most SPLIT_MAX_ROWS rows, in order;
  // only a single branch larger than that is chunked on its own.
  const parts: { suffix: string; cond: string | null; rows: ComponentOracleRow[] }[] = [];
  let open: { suffixes: string[]; conds: string[]; rows: ComponentOracleRow[] } | null = null;
  const close = () => {
    if (!open) return;
    parts.push({
      suffix: open.suffixes.join("-"),
      cond: open.conds.length ? open.conds.join(" | ") : null,
      rows: open.rows,
    });
    open = null;
  };
  for (const g of groups) {
    const pin = pinnedAt.get(g.suffix);
    if (pin) {
      close();
      const pg = pin.map((m) => bySuffix.get(m)!);
      const conds = pg.flatMap((x) => (x.cond ? [x.cond] : []));
      parts.push({ suffix: pin.join("-"), cond: conds.length ? conds.join(" | ") : null, rows: pg.flatMap((x) => x.rows) });
      continue;
    }
    if (pinned.has(g.suffix)) continue;
    if (g.rows.length > SPLIT_MAX_ROWS) {
      close();
      for (let i = 0, k = 1; i < g.rows.length; i += SPLIT_MAX_ROWS, k++)
        parts.push({ suffix: `${g.suffix}.${k}`, cond: g.cond, rows: g.rows.slice(i, i + SPLIT_MAX_ROWS) });
      continue;
    }
    const cur: { suffixes: string[]; conds: string[]; rows: ComponentOracleRow[] } | null = open;
    if (cur && cur.rows.length + g.rows.length > SPLIT_MAX_ROWS) close();
    open ??= { suffixes: [], conds: [], rows: [] };
    open.suffixes.push(g.suffix);
    if (g.cond) open.conds.push(g.cond);
    open.rows.push(...g.rows);
  }
  close();
  if (parts.length === 1 && !pinnedAt.size) return [t];
  const ext = t.stack === "angular" ? "ts" : "tsx";
  const ids = parts.map((p) => `${t.id}.${p.suffix}`);
  return parts.map((p, i) => ({
    ...t,
    id: ids[i],
    oracle: p.rows,
    packages: packagesFor(t.stack, p.rows),
    rankReasons: [...t.rankReasons, `split:${p.suffix}`],
    testFile: `${cfg.staged}/${ids[i]}.staged.${ext}`,
    parentId: t.id,
    branch: p.suffix,
    branchCondition: p.cond,
    siblings: ids,
  }));
}

// ===========================================================================
// Oracle snapshot (S2)
// ===========================================================================

/**
 * The §5.4-relevant facts of one component packet: every oracle row (keyed by
 * source, subject and branch), every prop / input with its stated type, every
 * `@Output()`, and every endpoint with its mode and contract hash. A later
 * emission diffs these to say what moved (§5.8).
 */
export function componentOracleFacts(t: ComponentTarget): OracleFacts {
  const pairs: [string, string][] = [];
  for (const r of t.oracle)
    pairs.push([
      `row:${r.source}|${r.ref}|${r.name}|${r.when.length ? joinWhen(r.when) : "always"}`,
      [r.assert, r.query ? `query ${r.query}` : null, r.trigger ? `trigger ${r.trigger}` : null, r.i18nKey ? `i18n ${r.i18nKey}` : null]
        .filter(Boolean)
        .join("; "),
    ]);
  const specs = new Map(t.propSpecs.map((p) => [p.name, p] as const));
  for (const p of t.props) {
    const sp = specs.get(p);
    pairs.push([`${t.stack === "angular" ? "input" : "prop"}:${p}`, sp ? `${sp.type ?? "untyped"}${sp.optional ? " (optional)" : ""}` : "untyped"]);
  }
  for (const o of t.outputs) pairs.push([`output:${o}`, "declared"]);
  for (const a of t.apis)
    pairs.push([`endpoint:${a.id}`, `${a.mode}; ${a.onMount ? "on mount" : "on interaction"}; contract ${a.contract?.hash ? `${a.contract.slug}@${a.contract.hash}` : "none"}`]);
  if (t.sourceAnswers) pairs.push([`source-answers`, `${t.sourceAnswers.file}@${t.sourceAnswers.hash}`]);
  return factsFrom(pairs);
}

// ===========================================================================
// §5.7 existing coverage (C15)
// ===========================================================================

export interface ComponentCoverageInput {
  rows: Map<string, { by: string; coveredBy: string[] }>;
  testFiles: Map<string, { qalc: boolean; executable: boolean; green: boolean | null }>;
}

/** Read `qa/component-coverage.json`; null when absent or unreadable. */
export function readComponentCoverage(qaDir: string): ComponentCoverageInput | null {
  const f = path.join(qaDir, "component-coverage.json");
  if (!fs.existsSync(f)) return null;
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8")) as {
      rows?: { id?: string; by?: string; coveredBy?: string[] }[];
      testFiles?: { file?: string; qalc?: boolean; executable?: boolean; green?: boolean | null }[];
    };
    const rows = new Map<string, { by: string; coveredBy: string[] }>();
    for (const r of j.rows ?? []) if (r.id) rows.set(r.id, { by: String(r.by ?? "none"), coveredBy: [...(r.coveredBy ?? [])].sort() });
    const testFiles = new Map<string, { qalc: boolean; executable: boolean; green: boolean | null }>();
    for (const tf of j.testFiles ?? [])
      if (tf.file) testFiles.set(tf.file, { qalc: !!tf.qalc, executable: tf.executable !== false, green: tf.green ?? null });
    return { rows, testFiles };
  } catch {
    return null; // an unreadable coverage file leaves §5.7 "not computed", never wrong
  }
}

/** §5.7 lines for one component. Informational only (contract §5.7, ACCEPTANCE B1/B2). */
export function renderComponentCoverage(componentId: string, cov: ComponentCoverageInput): string[] {
  const L: string[] = [];
  const row = cov.rows.get(componentId);
  if (!row) {
    L.push(
      `\`qa/component-coverage.json\` has no row for this component — it was computed against a different graph. Re-run \`ui:component-coverage\`.`,
      ``,
    );
    return L;
  }
  L.push(
    `**Covered by: ${row.by === "none" ? "nobody" : row.by}** (\`qa/component-coverage.json\` — a test file renders this component).`,
    ``,
  );
  if (row.coveredBy.length) {
    L.push(`| test file | origin | executable | green |`, `|---|---|---|---|`);
    for (const f of row.coveredBy) {
      const tf = cov.testFiles.get(f);
      L.push(
        `| \`${esc(f)}\` | ${tf ? (tf.qalc ? "qalc" : "human") : "*unknown*"} | ${tf ? (tf.executable ? "yes" : "**no**") : "—"} | ${tf?.green === true ? "yes" : tf?.green === false ? "**no**" : "not measured"} |`,
      );
    }
    L.push(``);
  }
  L.push(
    `> **Informational only — this never narrows scope.** Design every §5.4 row as normal. Human-authored ` +
      `tests are measured, never amended (decision 38); you write a separate file, and overlap with them ` +
      `stays visible here rather than being avoided by guessing what they already assert.`,
    ``,
  );
  return L;
}

// ===========================================================================
// Reachability from a covered route (C15 ranking input)
// ===========================================================================

/**
 * Components reachable from a route automation covers: `ROUTE_RENDERS` from
 * the covered route, then `RENDERS` transitively. A route counts as covered
 * when `coverage.json` visited it, when a covered element's runtime hit
 * matched it, or when a covered element belongs to a component the route
 * renders directly. Null when `coverage.json` is absent or unreadable.
 */
export function coveredRouteReach(graph: UiGraph, coverageFile: string): { reachable: Set<string>; coveredRoutes: number } | null {
  if (!fs.existsSync(coverageFile)) return null;
  let cov: { visitedRouteIds?: string[]; byElement?: Record<string, { matchedRoutes?: string[] }> };
  try {
    cov = JSON.parse(fs.readFileSync(coverageFile, "utf8"));
  } catch {
    return null;
  }
  const nodes = graph.nodes as GraphNode[];
  const routes = nodes.filter((n): n is RouteNode => n.type === "route");
  const elComponent = new Map<string, string>();
  for (const n of nodes) if (n.type === "element") elComponent.set(n.id, String((n as ElementNode).component ?? ""));
  const rendersFromRoute = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const e of graph.edges ?? []) {
    const from = String(e.from ?? "");
    const to = String(e.to ?? "");
    if (e.type === "ROUTE_RENDERS") (rendersFromRoute.get(from) ?? rendersFromRoute.set(from, []).get(from)!).push(to);
    else if (e.type === "RENDERS") (children.get(from) ?? children.set(from, []).get(from)!).push(to);
  }
  const covered = new Set<string>(cov.visitedRouteIds ?? []);
  const matched = new Set<string>();
  const coveredComponents = new Set<string>();
  for (const [elId, ce] of Object.entries(cov.byElement ?? {})) {
    for (const m of ce?.matchedRoutes ?? []) matched.add(m);
    const c = elComponent.get(elId);
    if (c) coveredComponents.add(c);
  }
  for (const r of routes) {
    if (matched.has(r.path) || matched.has(r.urlPath)) covered.add(r.id);
    if ((rendersFromRoute.get(r.id) ?? []).some((c) => coveredComponents.has(c))) covered.add(r.id);
  }
  const reachable = new Set<string>();
  const stack: string[] = [];
  for (const r of covered) for (const c of rendersFromRoute.get(r) ?? []) stack.push(c);
  while (stack.length) {
    const c = stack.pop()!;
    if (reachable.has(c)) continue;
    reachable.add(c);
    for (const k of children.get(c) ?? []) stack.push(k);
  }
  return { reachable, coveredRoutes: covered.size };
}

// ===========================================================================
// Hazards (C14)
// ===========================================================================

export function hazardsFor(
  t: Pick<ComponentTarget, "stack" | "apis">,
  c: ComponentNode,
  elements: ElementNode[],
  ownModule: ModuleNode | null,
  imported: ModuleNode[] = [],
): string[] {
  const ng = t.stack === "angular";
  const out: string[] = [];
  if (c.portal)
    out.push("Renders through a **portal** — assert against `screen`/`document.body`, not the container returned by `render`.");
  if (c.overlay)
    out.push(
      `**Overlay** — controlled by \`${c.overlay.openProp}\`/\`${c.overlay.changeProp}\`; it must be opened before anything inside it is queryable.`,
    );
  if ((c.hooks ?? []).length)
    out.push(
      `Uses ${c.hooks.length} hook(s) — this list is complete: \`${c.hooks.join("`, `")}\`. State may survive between assertions within one render.`,
    );
  const mount = t.apis.filter((a) => a.onMount);
  if (mount.length)
    out.push(
      `**Fetches on mount:** ${mount.map((a) => `\`${a.method} ${esc(a.path)}\` (${a.mode === "live" ? "live" : a.mode === "refused" ? "refused" : "wait-only"})`).join(", ")} — the first render is not the settled one: use \`findBy*\`/\`waitFor\`${ng ? " (or `fixture.whenStable()`)" : ""}; ${ng ? "live through the Karma proxy, or `HttpClientTestingModule` + `expectOne`" : "live, or `msw`"}.`,
    );
  const debounce = [...new Set(elements.map((e) => e.hints?.debounceMs).filter((n): n is number => !!n))].sort((a, b) => a - b);
  if (debounce.length)
    out.push(
      `**Debounced input** (${debounce.join(", ")} ms) — ${ng ? "`fakeAsync` + `tick(ms)`" : "`vi.useFakeTimers()` + `vi.advanceTimersByTime(ms)`"}, or an explicit wait of at least that long.`,
    );
  const settle = [...new Set(elements.flatMap((e) => e.hints?.settleOn ?? []).filter(assertableCopy))].sort();
  if (settle.length)
    out.push(`**Loading copy** ${settle.map((s) => q(s)).join(", ")} — wait for it to disappear before asserting settled content.`);
  const H = (m: ModuleNode, via: string | null) => {
    const h = m.hazards ?? {};
    const tail = via ? ` (via \`${via}\`)` : "";
    if (h.timers?.length)
      out.push(`**Timers**${tail}: ${h.timers.map(code).join(", ")} — ${ng ? "`fakeAsync` + `tick`/`flush`, or `jasmine.clock().install()`" : "`vi.useFakeTimers()`"}; never a real sleep.`);
    if (h.clock?.length)
      out.push(`**Clock**${tail}: ${h.clock.map(code).join(", ")} — pin it (${ng ? "`jasmine.clock().mockDate(new Date(…))`" : "`vi.setSystemTime(…)`"}) before rendering.`);
    if (h.random?.length)
      out.push(`**Randomness**${tail}: ${h.random.map(code).join(", ")} — pin it (${ng ? "`spyOn(Math, \"random\").and.returnValue(…)`" : "`vi.spyOn(Math, \"random\").mockReturnValue(…)`"}).`);
    if (h.env?.length)
      out.push(`**Environment**${tail}: ${h.env.map(code).join(", ")} — the test reads these variables; set them explicitly${ng ? " (the `environment` import)" : " (`vi.stubEnv`)"} rather than relying on the host.`);
    if (h.streams?.length)
      out.push(`**Server push**${tail}: ${h.streams.map(code).join(", ")} — mock the channel; a real socket never settles in a unit run.`);
    if (!via && h.moduleState?.length)
      out.push(`**Module-scope state**: ${h.moduleState.map(code).join(", ")} — survives between tests in one file; reset it${ng ? "" : " (`vi.resetModules()`)"} or order-proof the tests.`);
  };
  if (ownModule) H(ownModule, null);
  for (const m of imported) H(m, m.moduleSpecifier ?? m.file);
  return out;
}

// ===========================================================================
// Contracts
// ===========================================================================

/** A lookup over `<qaDir>/api-contracts/`, memoised. */
export function contractLookup(qaDir: string): (apiId: string) => ContractInfo | null {
  const dir = path.join(qaDir, "api-contracts");
  const memo = new Map<string, ContractInfo | null>();
  return (apiId: string) => {
    if (memo.has(apiId)) return memo.get(apiId)!;
    const slug = apiSlug(apiId);
    const file = path.join(dir, `${slug}.md`);
    let info: ContractInfo | null = null;
    if (fs.existsSync(file)) {
      const p = parseContract(fs.readFileSync(file, "utf8"), file);
      let hash = p.contractHash;
      const side = path.join(dir, `${slug}.schema.json`);
      if (!hash && fs.existsSync(side)) {
        try {
          hash = (JSON.parse(fs.readFileSync(side, "utf8")) as { contractHash?: string }).contractHash ?? null;
        } catch {
          /* an unreadable sidecar is the same as none */
        }
      }
      info = {
        slug,
        file: `api-contracts/${slug}.md`,
        hash,
        cleanup: p.cleanup,
        mutates: p.mutates,
        statuses: Object.keys(p.responses).sort(),
        problems: p.problems,
      };
    }
    memo.set(apiId, info);
    return info;
  };
}

// ===========================================================================
// Target assembly — the graph → ComponentTarget step, testable without a CLI
// ===========================================================================

export interface GraphIndex {
  stack: "react" | "angular";
  elsByComponent: Map<string, ElementNode[]>;
  moduleById: Map<string, ModuleNode>;
  importsByModuleId: Map<string, string[]>;
  importedModules: Map<string, ModuleNode[]>;
  mountApis: Map<string, string[]>;
  triggers: Map<string, string[]>;
  apis: Map<string, ApiNode>;
  routesByComponent: Map<string, RouteNode[]>;
  parentsOf: Map<string, string[]>;
}

export function indexGraph(graph: UiGraph): GraphIndex {
  const nodes = graph.nodes as GraphNode[];
  const appNode = nodes.find((n) => n.type === "app") as { framework?: string } | undefined;
  const stack: "react" | "angular" = /angular/i.test(appNode?.framework ?? "") ? "angular" : "react";
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  const elsByComponent = new Map<string, ElementNode[]>();
  for (const e of nodes) {
    if (e.type !== "element") continue;
    const key = String(e.component ?? "");
    if (!key) continue;
    const list = elsByComponent.get(key) ?? [];
    list.push(e);
    elsByComponent.set(key, list);
  }
  const modules = nodes.filter((n): n is ModuleNode => n.type === "module");
  // IMPORTS edges are keyed by MODULE NODE ID (`module:<app>:<file>`), not by a
  // bare file path. Keying by file silently yielded an empty mock surface.
  const moduleById = new Map(modules.map((m) => [m.id, m] as const));
  const importsByModuleId = new Map<string, string[]>();
  const importedModules = new Map<string, ModuleNode[]>();
  const mountApis = new Map<string, string[]>();
  const triggers = new Map<string, string[]>();
  const routesByComponent = new Map<string, RouteNode[]>();
  const parentsOf = new Map<string, string[]>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T) => {
    const l = m.get(k) ?? [];
    l.push(v);
    m.set(k, l);
  };
  for (const edge of graph.edges ?? []) {
    const from = String(edge.from ?? "");
    const to = String(edge.to ?? "");
    if (edge.type === "IMPORTS") {
      // A type-only import has no runtime presence: never a boundary to mock (C13).
      if ((edge as { meta?: { typeOnly?: boolean } }).meta?.typeOnly) continue;
      const mod = moduleById.get(to);
      if (!mod) continue;
      push(importedModules, from, mod);
      if (mod.moduleSpecifier) push(importsByModuleId, from, mod.moduleSpecifier);
    } else if (edge.type === "FETCHES_ON_MOUNT") push(mountApis, from, to);
    else if (edge.type === "TRIGGERS") push(triggers, from, to);
    else if (edge.type === "ROUTE_RENDERS") {
      const r = byId.get(from);
      if (r && r.type === "route") push(routesByComponent, to, r);
    } else if (edge.type === "RENDERS") {
      const p = byId.get(from);
      if (p && p.type === "component") push(parentsOf, to, p.name);
    }
  }
  const apis = new Map(nodes.filter((n): n is ApiNode => n.type === "api").map((a) => [a.id, a] as const));
  return { stack, elsByComponent, moduleById, importsByModuleId, importedModules, mountApis, triggers, apis, routesByComponent, parentsOf };
}

export function buildTarget(
  c: ComponentNode,
  gi: GraphIndex,
  cfg: ComponentConfig,
  opts: { appShort: string; contract?: (apiId: string) => ContractInfo | null },
): ComponentTarget {
  const stack = gi.stack;
  const els = gi.elsByComponent.get(String(c.id)) ?? [];
  // A component id is `component:<app>:<file>#<Name>` — the `#<Name>` suffix
  // must come off, or the module-node id built from it never matches.
  const file = (String(c.id).split(":")[2] ?? "").split("#")[0];
  const modId = `module:${c.app ?? opts.appShort}:${file}`;
  const ownModule = gi.moduleById.get(modId) ?? null;
  const { rows, gaps, apis } = oracleFor(c, els, {
    stack,
    ownModule,
    mountApis: gi.mountApis.get(String(c.id)) ?? [],
    triggers: gi.triggers,
    apis: gi.apis,
    contract: opts.contract,
  });
  const id = componentIdSlug(opts.appShort, c);
  const bySrc = rowsBySource(rows);
  const empty = ORACLE_SOURCES.filter((s) => !bySrc[s.source]).map((s) => s.source);
  if (empty.length)
    gaps.push({
      tag: "—", line: 0,
      reason: "the graph states nothing for these sources on this component",
      surface: `oracle sources with no rows: ${empty.join(", ")}`,
      unblockBy: "—", category: "empty-sources",
    });
  const routes = [...(gi.routesByComponent.get(String(c.id)) ?? [])]
    .sort((a, b) => a.params.length - b.params.length || a.urlPath.localeCompare(b.urlPath))
    .map((r) => ({ path: r.path, urlPath: r.urlPath, params: r.params ?? [] }));
  const routerPackage =
    (c.hookOrigins ?? []).find((h) => h.wrapper === "MemoryRouter" && h.origin === "package")?.module ?? undefined;
  const t: ComponentTarget = {
    id,
    node: c,
    kind: c.kind,
    importSpecifier: c.moduleSpecifier ?? null,
    exportKind: c.exportKind === "default" ? "default" : "named",
    props: c.props ?? [],
    propSpecs: c.propSpecs ?? [],
    outputs: c.outputs ?? [],
    oracle: rows,
    oracleGaps: gaps,
    stack,
    injects: c.injects ?? [],
    pipes: c.templatePipes ?? [],
    mockSurface: [...new Set(gi.importsByModuleId.get(modId) ?? [])].filter((s) => !s.startsWith(".")),
    // `wrapper` names the provider a hook needs (MemoryRouter, FormProvider);
    // hooks with no wrapper — useState, useMemo — need nothing.
    providers: [
      ...new Set((c.hookOrigins ?? []).map((h) => h.wrapper).filter((w): w is string => !!w)),
    ],
    hazards: [],
    routes,
    apis,
    packages: packagesFor(stack, rows),
    ...(routerPackage ? { routerPackage } : {}),
    rank: 0,
    rankReasons: [],
    packetHash: null,
    // `.tsx` is a React fact: an Angular component test is plain TypeScript.
    testFile: `${cfg.staged}/${id}.staged.${stack === "angular" ? "ts" : "tsx"}`,
  };
  t.hazards = hazardsFor(t, c, els, ownModule, gi.importedModules.get(modId) ?? []);
  return t;
}

// ===========================================================================
// CLI
// ===========================================================================

const arg = (name: string, dflt: string | null): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1]
    : dflt;
};

export function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const outDir = path.resolve(root, arg("out", "ui-graph-out")!);
  const graphFile = path.join(outDir, "ui-graph.json");

  if (!fs.existsSync(graphFile)) {
    console.error(`[component-backlog] no graph at ${graphFile}. Run \`ui:graph\` first.`);
    return 2;
  }
  const raw = fs.readFileSync(graphFile, "utf8");
  const graph = JSON.parse(raw) as UiGraph;
  const graphHash = graphContentHash(raw);
  const generated = new Date().toISOString();

  const nodes = graph.nodes as GraphNode[];
  const components = nodes.filter((n): n is ComponentNode => n.type === "component");

  if (!components.length) {
    console.error(`[component-backlog] graph holds no component nodes.`);
    return 2;
  }


  // The config's `component:` block is the source of truth for these paths.
  // This emitter once accepted `--config`/`--app` and ignored both, and the
  // Angular packets named a staged dir no runner collects (two sources of
  // truth for one fact, agreeing by coincidence on React only).
  const configPath = arg("config", null);
  const appKey = arg("app", null);
  let suiteCfg: Record<string, unknown> = {};
  let cfgShort: string | null = null;
  if (configPath && fs.existsSync(configPath)) {
    const parsed = parseYamlFile(configPath);
    const resolved = resolveApp(parsed, appKey ?? undefined);
    if (resolved && !("error" in resolved)) {
      suiteCfg = (resolved.suites?.["component"] ?? {}) as Record<string, unknown>;
      cfgShort = resolved.short;
    }
  }
  // Target ids take the app's `short` from the config, like the unit emitter.
  // It defaulted to `app.` unless `--app-short` was passed, so saas packets were
  // `app.*` while its staged tests were `saas.*` and the two never joined —
  // maintenance detection and the runner guard both missed every one.
  const appShort = arg("app-short", cfgShort ?? "app")!;
  const fromCfg = (key: string, fallback: string): string => {
    const v = suiteCfg[key];
    return typeof v === "string" && v ? v : fallback;
  };

  // CLI wins over config, config wins over the default.
  const kinds = (arg(
    "kinds",
    Array.isArray(suiteCfg["kinds"])
      ? (suiteCfg["kinds"] as string[]).join(",")
      : "form,overlay,fragment,page",
  )!).split(",").map((s) => s.trim());

  const cfg: ComponentConfig = {
    dir: arg("dir", fromCfg("dir", "src/__tests__/qalc"))!,
    staged: arg("staged", fromCfg("staged", "src/__tests__/qalc/staged"))!,
    conventions: arg(
      "conventions",
      fromCfg("conventions", "src/__tests__/qalc/component-conventions.md"),
    )!,
    kinds,
    maxProviders:
      typeof suiteCfg["max-providers"] === "number"
        ? (suiteCfg["max-providers"] as number)
        : undefined,
  };

  const gi = indexGraph(graph);
  const qaDir = path.join(outDir, "qa");
  const contract = contractLookup(qaDir);

  // ---- kind histogram, printed BEFORE filtering (N23: the excluded set must be visible)
  const histogram = new Map<string, number>();
  for (const c of components) histogram.set(c.kind, (histogram.get(c.kind) ?? 0) + 1);

  const nonCoverage: ComponentNonCoverage[] = [];
  const targets: ComponentTarget[] = [];

  for (const c of components) {
    const un = untargetableReason(c, [...new Set(gi.parentsOf.get(String(c.id)) ?? [])].sort());
    if (un) {
      nonCoverage.push({ component: c.name, kind: c.kind, ...un });
      continue;
    }
    if (!kinds.includes(c.kind)) {
      nonCoverage.push({
        component: c.name,
        kind: c.kind,
        reason:
          c.kind === "primitive"
            ? "vendored UI primitive — outside the lane by design (C10)"
            : `kind \`${c.kind}\` is outside the configured lane (kinds: ${kinds.join(", ")})`,
        risk: c.kind === "page" ? "high" : "low",
      });
      continue;
    }
    targets.push(buildTarget(c, gi, cfg, { appShort, contract }));
  }

  // C15 — contract §10 ranking inputs: human coverage and covered-route reach.
  const compCov = readComponentCoverage(qaDir);
  const reach = coveredRouteReach(graph, path.join(outDir, "coverage.json"));
  rankComponents(targets, { coverage: compCov ? compCov.rows : null, reach });

  // S2 — prior tests, indexed before splitting so existing split ids stay put.
  const priorsById = indexPriorTests(
    root,
    [
      { dir: cfg.dir, location: "promoted" },
      { dir: cfg.staged, location: "staged" },
    ],
    "component",
  );
  // Gate 010 — sticky splits: the split suffixes of a target's prior tests,
  // promoted before staged so a promoted layout wins an overlap.
  const pinsFor = (id: string): string[] =>
    [...priorsById]
      .filter(([k]) => k.startsWith(`${id}.`))
      .map(([k, ps]) => ({ suffix: k.slice(id.length + 1), promoted: ps.some((p) => p.location === "promoted") }))
      .sort((a, b) => Number(b.promoted) - Number(a.promoted) || a.suffix.localeCompare(b.suffix))
      .map((p) => p.suffix);
  // C15 — contract §7: one packet per render branch once a target is too big.
  const packets: ComponentTarget[] = targets.flatMap((t) => splitTarget(t, cfg, pinsFor(t.id)));
  // §5.11 — the source oracle's answers, named by the target id or, for a §7
  // split, by the parent id: every split of an answered component carries them.
  // A file that breaks the answer format is never embedded (validateSourceAnswers).
  const rejectedAnswers = new Set<string>();
  for (const t of packets) {
    const { use, rejected } = usableSourceAnswers(readSourceAnswers(qaDir, [t.id, t.parentId]));
    t.sourceAnswers = use;
    t.sourceAnswersRejected = rejected;
    if (rejected) rejectedAnswers.add(rejected);
  }
  for (const r of [...rejectedAnswers].sort())
    console.error(`[component-backlog] WARN: source answers NOT embedded — ${r}. Re-ask the qa-source-oracle; its questions stay open.`);

  const packetsDir = path.join(qaDir, "component-packets");
  fs.mkdirSync(packetsDir, { recursive: true });
  // `UiGraph` carries no app field; every node does.
  const appName = String((components[0] as unknown as { app?: string }).app ?? appShort);

  // S6 — what earlier runs observed, refreshed on disk every time.
  refreshObservedFacts({ root, qaOut: outDir, searchDirs: [cfg.staged, cfg.dir] });

  // S2 — lane per packet (priorsById is indexed above, before splitting).
  const factsById = new Map(packets.map((t) => [t.id, componentOracleFacts(t)] as const));
  const siblingKeys = new Map<string, Set<string>>();
  for (const t of packets)
    if (t.parentId) {
      const set = siblingKeys.get(t.parentId) ?? new Set<string>();
      for (const k of Object.keys(factsById.get(t.id)!)) set.add(k);
      siblingKeys.set(t.parentId, set);
    }
  const parentStores = new Map<string, SnapshotStore | null>();
  const parentOf = (id: string): { id: string; priors: PriorTest[]; store: SnapshotStore | null; siblingKeys: Set<string> } => {
    if (!parentStores.has(id)) parentStores.set(id, readSnapshot(outDir, id));
    return { id, priors: priorsById.get(id) ?? [], store: parentStores.get(id) ?? null, siblingKeys: siblingKeys.get(id) ?? new Set() };
  };

  // What the run ledger says must be re-designed (test-defect verdicts, quarantine escalations).
  // A held target is never one of them (decision 66): its test caught a
  // confirmed bug, so held wins — no forced redesign, and with no force the
  // lane decision re-emits the frozen body the held test was designed against.
  const ledger = loadLedger(outDir);
  const held = heldForSuite(ledger, "component");
  const ledgerRequests = withoutHeld(maintenanceRequests(ledger, "component"), held);
  // Decision 68: a held target whose packet changed, re-evaluated against the bug index.
  const reevals = new Map<string, HeldReevaluation>();
  for (const t of packets) {
    // Decision 66 "Held on bug": blocked, so it ranks last and is never
    // offered as work. `blocked-by` is frontmatter only — the body hash holds.
    // A §7 split of a held parent is that parent's test re-designed, so it
    // is held with it.
    const h = held.get(t.id) ?? (t.parentId ? held.get(t.parentId) : undefined);
    t.blockedBy = [...blockedByOf({ ...t, blockedBy: undefined }), ...(h ? [heldBlockedBy(h.issue)] : [])];
    const facts = factsById.get(t.id)!;
    const heldSelf = held.get(t.id);
    // Core: no §5.7 coverage, no observed block, no §5.8 (rank is not in the body).
    const coreBody = buildPacketBody(t, cfg);
    const coverage = compCov ? renderComponentCoverage(String(t.node.id), compCov) : undefined;
    // A split packet has no runs of its own yet: its parent's test is what ran.
    const observed = renderObservedBlock(readObservedFacts(outDir, t.id) ?? (t.parentId ? readObservedFacts(outDir, t.parentId) : null));
    const freshBody = buildPacketBody(t, cfg, { coverage, observed });
    const store = readSnapshot(outDir, t.id);
    const forced = ledgerRequests.targets.get(t.id) ?? null;
    const d = decideLane({
      id: t.id,
      priors: priorsById.get(t.id) ?? [],
      store,
      facts,
      coreBody,
      freshBody,
      versionedHash: true,
      forceMaintenance: forced,
      ...(t.parentId ? { parent: parentOf(t.parentId) } : {}),
    });
    if (forced && d.lane === "maintenance") t.rankReasons = [`maintenance requested — ${forced}`, ...t.rankReasons];
    t.lane = d.lane;
    t.coveredCurrent = d.coveredCurrent;
    t.priorTest = d.prior?.file ?? null;
    const why = laneReason(d);
    if (why) t.rankReasons = [why, ...t.rankReasons];
    // Decision 68: a held target (not a §7 split of one — its parent's packet is no longer emitted,
    // so there is no packet to compare) whose packet changed. `keep` leaves the blocked band for the
    // maintenance lane, the hold stays; `proposed-obsolete` / `unclear` change only the held[] entry.
    let keepEv: HeldReevaluation | null = null;
    if (heldSelf) {
      const packetBody = d.frozenBody ?? freshBody;
      const ev = reevaluateHeld({
        root,
        qaOut: outDir,
        target: t.id,
        issue: heldSelf.issue,
        stagedFile: (priorsById.get(t.id) ?? []).find((p) => p.location === "staged")?.file ?? null,
        packetText: packetBody,
        // A header with no packet-hash-version reads as version 1: the plain body hash (spec-guard).
        newHashes: (v) => [(v ?? 1) >= 2 ? componentPacketHash(packetBody) : createHash("sha256").update(packetBody, "utf8").digest("hex")],
      });
      if (ev) reevals.set(t.id, ev);
      if (ev?.verdict === "keep") {
        keepEv = ev;
        t.blockedBy = t.blockedBy.filter((b) => b !== heldBlockedBy(heldSelf.issue));
      }
    }
    const maintenance = renderMaintenanceSection(d, { suite: "component", id: t.id, qaOut: outDir, graphHash });
    // Decision 66: a confirmed test-defect carries the source-blind oracle
    // judge's finding into §5.8 — never the code judge's (invariant 10). §5.8
    // is outside the allowlisted packet-hash, so the block cannot move it.
    if (maintenance.length) maintenance.push(...(confirmFeedback(root, outDir, t.id) ?? []));
    if (maintenance.length && keepEv) maintenance.push(...heldKeepFeedback(heldSelf!.issue, keepEv));
    const { text, body } = buildPacket(
      t,
      cfg,
      { appName, graphHash, generated },
      { lane: d, extra: { coverage, observed, maintenance }, ...(d.frozenBody !== null ? { body: d.frozenBody } : {}) },
    );
    t.packetHash = componentPacketHash(body);
    fs.writeFileSync(path.join(packetsDir, `${t.id}.md`), text, "utf8");
    commitRevision(
      outDir,
      "component",
      t.id,
      store,
      {
        packetHash: t.packetHash,
        coreHash: componentPacketHash(coreBody),
        hashVersion: COMPONENT_PACKET_HASH_VERSION,
        graphHash,
        lane: d.lane,
        facts,
        body,
      },
      { keep: d.priors.map((p) => p.packetHash).filter((h): h is string => !!h), pins: d.pins },
    );
  }
  // A split parent's own packet is superseded: leaving it on disk would let a
  // test naming it pass the runner guard against a packet nobody emits.
  const superseded = [...new Set(packets.map((t) => t.parentId).filter((x): x is string => !!x))].sort();
  for (const id of superseded) {
    const f = path.join(packetsDir, `${id}.md`);
    if (fs.existsSync(f)) fs.rmSync(f);
  }
  // Gate 010: a packet an earlier build wrote under an id this build no longer
  // emits (a re-split, a removed component) is stale. Left on disk it reads as
  // current to a designer — four were designed against one before this.
  const emitted = new Set(packets.map((t) => `${t.id}.md`));
  let orphaned = 0;
  for (const f of fs.readdirSync(packetsDir))
    if (f.startsWith(`${appShort}.`) && f.endsWith(".md") && !emitted.has(f)) {
      fs.rmSync(path.join(packetsDir, f));
      orphaned++;
    }
  // Contract §2: a drifted test outranks an uncovered target; a current one goes last.
  // A blocked packet goes after even that — the same band `ui:module-backlog`
  // gives its blocked targets (decision 66 brought `held-on-bug` here).
  const band = (t: ComponentTarget): number =>
    blockedByOf(t).length ? 3 : t.coveredCurrent ? 2 : t.lane === "maintenance" ? 0 : 1;
  const order = new Map(packets.map((t, i) => [t.id, i] as const));
  packets.sort((a, b) => band(a) - band(b) || order.get(a.id)! - order.get(b.id)!);

  const withOracle = targets.filter((t) => t.oracle.length);
  const halted = targets.filter((t) => !t.oracle.length);
  for (const t of halted)
    nonCoverage.push({
      component: t.node.name,
      kind: t.kind,
      reason: `oracle: none — no source yielded a row (${t.oracleGaps.length} surface(s) declared in its §9)`,
      risk: "medium",
    });

  const totals = rowsBySource(targets.flatMap((t) => t.oracle));
  const withContracts = targets.filter((t) => t.apis.some((a) => a.contract?.hash)).length;

  // ---- backlog doc
  const B: string[] = [];
  B.push(`---`, `suite: component`, `app: ${appName}`, `stack: ${gi.stack}`, `generated: ${generated}`, `graph-hash: ${graphHash}`, `---`, ``);
  B.push(`# Component backlog — ${appName}`, ``);
  B.push(`## Kind histogram (before the config filter)`, ``, `| kind | components | in lane? |`, `|---|---|---|`);
  for (const [k, n] of [...histogram.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
    B.push(`| \`${k}\` | ${n} | ${kinds.includes(k) ? "yes" : "**no**"} |`);
  B.push(
    ``,
    `${components.length} component(s); ${targets.length} in lane; ${nonCoverage.length} declared non-coverage.`,
    ``,
    `## Oracle rows by source (${gi.stack})`,
    ``,
    `| source | rows |`,
    `|---|---|`,
    ...ORACLE_SOURCES.map((s) => `| ${s.source} | ${totals[s.source]} |`),
    ``,
    `${targets.reduce((n, t) => n + t.oracle.length, 0)} row(s) in total; ${withContracts} packet(s) cite an api contract.`,
    ``,
    `## Targets`,
    ``,
    `${packets.length} packet(s) from ${targets.length} target(s) — ${packets.filter((t) => t.parentId).length} are §7 splits of ${superseded.length} target(s). ` +
      `Lanes: ${packets.filter((t) => t.lane === "maintenance").length} maintenance, ${packets.filter((t) => t.lane !== "maintenance").length} coverage ` +
      `(${packets.filter((t) => t.coveredCurrent).length} with a current QALC test, ranked last).` +
      (compCov ? "" : " Human coverage not read — no `qa/component-coverage.json`.") +
      (reach ? "" : " Covered-route reach not weighed — no `coverage.json`."),
    ``,
    `| rank | id | lane | kind | oracle rows | surfaces not covered | props | apis | why |`,
    `|---|---|---|---|---|---|---|---|---|`,
  );
  for (const t of packets)
    B.push(
      `| ${t.rank} | \`${t.id}\` | ${t.lane ?? "coverage"}${t.coveredCurrent ? " (current)" : ""}${blockedByOf(t).length ? ` [BLOCKED] ${blockedByOf(t).join("; ")}` : ""} | ${t.kind} | ${t.oracle.length} | ${t.oracleGaps.length} | ${t.props.length} | ${t.apis.length} | ${esc(t.rankReasons.join(", "))} |`,
    );
  B.push(
    ``,
    `**${withOracle.length} target(s) carry a derivable oracle; ${halted.length} halt with \`oracle: none\`.**`,
    ``,
    `## Declared non-coverage — components`,
    ``,
    `| component | kind | risk | reason |`,
    `|---|---|---|---|`,
  );
  for (const e of nonCoverage.sort((a, b) => a.component.localeCompare(b.component)))
    B.push(`| ${e.component} | ${e.kind} | ${e.risk} | ${esc(e.reason)} |`);
  B.push(``, `## Declared non-coverage — surfaces`, ``);
  const cats = new Map<string, number>();
  for (const t of targets) for (const g of t.oracleGaps) cats.set(g.category ?? "—", (cats.get(g.category ?? "—") ?? 0) + 1);
  B.push(`| category | surfaces |`, `|---|---|`);
  for (const [k, n] of [...cats.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) B.push(`| ${k} | ${n} |`);
  B.push(``, `| component | surface | category | why | unblock by |`, `|---|---|---|---|---|`);
  for (const t of [...targets].sort((a, b) => a.id.localeCompare(b.id)))
    for (const g of t.oracleGaps)
      if (g.category !== "empty-sources")
        B.push(`| \`${t.id}\` | ${esc(g.surface ?? `<${g.tag}> line ${g.line}`)} | ${g.category ?? "—"} | ${esc(g.reason)} | ${esc(g.unblockBy ?? "—")} |`);
  B.push(``);

  const heldStaged = attachReevaluations(
    heldListing(
      ledger,
      "component",
      (id) => path.join(packetsDir, `${id}.md`),
      "test-file",
      (id) => (priorsById.get(id) ?? []).find((p) => p.location === "staged")?.file ?? null,
    ),
    reevals,
  );

  fs.mkdirSync(qaDir, { recursive: true });
  fs.writeFileSync(path.join(qaDir, "component-backlog.md"), B.join("\n"), "utf8");
  // Machine-readable twin: `ui:api-contracts --needed` reads the api ids each target reaches.
  fs.writeFileSync(
    path.join(qaDir, "component-backlog.json"),
    JSON.stringify(
      {
        suite: "component",
        app: appName,
        stack: gi.stack,
        generated,
        graphHash,
        rowsBySource: totals,
        // Decision 66: held targets and the staged file each packet names —
        // re-executed every run with no agents. Read after the packets are written.
        held: heldStaged,
        targets: packets.map((t) => ({
          id: t.id,
          ...(t.parentId ? { parent: t.parentId, branch: t.branch } : {}),
          component: String(t.node.id),
          kind: t.kind,
          rank: t.rank,
          lane: t.lane ?? "coverage",
          coveredCurrent: t.coveredCurrent ?? false,
          priorTest: t.priorTest ?? null,
          blockedBy: blockedByOf(t),
          testFile: t.testFile,
          packetHash: t.packetHash,
          oracleRows: t.oracle.length,
          rowsBySource: rowsBySource(t.oracle),
          surfacesNotCovered: t.oracleGaps.length,
          packages: t.packages,
          apis: t.apis.map((a) => ({
            id: a.id,
            mode: a.mode,
            contract: a.contract?.file ?? null,
            contractHash: a.contract?.hash ?? null,
            ...(a.cleanupOf?.length ? { cleanupOf: a.cleanupOf } : {}),
          })),
          sourceAnswers: t.sourceAnswers ? { file: t.sourceAnswers.file, hash: t.sourceAnswers.hash } : null,
        })),
        nonCoverage,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  console.log(
    `[component-backlog] ${gi.stack}: ${targets.length} target(s) (${withOracle.length} with oracle, ${halted.length} halted) · ${targets.reduce((n, t) => n + t.oracle.length, 0)} row(s) · ${withContracts} with api contracts · ${nonCoverage.length} non-coverage · -> ${path.relative(root, packetsDir)}`,
  );
  console.log(
    `[component-backlog] packets: ${packets.length} (${packets.filter((t) => t.parentId).length} §7 splits of ${superseded.length} target(s)) · lanes: ` +
      `${packets.filter((t) => t.lane === "maintenance").length} maintenance, ${packets.filter((t) => t.lane !== "maintenance").length} coverage ` +
      `(${packets.filter((t) => t.coveredCurrent).length} covered-current) · §5.7 human coverage: ` +
      (compCov ? `${targets.filter((t) => ["human", "both"].includes(compCov.rows.get(String(t.node.id))?.by ?? "")).length} target(s)` : "n/a") +
      ` · covered-route reach: ${reach ? `${reach.coveredRoutes} covered route(s), ${targets.filter((t) => reach.reachable.has(String(t.node.id))).length} target(s) reachable` : "n/a"}` +
      ` · stale packets removed: ${orphaned}`,
  );
  const blockedN = packets.filter((t) => blockedByOf(t).length).length;
  if (blockedN) console.log(`[component-backlog] ${blockedN} packet(s) BLOCKED — see blocked-by`);
  if (heldStaged.length) {
    console.log(`[component-backlog] HELD ${heldStaged.length} target(s) — re-execute their staged files with no agents (decision 66):`);
    for (const h of heldStaged) {
      console.log(`[component-backlog]   [BLOCKED] ${heldBlockedBy(h.issue)}  ${h.target}  since ${h.since}  staged: ${h.stagedFile ?? "unknown"}`);
      for (const l of heldReevalLines(h)) console.log(`[component-backlog] ${l}`);
    }
  }
  return 0;
}

// Run only when THIS file is the entry point. The old check was
// `import.meta.url.endsWith(basename(argv[1]))`, and `component-backlog.ts`
// ends with `backlog.ts` — so running `src/backlog.ts` (which reaches this
// module through dashboard.ts) ran THIS CLI instead of its own.
const sameFile = (a: string, b: string): boolean =>
  process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
if (process.argv[1] && sameFile(fileURLToPath(import.meta.url), process.argv[1])) {
  process.exit(main());
}
