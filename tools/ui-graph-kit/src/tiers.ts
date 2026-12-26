/**
 * Coverage tier predicates — the single source of truth for how graph
 * elements are bucketed into reporting tiers.
 *
 * coverage.ts builds its tier table from these; any future consumer
 * (ui:backlog, coverage-diff) MUST import from here instead of
 * re-implementing, so tier membership can never drift between tools.
 *
 * Tier ladder (each strictly narrows the previous):
 *   all         every interactive element found
 *   reachable   reachable from at least one route
 *   addressable has a usable locator (low fragility, decent priority)
 *   primary     addressable, excluding design-system primitives
 *   critical    primary, and calls an API / navigates / opens an overlay
 *
 * Note: `reachable` narrows `all` on a different axis than `addressable` —
 * the ladder above matches how the coverage report presents them.
 */

import type { ElementNode } from "./types.js";

/** Design-system primitive (shadcn `components/ui/`) — excluded from `primary`. */
export const isPrimitive = (e: ElementNode): boolean => /components\/ui\//.test(e.file ?? "");

/** Reachable from at least one route. */
export const isReachable = (e: ElementNode): boolean => e.hints.routes.length > 0;

/** Has a usable locator: not too fragile, best candidate of decent priority. */
export const isAddressable = (e: ElementNode): boolean =>
  e.fragility.score < 45 && (e.locators[0]?.priority ?? 9) <= 5;

/** Addressable and not a design-system primitive. */
export const isPrimary = (e: ElementNode): boolean => isAddressable(e) && !isPrimitive(e);

/** Primary, and has an observable effect (API call, navigation, overlay). */
export const isCritical = (e: ElementNode): boolean =>
  isPrimary(e) &&
  Boolean(e.effects.api.length || e.effects.navigatesTo.length || e.effects.opens.length);

/**
 * No reliable locator — excluded from the tiers, reported separately as
 * "blocked: untestable without a data-testid". Exact complement of
 * `isAddressable`.
 */
export const isBlocked = (e: ElementNode): boolean => !isAddressable(e);

/**
 * Infrastructure APIs (auth-interceptor refresh/logout and the like) are real
 * TRIGGERS facts but must not confer criticality — an element whose only api
 * effect is the interceptor firing is not a critical business action
 * (integration-decisions §12). The graph stays factual; ranking discounts.
 */
export const nonInfraApis = (e: ElementNode, infraPatterns: RegExp[]): string[] =>
  e.effects.api.filter((id) => !infraPatterns.some((p) => p.test(id)));

/** `isCritical`, with infra-pattern APIs excluded from the api-effect test. */
export const isCriticalExcluding = (e: ElementNode, infraPatterns: RegExp[]): boolean =>
  isPrimary(e) &&
  Boolean(
    nonInfraApis(e, infraPatterns).length ||
      e.effects.navigatesTo.length ||
      e.effects.opens.length,
  );

export interface Tiers {
  all: ElementNode[];
  reachable: ElementNode[];
  addressable: ElementNode[];
  primary: ElementNode[];
  critical: ElementNode[];
}

/** Bucket elements into the reporting tiers (an element may appear in many). */
export function buildTiers(elements: ElementNode[]): Tiers {
  return {
    all: elements,
    reachable: elements.filter(isReachable),
    addressable: elements.filter(isAddressable),
    primary: elements.filter(isPrimary),
    critical: elements.filter(isCritical),
  };
}
