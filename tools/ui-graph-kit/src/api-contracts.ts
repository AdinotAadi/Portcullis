/**
 * Backend API contracts — `ui:api-contracts` (Wave 4: K0.1–K0.8, G1).
 *
 * WHY THIS EXISTS
 * ---------------
 * The graph records an endpoint's method, path and query names, never its
 * request or response body (`ApiNode` has no shape). So no lane could assert
 * a payload or a response, and the only way to get one — reading the frontend
 * that builds it — would make every API assertion a characterization test:
 * the code under test vouching for itself.
 *
 * The bodies come from the BACKEND instead: its OpenAPI document, or its DTOs.
 * The `qa-api-contract-explorer` agent reads that source and writes one file
 * per endpoint to `ui-graph-out/qa/api-contracts/<slug>.md`. This module is the
 * mechanical half:
 *
 *   --stamp   hash each contract body into its `contract-hash` and write the
 *             `<slug>.schema.json` sidecar ajv / the validator below reads.
 *             The agent NEVER computes a hash (N34: hand-typed hashes were
 *             accepted as provenance). A spec cites `contract: <slug>@<hash>`;
 *             the runner guard fails the stage when that hash moves.
 *   --check   report contracts that are malformed or unstamped.
 *   --needed  list the api ids the current backlogs reach that have no
 *             contract yet — what the orchestrator dispatches the explorer on.
 *
 * CONTRACT FILE FORMAT (the explorer's brief restates it)
 * -------------------------------------------------------
 *   ---
 *   contract: POST__api_templates
 *   api-id: api:POST:/api/templates
 *   source: openapi | backend-repo
 *   source-ref: <file or URL the facts were read from>
 *   auth: bearer | cookie | api-key | none | unknown
 *   cleanup: api:DELETE:/api/templates/:id | none
 *   contract-hash: <written by --stamp, never typed>
 *   ---
 *   # POST /api/templates
 *   ## Request
 *   ```json  { JSON Schema }  ```
 *   ## Response 201
 *   ```json  { JSON Schema }  ```
 *   ## Response 409
 *   ...
 *   ## Citations
 *   - `path:line` …
 *   ## Gaps
 *   - what the backend source does not state
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { apiSlug } from "./keys.js";

export type JsonSchema = Record<string, unknown>;

export interface ParsedContract {
  slug: string;
  apiId: string | null;
  source: string | null;
  auth: string | null;
  /** api id of the call that undoes this one, or null when none is stated. */
  cleanup: string | null;
  /**
   * `false` when the backend states this call changes nothing — a read that
   * happens to use POST (`GetAllUsers`). Absent: the HTTP method decides.
   */
  mutates: boolean | null;
  contractHash: string | null;
  request: JsonSchema | null;
  responses: Record<string, JsonSchema>;
  /** Problems parsing THIS file — a contract with any is not usable. */
  problems: string[];
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function splitFrontmatter(text: string): { fm: string; body: string } {
  const norm = text.replace(/\r\n/g, "\n");
  const m = /^---\n([\s\S]*?)\n---\n/.exec(norm);
  return m ? { fm: m[1], body: norm.slice(m[0].length) } : { fm: "", body: norm };
}

function fmField(fm: string, name: string): string | null {
  const m = new RegExp(`^${name}\\s*:\\s*(.*)$`, "m").exec(fm);
  const v = m?.[1].trim() ?? "";
  return v && v !== "null" ? v : null;
}

/** The hash `--stamp` writes: the BODY only, so the frontmatter can carry it. */
export function contractBodyHash(text: string): string {
  return sha256(splitFrontmatter(text).body);
}

export function parseContract(text: string, fileName = ""): ParsedContract {
  const { fm, body } = splitFrontmatter(text);
  const problems: string[] = [];
  const sections = new Map<string, string>();
  const parts = body.split(/^## +/m).slice(1);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    sections.set(part.slice(0, nl).trim(), part.slice(nl + 1));
  }
  const jsonOf = (title: string, raw: string | undefined): JsonSchema | null => {
    if (!raw) return null;
    const m = /```json\s*\n([\s\S]*?)```/.exec(raw);
    if (!m) return null;
    try {
      const v = JSON.parse(m[1]) as unknown;
      if (v && typeof v === "object") return v as JsonSchema;
      problems.push(`${title}: schema is not an object`);
    } catch (e) {
      problems.push(`${title}: schema is not valid JSON — ${(e as Error).message}`);
    }
    return null;
  };
  const responses: Record<string, JsonSchema> = {};
  for (const [title, raw] of sections) {
    const r = /^Response\s+(\d{3}|default)\b/i.exec(title);
    if (!r) continue;
    const s = jsonOf(title, raw);
    // A status with no body (204) is stated as an empty schema, not omitted.
    responses[r[1]] = s ?? {};
  }
  const apiId = fmField(fm, "api-id");
  const slug = fmField(fm, "contract") ?? (apiId ? apiSlug(apiId) : path.basename(fileName, ".md"));
  if (!apiId) problems.push("frontmatter has no api-id");
  if (!Object.keys(responses).length) problems.push("no `## Response <status>` section");
  if (fmField(fm, "source") === null) problems.push("frontmatter has no source (openapi | backend-repo)");
  return {
    slug,
    apiId,
    source: fmField(fm, "source"),
    auth: fmField(fm, "auth"),
    cleanup: fmField(fm, "cleanup") === "none" ? null : fmField(fm, "cleanup"),
    mutates: fmField(fm, "mutates") === "false" ? false : fmField(fm, "mutates") === "true" ? true : null,
    contractHash: fmField(fm, "contract-hash"),
    request: jsonOf("Request", sections.get("Request")),
    responses,
    problems,
  };
}

