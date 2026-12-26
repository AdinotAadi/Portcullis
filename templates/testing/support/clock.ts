/**
 * QALC test-support: control the BROWSER's clock (G18, catalogue `clock-control`).
 *
 * Written into the app's QALC spec dir when the `clock-control` setup is
 * approved. Client-side expiry, trial and countdown copy ("valid till",
 * "expires in 2 days", a session-timeout banner driven by a browser timer)
 * becomes deterministic: the test sets "now", then moves time forward.
 *
 *   import { freezeAt, advance } from "../support/clock";
 *   test("trial banner counts down", async ({ page }) => {
 *     await freezeAt(page, "2030-01-15T10:00:00Z");   // BEFORE page.goto
 *     await page.goto(process.env.E2E_BASE_URL + "/billing");
 *     await advance(page, "02:00:00");                // two hours later
 *   });
 *
 * Use it only when the packet's §5.5 names a time dependency. This moves the
 * browser's time only: SERVER-side windows (token TTL, scheduled jobs) are
 * unaffected and stay declared non-coverage until the backend offers time
 * control (a handover, never a stub here).
 *
 * Requires @playwright/test >= 1.45 (`page.clock`).
 */

import type { Page } from "@playwright/test";

/** A fixed "now" a suite may share, overridable per run without a code change. */
export const QALC_FIXED_NOW: string = process.env.E2E_FIXED_NOW ?? "2030-01-15T10:00:00.000Z";

type When = string | number | Date;

const toDate = (t: When): Date => (t instanceof Date ? t : new Date(t));

/**
 * Install a controllable clock starting at `time`. Call before the first
 * navigation — timers the page creates before install are not controlled.
 */
export async function freezeAt(page: Page, time: When = QALC_FIXED_NOW): Promise<void> {
  await page.clock.install({ time: toDate(time) });
}

/** Run timers for `ticks` (ms, or "mm:ss" / "hh:mm:ss"), firing everything due. */
export async function advance(page: Page, ticks: number | string): Promise<void> {
  await page.clock.runFor(ticks);
}

/** Jump ahead without firing each intermediate timer tick (e.g. skip a day). */
export async function jump(page: Page, ticks: number | string): Promise<void> {
  await page.clock.fastForward(ticks);
}

/** Pin `Date.now()` to an exact moment while timers keep running. */
export async function setNow(page: Page, time: When): Promise<void> {
  await page.clock.setSystemTime(toDate(time));
}
