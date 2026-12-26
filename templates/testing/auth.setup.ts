/**
 * QALC Playwright setup project: log in ONCE per configured role and save the
 * session, so specs start authenticated and a denied-role row can run as the
 * role that must be refused (G27).
 *
 * Copy beside the QALC Playwright config and add, to its `projects`:
 *
 *   { name: "setup", testMatch: /auth\.setup\.ts/ },
 *   { name: "chromium", use: { ...devices["Desktop Chrome"] }, dependencies: ["setup"] },
 *
 * A spec then picks its role:
 *
 *   test.use({ storageState: ".auth/superadmin.json" });
 *
 * Roles and their credential env var NAMES come from QALC_ROLES — a JSON map
 * the runner exports from qa-pipeline.config.yaml `roles:`:
 *   { "superadmin": { "email": "E2E_SUPER_ADMIN_EMAIL", "password": "E2E_PASSWORD" } }
 * Values are read from the environment only. `.auth/` holds session cookies —
 * add it to .gitignore; never commit it.
 *
 * EDIT the three locators below to this app's login form (the conventions
 * file §7 records them). They are the one app-specific part of this file.
 */

import * as fs from "node:fs";
import { expect, test as setup } from "@playwright/test";

const roles = JSON.parse(process.env.QALC_ROLES ?? "{}") as Record<string, Record<string, string>>;

fs.mkdirSync(".auth", { recursive: true });

for (const [role, envNames] of Object.entries(roles)) {
  setup(`authenticate as ${role}`, async ({ page }) => {
    const user = process.env[envNames.email ?? envNames.username ?? ""];
    const pass = process.env[envNames.password ?? ""];
    if (!user || !pass) throw new Error(`role ${role}: ${envNames.email ?? envNames.username} / ${envNames.password} unset`);

    await page.goto(new URL("/login", process.env.E2E_BASE_URL!).href); // EDIT: the login route
    await page.getByLabel(/email|user/i).fill(user); // EDIT
    await page.getByLabel(/password/i).fill(pass); // EDIT
    await page.getByRole("button", { name: /sign in|log ?in/i }).click(); // EDIT
    await expect(page).not.toHaveURL(/\/login\b/);

    await page.context().storageState({ path: `.auth/${role}.json` });
  });
}
