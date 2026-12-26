/**
 * Phase 0 gate. Deletes the artefact first, so a crashed scan cannot pass by
 * leaving yesterday's file on disk — which it very nearly did.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.argv[2];
const app = process.argv[3];
const expected = process.argv[4] ?? null;
const graph = path.join(root, "ui-graph-out", "ui-graph.json");

fs.rmSync(graph, { force: true });
if (fs.existsSync(graph)) throw new Error("could not remove the previous graph");

const r = spawnSync(
  "npx",
  ["tsx", "scripts/ui-graph/index.ts", "--config", "D:/tools/qalc/qa-pipeline.config.yaml", "--app", app],
  { cwd: root, encoding: "utf8", shell: true },
);
const out = (r.stdout ?? "") + (r.stderr ?? "");
const stats = /\[ui-graph\] (\{.*\})/.exec(out);
console.log("stats  :", stats ? stats[1] : "(none)");

if (r.status !== 0) {
  console.log(out.split(/\r?\n/).filter((l) => /Error|error/.test(l)).slice(0, 6).join("\n"));
  throw new Error(`scan exited ${r.status} — the gate cannot be evaluated`);
}
if (!fs.existsSync(graph)) throw new Error("scan exited 0 but wrote no graph");

const stat = fs.statSync(graph);
const ageMs = Date.now() - stat.mtimeMs;
if (ageMs > 120000) throw new Error(`graph is ${Math.round(ageMs / 1000)}s old — this run did not write it`);

const j = JSON.parse(fs.readFileSync(graph, "utf8"));
const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === "object"
      ? Object.keys(v).sort().reduce((o, k) => ((o[k] = canon(v[k])), o), {})
      : v;
const { generatedAt, ...rest } = j;
const h = createHash("sha256").update(JSON.stringify(canon(rest))).digest("hex");

console.log("hash   :", h);
if (expected) {
  console.log("baseline:", expected);
  console.log(h === expected ? "*** IDENTICAL — gate PASSED ***" : "*** DIFFERS — gate FAILED ***");
  if (h !== expected) process.exitCode = 1;
}
