/**
 * QALC test-support: assert what a "copy" control put on the clipboard
 * (G33, catalogue `clipboard-permission`).
 *
 * Written into the app's QALC spec dir when the setup is approved. Grants the
 * clipboard permissions for the page's own origin only, for this test's
 * context only — no config change, nothing global.
 *
 *   import { readClipboard } from "../support/clipboard";
 *   await page.getByRole("button", { name: "Copy link" }).click();
 *   expect(await readClipboard(page)).toContain("/invite/");
 *
 * Chromium grants `clipboard-read` / `clipboard-write`; other engines do not
 * support these permission names.
 */

import type { BrowserContext, Page } from "@playwright/test";

/** Grant read+write clipboard access, scoped to one origin when given. */
export async function grantClipboard(context: BrowserContext, origin?: string): Promise<void> {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], origin ? { origin } : undefined);
}

/** The clipboard's current text, as the page would read it. */
export async function readClipboard(page: Page): Promise<string> {
  const url = page.url();
  await grantClipboard(page.context(), /^https?:/.test(url) ? new URL(url).origin : undefined);
  return page.evaluate(() => navigator.clipboard.readText());
}
