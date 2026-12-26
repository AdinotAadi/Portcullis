/**
 * `ui:rehash` — the one-time migration recorded under gate 008
 * (`packet-hash-churn`): move a component test's header from
 * `packet-hash-version` 1 (or an unversioned lane-branch stamp) to the current
 * version, ONLY when it is proven that its packet changed outside the hashed
 * sections alone. A header already on the current version is never touched.
 * The tool is retired once every app's tests are migrated (contracts/gate-policy.md).
 *
 * WHY
 * ---
 * A component packet's `packet-hash` used to cover the whole body, including
 * sections that state no oracle for the split: §5.11 "Arrange facts" (grown by
 * every oracle pass), §5.7 coverage (flipped by promotion), §5.8 maintenance
 * context (added when a prior went stale), §5.1 mission (lists sibling split
 * ids) and §9 non-coverage (component-wide). Each move rejected every staged
 * and promoted test stamped with the older hash. The hash now covers only the
 * allowlisted sections (`HASHED_SECTIONS`, `componentPacketHash`,
 * source-answers.ts). Tests stamped before the change carry an older hash of
 * an OLDER packet; this tool moves the ones whose packet differs from today's
 * only outside the hashed sections, and no others.
 *
 * THE PROOF (per file) — two paths, in order
 * ------------------------------------------
 * The header names a packet and a packet-hash H.
 *  1. Take the packet body as it is on disk now and replace its §5.11 with the
 *     §5.11 rendered — by the real renderer, `renderSourceAnswers` — from the
 *     answers file truncated to each prefix of its `<!-- pass N … -->` blocks
 *     (pass 1 only, passes 1–2, …, the whole file), and with no §5.11 at all.
 *     If any reconstruction hashes to H under any definition it may have been stamped with (`legacyComponentReadings`), everything
 *     outside §5.11 is byte-identical to what the test was designed against.
 *  2. Old context cannot be rebuilt, so: find a revision in the packet's
 *     snapshot store (`qa/oracle-snapshots/<id>.json`) whose body hashes to H
 *     under any definition it may have been stamped with (`legacyComponentReadings`), and compare it with today's body section by
 *     section. Eligible only if every hashed section (normalised) is equal;
 *     a differing hashed section is named in the refusal.
 * Neither path proves it → refused with the reasons; maintenance lane.
 *
 * THE REWRITE
 * -----------
 * Only the provenance header's `packet-hash:` line changes (to the
 * new-definition hash of today's packet), and two lines are added directly
 * after it: ` *  packet-hash-version: 2` and
 * ` *  rehashed: <gate file basename> (<old hash, 12 chars>)`.
 * No other byte of the file is touched; the result is verified to reverse to
 * the original before it is written.
 *
 * CLI:
 *   npx tsx rehash.ts --root <app> --suite component --gate <decision.json>
 *                     [--config <yaml>] [--app <name>] [--out ui-graph-out]
 *                     [--dry-run] [--files <file> ...]
 *
 * Default scope: every `.staged.ts(x)` in the suite's staged dir and every
 * promoted `.spec.ts(x)` / `.test.ts(x)` in its dir (one level deep each).
 * Exit 0 unless an I/O or usage error stops it (2).
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { defaultConfigCandidates, parseYamlFile, resolveApp, type AppConfig } from "./preflight.js";
import {
  COMPONENT_PACKET_HASH_VERSION,
  frontmatterField,
  packetBodyReadings,
  parseProvenance,
  PACKET_DIR,
} from "./spec-guard.js";
import {
  arrangeFactsSection,
  componentPacketHash,
  legacyComponentReadings,
  HASHED_SECTIONS,
  hashedPacketText,
  locateArrangeFacts,
  normalizeHashedSection,
  packetSections,
  parseSourceAnswers,
  replaceArrangeFacts,
  type PacketSection,
} from "./source-answers.js";
import { readSnapshot } from "./maintenance.js";
import { readHumanDecision } from "./gate.js";

/** The gate decision key this migration is recorded under. */
export const REHASH_DECISION = "packet-hash-churn";

// ===========================================================================
// The proof
// ===========================================================================

/** One historical state of the answers file: a prefix of its pass blocks. */
export interface AnswersPrefix {
  label: string;
  raw: string;
}

const PASS_MARKER = /^<!--\s*pass\s+(\d+)\b[^\n]*-->[ \t]*\r?$/gm;

