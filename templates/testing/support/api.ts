/**
 * QALC test-support: assert a REAL API call against the BACKEND contract
 * (decision 64, G1/G2).
 *
 * A `contract-stated` packet row names an endpoint whose request and response
 * schemas were read from the backend (never the frontend under test) into
 * `ui-graph-out/qa/api-contracts/<slug>.md`, stamped with a `<slug>.schema.json`
 * sidecar. This helper waits for that call, asserts the request fields the
 * contract names and the status the row states, and validates the response
 * body against the contract schema. A schema failure is CONTRACT DRIFT —
 * evidence for triage, never a test to "fix" by loosening the schema.
 *
 *   import { expectApi } from "../support/api";
 *
 *   const call = expectApi(page, {
 *     apiId: "api:POST:/api/templates",
 *     schema: "POST__api_templates",       // the contract slug from the packet row
 *     status: 201,
 *     request: { name: uid("template") },  // only fields the contract names
 *   });
 *   await page.getByRole("button", { name: "Save" }).click();
 *   const body = await call;               // the parsed response, schema-checked
 *
 * It pushes a `qalc-api` annotation (`<apiId>|<status>|schema-ok`) that
 * `ui:coverage-diff` reads to credit the endpoint `api-verified`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test, type Page, type Response } from "@playwright/test";

type Schema = Record<string, unknown>;

/** Where stamped contracts live. Override with QALC_CONTRACTS_DIR. */
const CONTRACTS_DIR = process.env.QALC_CONTRACTS_DIR ?? path.resolve(process.cwd(), "ui-graph-out/qa/api-contracts");

function loadContract(slug: string): { request: Schema | null; responses: Record<string, Schema> } {
  const f = path.join(CONTRACTS_DIR, `${slug}.schema.json`);
  if (!fs.existsSync(f))
    throw new Error(`No stamped backend contract ${slug} at ${f}. Run \`npm run ui:api-contracts -- --stamp\`.`);
  return JSON.parse(fs.readFileSync(f, "utf8"));
}

/** Minimal JSON-Schema check (the subset an OpenAPI body uses). Mirrors the kit's `validateSchema`. */
export function schemaErrors(schema: Schema | null | undefined, value: unknown, at = "$"): string[] {
  if (!schema || !Object.keys(schema).length) return [];
  if (value === null && schema.nullable === true) return [];
  const out: string[] = [];
  const t = schema.type;
  const types = Array.isArray(t) ? (t as string[]) : typeof t === "string" ? [t] : [];
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types.length && !types.some((x) => x === actual || (x === "number" && actual === "integer")))
    return [`${at}: expected ${types.join("|")}, got ${actual}`];
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value)))
    out.push(`${at}: not one of ${JSON.stringify(schema.enum)}`);
  if (Array.isArray(value) && schema.items) value.forEach((v, i) => out.push(...schemaErrors(schema.items as Schema, v, `${at}[${i}]`)));
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const r of (schema.required as string[] | undefined) ?? []) if (!(r in obj)) out.push(`${at}.${r}: required property missing`);
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) out.push(...schemaErrors(props[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${at}.${k}: not allowed by the contract`);
    }
  }
  return out;
}

export interface ExpectApiOptions {
  /** The graph's api id, e.g. `api:POST:/api/templates`. */
  apiId: string;
  /** The contract slug the packet row cites. */
  schema: string;
  /** The status the row states. */
  status: number;
  /** Request fields to assert — only those the contract's request schema names. */
  request?: Record<string, unknown>;
  /** Override the URL match; default derives from the api id's path. */
  urlMatch?: RegExp;
  timeout?: number;
}

function pathMatcher(apiId: string): { method: string; re: RegExp } {
  const m = /^api:([A-Z]+):(.*)$/.exec(apiId);
  if (!m) throw new Error(`not an api id: ${apiId}`);
  const pathPart = m[2]
    .split("?")[0]
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/:\w+/g, "[^/?#]+");
  return { method: m[1], re: new RegExp(`${pathPart}(?:[?#].*)?$`) };
}

/**
 * Start waiting BEFORE the action that fires the call; `await` the result after.
 * Resolves to the parsed response body.
 */
export async function expectApi(page: Page, opts: ExpectApiOptions): Promise<unknown> {
  const { method, re } = pathMatcher(opts.apiId);
  const matcher = opts.urlMatch ?? re;
  const contract = loadContract(opts.schema);
  const res: Response = await page.waitForResponse(
    (r) => r.request().method() === method && matcher.test(r.url()),
    { timeout: opts.timeout ?? 15_000 },
  );

  if (opts.request) {
    const sent = res.request().postDataJSON() as Record<string, unknown> | null;
    expect(sent, `${opts.apiId}: request body`).toMatchObject(opts.request);
    const reqErrors = schemaErrors(contract.request, sent);
    expect(reqErrors, `${opts.apiId}: request violates the backend contract`).toEqual([]);
  }

  expect(res.status(), `${opts.apiId}: status`).toBe(opts.status);

  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  const schema = contract.responses[String(opts.status)] ?? contract.responses["default"];
  expect(schema, `${opts.apiId}: the contract declares no ${opts.status} response`).toBeTruthy();
  const errors = schemaErrors(schema, body);
  expect(errors, `${opts.apiId} ${opts.status}: CONTRACT DRIFT — the response does not match the backend contract`).toEqual([]);

  test.info().annotations.push({ type: "qalc-api", description: `${opts.apiId}|${opts.status}|schema-ok` });
  return body;
}