/** Write `contract-hash` into the frontmatter and the `<slug>.schema.json` sidecar. */
export function stampContract(file: string): ParsedContract {
  const text = fs.readFileSync(file, "utf8");
  const parsed = parseContract(text, file);
  const hash = contractBodyHash(text);
  const { fm, body } = splitFrontmatter(text);
  const fmNext = /^contract-hash\s*:/m.test(fm)
    ? fm.replace(/^contract-hash\s*:.*$/m, `contract-hash: ${hash}`)
    : `${fm}\ncontract-hash: ${hash}`;
  fs.writeFileSync(file, `---\n${fmNext}\n---\n${body}`, "utf8");
  fs.writeFileSync(
    file.replace(/\.md$/, ".schema.json"),
    JSON.stringify(
      {
        apiId: parsed.apiId,
        contractHash: hash,
        auth: parsed.auth,
        cleanup: parsed.cleanup,
        mutates: parsed.mutates,
        request: parsed.request,
        responses: parsed.responses,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );
  return { ...parsed, contractHash: hash };
}

// ===========================================================================
// A small JSON-Schema validator — the subset an OpenAPI 3 body schema uses.
// ajv does this in the app's Playwright helper; the kit needs the same answer
// without a dependency, to check a unit mock fixture or an msw body (K0.8).
// ===========================================================================

export interface SchemaError {
  at: string;
  message: string;
}

export function validateSchema(schema: JsonSchema, value: unknown, at = "$"): SchemaError[] {
  const errs: SchemaError[] = [];
  if (!schema || typeof schema !== "object" || !Object.keys(schema).length) return errs; // {} accepts anything
  if (typeof schema["$ref"] === "string")
    return [{ at, message: `unresolved $ref ${schema["$ref"]} — the contract must inline referenced schemas` }];

  const nullable = schema["nullable"] === true;
  if (value === null && nullable) return errs;

  const t = schema["type"];
  const types = Array.isArray(t) ? (t as string[]) : typeof t === "string" ? [t] : [];
  const actual =
    value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types.length && !types.some((x) => x === actual || (x === "number" && actual === "integer"))) {
    errs.push({ at, message: `expected ${types.join("|")}, got ${actual}` });
    return errs;
  }
  if (Array.isArray(schema["enum"]) && !(schema["enum"] as unknown[]).some((e) => JSON.stringify(e) === JSON.stringify(value)))
    errs.push({ at, message: `not one of ${JSON.stringify(schema["enum"])}` });

  if (typeof value === "string") {
    if (typeof schema["minLength"] === "number" && value.length < (schema["minLength"] as number))
      errs.push({ at, message: `shorter than minLength ${schema["minLength"]}` });
    if (typeof schema["maxLength"] === "number" && value.length > (schema["maxLength"] as number))
      errs.push({ at, message: `longer than maxLength ${schema["maxLength"]}` });
    if (typeof schema["pattern"] === "string" && !new RegExp(schema["pattern"] as string).test(value))
      errs.push({ at, message: `does not match pattern ${schema["pattern"]}` });
  }
  if (typeof value === "number") {
    if (typeof schema["minimum"] === "number" && value < (schema["minimum"] as number))
      errs.push({ at, message: `below minimum ${schema["minimum"]}` });
    if (typeof schema["maximum"] === "number" && value > (schema["maximum"] as number))
      errs.push({ at, message: `above maximum ${schema["maximum"]}` });
  }
  if (Array.isArray(value) && schema["items"] && typeof schema["items"] === "object")
    value.forEach((v, i) => errs.push(...validateSchema(schema["items"] as JsonSchema, v, `${at}[${i}]`)));

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema["properties"] ?? {}) as Record<string, JsonSchema>;
    for (const r of (schema["required"] as string[] | undefined) ?? [])
      if (!(r in obj)) errs.push({ at: `${at}.${r}`, message: "required property missing" });
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errs.push(...validateSchema(props[k], v, `${at}.${k}`));
      else if (schema["additionalProperties"] === false)
        errs.push({ at: `${at}.${k}`, message: "property not allowed by the contract" });
    }
  }
  for (const key of ["allOf", "anyOf", "oneOf"] as const) {
    const list = schema[key] as JsonSchema[] | undefined;
    if (!Array.isArray(list)) continue;
    const results = list.map((s) => validateSchema(s, value, at));
    const ok = results.filter((r) => !r.length).length;
    if (key === "allOf") results.forEach((r) => errs.push(...r));
    else if (key === "anyOf" && !ok) errs.push({ at, message: "matches none of anyOf" });
    else if (key === "oneOf" && ok !== 1) errs.push({ at, message: `matches ${ok} of oneOf (exactly 1 required)` });
  }
  return errs;
}