/**
 * Every state the answers file plausibly had before each later pass was
 * appended: the text before each `<!-- pass N … -->` marker (with and without
 * the `---` separator that precedes it, under each plausible trailing line
 * ending), and the whole file. Over-generating is safe — a candidate counts
 * only when its reconstruction reproduces the stamped sha256 exactly.
 */
export function answersPrefixes(raw: string): AnswersPrefix[] {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const out: AnswersPrefix[] = [];
  const seen = new Set<string>();
  const push = (label: string, text: string): void => {
    if (seen.has(text)) return;
    seen.add(text);
    out.push({ label, raw: text });
  };
  for (const m of raw.matchAll(PASS_MARKER)) {
    const n = Number(m[1]);
    const before = raw.slice(0, m.index).replace(/\s+$/, "");
    const bases = [before];
    if (/(^|\n)---$/.test(before)) bases.unshift(before.replace(/---$/, "").replace(/\s+$/, ""));
    const label = n <= 2 ? "pass 1 only" : `passes 1–${n - 1}`;
    for (const b of bases) for (const tail of [eol, "", eol + eol]) push(label, b + tail);
  }
  const passes = [...raw.matchAll(PASS_MARKER)].map((m) => Number(m[1]));
  push(passes.length ? `passes 1–${Math.max(...passes)} (whole file)` : "pass 1 (whole file)", raw);
  return out;
}

export type ProofResult =
  | { status: "unchanged"; reason: string; newHash: string }
  | { status: "eligible"; reason: string; newHash: string; matched: string }
  | { status: "refused"; reason: string };

/** A section's display name for a reason: `§5.4 Oracle inventory`. */
const nameOf = (s: PacketSection): string => (s.key ? `§${s.heading.replace(/^## /, "")}` : s.heading);

/**
 * Section-by-section comparison against the allowlist (`HASHED_SECTIONS`):
 * `hashed` names every allowlisted section whose normalised text differs, or
 * that is present on one side only (must be empty for a proof); `context`
 * names every other section that differs (reported, permitted).
 */
export function compareSections(before: string, after: string): { hashed: string[]; context: string[] } {
  const keep = new Set<string>(HASHED_SECTIONS);
  const A = packetSections(before);
  const B = packetSections(after);
  const byKey = (xs: PacketSection[]) => {
    const m = new Map<string, PacketSection>();
    for (const x of xs) m.set(x.key ?? x.heading, x);
    return m;
  };
  const a = byKey(A);
  const b = byKey(B);
  const hashed: string[] = [];
  const context: string[] = [];
  for (const k of [...new Set([...b.keys(), ...a.keys()])]) {
    const x = a.get(k);
    const y = b.get(k);
    const s = (y ?? x)!;
    if (s.key && keep.has(s.key)) {
      const nx = x ? normalizeHashedSection(s.key, x.text) : null;
      const ny = y ? normalizeHashedSection(s.key, y.text) : null;
      if (nx !== ny) hashed.push(`${nameOf(s)}${!x ? " (added)" : !y ? " (removed)" : ""}`);
    } else if (x?.text !== y?.text) context.push(`${nameOf(s)}${!x ? " (added)" : !y ? " (removed)" : ""}`);
  }
  if (!hashed.length && hashedPacketText(before) !== hashedPacketText(after)) hashed.push("(order of the hashed sections)");
  return { hashed, context };
}

/** A stored packet revision (snapshot store) — only what the proof reads. */
export interface StoredRevision {
  packetHash: string;
  body: string;
}

/**
 * Prove — or fail to prove — that a test stamped with `stamped` was designed
 * against a packet that differs from `packetText` only outside the hashed
 * sections (`HASHED_SECTIONS`). Two paths, in order:
 *
 *  1. §5.11 reconstruction from `answers` (the raw source-answers file and
 *     the id it is named by): today's body with each historical §5.11
 *     reproduces the stamp under any definition it may have been stamped with (`legacyComponentReadings`).
 *  2. A stored revision (`revisions`, the snapshot store) whose body hashes
 *     to the stamp under any definition it may have been stamped with (`legacyComponentReadings`), and whose hashed sections,
 *     compared one by one (normalised), all equal today's. A differing
 *     hashed section is named in the refusal.
 */
