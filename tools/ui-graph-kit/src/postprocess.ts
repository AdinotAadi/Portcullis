/**
 * Turns raw scan output into test-ready facts:
 * ranked locators, strict-mode collisions, fragility, and reachability.
 */

import { SCOPE_EXPR } from "./registry.js";
import type {
  Diagnostic,
  Edge,
  ElementNode,
  GraphNode,
  LocatorCandidate,
  RouteNode,
} from "./types.js";

const q = (s: string) => `'${s.replace(/'/g, "\\'")}'`;
/** Escape a literal for use inside a JS regex literal (`/…/`). */
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

export function postprocess(
  nodes: GraphNode[],
  edges: Edge[],
  uiTexts: Map<string, { loading: string[]; empty: string[]; error: string[] }>,
  diagnostics: Diagnostic[],
) {
  const elements = nodes.filter((n): n is ElementNode => n.type === "element");
  const routes = nodes.filter((n): n is RouteNode => n.type === "route");
  const byId = new Map(nodes.map((n) => [n.id, n]));

  reachability(routes, edges, elements, byId);
  for (const el of elements) {
    // A producer that already knows the container keeps it.
    //
    // `scopeContainer` reads the ancestor chain through `SCOPE_EXPR`, which is
    // keyed by ARIA ROLE — right for React, where a boundary is a `<Dialog>`
    // or a `<Form>` component. Angular's useful boundaries are ordinary
    // elements carrying a stable id, which no role registry can name, so its
    // producer computes the expression itself. Overwriting it here put every
    // Angular element back to page scope and was why 84 of 206 generated
    // locators matched more than one element.
    el.scope.container ??= scopeContainer(el);
    el.locators = locatorsFor(el);
    const texts = uiTexts.get(el.component);
    el.hints.settleOn = texts?.loading ?? [];
    // Error/empty copy is the only oracle source for negative cases — emit it
    // instead of discarding it (it was already being collected).
    el.hints.assertOn = { empty: texts?.empty ?? [], error: texts?.error ?? [] };
  }
  ambiguity(elements, diagnostics);
  for (const el of elements) fragility(el, diagnostics);
}

// -- reachability ----------------------------------------------------------

/**
 * BFS from every route through RENDERS (free) and OPENS (costs one click),
 * so each element learns the shortest click-path that makes it exist.
 */
function reachability(
  routes: RouteNode[],
  edges: Edge[],
  elements: ElementNode[],
  byId: Map<string, GraphNode>,
) {
  const renders = new Map<string, string[]>();
  const opens = new Map<string, { element: string; to: string }[]>();
  const elementOwner = new Map(elements.map((e) => [e.id, e.component]));

  // Being in the JSX tree is not being on screen: a RENDERS edge into an
  // overlay/portal component must never count as free visibility, or the
  // zero-cost render path erases the OPENS click path a test actually needs.
  const overlayComp = new Set(
    [...byId.values()]
      .filter(
        (n): n is Extract<GraphNode, { type: "component" }> =>
          n.type === "component" &&
          (n.kind === "overlay" || n.portal || n.overlay !== null),
      )
      .map((n) => n.id),
  );

  for (const e of edges) {
    if (e.type === "RENDERS" && !overlayComp.has(e.to))
      renders.set(e.from, [...(renders.get(e.from) ?? []), e.to]);
    if (e.type === "OPENS") {
      const owner = elementOwner.get(e.from);
      if (owner)
        opens.set(owner, [...(opens.get(owner) ?? []), { element: e.from, to: e.to }]);
    }
  }

  /** componentId -> best (shortest) path, plus the routes it appears on */
  const best = new Map<string, { path: string[]; routes: Set<string> }>();

  for (const route of routes) {
    const roots = edges
      .filter((e) => e.type === "ROUTE_RENDERS" && e.from === route.id)
      .map((e) => e.to);
    const queue: { comp: string; path: string[] }[] = roots.map((c) => ({
      comp: c,
      path: [],
    }));
    const seen = new Set<string>();

    while (queue.length) {
      const { comp, path } = queue.shift()!;
      const key = comp;
      const prev = best.get(key);
      if (!prev || path.length < prev.path.length)
        best.set(key, { path, routes: new Set([...(prev?.routes ?? []), route.urlPath]) });
      else prev.routes.add(route.urlPath);

      if (seen.has(comp)) continue;
      seen.add(comp);

      for (const child of renders.get(comp) ?? [])
        if (!seen.has(child)) queue.push({ comp: child, path });
      for (const o of opens.get(comp) ?? [])
        if (!seen.has(o.to)) queue.push({ comp: o.to, path: [...path, o.element] });
    }
  }

  for (const el of elements) {
    const b = best.get(el.component);
    if (!b) continue;
    el.hints.routes = [...b.routes];
    el.hints.preconditionPath = b.path;
    // Steps are deliberately source-free — they travel into agent-facing
    // packets that must never leak application source paths. The file:line
    // lives in the parallel refs array for humans and tooling.
    el.hints.preconditionSteps = b.path.map((id) => {
      const n = byId.get(id) as ElementNode | undefined;
      return n ? `click ${n.label}` : id;
    });
    el.hints.preconditionRefs = b.path.map((id) => {
      const n = byId.get(id) as ElementNode | undefined;
      return n ? `${n.file}:${n.line}` : id;
    });
  }
}

