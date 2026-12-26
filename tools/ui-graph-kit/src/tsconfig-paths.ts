/**
 * tsconfig `paths` — one parser, one place.
 *
 * Decision 52: `AppNode.aliases` will eventually carry this on the graph
 * itself (scan-extensions §2.1). Until it does, every consumer reads this
 * module rather than keeping its own copy — `index.ts` to seed `ScanOptions`,
 * and the component/module backlog emitters to resolve a packet's alias-form
 * `import:` specifier at emission time (decision 33). Two implementations of
 * alias resolution means a specifier can verify in the emitter and fail in the
 * transcriber, which is exactly the producer/consumer split decision 33 closes.
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";

/** Config files that may carry `paths`, in read order. Later wins. */
const TSCONFIGS = ["tsconfig.json", "tsconfig.app.json"] as const;

/**
 * `@/*` -> `client/*` etc., read from tsconfig so the kit is portable across
 * apps that lay their source out differently.
 *
 * Returns alias prefix -> directory prefix, both with the trailing `/*`
 * stripped and the directory made root-relative:
 *   { "@": "client", "@shared": "shared" }
 */
export function detectAliases(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  // Solution-style setups keep `paths` in tsconfig.app.json, not the root file.
  for (const name of TSCONFIGS) {
    const p = path.join(root, name);
    if (!fs.existsSync(p)) continue;
    // tsconfig is JSONC. Regex comment-stripping mangles glob strings — the
    // `/*` inside `"@/*"` pairs with the `*/` inside `"server/**/*"` and eats
    // the paths block whole. TypeScript's own parser handles comments,
    // trailing commas and strings correctly, and it is already a dependency.
    const parsed = ts.parseConfigFileTextToJson(p, fs.readFileSync(p, "utf8"));
    const json = (parsed.config ?? {}) as {
      compilerOptions?: { paths?: Record<string, string[]>; baseUrl?: string };
    };
    const paths = json.compilerOptions?.paths ?? {};
    for (const [k, v] of Object.entries(paths)) {
      const alias = k.replace(/\/\*$/, "");
      out[alias] = String(v[0])
        .replace(/\/\*$/, "")
        .replace(/^\.\//, "");
    }

    // `baseUrl` without `paths` is a real alias scheme, and the dominant one in
    // Angular CLI projects: `baseUrl: "./"` makes `import … from "src/x/y"`
    // resolve from the project root. Reading only `paths` leaves every such
    // import unresolved, which silently empties the IMPORTS edge set and with
    // it every mock surface and cross-file type expansion.
    //
    // Register one alias per immediate subdirectory of the baseUrl, which is
    // what a bare-specifier import can actually name. An explicit `paths` entry
    // already written above wins.
    const baseUrl = json.compilerOptions?.baseUrl;
    if (typeof baseUrl === "string") {
      const baseRel = baseUrl.replace(/^\.\//, "").replace(/\/+$/, "");
      const baseAbs = path.join(root, baseRel);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(baseAbs, { withFileTypes: true });
      } catch {
        entries = [];
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name === "node_modules" || e.name.startsWith(".")) continue;
        if (out[e.name] !== undefined) continue;
        out[e.name] = baseRel ? `${baseRel}/${e.name}` : e.name;
      }
    }
  }
  return out;
}

/**
 * Resolve an alias-form module specifier (`@/components/Foo`) to an existing
 * file under `root`, or null when nothing matches.
 *
 * This is the emitter-side check decision 33 requires: an unresolvable
 * specifier is a **producer defect**, caught here at emission, never a
 * transcriber HALT. Longest alias first, so `@shared` is not shadowed by `@`.
 */
export function resolveAliasSpecifier(
  root: string,
  specifier: string,
  aliases: Record<string, string> = detectAliases(root),
): string | null {
  const byLongest = Object.keys(aliases).sort((a, b) => b.length - a.length);
  for (const alias of byLongest) {
    if (specifier !== alias && !specifier.startsWith(alias + "/")) continue;
    const rest = specifier.slice(alias.length).replace(/^\//, "");
    const base = path.join(root, aliases[alias], rest);
    for (const ext of ["", ".tsx", ".ts", "/index.tsx", "/index.ts"]) {
      const cand = base + ext;
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
  }
  return null;
}
