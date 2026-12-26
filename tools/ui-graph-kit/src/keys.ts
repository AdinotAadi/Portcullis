/**
 * Canonical locator-key algebra — the single source of truth for how UI-graph
 * elements and E2E corpora (TS specs, Java suite, runtime traces) reduce to
 * comparable keys.
 *
 * coverage.ts joins on these; any future consumer (ui:backlog, coverage-diff)
 * MUST import from here instead of re-implementing, so the join can never
 * drift between tools.
 *
 * Key grammar (all values normalised via `norm`):
 *   testid:<value>            data-testid                     — exact, strongest
 *   id:<value>                DOM id                          — exact
 *   placeholder:<value>       input placeholder               — weak family
 *   role:<role>|name:<value>  accessible role + name          — weak family
 *   text:<value>              visible text / accessible name  — weak family
 *   label:<value>             associated label text           — weak family
 *   prefix:<value>            dynamic value prefix (glob)     — weak family
 *   role:<role>               role alone                      — never establishes coverage
 *
 * "Exact" kinds (testid/id) are assumed unique by construction and may credit
 * an element on their own. "Weak family" kinds only establish coverage when
 * they resolve unambiguously — see coverage.ts `computeCoverage` for the
 * route-bucket uniqueness rule.
 */

import type { ElementNode } from "./types.js";

/** A canonical key both the graph side and the corpus side reduce to. */
export type Key = string;

/** Whitespace-collapsed, trimmed, lowercased — one normal form everywhere. */
export const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Role-only keys are deliberately weak: `page.locator("button")` must never
 * mark 300 buttons as covered. Everything else is at least a candidate.
 */
export const strong = (k: Key): boolean => !k.startsWith("role:") || k.includes("|name:");

/** The key kinds `elementKeys` / `selectorKeys` can produce. */
export type KeyKind =
  | "testid"
  | "id"
  | "placeholder"
  | "text"
  | "label"
  | "prefix"
  | "role"
  | "role+name";

/** Classify a key by its kind prefix. */
export function keyKind(k: Key): KeyKind {
  if (k.startsWith("role:")) return k.includes("|name:") ? "role+name" : "role";
  return k.slice(0, k.indexOf(":")) as KeyKind;
}

/**
 * Exact kinds are element-identity attributes (author-assigned, expected
 * unique): they may establish coverage without an ambiguity check, and they
 * are the only kinds allowed to credit route-less elements outright.
 */
export const isExactKind = (k: Key): boolean => {
  const kind = keyKind(k);
  return kind === "testid" || kind === "id";
};

/** The value part of a key — everything after the first `:`. */
export const keyBare = (k: Key): string => k.slice(k.indexOf(":") + 1);

/**
 * Fuzzy test used for dynamic-value prefix keys: `template-name-${x}` in the
 * app vs the spec's `prefix:template-name-`. Either side may be the longer.
 */
export const prefixOverlaps = (a: string, b: string): boolean =>
  a.startsWith(b) || b.startsWith(a);

/** All canonical keys a graph element answers to, strongest first. */
export function elementKeys(el: ElementNode): Key[] {
  const keys: Key[] = [];
  const a = el.attrs;
  if (a.testId && !a.testId.startsWith("{")) keys.push(`testid:${norm(a.testId)}`);
  if (a.id && !a.id.startsWith("{")) keys.push(`id:${norm(a.id)}`);
  if (a.placeholder && !a.placeholder.startsWith("{"))
    keys.push(`placeholder:${norm(a.placeholder)}`);
  if (el.name.value && !el.name.dynamic) {
    const n = norm(el.name.value);
    if (el.role) keys.push(`role:${el.role}|name:${n}`);
    keys.push(`text:${n}`);
    if (el.name.source === "label" || el.name.nearbyLabel) keys.push(`label:${n}`);
  }
  if (el.name.value && el.name.dynamic) {
    // `template-name-${x}` style: record a prefix key for glob matching.
    const n = norm(el.name.value);
    if (n.length > 3) keys.push(`prefix:${n}`);
  }
  if (el.role) keys.push(`role:${el.role}`); // weak; never establishes coverage alone
  return [...new Set(keys)];
}

/** Parse a CSS/Playwright selector string into whatever keys it implies. */
export function selectorKeys(sel: string): Key[] {
  const keys: Key[] = [];
  // Concatenated selectors: `"[data-testid='template-name-" + name + "']"`
  const dynamic = /\+|\$\{/.test(sel);
  for (const part of sel.split(",")) {
    const s = part.trim();
    if (!s) continue;

    if (s.startsWith("text=")) {
      keys.push(`text:${norm(s.slice(5).replace(/^["']|["']$/g, ""))}`);
      continue;
    }
    if (s.startsWith("xpath=")) continue; // structural only — no reliable key

    for (const m of s.matchAll(/\[data-test-?id=["']?([^"'\]]+)/g))
      keys.push(dynamic ? `prefix:${norm(m[1])}` : `testid:${norm(m[1])}`);
    for (const m of s.matchAll(/\[placeholder\*?=["']?([^"'\]]+)/g))
      keys.push(`placeholder:${norm(m[1])}`);
    for (const m of s.matchAll(/\[role=["']?([^"'\]]+)["']?\]/g)) {
      const role = m[1];
      const hasText = /:has-text\(["']([^"']+)/.exec(s);
      keys.push(hasText ? `role:${role}|name:${norm(hasText[1])}` : `role:${role}`);
    }
    // A `#` inside an attribute selector or an escaped Tailwind arbitrary value
    // (`bg-[#F9FAFB]`) is a colour, not a DOM id. `id:` is an exact kind that
    // credits an element on its own, so a false one is a false pass.
    const idScope = s.replace(/\[[^\]]*\]/g, " ").replace(/\\#/g, " ");
    const id = /(?:^|[\s>~+,)])#([A-Za-z][\w-]*)/.exec(idScope);
    if (id) keys.push(`id:${norm(id[1])}`);

    const tag = /^([a-z]+)/.exec(s);
    if (tag) {
      const role = TAG_ROLE[tag[1]];
      const hasText = /:has-text\(["']([^"']+)/.exec(s);
      if (role) keys.push(hasText ? `role:${role}|name:${norm(hasText[1])}` : `role:${role}`);
    }
  }
  return [...new Set(keys)];
}

/** Implicit ARIA role for a bare tag selector (`button:has-text("Save")`). */
export const TAG_ROLE: Record<string, string> = {
  button: "button",
  a: "link",
  input: "textbox",
  textarea: "textbox",
  select: "combobox",
  tr: "row",
  td: "cell",
  th: "columnheader",
  table: "table",
  form: "form",
};

/**
 * A file-name-safe slug for an api node id (Wave 4, K0.2). `api:POST:/api/x`
 * carries `:` and `/`, illegal in a Windows file name, so the backend-contract
 * files at `qa/api-contracts/<slug>.md` are keyed by this. One definition,
 * shared by the explorer's brief, the emitters and the runner guard.
 *
 *   api:POST:/api/templates/:id  ->  POST__api_templates_-id
 *   api:GET:auth/api/token/GetDomains  ->  GET__auth_api_token_GetDomains
 */
export function apiSlug(apiId: string): string {
  const m = /^api:([A-Z]+):(.*)$/.exec(apiId);
  const method = m ? m[1] : "ANY";
  const p = (m ? m[2] : apiId)
    .replace(/^\/+/, "")
    .replace(/:(\w+)/g, "-$1")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+$/, "");
  return `${method}__${p}`.slice(0, 180);
}
