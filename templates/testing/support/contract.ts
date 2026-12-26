/**
 * QALC test-support: keep mock fixtures honest against the BACKEND contract
 * (decision 64, K0.8) — for the unit and component suites, React and Angular.
 *
 * A mocked response is only evidence if it is a response the backend could
 * actually send. Every fixture a staged test hands to a mock (`vi.fn()`
 * return, an `msw` handler body, an Angular `req.flush(body)`) goes through
 * `contractFixture` first; a fixture that breaks the contract throws at
 * arrange time, before it can make a green row out of an impossible response.
 *
 *   import { contractFixture } from "../support/contract";
 *   const body = contractFixture("POST__api_templates", "201", { id: 7, name: "x" });
 *   req.flush(body, { status: 201, statusText: "Created" });   // Angular
 *   http.post("*\/api/templates", () => HttpResponse.json(body, { status: 201 }));   // msw
 *
 * Contracts are read from QALC_CONTRACTS_DIR, default
 * `ui-graph-out/qa/api-contracts` under the working directory. In a Karma
 * (browser) run there is no filesystem: pass the stamped sidecar JSON in via
 * `registerContract(slug, json)` from a `require`d/imported JSON file instead.
 */

type Schema = Record<string, unknown>;
interface Sidecar {
  request: Schema | null;
  responses: Record<string, Schema>;
}

const registered = new Map<string, Sidecar>();

/** Browser runs (Karma): supply a stamped `<slug>.schema.json` directly. */
export function registerContract(slug: string, sidecar: Sidecar): void {
  registered.set(slug, sidecar);
}

function load(slug: string): Sidecar {
  const hit = registered.get(slug);
  if (hit) return hit;
  // Node (vitest): read the stamped sidecar from disk.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require("node:fs") as typeof import("node:fs");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const path = require("node:path") as typeof import("node:path");
  const dir = process.env.QALC_CONTRACTS_DIR ?? path.resolve(process.cwd(), "ui-graph-out/qa/api-contracts");
  const f = path.join(dir, `${slug}.schema.json`);
  if (!fs.existsSync(f)) throw new Error(`contractFixture: no stamped contract ${slug} at ${f}`);
  return JSON.parse(fs.readFileSync(f, "utf8")) as Sidecar;
}

function errors(schema: Schema | null | undefined, value: unknown, at = "$"): string[] {
  if (!schema || !Object.keys(schema).length) return [];
  if (value === null && schema["nullable"] === true) return [];
  const out: string[] = [];
  const t = schema["type"];
  const types = Array.isArray(t) ? (t as string[]) : typeof t === "string" ? [t] : [];
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types.length && !types.some((x) => x === actual || (x === "number" && actual === "integer")))
    return [`${at}: expected ${types.join("|")}, got ${actual}`];
  const en = schema["enum"];
  if (Array.isArray(en) && !en.some((e) => JSON.stringify(e) === JSON.stringify(value))) out.push(`${at}: not one of ${JSON.stringify(en)}`);
  if (Array.isArray(value) && schema["items"]) value.forEach((v, i) => out.push(...errors(schema["items"] as Schema, v, `${at}[${i}]`)));
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema["properties"] ?? {}) as Record<string, Schema>;
    for (const r of (schema["required"] as string[] | undefined) ?? []) if (!(r in obj)) out.push(`${at}.${r}: required property missing`);
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) out.push(...errors(props[k], v, `${at}.${k}`));
      else if (schema["additionalProperties"] === false) out.push(`${at}.${k}: not allowed by the contract`);
    }
  }
  return out;
}

/**
 * Return `value` unchanged when it satisfies the contract's `part`
 * (`"request"` or a status like `"201"`), otherwise throw naming every break.
 */
export function contractFixture<T>(slug: string, part: "request" | string, value: T): T {
  const c = load(slug);
  const schema = part === "request" ? c.request : c.responses[part] ?? c.responses["default"];
  if (schema === undefined || schema === null)
    throw new Error(`contractFixture: contract ${slug} states no ${part === "request" ? "request body" : `response ${part}`} — the fixture has no oracle`);
  const e = errors(schema, value);
  if (e.length) throw new Error(`contractFixture: fixture for ${slug} ${part} breaks the backend contract:\n  ${e.join("\n  ")}`);
  return value;
}
