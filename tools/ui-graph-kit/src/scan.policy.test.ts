/**
 * Policy rules — U7 (early-return guards, catchError), U8 (nested guards keep
 * their own row + `within`), U9 (where a condition's identifiers come from).
 *
 * The U8 fixture is saas `lib/api`'s refresh path reduced: before, the inner
 * `if (!refreshed?.accessToken) throw …` was attached to the OUTER 401
 * condition, so two distinct rules printed as one and the refresh branch
 * could not be designed (N5).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Scanner } from "./scan.js";
import type { GraphNode, ModuleNode, PolicyRule } from "./types.js";

function rules(files: Record<string, string>, file: string): PolicyRule[] {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-policy-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body, "utf8");
  }
  const out = new Scanner({
    root,
    appName: "fixture",
    srcDirs: ["src"],
    aliases: { "@": "src" },
    baseUrl: "http://localhost",
    basename: "/",
    exclude: [],
  }).run() as unknown as { nodes: GraphNode[] };
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* never fail on a leaked temp dir */
  }
  const m = out.nodes.find((n): n is ModuleNode => n.type === "module" && n.file === file);
  return m?.policyRules ?? [];
}

const API = `
import { loadAuthSession } from "@/lib/storage";
let retries = 0;
export async function apiRequest(path: string, init: { auth?: string; retry?: boolean } = {}) {
  const { auth = "required", retry = true } = init;
  const session = loadAuthSession();
  if (auth === "required" && !session) throw new Error("no session");
  const response = await fetch(path);
  if (response.status === 401 && retry) {
    const refreshed = await refresh();
    if (!refreshed) throw new Error("session expired");
    retries++;
  }
  return response;
}
async function refresh() { return null; }
export function canEdit(role: string) {
  if (!role) return false;
  return role === "admin";
}
`;

test("policy rules", async (t) => {
  const r = rules({ "src/lib/storage.ts": `export const loadAuthSession = () => null;\n`, "src/lib/api.ts": API }, "src/lib/api.ts");

  await t.test("U8: the nested refresh guard is its own rule, within the 401 condition", () => {
    const inner = r.find((x) => x.condition === "!refreshed");
    assert.ok(inner, "the inner guard has a row of its own");
    assert.equal(inner.effect, 'new Error("session expired")');
    assert.deepEqual(inner.within, ["response.status === 401 && retry"]);
    assert.ok(!r.some((x) => x.condition.startsWith("response.status === 401")), "the outer if throws nothing itself");
  });

  await t.test("U9: destructured and local origins are recorded", () => {
    const top = r.find((x) => x.condition.startsWith('auth === "required"'))!;
    assert.deepEqual(
      top.reads?.map((x) => x.name).sort(),
      ["auth", "session"],
    );
    assert.equal(top.reads?.find((x) => x.name === "auth")?.from, "auth of init");
  });

  await t.test("U7: a leading early-return guard is a `return` rule, reachable through the export", () => {
    const g = r.find((x) => x.fn === "canEdit")!;
    assert.equal(g.mode, "return");
    assert.equal(g.condition, "!role");
    assert.equal(g.effect, "return false");
    assert.equal(g.exported, true);
  });
});

test("U7: catchError is recorded with what it calls", () => {
  const r = rules(
    {
      "src/svc.ts": `
import { catchError } from "rxjs";
export class Svc {
  load() { return this.http.get("/x").pipe(catchError((e) => { this.snackBar.open("Failed"); return throwError(() => e); })); }
}
`,
    },
    "src/svc.ts",
  );
  const c = r.find((x) => x.mode === "catchError")!;
  assert.equal(c.condition, "the request errors");
  assert.match(c.effect, /this\.snackBar\.open\(…\)/);
  assert.match(c.effect, /throwError\(…\)/);
});