export function proveContextOnly(
  packetText: string,
  stamped: string,
  answers: { raw: string; id: string } | null,
  revisions: StoredRevision[] = [],
  stampedVersion: number | null = null,
): ProofResult {
  const readings = packetBodyReadings(packetText);
  const body = readings[readings.length - 1]; // heading-stripped: what the emitter hashes
  const newHash = componentPacketHash(body);
  const short = stamped.slice(0, 12);
  // A version-2 header is already on today's definition: either it matches, or
  // the packet really changed — a design question, never a re-stamp.
  if ((stampedVersion ?? 1) >= COMPONENT_PACKET_HASH_VERSION)
    return stamped === newHash
      ? { status: "unchanged", reason: `header already carries the packet-hash-version ${COMPONENT_PACKET_HASH_VERSION} hash of the packet on disk`, newHash }
      : { status: "refused", reason: `header is on packet-hash-version ${COMPONENT_PACKET_HASH_VERSION} and its hash ${short} does not match the packet: the packet changed — maintenance lane` };
  // Stamped by the lane-branch emitter with today's definition but no version
  // line: the hash is right, the header only needs its version stated.
  if (stamped === newHash)
    return {
      status: "eligible",
      reason: `header carries the current-definition hash but no packet-hash-version line; it reads as version 1`,
      newHash,
      matched: "current definition, version line missing",
    };

  // Path 1 — §5.11 reconstruction.
  const labels: string[] = [];
  if (locateArrangeFacts(body) && answers) {
    // Each historical answers state, rendered both ways the section has been
    // emitted: today's renderer and the lane-branch one (no answer hashes).
    const candidates: { label: string; section: string }[] = [
      ...answersPrefixes(answers.raw).flatMap((p) => {
        const sa = parseSourceAnswers(p.raw, answers.id);
        return [
          { label: p.label, section: arrangeFactsSection(sa) },
          { label: p.label, section: arrangeFactsSection(sa, "5.11", true) },
        ];
      }),
      { label: "no §5.11", section: "" },
    ];
    for (const c of candidates)
      for (const b of readings)
        if (legacyComponentReadings(replaceArrangeFacts(b, c.section)).includes(stamped))
          return {
            status: "eligible",
            reason: `§5.11-only change proven: the packet with §5.11 = ${c.label} reproduces ${short}`,
            newHash,
            matched: c.label,
          };
    labels.push(...new Set(candidates.map((c) => c.label)));
  }

  // Path 2 — a stored revision, compared section by section.
  const rev = revisions.find((r) => legacyComponentReadings(r.body).includes(stamped));
  let why2: string;
  if (rev) {
    const d = compareSections(rev.body, body);
    if (!d.hashed.length)
      return {
        status: "eligible",
        reason: `context-only change proven: stored revision ${rev.packetHash.slice(0, 12)} reproduces ${short}; no hashed section differs (context that did: ${d.context.join(", ") || "none"})`,
        newHash,
        matched: `revision ${rev.packetHash.slice(0, 12)}`,
      };
    why2 = `stored revision ${rev.packetHash.slice(0, 12)} reproduces ${short} but hashed section(s) differ: ${d.hashed.join(", ")}`;
  } else why2 = `no stored revision (${revisions.length} on file) hashes to ${short}`;

  const why1 = !locateArrangeFacts(body)
    ? "the packet on disk has no §5.11 to reconstruct"
    : !answers
      ? "the source-answers file is not on disk"
      : `no §5.11 reconstruction (${labels.join("; ")}) reproduces ${short}`;
  return { status: "refused", reason: `${why1}; ${why2} — maintenance lane` };
}

// ===========================================================================
// The rewrite
// ===========================================================================

const PROVENANCE_BLOCK = /qalc-provenance([\s\S]{0,2000}?)\*\//;

/**
 * The file with its provenance `packet-hash:` value replaced, and two lines
 * inserted directly after it: `packet-hash-version: <current>` and
 * `rehashed: <gate> (<old hash>)`. Null when the header has no `packet-hash:`
 * line carrying `oldHash` followed by a line ending, or already states a
 * `packet-hash-version` (only unversioned headers are migrated). Verified to
 * reverse exactly.
 */
