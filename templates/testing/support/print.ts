/**
 * QALC test-support: suppress and observe `window.print()` (G33, catalogue
 * `print-dialog`).
 *
 * Written into the app's QALC spec dir when the setup is approved. A native
 * print dialog blocks a headed run and is invisible to a headless one, so a
 * "Print" button is otherwise untestable either way. This replaces
 * `window.print` in the page with a counter before any app script runs.
 *
 *   import { suppressPrint, printCalls } from "../support/print";
 *   await suppressPrint(page);                           // BEFORE page.goto
 *   await page.goto(process.env.E2E_BASE_URL + "/invoice/1");
 *   await page.getByRole("button", { name: "Print" }).click();
 *   expect(await printCalls(page)).toBe(1);
 *
 * It proves the app ASKED to print. What would have been printed is asserted
 * on the page itself (or with `page.emulateMedia({ media: "print" })`).
 */

import type { Page } from "@playwright/test";

/** Replace `window.print` with a counter in every document this page loads. */
export async function suppressPrint(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __qalcPrintCalls: number; print: () => void };
    w.__qalcPrintCalls = 0;
    w.print = () => {
      w.__qalcPrintCalls += 1;
    };
  });
}

/** How many times the current document called `window.print()`. */
export async function printCalls(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __qalcPrintCalls?: number }).__qalcPrintCalls ?? 0);
}
