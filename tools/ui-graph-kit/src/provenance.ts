/**
 * Content hashing for provenance — the single definition of what `graph-hash`
 * and `coverage-hash` mean.
 *
 * WHY THIS EXISTS (blocker N37)
 * ----------------------------
 * These hashes were `sha256` of the artefact FILE. Both `ui-graph.json` and the
 * coverage artefacts carry a generation timestamp, so two scans of byte-identical
 * source produced different hashes:
 *
 *     1bacea5f17ed3959…  →  d432e788a33a72bd…    # 593 apis / 1426 edges, identical
 *
 * Provenance exists so a reader can ask *was this spec derived from this graph*.
 * A hash that answers "no" for two identical graphs cannot answer that question,
 * and the only workable response to a mismatch becomes ignoring it — which is
 * how a provenance field stops being read at all. `packet-hash` already excludes
 * packet frontmatter for exactly this reason; this brings the artefact hashes
 * into line with it.
 *
 * WHAT IS HASHED
 * --------------
 *  - The parsed JSON, **canonicalised** (object keys sorted recursively), so the
 *    hash tracks content and not the order an emitter happened to write it in.
 *    Without that, reordering a field in `scan.ts` would invalidate every
 *    recorded hash without changing a single fact — the same defect one step
 *    removed.
 *  - Minus the top-level generation stamp. Top level only: a `generatedAt`
 *    nested inside a node would be content, and dropping it would be silent
 *    data loss.
 *
 * If the input will not parse as JSON, the raw bytes are hashed. A hash of
 * something unreadable is still a faithful hash of what is there.
 *
 * CHANGING THIS FILE INVALIDATES EVERY RECORDED HASH. The algorithm is
 * provenance itself; a silent change to it is indistinguishable from tampering.
 * Bump `HASH_ALGORITHM_VERSION` and say so in the register.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

/** Bump on any change to `canonicalize` or the drop lists. See the header. */
export const HASH_ALGORITHM_VERSION = 2;

/** Top-level keys excluded from an artefact's content hash. */
export const VOLATILE_KEYS: readonly string[] = [
  "generatedAt", // ui-graph.json, coverage.json (automation)
  "generated", // qa/unit-coverage.json, qa/component-coverage.json
];

/**
 * Recursively sort object keys so the serialisation depends on content alone.
 * Arrays keep their order — in a graph, order is content.
 */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value === null || typeof value !== "object") return value;
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src).sort()) out[k] = canonicalize(src[k]);
  return out;
}

/**
 * Hash an artefact's content, ignoring the top-level keys in `drop`.
 *
 * `input` may be the raw file text or an already-parsed object; both produce
 * the same hash, so a caller holding the object in memory need not re-serialise
 * it identically to how it was written.
 */
export function contentHash(
  input: string | Buffer | object,
  drop: readonly string[] = VOLATILE_KEYS,
): string {
  // A Buffer is `typeof object`, so without this it took the object branch and
  // hashed the canonicalised Buffer -- `{type:"Buffer",data:[...]}` -- rather
  // than the graph inside it. Stable, deterministic, and completely
  // meaningless: `coverage.ts` reads the graph with `readFileSync(path)` and no
  // encoding, so IT produced one `graph-hash` while `preflight.ts`, reading
  // with "utf8", produced another. Two values, one name, both looking correct.
  // (N50.)
  if (Buffer.isBuffer(input)) input = input.toString("utf8");

  let parsed: unknown;
  if (typeof input === "string") {
    try {
      parsed = JSON.parse(input);
    } catch {
      // Not JSON — hash the bytes. Better a hash of the unreadable thing than
      // a throw from a provenance field nobody asked to be load-bearing.
      return createHash("sha256").update(input, "utf8").digest("hex");
    }
  } else {
    parsed = input;
  }

  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>))
      if (!drop.includes(k)) rest[k] = v;
    parsed = rest;
  }

  return createHash("sha256").update(JSON.stringify(canonicalize(parsed)), "utf8").digest("hex");
}

/** `graph-hash` — the content of `ui-graph.json`, stable across rescans. */
export const graphContentHash = (input: string | Buffer | object): string => contentHash(input);

/** `coverage-hash` — the content of a coverage artefact, whichever lane wrote it. */
export const coverageContentHash = (input: string | Buffer | object): string => contentHash(input);

/**
 * sha256 of each test file's content, keyed by its root-relative path — the
 * exact file a run executed. Coverage credits a green result only to a file
 * whose content still hashes the same, so an amended test never inherits the
 * green of the version before it. A file that cannot be read is left out.
 */
export function testFileHashes(root: string, files: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) {
    const rel = f.replace(/\\/g, "/");
    try {
      out[rel] = createHash("sha256").update(fs.readFileSync(path.resolve(root, rel))).digest("hex");
    } catch {
      /* not on disk: no hash, so no claim either way */
    }
  }
  return out;
}