// -- locators --------------------------------------------------------------

/**
 * Pick the strongest boundary in the ancestor chain — an overlay beats the
 * `<form>` nested inside it. Ties break toward the innermost container.
 */
function scopeContainer(el: ElementNode): string | null {
  let best: { expr: string; rank: number } | null = null;
  for (const role of el.scope.chain) {
    const c = SCOPE_EXPR[role];
    if (c && (!best || c.rank >= best.rank)) best = c;
  }
  return best?.expr ?? null;
}

export function locatorsFor(el: ElementNode): LocatorCandidate[] {
  const out: LocatorCandidate[] = [];
  const scope = el.scope.container;
  // Portalled content lives at <body>, so never scope it to a parent container
  // other than the overlay role itself.
  const root = scope ?? "page";
  const at = (call: string) => `${root}.${call}`;
  // PrimeNG's non-editable p-dropdown / p-multiSelect put the `placeholder`
  // (and the combobox role it names) on a hidden, read-only focus input inside
  // `p-hidden-accessible`. Playwright finds it, but it is never visible or
  // clickable, so neither getByPlaceholder nor getByRole(combobox, {name}) can
  // drive the control. Only a testid on the host works.
  const primeDropdown = /^p-(dropdown|multiselect)$/i.test(el.tag);
  const primeHiddenInput = primeDropdown && el.name.source === "placeholder";

  if (el.attrs.testId && !el.attrs.testId.startsWith("{"))
    out.push({
      strategy: "getByTestId",
      expression: `page.getByTestId(${q(el.attrs.testId)})`,
      priority: 0,
      stable: true,
    });

  if (el.role && el.name.value && !el.name.dynamic && el.name.continues)
    // `My Projects <span>({{ n }})</span>` renders "My Projects (8)": match the fixed start.
    out.push({
      strategy: "getByRole",
      expression: at(`getByRole(${q(el.role)}, { name: /^\\W*${reEscape(el.name.value)}\\b/ })`),
      priority: 1,
      stable: true,
      notes: "child elements add text after this label (a count or badge); the regex matches its fixed start",
    });
  else if (el.role && el.name.value && !el.name.dynamic && el.name.iconDecorated)
    // Icon-font glyphs are part of the rendered name (`" Projects"`). Match
    // the whole label but allow non-word glyphs around it, so "Projects"
    // still does NOT match "My Projects (4)".
    out.push({
      strategy: "getByRole",
      expression: at(`getByRole(${q(el.role)}, { name: /^\\W*${reEscape(el.name.value)}\\W*$/ })`),
      priority: 1,
      stable: true,
      notes: "the element holds an icon-font child whose glyph is part of its accessible name; the regex allows it",
    });
  // A NEARBY label that is not associated (no for/id pairing) is not the
  // accessible name: the browser gives the control no name at all (the
  // snapshot shows `textbox: <its value>`), so a role+name locator built from
  // it never matches. It falls through to getByLabel (flagged) / a testid.
  else if (el.role && el.name.value && !el.name.dynamic && !el.name.nearbyLabel && !primeHiddenInput)
    out.push({
      strategy: "getByRole",
      expression: at(
        `getByRole(${q(el.role)}, { name: ${q(el.name.value)}, exact: true })`,
      ),
      // A placeholder-derived name is legal accname but reads worse than
      // getByPlaceholder, so it yields to it.
      priority: el.name.source === "placeholder" ? 2 : 1,
      stable: true,
      notes: el.scope.portal
        ? "portalled to <body> — scope to the overlay role, never to the parent container"
        : el.name.alternates?.length
          ? `resting-state name; reads ${el.name.alternates.map((a) => JSON.stringify(a)).join(" / ")} while in flight (${el.name.expression ?? "computed"})`
          : undefined,
    });
  else if (el.role && el.name.dynamic && el.name.value)
    out.push({
      strategy: "getByRole",
      expression: at(`getByRole(${q(el.role)}, { name: ${q(el.name.value)} })`),
      priority: 3,
      stable: false,
      notes: `name is computed: ${el.name.expression ?? "dynamic"} — one of several possible strings`,
    });

  // getByLabel only works when the label is *programmatically* associated.
  if (el.name.source === "label") {
    const associated = !!el.attrs.id;
    out.push({
      strategy: "getByLabel",
      expression: at(`getByLabel(${q(el.name.value ?? "")})`),
      priority: associated ? 2 : 8,
      stable: associated,
      notes: associated
        ? undefined
        : "label is adjacent but NOT associated (no htmlFor/id) — getByLabel will fail; add htmlFor",
    });
  }

  if (el.attrs.placeholder && !el.attrs.placeholder.startsWith("{") && !primeDropdown)
    out.push({
      strategy: "getByPlaceholder",
      expression: at(`getByPlaceholder(${q(el.attrs.placeholder)})`),
      priority: el.name.source === "placeholder" ? 1 : 3,
      stable: true,
      notes: el.name.nearbyLabel
        ? `visible label is "${el.name.nearbyLabel}" but it is not associated — placeholder is the only user-facing hook`
        : undefined,
    });

  if (el.name.source === "text" && el.name.value && !el.name.dynamic && !el.role)
    out.push({
      strategy: "getByText",
      expression: at(`getByText(${q(el.name.value)}, { exact: true })`),
      priority: 4,
      stable: true,
    });

  if (el.attrs.title && !el.attrs.title.startsWith("{"))
    out.push({
      strategy: "getByTitle",
      expression: at(`getByTitle(${q(el.attrs.title)})`),
      priority: 4,
      stable: true,
    });

  if (el.attrs.alt && !el.attrs.alt.startsWith("{"))
    out.push({
      strategy: "getByAltText",
      expression: at(`getByAltText(${q(el.attrs.alt)})`),
      priority: 4,
      stable: true,
    });

  if (el.attrs.id && !el.attrs.id.startsWith("{"))
    out.push({
      strategy: "css",
      expression: at(`locator(${q("#" + el.attrs.id)})`),
      priority: 5,
      stable: true,
      notes: "id selector — stable but not user-facing",
    });

  // Nameless but role-bearing: the only hook this element has, and NOT one a
  // spec may use as written.
  //
  // The note used to advise `.first()`/`.nth()`, which every conventions file
  // forbids — `.first()` picks an arbitrary control and the test then asserts
  // against whichever one the template rendered first. A packet telling a
  // designer to do what the conventions prohibit is two documents
  // contradicting each other, and the designer has no way to know which wins.
  //
  // Kept, because deleting it would leave the element with no recorded hook
  // at all and hide the problem. Priority 9 and an explicit verdict, so it
  // sorts last, marks the element `needsTestId`, and reads as a gap rather
  // than as an option.
  if (!out.length && el.role)
    out.push({
      strategy: "getByRole",
      expression: at(`getByRole(${q(el.role)})`),
      priority: 9,
      stable: false,
      notes:
        `NOT usable as written — no accessible name, so this matches every ` +
        `${el.role} in scope. Do not reach for .first(): the conventions forbid it, ` +
        `and it asserts against an arbitrary control. This element needs a ` +
        `data-testid (see ui:ng-testids) or an aria-label.`,
    });

  if (!out.length) {
    // Last resort. Only real HTML tags yield a valid CSS selector — a component
    // tag like <SelectTrigger> has no DOM equivalent to select on.
    const isHtmlTag = /^[a-z]/.test(el.tag);
    const cls = (el.attrs.className ?? "")
      .split(/\s+/)
      .filter((c) => c && !c.startsWith("{") && !/[[\]:/]/.test(c))
      .slice(0, 2)
      .map((c) => "." + c)
      .join("");
    if (isHtmlTag)
      out.push({
        strategy: "css",
        expression: at(`locator(${q(el.tag + (scope ? "" : cls))})`),
        priority: 7,
        stable: false,
        notes: "no test hook, no accessible name — structural selector, will break on refactor",
      });
  }

  // Every element carries a fallback: repairing a broken primary after a
  // refactor needs a second hook, and the packet contract promises one.
  if (out.length === 1) {
    const primary = out[0].expression;
    let fb: LocatorCandidate | null = null;
    if (el.role) {
      // hasText filters by text content, so only name-from-content roles
      // (buttons, links) can use it — an input's name is not its content.
      const canFilterText =
        el.name.source === "text" && el.name.value && !el.name.dynamic;
      // A nameless role fallback is not a fallback.
      //
      // `page.getByRole('button')` matches EVERY button on the screen, so it
      // can never be actioned under strict mode and the note admitted as much
      // — it told the reader to add `.first()`, which the conventions forbid
      // because it picks an arbitrary control and then asserts against
      // whichever one the template happened to render first.
      //
      // Offering it made the packet look like it had two hooks when it had
      // one. Better to carry a single locator and say so than to pad the
      // contract with something no spec may use.
      if (canFilterText) {
        const expr = `${at(`getByRole(${q(el.role)})`)}.filter({ hasText: ${q(el.name.value!)} })`;
        if (expr !== primary)
          fb = {
            strategy: "getByRole",
            expression: expr,
            priority: 6,
            stable: false,
            notes: "fallback: role filtered by visible text",
          };
      }
    }
    if (!fb && /^[a-z]/.test(el.tag)) {
      const cls = (el.attrs.className ?? "")
        .split(/\s+/)
        .filter((c) => c && !c.startsWith("{") && !/[[\]:/]/.test(c))
        .slice(0, 2)
        .map((c) => "." + c)
        .join("");
      const expr = at(`locator(${q(el.tag + (scope ? "" : cls))})`);
      if (expr !== primary)
        fb = {
          strategy: "css",
          expression: expr,
          priority: 7,
          stable: false,
          notes: "fallback: structural selector — will break on refactor",
        };
    }
    if (fb) out.push(fb);
  }

  if (el.visibility.repeated)
    for (const c of out)
      c.notes =
        (c.notes ? c.notes + "; " : "") +
        `rendered in a .map() over ${el.visibility.iterVar ?? "a list"} — scope by row/filter before acting`;

  return out.sort((a, b) => a.priority - b.priority);
}

