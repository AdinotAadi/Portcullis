/**
 * ui:provision — runs the app's declared PROVISIONERS: small browser scripts
 * that create or fetch credentials which only exist inside the application UI
 * (a generated API key, a template shortcode, an integration secret shown
 * once). Runs after preflight green, before any test executes.
 *
 *   npx tsx scripts/ui-graph/provision.ts --root . --config <qa-pipeline.yaml>
 *                                         --app <name> [--json]
 *
 * Config (per app):
 *   provisioners:
 *     - name: ci-api-key
 *       script: e2e/qalc/provision/ci-api-key.ts   # app-root relative
 *       exports: [E2E_ADMIN_CI_API_KEY]
 *       optional: false
 *
 * Provisioner contract (see templates/provisioner.example.ts):
 *   - runs under tsx with the app's node_modules (playwright available);
 *   - receives E2E_BASE_URL + the role env vars already in the environment;
 *   - MUST be idempotent — it re-runs on every pipeline entry, like preflight;
 *   - emits each captured value as a line on stdout:  QALC_EXPORT NAME=value
 *
 * Values are NEVER written to disk by this script: the JSON report carries
 * them on stdout for the calling process to hold in memory and inject into
 * the test run's environment (gate-policy §5.6). Human-readable output prints
 * names only.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export interface ProvisionerSpec {
  name: string;
  script: string;
  exports: string[];
  optional: boolean;
}

export interface ProvisionerResult {
  name: string;
  script: string;
  status: "ok" | "failed" | "skipped";
  detail: string;
  /** Captured NAME=value pairs — stdout/JSON only, never persisted. */
  exports: Record<string, string>;
  missingExports: string[];
  durationMs: number;
}

const EXPORT_RE = /^QALC_EXPORT\s+([A-Z][A-Z0-9_]*)=(.*)$/;

/** Parse `provisioners:` for one app out of an already-parsed config mapping. */
export function provisionersOf(appNode: unknown): ProvisionerSpec[] {
  if (!appNode || typeof appNode !== "object") return [];
  const raw = (appNode as Record<string, unknown>)["provisioners"];
  if (!Array.isArray(raw)) return [];
  const out: ProvisionerSpec[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const m = p as Record<string, unknown>;
    const name = typeof m["name"] === "string" ? m["name"] : null;
    const script = typeof m["script"] === "string" ? m["script"] : null;
    const exports = Array.isArray(m["exports"]) ? m["exports"].map(String) : [];
    if (!name || !script) continue;
    out.push({ name, script, exports, optional: m["optional"] === true });
  }
  return out;
}

export function runProvisioner(
  root: string,
  spec: ProvisionerSpec,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
): ProvisionerResult {
  const started = Date.now();
  const scriptAbs = path.resolve(root, spec.script);
  if (!fs.existsSync(scriptAbs))
    return {
      name: spec.name,
      script: spec.script,
      status: spec.optional ? "skipped" : "failed",
      detail: `script not found: ${spec.script}`,
      exports: {},
      missingExports: spec.exports,
      durationMs: 0,
    };

  // Already satisfied — every export present in the inherited environment.
  const preSatisfied = spec.exports.length > 0 && spec.exports.every((e) => (env[e] ?? "").trim());
  if (preSatisfied)
    return {
      name: spec.name,
      script: spec.script,
      status: "ok",
      detail: "all exports already present in the environment — not re-run",
      exports: {},
      missingExports: [],
      durationMs: 0,
    };

  const tsxBin = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
  const launcher = fs.existsSync(tsxBin)
    ? { cmd: tsxBin, args: [scriptAbs], shell: true }
    : { cmd: process.execPath, args: [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), scriptAbs], shell: false };

  const proc = spawnSync(launcher.cmd, launcher.args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    shell: launcher.shell,
  });

  const captured: Record<string, string> = {};
  for (const line of (proc.stdout ?? "").split(/\r?\n/)) {
    const m = EXPORT_RE.exec(line.trim());
    if (m) captured[m[1]] = m[2];
  }
  const missing = spec.exports.filter((e) => !(captured[e] ?? "").trim());
  const failed = proc.status !== 0 || missing.length > 0;
  const stderrTail = (proc.stderr ?? "").trim().split(/\r?\n/).slice(-3).join(" | ");

  return {
    name: spec.name,
    script: spec.script,
    status: failed ? (spec.optional ? "skipped" : "failed") : "ok",
    detail: failed
      ? `exit ${proc.status}${missing.length ? `; missing exports: ${missing.join(", ")}` : ""}${stderrTail ? ` — ${stderrTail}` : ""}`
      : `captured ${Object.keys(captured).length} export(s): ${Object.keys(captured).join(", ")}`,
    exports: captured,
    missingExports: missing,
    durationMs: Date.now() - started,
  };
}

export function runAll(
  root: string,
  specs: ProvisionerSpec[],
  env: NodeJS.ProcessEnv = process.env,
): { results: ProvisionerResult[]; env: Record<string, string>; ok: boolean } {
  const merged: Record<string, string> = {};
  const results: ProvisionerResult[] = [];
  for (const spec of specs) {
    // Later provisioners see earlier ones' exports (a shortcode may need the
    // template id captured just before it).
    const r = runProvisioner(root, spec, { ...env, ...merged });
    results.push(r);
    Object.assign(merged, r.exports);
  }
  return { results, env: merged, ok: results.every((r) => r.status !== "failed") };
}

// --- CLI -------------------------------------------------------------------

function arg(name: string, fallback: string | null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url.toLowerCase() === pathToFileURL(path.resolve(entry)).href.toLowerCase();
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void (async () => {
    const root = path.resolve(arg("root", null) ?? process.cwd());
    const configPath = arg("config", null);
    const appName = arg("app", null);
    const json = process.argv.includes("--json");

    if (!configPath || !fs.existsSync(configPath)) {
      console.error(`[provision] --config <qa-pipeline.config.yaml> is required`);
      process.exit(2);
    }
    // The YAML reader + app resolution live in preflight (single parser rule).
    const pf = await import("./preflight.js");
    const parsed = pf.parseYamlFile(configPath);
    const appNode = pf.appNodeOf(parsed, appName);
    const specs = provisionersOf(appNode);

    if (!specs.length) {
      if (json) console.log(JSON.stringify({ results: [], env: {}, ok: true }));
      else console.log(`[provision] no provisioners declared for this app — nothing to do`);
      process.exit(0);
    }

    // Cross-app context: a user-app provisioner may need to drive admin.
    const baseEnv = { ...process.env, ...pf.crossAppEnv(parsed) };
    const { results, env, ok } = runAll(root, specs, baseEnv);
    if (json) {
      // Values ride stdout ONLY — the caller holds them in memory.
      console.log(JSON.stringify({ results: results.map((r) => ({ ...r, exports: r.exports })), env, ok }));
    } else {
      for (const r of results)
        console.log(
          `[provision] ${r.status.toUpperCase().padEnd(7)} ${r.name} — ${r.status === "ok" && Object.keys(r.exports).length ? `exports: ${Object.keys(r.exports).join(", ")}` : r.detail} (${r.durationMs}ms)`,
        );
      console.log(`[provision] ${ok ? "OK" : "FAILED"} — values are in-memory only, never written to disk`);
    }
    process.exit(ok ? 0 : 1);
  })();
}