export function restampHeader(src: string, oldHash: string, newHash: string, gateBase: string): string | null {
  const block = PROVENANCE_BLOCK.exec(src);
  if (!block) return null;
  const from = block.index;
  const to = block.index + block[0].length;
  const line = /^([^\S\r\n]*\*?[^\S\r\n]*packet-hash[^\S\r\n]*:[^\S\r\n]*)([0-9a-f]{8,64})([^\S\r\n]*)(\r?\n)/m;
  const region = src.slice(from, to);
  if (/packet-hash-version\s*:/.test(region)) return null;
  const m = line.exec(region);
  if (!m || m[2] !== oldHash) return null;
  const at = from + m.index;
  const eol = m[4];
  const before = src.slice(0, at);
  const oldLine = m[0];
  const newLine = `${m[1]}${newHash}${m[3]}${eol}`;
  const added =
    ` *  packet-hash-version: ${COMPONENT_PACKET_HASH_VERSION}${eol}` +
    ` *  rehashed: ${gateBase} (${oldHash.slice(0, 12)})${eol}`;
  const after = src.slice(at + oldLine.length);
  const out = before + newLine + added + after;
  // Reverse it: only the hash line changes and the two added lines are new.
  if (before + oldLine + after !== src) return null;
  if (out.slice(0, before.length) !== before || out.slice(before.length + newLine.length + added.length) !== after) return null;
  const prov = parseProvenance(out);
  if (prov.packetHash !== newHash || prov.packetHashVersion !== COMPONENT_PACKET_HASH_VERSION) return null;
  return out;
}

// ===========================================================================
// Scope and run
// ===========================================================================

export interface RehashLine {
  file: string;
  status: "eligible" | "re-stamped" | "refused" | "unchanged" | "skipped";
  reason: string;
}

export interface RehashOptions {
  root: string;
  qaOut: string;
  files: string[];
  gateFile: string;
  dryRun: boolean;
}

/** The answers file a packet's §5.11 was rendered from: its frontmatter, else the packet / split-of ids. */
function answersFor(qaDir: string, packetText: string, packet: string): { raw: string; id: string } | null {
  const fm = frontmatterField(packetText, "source-answers");
  const named = fm ? /file:\s*"([^"]+)"/.exec(fm)?.[1] ?? null : null;
  const ids = named ? [path.basename(named, ".md")] : [packet, frontmatterField(packetText, "split-of")];
  for (const id of ids) {
    if (!id) continue;
    const f = path.join(qaDir, "source-answers", `${id}.md`);
    if (fs.existsSync(f)) return { raw: fs.readFileSync(f, "utf8"), id };
  }
  return null;
}

/** Run the migration over `opts.files`. Throws on an I/O error. */
export function runRehash(opts: RehashOptions): RehashLine[] {
  const gateBase = path.basename(opts.gateFile);
  const qaDir = path.join(opts.qaOut, "qa");
  const out: RehashLine[] = [];
  for (const f of opts.files) {
    const abs = path.resolve(opts.root, f);
    const rel = path.relative(opts.root, abs).replace(/\\/g, "/");
    const line = (status: RehashLine["status"], reason: string) => out.push({ file: rel, status, reason });
    if (!fs.existsSync(abs)) {
      line("refused", "file not on disk");
      continue;
    }
    const src = fs.readFileSync(abs, "utf8");
    const prov = parseProvenance(src);
    if (!prov.hasProvenance || !prov.packet) {
      line("skipped", "no qalc-provenance header naming a packet");
      continue;
    }
    if (prov.suite && prov.suite !== "component") {
      line("skipped", `header says suite ${prov.suite}, not component`);
      continue;
    }
    if (!prov.packetHash) {
      line("refused", "header has no packet-hash");
      continue;
    }
    const packetFile = path.join(opts.qaOut, PACKET_DIR.component, `${prov.packet}.md`);
    if (!fs.existsSync(packetFile)) {
      line("refused", `packet ${prov.packet} is not on disk`);
      continue;
    }
    const packetText = fs.readFileSync(packetFile, "utf8");
    const store = readSnapshot(opts.qaOut, prov.packet);
    const proof = proveContextOnly(
      packetText,
      prov.packetHash,
      answersFor(qaDir, packetText, prov.packet),
      store?.revisions ?? [],
      prov.packetHashVersion,
    );
    if (proof.status !== "eligible") {
      line(proof.status, proof.reason);
      continue;
    }
    const next = restampHeader(src, prov.packetHash, proof.newHash, gateBase);
    if (next === null) {
      line("refused", "eligible, but the provenance header's packet-hash line could not be rewritten in place");
      continue;
    }
    const to = `${prov.packetHash.slice(0, 12)} → ${proof.newHash.slice(0, 12)}`;
    if (opts.dryRun) {
      line("eligible", `${proof.reason}; would re-stamp ${to}`);
      continue;
    }
    fs.writeFileSync(abs, next, "utf8");
    line("re-stamped", `${proof.reason}; ${to}`);
  }
  return out;
}