// -- strict mode -----------------------------------------------------------

/**
 * Playwright's strict mode throws when a locator resolves to >1 node. Two
 * elements collide when they can be on screen at once with the same role+name.
 */
function ambiguity(elements: ElementNode[], diagnostics: Diagnostic[]) {
  // A static testid inside a .map() is stamped once per row — getByTestId
  // resolves to N nodes and throws in strict mode. The testid exemption below
  // must never hide that.
  for (const el of elements) {
    if (el.attrs.testId && !el.attrs.testId.startsWith("{") && el.visibility.repeated) {
      el.ambiguity.strictModeRisk = true;
      diagnostics.push({
        level: "warn",
        code: "TESTID_IN_LOOP",
        message: `data-testid="${el.attrs.testId}" at ${el.file}:${el.line} renders inside a .map() over ${el.visibility.iterVar ?? "a list"} — every row carries the same id and getByTestId throws in strict mode. Suffix the id with the row key, or use .filter()/.nth().`,
        nodeId: el.id,
      });
    }
  }

  // Two different elements hard-coding the same testid on one screen collide
  // the same way.
  const tidBuckets = new Map<string, ElementNode[]>();
  for (const el of elements) {
    if (!el.attrs.testId || el.attrs.testId.startsWith("{")) continue;
    for (const route of el.hints.routes.length ? el.hints.routes : ["<unrouted>"]) {
      const key = `${route}|testid:${el.attrs.testId}`;
      tidBuckets.set(key, [...(tidBuckets.get(key) ?? []), el]);
    }
  }
  for (const [key, group] of tidBuckets) {
    if (group.length < 2) continue;
    const ids = group.map((g) => g.id);
    for (const el of group) {
      el.ambiguity.strictModeRisk = true;
      el.ambiguity.duplicates = [
        ...new Set([...el.ambiguity.duplicates, ...ids.filter((i) => i !== el.id)]),
      ];
    }
    diagnostics.push({
      level: "warn",
      code: "STRICT_MODE_COLLISION",
      message: `${group.length} elements share the same data-testid on one screen (${key}) — getByTestId resolves to all of them. Sites: ${group
        .map((g) => `${g.file}:${g.line}`)
        .join(", ")}`,
      nodeId: group[0].id,
    });
  }

  const buckets = new Map<string, ElementNode[]>();
  for (const el of elements) {
    if (el.attrs.testId) continue; // a unique, non-repeated testid disambiguates role+name
    const name = el.name.value;
    if (!name) continue;
    for (const route of el.hints.routes.length ? el.hints.routes : ["<unrouted>"]) {
      const key = `${route}|${el.scope.container ?? "page"}|${el.role ?? el.kind}|${name.toLowerCase()}`;
      buckets.set(key, [...(buckets.get(key) ?? []), el]);
    }
  }
  for (const [key, group] of buckets) {
    if (group.length < 2) continue;
    const ids = group.map((g) => g.id);
    for (const el of group) {
      el.ambiguity.strictModeRisk = true;
      el.ambiguity.duplicates = ids.filter((i) => i !== el.id);
    }
    diagnostics.push({
      level: "warn",
      code: "STRICT_MODE_COLLISION",
      message: `${group.length} elements share role+name on the same screen (${key}) — locators need scoping, exact:true, or a data-testid. Sites: ${group
        .map((g) => `${g.file}:${g.line}`)
        .join(", ")}`,
      nodeId: group[0].id,
    });
  }
}

