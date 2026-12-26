/**
 * QALC test-support: run-unique test data (G28).
 *
 * Every value a spec CREATES comes from `uid(label)`, so a second run never
 * collides with the first and anything left behind is findable: all of it
 * carries the `qalc-` prefix `ui:sweep` looks for.
 *
 *   import { uid } from "../support/unique";
 *   await page.getByLabel("Template name").fill(uid("template"));
 *   // -> "qalc-20260930T1412-7f3a-template"
 *
 * The run id comes from QALC_RUN_ID (set by `ui:run`); outside a run it is
 * the process start time, so values are still unique per process.
 */

import { randomBytes } from "node:crypto";

const RUN_ID =
  process.env.QALC_RUN_ID ?? new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").slice(0, 13);
const SALT = randomBytes(2).toString("hex");

/** The prefix every QALC-created entity carries. `ui:sweep` keys on it. */
export const QALC_PREFIX = "qalc-";

/** A unique, recognisable value: `qalc-<runId>-<salt>-<label>`. Lowercase, no spaces. */
export function uid(label: string): string {
  const safe = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `${QALC_PREFIX}${RUN_ID}-${SALT}-${safe}`.slice(0, 64);
}

/** A unique e-mail on a domain that never delivers. */
export function uidEmail(label: string): string {
  return `${uid(label)}@example.invalid`;
}
