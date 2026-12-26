/**
 * QALC provisioner template — mints a credential that only exists inside the
 * application, exporting it for the test run. Copy into
 * `<app>/e2e/qalc/provision/<name>.ts` and declare it in
 * qa-pipeline.config.yaml under `apps.<app>.provisioners`.
 *
 * CONTRACT
 *  - Runs under tsx with the app's node_modules; playwright is available, but
 *    prefer a plain authenticated endpoint call when one exists — faster and
 *    less flaky than driving the UI.
 *  - Environment in: the role env vars (E2E_*), E2E_BASE_URL, and one
 *    `QALC_<SHORT>_BASE_URL` per config app — cross-app work is expected
 *    (the user-side shortcode is generated on the ADMIN side).
 *  - MUST be idempotent: it re-runs on every pipeline entry. Reuse an
 *    existing entity when the app allows it, or mint with a run-unique name.
 *  - Output: one line per captured value, nothing else on that line:
 *        QALC_EXPORT NAME=value
 *    Exit non-zero when minting failed. Values must never be written to disk.
 *
 * EXAMPLE — user-app entry shortcode, minted via the admin side:
 */

const ADMIN = process.env.QALC_ADMIN_BASE_URL!;
const EMAIL = process.env.E2E_SUPER_ADMIN_EMAIL!;
const PASSWORD = process.env.E2E_PASSWORD!;

async function main(): Promise<void> {
  // 1. Authenticate against the admin API. Adjust paths to the real backend —
  //    watch the network tab once, then encode what you saw.
  const login = await fetch(`${ADMIN}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!login.ok) throw new Error(`admin login failed: HTTP ${login.status}`);
  const token = (await login.json()).token as string;

  // 2. Mint (or fetch an existing) shortcode via the endpoint that the admin
  //    UI itself calls.
  const res = await fetch(`${ADMIN}/api/templates/shortcode`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ label: `qalc-${Date.now()}` }),
  });
  if (!res.ok) throw new Error(`shortcode mint failed: HTTP ${res.status}`);
  const { code } = (await res.json()) as { code: string };

  // 3. Export. The pipeline holds this in memory and injects it into the
  //    test run's environment — it is never persisted.
  console.log(`QALC_EXPORT E2E_USER_SHORTCODE=${code}`);
}

/* Browser-driven variant, when no endpoint exists (the value is only shown in
 * the UI — e.g. a generated secret displayed once):
 *
 *   import { chromium } from "@playwright/test";
 *   const browser = await chromium.launch();
 *   const page = await browser.newPage({ ignoreHTTPSErrors: true });
 *   await page.goto(`${ADMIN}/login`); …fill creds, submit…
 *   await page.goto(`${ADMIN}/integration`); …click "Generate key"…
 *   const key = await page.getByTestId("generated-key").textContent();
 *   console.log(`QALC_EXPORT E2E_ADMIN_CI_API_KEY=${key?.trim()}`);
 *   await browser.close();
 */

main().catch((err) => {
  console.error(String(err));
  process.exit(1);
});
