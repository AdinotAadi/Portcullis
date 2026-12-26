/**
 * ngx-translate key resolution — turning `HOME.Modify` back into "Modify".
 *
 * WHY THE LANE DOES NOT WORK WITHOUT THIS
 * ---------------------------------------
 * 131 of the reference app's templates render their labels through `translate`,
 * so a button's text in source is `{{ 'HOME.Modify' | translate }}`. Read
 * literally, that string is what lands in the element's accessible name, and
 * every name-based locator in every packet then looks for a page containing the
 * text "HOME.Modify" — which no user ever sees. The test fails at runtime for a
 * reason invisible in the packet, which is the worst kind of failure this
 * pipeline can produce.
 *
 * Phase 2 reported such a name as **dynamic** rather than guessing. That was
 * honest and useless: 799 of 2,237 elements had no usable name at all.
 *
 * WHY IT READS EVERY BUNDLE, NOT THE CONVENTIONAL ONE
 * ---------------------------------------------------
 * The first version of this module took the first bundle it found at a
 * conventional path and stopped. On the reference app that was
 * `src/assets/i18n/en.json`, 343 strings — and it duly reported that **525 keys
 * used by templates were missing from the app's own English bundle**, which
 * read like a serious finding about the application.
 *
 * It was not. That app ships two bundles and picks between them at runtime:
 *
 *     new TranslateHttpLoader(http, environment.IsConvergedIdentityEnabled
 *       ? "./assets/i18nci/" : "./assets/i18n/", ".json")
 *
 * and `assets/i18nci/en.json` holds 2,321 strings including every key
 * "missing" from the other. The finding was an artefact of reading one file.
 *
 * So: **every** English bundle under the app is read and merged. Where two
 * bundles give a key DIFFERENT text, the visible label genuinely depends on a
 * build flag, and that key resolves to nothing rather than to one of the two —
 * a locator that is right in one configuration and wrong in the other is worse
 * than one that admits it does not know.
 *
 * WHAT IT STILL REFUSES TO DO
 * ---------------------------
 * Only a **literal** key is resolved. `{{ item.labelKey | translate }}` names a
 * key known only at runtime, and inventing one would put a plausible wrong
 * string into a locator — the original failure mode, with the added insult of
 * looking correct.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/** Flattened `HOME.Modify` -> `Modify`. */
export type Catalogue = Map<string, string>;

export interface LoadedCatalogue {
  /** Every bundle that was read, app-relative. */
  files: string[];
  catalogue: Catalogue;
  /** Keys whose text differs between bundles — deliberately NOT resolved. */
  conflicts: string[];
}

const DIR_HINT = /(^|[\\/])(i18n|i18nci|locales?|lang)[^\\/]*[\\/]/i;
const EN_FILE = /^en(-[A-Za-z]+)?\.json$/i;
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".git", "ui-graph-out"]);

/**
 * Every English bundle under the app.
 *
 * Found by walking rather than by a list of conventional paths, because the
 * conventional path is exactly what produced the wrong answer above. A bounded
 * walk over `src`/`assets`/`public` costs nothing and cannot miss a second
 * bundle a project happens to keep somewhere unusual.
 */
export function findCatalogueFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (EN_FILE.test(e.name) && DIR_HINT.test(full)) out.push(full);
    }
  };
  for (const d of ["src", "assets", "public"]) {
    const abs = path.join(root, d);
    if (fs.existsSync(abs)) walk(abs, 0);
  }
  return out.sort();
}

/** `{ HOME: { Modify: "Modify" } }` -> `HOME.Modify` -> `Modify`. */
export function flatten(obj: unknown, prefix = "", out: Catalogue = new Map()): Catalogue {
  if (obj === null || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out.set(key, v);
    else flatten(v, key, out);
  }
  return out;
}

/**
 * `prefer` (G16): the bundle directory the TARGET build runs — `i18n` or
 * `i18nci` on the reference app, chosen at runtime by
 * `environment.IsConvergedIdentityEnabled`. When set, a key whose text differs
 * between bundles resolves from that one instead of being dropped; the key is
 * still listed in `conflicts`, so the choice stays visible. Unset, a conflict
 * is resolved to nothing, as before — no bundle is ever picked by guess.
 */
export function loadCatalogue(root: string, prefer: string | null = null): LoadedCatalogue {
  const files = findCatalogueFiles(root);
  const catalogue: Catalogue = new Map();
  const conflicts = new Set<string>();
  const preferred: Catalogue = new Map();

  for (const f of files) {
    let flat: Catalogue;
    try {
      flat = flatten(JSON.parse(fs.readFileSync(f, "utf8")));
    } catch {
      continue;
    }
    const isPreferred = !!prefer && new RegExp(`[\\\\/]${prefer.replace(/[^\w-]/g, "")}[\\\\/]`, "i").test(f);
    for (const [k, v] of flat) {
      if (isPreferred) preferred.set(k, v);
      const seen = catalogue.get(k);
      if (seen === undefined) catalogue.set(k, v);
      else if (seen !== v) conflicts.add(k);
    }
  }
  for (const k of conflicts) {
    const pick = preferred.get(k);
    if (pick !== undefined) catalogue.set(k, pick);
    else catalogue.delete(k);
  }

  return {
    files: files.map((f) => path.relative(root, f).replace(/\\/g, "/")),
    catalogue,
    conflicts: [...conflicts],
  };
}

/**
 * `{{ 'HOME.Modify' | translate }}` -> `HOME.Modify`.
 *
 * Also matches the pipe-free expression form used in a bound attribute,
 * `[title]="'HOME.Modify' | translate"`, since once Angular strips the braces
 * the two are the same string.
 */
const LITERAL_KEY = /^\s*\{?\{?\s*['"]([A-Za-z0-9_.-]+)['"]\s*\|\s*translate\b[^}]*\}?\}?\s*$/;

/** The same, but anywhere inside a larger string, for mixed content. */
const INLINE_KEY = /\{\{\s*['"]([A-Za-z0-9_.-]+)['"]\s*\|\s*translate\b[^}]*\}\}/g;

export interface Resolution {
  /** The resolved text, or null when nothing could be resolved. */
  value: string | null;
  /** Literal keys that appeared but are in no bundle. */
  missing: string[];
  /** True when the expression names a key only known at runtime. */
  dynamic: boolean;
}

/**
 * Resolve an interpolation to the text a user will actually read.
 *
 * Mixed content resolves per key and keeps the literal parts, so
 * `Total: {{ 'HOME.Count' | translate }}` becomes `Total: Count` rather than
 * being abandoned because one part of it was dynamic.
 */
export function resolveI18n(expr: string, catalogue: Catalogue): Resolution {
  const missing: string[] = [];

  const whole = LITERAL_KEY.exec(expr);
  if (whole) {
    const hit = catalogue.get(whole[1]);
    if (hit !== undefined) return { value: hit, missing: [], dynamic: false };
    missing.push(whole[1]);
    return { value: null, missing, dynamic: false };
  }

  let sawKey = false;
  const replaced = expr.replace(INLINE_KEY, (_m, key: string) => {
    sawKey = true;
    const hit = catalogue.get(key);
    if (hit !== undefined) return hit;
    missing.push(key);
    return "";
  });
  if (!sawKey) return { value: null, missing: [], dynamic: true };

  // Anything still in braces is a runtime value, so the text is not fully known.
  if (/\{\{/.test(replaced)) return { value: null, missing, dynamic: true };

  const value = replaced.replace(/\s+/g, " ").trim();
  return { value: value || null, missing, dynamic: false };
}
