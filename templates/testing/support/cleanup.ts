/**
 * QALC test-support: tear down what a test created, through the backend
 * contract's stated cleanup call (G28, decision 64).
 *
 * A mutating call is only ever exercised live when its contract states the
 * call that undoes it (`cleanup: api:DELETE:/api/templates/:id`). The spec
 * registers each created id here; teardown issues that call against the QA
 * API base URL, whether the test passed or failed.
 *
 *   import { test } from "../support/cleanup";   // extends the trace fixture
 *   test("creates a template", async ({ page, cleanup }) => {
 *     const call = expectApi(page, { apiId: "api:POST:/api/templates", schema: "POST__api_templates", status: 201 });
 *     await page.getByRole("button", { name: "Save" }).click();
 *     const created = (await call) as { id: number };
 *     cleanup.register("api:DELETE:/api/templates/:id", { id: created.id });
 *   });
 *
 * Auth: the bearer token in the env var the config names (`api-token-env`,
 * default QA_API_TOKEN), or the browser context's cookies when none is set.
 * The token is read from the environment only and never written anywhere.
 */

import { request as pwRequest, type APIRequestContext } from "@playwright/test";
import { test as traced } from "./trace.fixture";

interface Pending {
  apiId: string;
  params: Record<string, string | number>;
}

export interface Cleanup {
  /** Register the contract-stated cleanup call for something this test created. */
  register(cleanupApiId: string, params: Record<string, string | number>): void;
}

function toRequest(apiId: string, params: Record<string, string | number>): { method: string; url: string } {
  const m = /^api:([A-Z]+):(.*)$/.exec(apiId);
  if (!m) throw new Error(`cleanup: not an api id: ${apiId}`);
  const url = m[2].replace(/:(\w+)/g, (_s, k: string) => {
    if (!(k in params)) throw new Error(`cleanup: ${apiId} needs :${k}`);
    return encodeURIComponent(String(params[k]));
  });
  return { method: m[1], url };
}

export const test = traced.extend<{ cleanup: Cleanup }>({
  cleanup: async ({ context }, use, testInfo) => {
    const pending: Pending[] = [];
    await use({ register: (apiId, params) => pending.push({ apiId, params }) });

    if (!pending.length) return;
    const base = process.env.QALC_API_BASE_URL ?? process.env.QA_API_BASE_URL;
    if (!base) throw new Error("cleanup: no API base URL (QA_API_BASE_URL) — created data cannot be removed");
    const tokenEnv = process.env.QALC_API_TOKEN_ENV ?? "QA_API_TOKEN";
    const token = process.env[tokenEnv];
    const api: APIRequestContext = await pwRequest.newContext({
      baseURL: base.replace(/\/?$/, "/"),
      extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : undefined,
      storageState: token ? undefined : await context.storageState(),
    });
    const failures: string[] = [];
    // Reverse order: undo the last thing created first.
    for (const p of pending.reverse()) {
      const { method, url } = toRequest(p.apiId, p.params);
      const res = await api.fetch(url.replace(/^\//, ""), { method });
      if (!res.ok() && res.status() !== 404) failures.push(`${method} ${url} -> ${res.status()}`);
    }
    await api.dispose();
    if (failures.length) {
      testInfo.annotations.push({ type: "qalc-cleanup-failed", description: failures.join("; ") });
      throw new Error(`cleanup failed — data left behind (ui:sweep will find the qalc- prefix): ${failures.join("; ")}`);
    }
  },
});
