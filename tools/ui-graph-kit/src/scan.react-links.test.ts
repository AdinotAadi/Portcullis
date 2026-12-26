/**
 * React request links through service OBJECTS — the saas defect: 15 api nodes,
 * 0 TRIGGERS, 0 FETCHES_ON_MOUNT, because handlers call
 * `authService.forgotPassword(email)` and the resolver skipped member calls.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { Scanner } from "./scan.js";
import type { ElementNode, GraphNode } from "./types.js";

function scan(files: Record<string, string>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qalc-react-links-"));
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
  }).run() as unknown as { nodes: GraphNode[]; edges: { type: string; from: string; to: string }[] };
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* never fail on a leaked temp dir */
  }
  return out;
}

const FILES = {
  "src/lib/api.ts": `export async function apiRequest(path: string, init: { method?: string; body?: string } = {}) { return fetch(path, init); }\n`,
  "src/services/authService.ts": `
import { apiRequest } from "@/lib/api";
export const authService = {
  forgotPassword(email: string) { return apiRequest("/api/auth/forgot", { method: "POST", body: JSON.stringify({ email }) }); },
  getResumeState() { return apiRequest("/api/onboarding/resume-state"); },
};
`,
  "src/pages/ForgotPage.tsx": `
import { useEffect, useState } from "react";
import { authService } from "@/services/authService";
export function ForgotPage() {
  const [email, setEmail] = useState("");
  useEffect(() => { void authService.getResumeState(); }, []);
  const handleSubmit = async () => { await authService.forgotPassword(email); };
  return <button onClick={handleSubmit}>Send link</button>;
}
`,
};

test("React links through a service object", async (t) => {
  const { nodes, edges } = scan(FILES);
  const btn = nodes.find((n): n is ElementNode => n.type === "element" && n.name.value === "Send link")!;

  await t.test("a handler reaching `authService.forgotPassword` triggers that endpoint", () => {
    assert.deepEqual(btn.effects.api, ["api:POST:/api/auth/forgot"]);
    assert.ok(edges.some((e) => e.type === "TRIGGERS" && e.from === btn.id && e.to === "api:POST:/api/auth/forgot"));
  });

  await t.test("a useEffect reaching a service member is an on-mount fetch", () => {
    assert.ok(
      edges.some((e) => e.type === "FETCHES_ON_MOUNT" && /#ForgotPage$/.test(e.from) && e.to === "api:GET:/api/onboarding/resume-state"),
    );
  });
});