/** Default scope: staged `.staged.ts(x)` and promoted `.spec/.test.ts(x)`, one level deep each. */
export function defaultScope(root: string, dir: string, staged: string): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const take = (d: string, re: RegExp): void => {
    const abs = path.resolve(root, d);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return;
    for (const f of fs.readdirSync(abs).sort()) {
      const p = path.join(abs, f);
      const key = path.resolve(p).toLowerCase();
      if (!re.test(f) || seen.has(key) || !fs.statSync(p).isFile()) continue;
      seen.add(key);
      files.push(path.relative(root, p).replace(/\\/g, "/"));
    }
  };
  take(staged, /\.staged\.tsx?$/);
  take(dir, /\.(spec|test)\.tsx?$/);
  return files;
}

// ===========================================================================
// CLI
// ===========================================================================

const arg = (name: string, dflt: string | null): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : dflt;
};

function argList(name: string): string[] {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return [];
  const out: string[] = [];
  for (let j = i + 1; j < process.argv.length && !process.argv[j].startsWith("--"); j++) out.push(process.argv[j]);
  return out;
}

const samePath = (a: string, b: string): boolean =>
  process.platform === "win32" ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);

/** The app for `root`: `--app` when given, else the only app, else the one whose `root:` is this root. */
function appFor(configPath: string, appKey: string | null, root: string): AppConfig | { error: string } {
  const config = parseYamlFile(configPath);
  if (appKey) return resolveApp(config, appKey);
  const only = resolveApp(config);
  if (!("error" in only)) return only;
  const apps = (config && typeof config === "object" ? (config as Record<string, unknown>)["apps"] : null) as Record<string, unknown> | null;
  for (const name of Object.keys(apps ?? {})) {
    const a = resolveApp(config, name);
    if (!("error" in a) && a.root && samePath(a.root, root)) return a;
  }
  return { error: `${only.error}; and no app in ${configPath} has root ${root} — pass --app` };
}

export function main(): number {
  const root = path.resolve(arg("root", process.cwd())!);
  const suite = arg("suite", null);
  const gate = arg("gate", null);
  const dryRun = process.argv.includes("--dry-run");
  const qaOut = path.resolve(root, arg("out", "ui-graph-out")!);
  const tag = "[ui:rehash]";

  if (suite !== "component") {
    console.error(`${tag} --suite component is required (the §5.11 exclusion applies to component packets only)`);
    return 2;
  }
  if (!gate) {
    console.error(`${tag} --gate <decision.json> is required — the migration is recorded under a human gate`);
    return 2;
  }
  const gateFile = path.resolve(root, gate);
  // Only a human approval of THIS gate authorises a re-stamp.
  const decision = readHumanDecision(gateFile, REHASH_DECISION);
  if (!decision.ok) {
    console.error(`${tag} ${decision.reason} — nothing authorises a re-stamp`);
    return 2;
  }

  let files = argList("files");
  if (!files.length) {
    const configArg = arg("config", null);
    const candidates = configArg ? [path.resolve(configArg)] : defaultConfigCandidates(root);
    const configPath = candidates.find((c) => fs.existsSync(c));
    if (!configPath) {
      console.error(`${tag} no qa-pipeline.config.yaml found (looked in: ${candidates.join(", ")}) — pass --config, or name the files with --files`);
      return 2;
    }
    const app = appFor(configPath, arg("app", null), root);
    if ("error" in app) {
      console.error(`${tag} ${app.error}`);
      return 2;
    }
    const sc = app.suites?.["component"] ?? {};
    const dir = typeof sc["dir"] === "string" ? sc["dir"] : "";
    const staged = typeof sc["staged"] === "string" ? sc["staged"] : "";
    if (!dir || !staged) {
      console.error(`${tag} app ${app.name} has no component dir/staged in ${configPath}`);
      return 2;
    }
    files = defaultScope(root, dir, staged);
  }

  let lines: RehashLine[];
  try {
    lines = runRehash({ root, qaOut, files, gateFile, dryRun });
  } catch (e) {
    console.error(`${tag} I/O error: ${(e as Error).message}`);
    return 1;
  }
  const w = Math.max(10, ...lines.map((l) => l.status.length));
  for (const l of lines) console.log(`${l.status.padEnd(w)}  ${l.file} — ${l.reason}`);
  const count = (s: RehashLine["status"]) => lines.filter((l) => l.status === s).length;
  console.log(
    `${tag} ${dryRun ? "DRY RUN — nothing written. " : ""}${lines.length} file(s): ` +
      `${count(dryRun ? "eligible" : "re-stamped")} ${dryRun ? "eligible" : "re-stamped"}, ${count("refused")} refused, ` +
      `${count("unchanged")} unchanged, ${count("skipped")} skipped · gate ${path.basename(gateFile)}`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
