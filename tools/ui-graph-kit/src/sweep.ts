/**
 * `ui:sweep` — find, and on explicit approval remove, test data QALC left in
 * the QA environment (G28).
 *
 * Every value a spec creates carries the `qalc-` prefix (`support/unique.ts`),
 * and every mutating call a spec may make has a contract-stated cleanup call
 * (decision 64). The `cleanup` fixture removes what each test created; this is
 * the net under it — for a run that crashed before teardown, or a teardown
 * that failed.
 *
 * DRY RUN BY DEFAULT. Without `--apply` it only LISTS what it would delete.
 * Deleting shared QA data is not recoverable, so the list is shown to a human
 * first and `--apply` is a separate, deliberate invocation.
 *
 * How it finds things, from contracts only — never a guessed endpoint:
 *   for each contract whose `cleanup` is `api:DELETE:/x/:id`,
 *   the collection is `api:GET:/x` — used only if THAT has a contract too;
 *   GET it, keep items with any string field starting `qalc-`,
 *   and (with --apply) DELETE each through the cleanup call.
 *
 *   npx tsx sweep.ts --root <app> [--out ui-graph-out] --api-base-url <url> [--apply]
 *
 * Auth: `Authorization: Bearer $<token env>` — the env var named by
 * --token-env (default QA_API_TOKEN). Read from the environment only.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { parseContract } from "./api-contracts.js";

export const QALC_PREFIX = "qalc-";

export interface SweepPlan {
  collection: string;
  cleanup: string;
  items: { id: string; marker: string }[];
  error: string | null;
}

/** Pair each contract-stated cleanup with a contracted collection GET. */
export function sweepPairs(contractsDir: string): { collection: string; cleanup: string; idField: string }[] {
  if (!fs.existsSync(contractsDir)) return [];
  const contracts = fs
    .readdirSync(contractsDir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => parseContract(fs.readFileSync(path.join(contractsDir, f), "utf8"), f));
  const ids = new Set(contracts.map((c) => c.apiId).filter((x): x is string => !!x));
  const out: { collection: string; cleanup: string; idField: string }[] = [];
  const seen = new Set<string>();
  for (const c of contracts) {
    const m = c.cleanup ? /^api:DELETE:(.*)\/:(\w+)$/.exec(c.cleanup) : null;
    if (!m) continue;
    const collection = `api:GET:${m[1]}`;
    if (!ids.has(collection) || seen.has(c.cleanup!)) continue;
    seen.add(c.cleanup!);
    out.push({ collection, cleanup: c.cleanup!, idField: m[2] });
  }
  return out;
}

/** Items in a list response that QALC created: any string field with the prefix. */
export function qalcItems(body: unknown, idField: string): { id: string; marker: string }[] {
  const list = Array.isArray(body)
    ? body
    : body && typeof body === "object"
      ? (Object.values(body as Record<string, unknown>).find(Array.isArray) as unknown[] | undefined) ?? []
      : [];
  const out: { id: string; marker: string }[] = [];
  for (const it of list) {
    if (!it || typeof it !== "object") continue;
    const rec = it as Record<string, unknown>;
    const marker = Object.values(rec).find((v) => typeof v === "string" && v.startsWith(QALC_PREFIX)) as string | undefined;
    const id = rec[idField] ?? rec["id"];
    if (marker && (typeof id === "string" || typeof id === "number")) out.push({ id: String(id), marker });
  }
  return out;
}

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

async function main(): Promise<number> {
  const root = path.resolve(arg("root", process.cwd())!);
  const contractsDir = path.join(path.resolve(root, arg("out", "ui-graph-out")!), "qa", "api-contracts");
  const base = arg("api-base-url", process.env.QALC_API_BASE_URL ?? process.env.QA_API_BASE_URL ?? null);
  const apply = process.argv.includes("--apply");
  const token = process.env[arg("token-env", "QA_API_TOKEN")!];
  if (!base) {
    console.error("[ui:sweep] no API base URL — pass --api-base-url (preflight's api-target)");
    return 2;
  }
  const headers: Record<string, string> = { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const url = (p: string) => new URL(p.replace(/^\//, ""), base.replace(/\/?$/, "/")).href;

  const pairs = sweepPairs(contractsDir);
  if (!pairs.length) {
    console.log("[ui:sweep] no contract pairs a (collection GET + cleanup DELETE) — nothing can be swept by contract");
    return 0;
  }
  const plans: SweepPlan[] = [];
  for (const p of pairs) {
    const listPath = p.collection.replace(/^api:GET:/, "");
    try {
      const res = await fetch(url(listPath), { headers });
      if (!res.ok) {
        plans.push({ collection: p.collection, cleanup: p.cleanup, items: [], error: `GET ${listPath} -> ${res.status}` });
        continue;
      }
      plans.push({ collection: p.collection, cleanup: p.cleanup, items: qalcItems(await res.json(), p.idField), error: null });
    } catch (e) {
      plans.push({ collection: p.collection, cleanup: p.cleanup, items: [], error: (e as Error).message });
    }
  }

  let deleted = 0;
  let failed = 0;
  for (const plan of plans) {
    console.log(`[ui:sweep] ${plan.collection}: ${plan.error ? `ERROR ${plan.error}` : `${plan.items.length} qalc- item(s)`}`);
    for (const it of plan.items) {
      const del = plan.cleanup.replace(/^api:DELETE:/, "").replace(/:\w+$/, encodeURIComponent(it.id));
      if (!apply) {
        console.log(`  would DELETE ${del}   (${it.marker})`);
        continue;
      }
      const res = await fetch(url(del), { method: "DELETE", headers });
      if (res.ok || res.status === 404) deleted++;
      else {
        failed++;
        console.log(`  DELETE ${del} -> ${res.status}`);
      }
    }
  }
  const total = plans.reduce((n, p) => n + p.items.length, 0);
  console.log(
    apply
      ? `[ui:sweep] deleted ${deleted} of ${total}; ${failed} failed`
      : `[ui:sweep] DRY RUN — ${total} item(s) would be deleted. Re-run with --apply only after a human has read this list.`,
  );
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then((c) => process.exit(c));