// -- fragility -------------------------------------------------------------

function fragility(el: ElementNode, diagnostics: Diagnostic[]) {
  let score = 0;
  const reasons: string[] = [];
  const best = el.locators[0];

  if (!best || best.priority >= 7) {
    score += 45;
    reasons.push("no usable locator: no testid, no accessible name");
  } else if (best.priority === 6) {
    score += 35;
    reasons.push("role is known but unnamed — cannot be told apart from its siblings");
  } else if (best.priority >= 5) {
    score += 20;
    reasons.push("best locator is a raw selector, not user-facing");
  } else if (best.priority >= 3) {
    score += 10;
    reasons.push("best locator is placeholder/text, which copy changes break");
  }

  if (el.name.dynamic) {
    score += 20;
    reasons.push("accessible name is computed at runtime");
  }
  if (el.ambiguity.strictModeRisk) {
    score += 25;
    reasons.push("strict-mode collision with a sibling element");
  }
  if (el.visibility.repeated) {
    score += 10;
    reasons.push("one of N repeated rows — needs filtering");
  }
  if (el.visibility.behindOverlay && !el.attrs.testId) {
    score += 5;
    reasons.push("only exists after an overlay/menu is opened");
  }
  if (el.visibility.gates.length > 2) {
    score += 5;
    reasons.push(`${el.visibility.gates.length} nested render conditions`);
  }

  el.fragility = { score: Math.min(100, score), reasons };
  el.hints.needsTestId = score >= 25 || !best || best.priority >= 3;
  if (el.hints.needsTestId) el.hints.suggestedTestId = suggestTestId(el);
  if (score >= 45)
    diagnostics.push({
      level: "warn",
      code: "UNLOCATABLE",
      message: `${el.tag} at ${el.file}:${el.line} has no reliable locator — add data-testid="${el.hints.suggestedTestId}"`,
      nodeId: el.id,
    });
}

const kebab = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();

/**
 * `<component>-<label>-<kind>`, minus the noise: the kind is dropped when the
 * label already implies it, and an unnamed element falls back to
 * `<component>-<kind>` rather than repeating the kind twice.
 */
function suggestTestId(el: ElementNode) {
  const comp = kebab(el.component.split("#").pop() ?? "ui");
  const kind = kebab(el.kind);
  const rawLabel = el.name.value ?? el.attrs.placeholder ?? null;

  if (!rawLabel) return trimId(`${comp}-${kind}`);

  // Keep labels short enough that the id stays readable.
  const label = kebab(rawLabel).split("-").slice(0, 5).join("-");
  if (!label) return trimId(`${comp}-${kind}`);
  if (label === kind || label.endsWith(`-${kind}`)) return trimId(`${comp}-${label}`);
  return trimId(`${comp}-${label}-${kind}`);
}

/** Bound the length without leaving a dangling separator. */
function trimId(id: string) {
  return id.slice(0, 60).replace(/-+$/, "");
}