/** Validate a value against one contract's request or a response status. */
export function validateAgainstContract(
  contractsDir: string,
  slug: string,
  part: "request" | string,
  value: unknown,
): SchemaError[] {
  const sidecar = path.join(contractsDir, `${slug}.schema.json`);
  if (!fs.existsSync(sidecar)) return [{ at: "$", message: `no stamped contract ${slug} (run ui:api-contracts --stamp)` }];
  const c = JSON.parse(fs.readFileSync(sidecar, "utf8")) as {
    request: JsonSchema | null;
    responses: Record<string, JsonSchema>;
  };
  const schema = part === "request" ? c.request : c.responses[part];
  if (!schema) return [{ at: "$", message: `contract ${slug} states no ${part === "request" ? "request body" : `response ${part}`}` }];
  return validateSchema(schema, value);
}

// ===========================================================================
// --needed: which api ids the backlogs reach that have no contract yet.
// ===========================================================================

export function neededContracts(qaDir: string): { apiId: string; slug: string; targets: string[] }[] {
  const reach = new Map<string, Set<string>>();
  const note = (apiId: string, target: string) => {
    const s = reach.get(apiId) ?? new Set<string>();
    s.add(target);
    reach.set(apiId, s);
  };
  // Any backlog JSON that lists api ids per target. The shapes differ per lane,
  // so read every string that looks like an api id beneath each target.
  for (const f of ["qa-backlog.json", "module-backlog.json", "component-backlog.json"]) {
    const p = path.join(qaDir, f);
    if (!fs.existsSync(p)) continue;
    const j = JSON.parse(fs.readFileSync(p, "utf8")) as { targets?: { id?: string }[] };
    for (const t of j.targets ?? []) {
      const ids = new Set<string>();
      const walk = (v: unknown): void => {
        if (typeof v === "string" && /^api:[A-Z]+:/.test(v)) ids.add(v);
        else if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === "object") Object.values(v).forEach(walk);
      };
      walk(t);
      for (const id of ids) note(id, String(t.id ?? "?"));
    }
  }
  const dir = path.join(qaDir, "api-contracts");
  return [...reach.entries()]
    .map(([apiId, targets]) => ({ apiId, slug: apiSlug(apiId), targets: [...targets].sort() }))
    .filter((x) => !fs.existsSync(path.join(dir, `${x.slug}.md`)))
    .sort((a, b) => b.targets.length - a.targets.length || a.apiId.localeCompare(b.apiId));
}

// ===========================================================================
// CLI
// ===========================================================================

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const qaDir = path.join(path.resolve(root, arg("out", "ui-graph-out")!), "qa");
  const dir = path.join(qaDir, "api-contracts");

  if (process.argv.includes("--needed")) {
    const need = neededContracts(qaDir);
    console.log(`[api-contracts] ${need.length} api id(s) reached by a target have no contract:`);
    for (const n of need) console.log(`  ${n.apiId}  ->  ${n.slug}.md   (${n.targets.length} target(s))`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(qaDir, "api-contracts-needed.json"), JSON.stringify(need, null, 2) + "\n", "utf8");
    return 0;
  }

  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort() : [];
  if (!files.length) {
    console.log(`[api-contracts] no contracts in ${path.relative(root, dir)}`);
    return 0;
  }
  let bad = 0;
  for (const f of files) {
    const abs = path.join(dir, f);
    const c = process.argv.includes("--stamp") ? stampContract(abs) : parseContract(fs.readFileSync(abs, "utf8"), abs);
    const stale = !process.argv.includes("--stamp") && c.contractHash !== contractBodyHash(fs.readFileSync(abs, "utf8"));
    if (c.problems.length || stale) bad++;
    console.log(
      `[api-contracts] ${c.problems.length || stale ? "FAIL" : "ok  "} ${c.slug}  ${c.apiId ?? "?"}  ` +
        `req:${c.request ? "yes" : "no"} resp:{${Object.keys(c.responses).join(",")}} cleanup:${c.cleanup ?? "none"}` +
        `${stale ? "  — body changed since stamped (or never stamped): run --stamp" : ""}` +
        `${c.problems.length ? `  — ${c.problems.join("; ")}` : ""}`,
    );
  }
  return bad ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
