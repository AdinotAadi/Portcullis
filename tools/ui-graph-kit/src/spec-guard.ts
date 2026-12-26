/**
 * Pre-execution guard — what every runner checks before it spawns a test
 * engine (BLOCKERS N16 / N17 / N21; shared gaps S3, S4, S5).
 *
 * WHY THIS EXISTS
 * ---------------
 * The packet contracts promise that "before execution, the runner validates the
 * header against the run state's packet-hash and graph-hash and FAILS the stage
 * on a mismatch" (component-packet §6, module-packet §6, target-packet §6).
 * Nothing implemented it. A spec designed against yesterday's packet sat on
 * disk undetected (N16), and hand-typed hashes were accepted as provenance
 * (N34). A provenance header nobody checks is decoration.
 *
 * The runners (`vitest-run.ts`, `karma-run.ts`, `run.ts`) call
 * `runPreExecGuards` with the files they were asked to run. A `fail` finding
 * stops the run before the engine starts (exit 2, `results.json` still
 * written); a `warn` finding is recorded and the run proceeds.
 *
 * WHAT IS CHECKED, PER FILE
 * -------------------------
 *  1. The file carries a `qalc-provenance` header naming its packet.  (fail)
 *  2. That packet exists on disk.                                      (fail)
 *  3. The header's `packet-hash` equals the hash of the packet body
 *     AS IT IS ON DISK NOW — recomputed, never read from the packet's own
 *     frontmatter, so a fabricated or stale frontmatter hash cannot vouch
 *     for itself (N34).                                                (fail)
 *  4. Every `contract: <slug>@<hash>` line in the header matches the current
 *     `qa/api-contracts/<slug>.md` `contract-hash`.                    (fail)
 *  5. The header's `graph-hash` equals the current graph. When it does not
 *     but check 3 passed, the graph moved without changing anything this
 *     packet states — the spec is still derived from the current packet, so
 *     this is recorded, not fatal.                                     (warn)
 *  6. The spec document's `open-questions` equals the literal number of rows
 *     in its question queue, advisory included (component-packet §5.9
 *     rule 7; N17).                                                    (fail)
 *  7. The assertion lint (`assert-lint.ts`) finds nothing.             (fail)
 *
 * WHERE THINGS LIVE (relative to `qaOut`, default `<root>/ui-graph-out`)
 *   graph      ui-graph.json
 *   packets    qa/packets (automation) · qa/module-packets (unit) · qa/component-packets (component)
 *   specs      qa/test-specs (automation, unit) · qa/component-specs (component)
 *   contracts  qa/api-contracts/<slug>.md
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { graphContentHash } from "./provenance.js";
import { lintAssertions, type LintSuite } from "./assert-lint.js";
import { automationPacketHash, componentPacketHash, modulePacketHash, parseSourceAnswers } from "./source-answers.js";

export type GuardSuite = LintSuite;

export interface GuardFinding {
  file: string;
  check:
    | "provenance"
    | "suite-mismatch"
    | "packet-missing"
    | "packet-hash"
    | "contract-hash"
    | "graph-hash"
    | "open-questions"
    | "source-answers"
    | "assert-lint";
  severity: "fail" | "warn";
  message: string;
}

export interface ProvenanceHeader {
  packet: string | null;
  packetHash: string | null;
  graphHash: string | null;
  specVersion: number | null;
  /**
   * `packet-hash-version:` — which component hash definition `packetHash` was
   * taken under (`COMPONENT_PACKET_HASH_VERSION`). Null when the header states
   * none, which reads as version 1.
   */
  packetHashVersion: number | null;
  /** `suite:` when the header states one (the unit contract does). */
  suite: string | null;
  /** `contract: <slug>@<hash>` lines — the backend contracts the spec was designed against. */
  contracts: { slug: string; hash: string }[];
  /** `source-answer: Q<n>@<hash>` lines — the §5.11 answers the test was arranged from. */
  sourceAnswers: { id: string; hash: string }[];
  hasProvenance: boolean;
}

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

const PROVENANCE_RE = /qalc-provenance([\s\S]{0,2000}?)\*\//;

/**
 * Read the `qalc-provenance` header a generated test must carry (§6 of every
 * packet contract). The component contract names the packet `spec:`; the unit
 * and automation contracts name it `packet:` — both are accepted.
 */
export function parseProvenance(source: string): ProvenanceHeader {
  const m = PROVENANCE_RE.exec(source);
  if (!m)
    return {
      packet: null,
      packetHash: null,
      graphHash: null,
      specVersion: null,
      packetHashVersion: null,
      suite: null,
      contracts: [],
      sourceAnswers: [],
      hasProvenance: false,
    };
  const field = (name: string): string | null => {
    const f = new RegExp(`(?:^|[\\s*])${name}\\s*:\\s*([^\\s*]+)`).exec(m[1]);
    return f ? f[1].trim() : null;
  };
  const version = field("spec-version");
  const hashVersion = field("packet-hash-version");
  const contracts: { slug: string; hash: string }[] = [];
  for (const c of m[1].matchAll(/(?:^|[\s*])contract\s*:\s*([^\s*@]+)@([0-9a-f]{8,64})/g))
    contracts.push({ slug: c[1], hash: c[2] });
  const sourceAnswers: { id: string; hash: string }[] = [];
  for (const a of m[1].matchAll(/(?:^|[\s*])source-answer\s*:\s*(Q\d+)@([0-9a-f]{16})\b/g))
    sourceAnswers.push({ id: a[1], hash: a[2] });
  return {
    packet: field("packet") ?? field("spec"),
    packetHash: field("packet-hash"),
    graphHash: field("graph-hash"),
    specVersion: version && /^\d+$/.test(version) ? Number(version) : null,
    packetHashVersion: hashVersion && /^\d+$/.test(hashVersion) ? Number(hashVersion) : null,
    suite: field("suite"),
    contracts,
    sourceAnswers,
    hasProvenance: true,
  };
}

// ===========================================================================
// §5.11 arrange facts — what a spec and a test may do with them
// ===========================================================================

/**
 * The sections of a test-spec that state assertions: the test list (both
 * suites) and the unit spec's per-rule coverage. Each runs from its heading to
 * the next heading of the same or a higher level.
 */
function assertionSections(specText: string): string[] {
  const lines = specText.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (!h || !/\b(test list|per-rule coverage)\b/i.test(h[2])) continue;
    const level = h[1].length;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const n = /^(#{1,6})\s/.exec(lines[j]);
      if (n && n[1].length <= level) break;
      body.push(lines[j]);
    }
    out.push(body.join("\n"));
  }
  return out;
}

/**
 * Spec-level §5.11 rules, checkable before Gate B (`ui:spec-check`) and again
 * before execution:
 *
 *  - no assertion section (test list, per-rule coverage) cites §5.11 — an
 *    answer read from application source is an ARRANGE fact, never an oracle;
 *  - the `§5.11 Qn` the spec cites and the `source-answers:` list in its
 *    frontmatter name the same answers, so every answer used is hash-tracked.
 *
 * Returns one message per violation; empty when the spec is clean.
 */
export function specSourceAnswerFindings(specText: string): string[] {
  const out: string[] = [];
  for (const s of assertionSections(specText))
    for (const m of s.matchAll(/§\s*5\.11(?:\s+(Q\d+))?/g))
      out.push(
        `an assertion section cites §5.11${m[1] ? ` ${m[1]}` : ""} — §5.11 facts are for ARRANGE only; an assertion cites §5.4 alone (component-packet §5.11).`,
      );
  const cited = new Set([...specText.matchAll(/§\s*5\.11\s+(Q\d+)\b/g)].map((m) => m[1]));
  const listed = new Set(
    [...(frontmatterField(specText, "source-answers") ?? "").matchAll(/\b(Q\d+)@[0-9a-f]{16}\b/g)].map((m) => m[1]),
  );
  for (const q of [...cited].sort()) if (!listed.has(q)) out.push(`cites §5.11 ${q} but its frontmatter \`source-answers:\` does not list ${q}@<hash> — copy it from the packet's §5.11.`);
  for (const q of [...listed].sort()) if (!cited.has(q)) out.push(`frontmatter \`source-answers:\` lists ${q}, which the spec never cites — remove it, or cite it where it is used.`);
  return [...new Set(out)];
}

/**
 * Test-level §5.11 rule: every `source-answer: Qn@hash` in a test header must
 * still be answered, with the same text, in the answers file its packet names.
 * A changed answer means the arrange step was built on a fact that moved.
 */
export function headerSourceAnswerFindings(prov: ProvenanceHeader, packetText: string, qaOut: string): string[] {
  if (!prov.sourceAnswers.length) return [];
  const fm = frontmatterField(packetText, "source-answers");
  const file = fm ? /file:\s*"([^"]+)"/.exec(fm)?.[1] ?? null : null;
  if (!file)
    return [`header cites ${prov.sourceAnswers.map((a) => a.id).join(", ")} but packet ${prov.packet} embeds no §5.11 answers — re-run the backlog, or re-design.`];
  const abs = path.join(qaOut, "qa", file);
  if (!fs.existsSync(abs)) return [`answers file ${file} named by packet ${prov.packet} is not on disk.`];
  const blocks = new Map(parseSourceAnswers(fs.readFileSync(abs, "utf8"), prov.packet ?? "").blocks.map((b) => [b.id, b.hash] as const));
  const out: string[] = [];
  for (const a of prov.sourceAnswers) {
    const now = blocks.get(a.id);
    if (!now) out.push(`answer ${a.id} the test was arranged from is no longer in ${file} — re-design (maintenance lane).`);
    else if (now !== a.hash)
      out.push(`answer ${a.id} changed since the test was designed (${a.hash} → ${now}) — re-design (maintenance lane); never re-stamp.`);
  }
  return out;
}

/**
 * The component `packet-hash` definition the emitter stamps today, recorded in
 * the packet frontmatter and every component test header as
 * `packet-hash-version` (gate 008, `packet-hash-churn`):
 *
 *   1 — sha256 of the whole packet body. A header with no version field.
 *   2 — `componentPacketHash`: the allowlisted sections only (`HASHED_SECTIONS`).
 *
 * Exactly one reading per version is accepted. A header stamped under version 1
 * whose packet differs only outside the hashed sections is moved to version 2
 * by `ui:rehash`, under its human gate — never by hand.
 */
export const COMPONENT_PACKET_HASH_VERSION = 2;

/** The component hash definitions this kit knows. */
export const COMPONENT_PACKET_HASH_VERSIONS: readonly number[] = [1, 2];

/**
 * The candidate `packet-hash` values of a packet file on disk. The body is
 * everything after the frontmatter; the unit and component emitters also put a
 * `# <id>` heading line before it, the automation emitter does not. Both
 * readings are returned so one function serves every lane.
 *
 * `version` selects the component definition (see
 * `COMPONENT_PACKET_HASH_VERSION`); absent means 1, the plain body hash, which
 * is also the only definition the unit and automation suites have — less
 * §5.11 (unit) and the §5.8 confirm feedback (unit, automation). The reading
 * of the heading-stripped body comes LAST: it is the one the emitters stamp.
 */
export function packetBodyHashes(text: string, suite?: GuardSuite, version: number = 1): string[] {
  const bodies = packetBodyReadings(text);
  if (suite === "component" && version >= 2) return bodies.map(componentPacketHash);
  // Unit packets leave §5.11 out; a body without §5.11 hashes plain.
  if (suite === "unit") return bodies.map(modulePacketHash);
  // Automation packets leave the §5.8 confirm feedback out (decision 66); a
  // body without it hashes plain.
  if (suite === "automation") return bodies.map(automationPacketHash);
  return bodies.map(sha256);
}

/** The packet body readings `packetBodyHashes` hashes: after the frontmatter, then heading-stripped. */
export function packetBodyReadings(text: string): string[] {
  const norm = text.replace(/\r\n/g, "\n");
  const fm = /^---\n[\s\S]*?\n---\n\n/.exec(norm);
  if (!fm) return [norm];
  const afterFm = norm.slice(fm[0].length);
  const out = [afterFm];
  const heading = /^# [^\n]*\n/.exec(afterFm);
  if (heading) out.push(afterFm.slice(heading[0].length));
  return out;
}

/** A frontmatter scalar, or null. */
export function frontmatterField(text: string, name: string): string | null {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return null;
  const f = new RegExp(`^${name}\\s*:\\s*(.+)$`, "m").exec(fm[1]);
  return f ? f[1].trim() : null;
}

/**
 * The question-queue section of a spec: from its heading ("Question queue")
 * to the next heading of the same or a higher level. Null when the spec has none.
 */
function questionQueue(specText: string): string[] | null {
  const lines = specText.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^#{1,6}\s.*question queue/i.test(l));
  if (start < 0) return null;
  const level = /^(#+)/.exec(lines[start])![1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const h = /^(#+)\s/.exec(lines[i]);
    if (h && h[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end);
}

/** A queue entry's leading id: the first table cell, or a bold label at the start of a line. */
const ENTRY = /^\|\s*\**([^|*]+?)\**\s*\||^\s*(?:[-*]\s+)?\*\*([^*:—.(]+)/;
const QID = /^Q\d+$/;
/** Header and separator rows of a table are not entries. */
const isTableChrome = (line: string, next: string | undefined): boolean =>
  /^\|\s*:?-{2,}/.test(line) || (line.startsWith("|") && !!next && /^\|\s*:?-{2,}/.test(next));

/**
 * Entries in a spec's question queue: the distinct `Q<n>` ids that open a
 * table row or a bold label inside the "Question queue" section. Every entry
 * counts — advisory included — because that is what the gate reads. The whole
 * spec is read when it has no such section (`questionQueueFindings` then
 * reports the missing section).
 */
export function countQuestionRows(specText: string): number {
  const scope = questionQueue(specText) ?? specText.replace(/\r\n/g, "\n").split("\n");
  const ids = new Set<string>();
  scope.forEach((l, i) => {
    if (isTableChrome(l, scope[i + 1])) return;
    const m = ENTRY.exec(l);
    const id = (m?.[1] ?? m?.[2] ?? "").trim();
    if (QID.test(id)) ids.add(id);
  });
  return ids.size;
}

/**
 * Why a spec's question queue cannot be counted reliably, or `[]`. The format
 * is fixed (designer definitions, "The question queue"): one `Question queue`
 * section holding ONLY open questions — a table whose first cell is `Q<n>`,
 * or one bold `**Q<n> …**` paragraph per question, or `None.` — with no
 * sub-headings. Questions closed since an earlier version live in a separate
 * `Resolved questions` section, which is never counted. Anything else used to
 * be absorbed by an ever-growing parser; now it is a spec defect, named here
 * and returned to the designer.
 */
export function questionQueueFindings(specText: string): string[] {
  const scope = questionQueue(specText);
  if (!scope) return ["no `Question queue` section — write one, with `None.` when nothing is open."];
  const out: string[] = [];
  scope.forEach((l, i) => {
    const h = /^#{1,6}\s+(.*)$/.exec(l);
    if (h) {
      out.push(
        `the question queue has a sub-heading ("${h[1].slice(0, 60)}") — keep one flat list of open questions; closed ones go in a separate \`Resolved questions\` section.`,
      );
      return;
    }
    if (isTableChrome(l, scope[i + 1])) return;
    const m = ENTRY.exec(l);
    const id = (m?.[1] ?? m?.[2] ?? "").trim();
    if (!m || !/\d/.test(id)) return;
    if (!QID.test(id)) out.push(`question id "${id}" is not Q<n> — number every open question Q1, Q2, …`);
    else if (/\b(resolved|closed|answered|withdrawn)\b/i.test(l))
      out.push(`${id} reads as resolved but sits in the question queue — move it to \`Resolved questions\`.`);
  });
  return [...new Set(out)];
}

export const PACKET_DIR: Record<GuardSuite, string> = {
  automation: "qa/packets",
  unit: "qa/module-packets",
  component: "qa/component-packets",
};

export const SPEC_DIR: Record<GuardSuite, string> = {
  automation: "qa/test-specs",
  unit: "qa/test-specs",
  component: "qa/component-specs",
};

export interface GuardOptions {
  root: string;
  suite: GuardSuite;
  /** Files to check, absolute or root-relative. */
  files: string[];
  /** Directory holding `ui-graph.json` and `qa/`. Default `<root>/ui-graph-out`. */
  qaOut?: string;
}

export interface GuardReport {
  ok: boolean;
  findings: GuardFinding[];
}

export function runPreExecGuards(opts: GuardOptions): GuardReport {
  const qaOut = path.resolve(opts.root, opts.qaOut ?? "ui-graph-out");
  const graphFile = path.join(qaOut, "ui-graph.json");
  const currentGraph = fs.existsSync(graphFile) ? graphContentHash(fs.readFileSync(graphFile, "utf8")) : null;
  const findings: GuardFinding[] = [];

  for (const f of opts.files) {
    const abs = path.resolve(opts.root, f);
    const rel = path.relative(opts.root, abs).replace(/\\/g, "/");
    if (!fs.existsSync(abs)) continue; // the runner reports missing files itself
    const src = fs.readFileSync(abs, "utf8");
    const add = (check: GuardFinding["check"], severity: GuardFinding["severity"], message: string) =>
      findings.push({ file: rel, check, severity, message });

    for (const l of lintAssertions(src, abs, opts.suite))
      add("assert-lint", "fail", `line ${l.line}${l.test ? ` (${l.test})` : ""}: [${l.rule}] ${l.message}`);

    const prov = parseProvenance(src);
    if (!prov.hasProvenance || !prov.packet) {
      add(
        "provenance",
        "fail",
        "no qalc-provenance header naming a packet — the file cannot be tied to what it was designed from (packet contracts §6).",
      );
      continue;
    }

    // One Karma target collects unit AND component staged files on Angular, so
    // a file can reach a run named for the other suite. Say so plainly rather
    // than reporting its packet "missing" from the wrong directory.
    if (prov.suite && prov.suite !== opts.suite) {
      add(
        "suite-mismatch",
        "fail",
        `header says suite ${prov.suite}, but this run is --suite ${opts.suite}. Run it under its own suite so its evidence is filed there.`,
      );
      continue;
    }

    const packetFile = path.join(qaOut, PACKET_DIR[opts.suite], `${prov.packet}.md`);
    if (!fs.existsSync(packetFile)) {
      add("packet-missing", "fail", `packet ${prov.packet} is not on disk at ${path.relative(opts.root, packetFile)}.`);
    } else {
      const packetText = fs.readFileSync(packetFile, "utf8");
      const hashVersion = prov.packetHashVersion ?? 1;
      if (opts.suite === "component" && !COMPONENT_PACKET_HASH_VERSIONS.includes(hashVersion))
        add(
          "packet-hash",
          "fail",
          `header packet-hash-version ${hashVersion} is not a definition this kit knows (${COMPONENT_PACKET_HASH_VERSIONS.join(", ")}) — update the kit.`,
        );
      else {
        const current = packetBodyHashes(packetText, opts.suite, hashVersion);
        if (!prov.packetHash || !current.includes(prov.packetHash))
          add(
            "packet-hash",
            "fail",
            `header packet-hash ${prov.packetHash ?? "<none>"} does not match packet ${prov.packet} as it is on disk (${current[current.length - 1].slice(0, 12)}…). ` +
              `The packet changed after this file was designed — re-design or run the maintenance lane; never re-stamp the hash.` +
              (opts.suite === "component" && hashVersion < COMPONENT_PACKET_HASH_VERSION
                ? ` (This header uses packet-hash-version ${hashVersion}. If only the hash definition changed, \`ui:rehash\` proves it and migrates the header under its human gate.)`
                : ""),
          );
      }
      for (const msg of headerSourceAnswerFindings(prov, packetText, qaOut)) add("source-answers", "fail", msg);
      const packetGraph = frontmatterField(packetText, "graph-hash");
      if (currentGraph && packetGraph && packetGraph !== currentGraph)
        add(
          "graph-hash",
          "warn",
          `packet ${prov.packet} was generated from graph ${packetGraph.slice(0, 12)}…, not the current ${currentGraph.slice(0, 12)}… — re-run the backlog to learn whether this packet moved.`,
        );
    }

    if (currentGraph && prov.graphHash && prov.graphHash !== currentGraph)
      add(
        "graph-hash",
        "warn",
        `designed against graph ${prov.graphHash.slice(0, 12)}…; current graph is ${currentGraph.slice(0, 12)}…. The packet body is what the design depends on, so this alone is not fatal.`,
      );

    for (const c of prov.contracts) {
      const cf = path.join(qaOut, "qa", "api-contracts", `${c.slug}.md`);
      const now = fs.existsSync(cf) ? frontmatterField(fs.readFileSync(cf, "utf8"), "contract-hash") : null;
      if (!now)
        add("contract-hash", "fail", `backend contract ${c.slug} is cited but ${path.relative(opts.root, cf)} is missing or carries no contract-hash.`);
      else if (!now.startsWith(c.hash) && !c.hash.startsWith(now))
        add(
          "contract-hash",
          "fail",
          `backend contract ${c.slug} changed since design (${c.hash.slice(0, 12)}… → ${now.slice(0, 12)}…). The request/response oracle this file asserts may no longer be the contract.`,
        );
    }

    const specFile = path.join(qaOut, SPEC_DIR[opts.suite], `${prov.packet}.md`);
    if (fs.existsSync(specFile)) {
      const specText = fs.readFileSync(specFile, "utf8");
      // YAML allows a trailing comment (`open-questions: 1   # 0 blocking + 1 advisory`); read the number only.
      const declared = frontmatterField(specText, "open-questions")?.replace(/\s+#.*$/, "").trim() ?? null;
      const rows = countQuestionRows(specText);
      if (declared !== null && Number(declared) !== rows)
        add(
          "open-questions",
          "fail",
          `spec ${path.relative(opts.root, specFile)} declares open-questions: ${declared} but its question queue has ${rows} row(s). ` +
            `The field is the literal count, advisory included (component-packet §5.9 rule 7) — the gate reads it, so an undercount skips a human.`,
        );
      for (const msg of questionQueueFindings(specText))
        add("open-questions", "fail", `spec ${path.relative(opts.root, specFile)}: ${msg}`);
      for (const msg of specSourceAnswerFindings(specText))
        add("source-answers", "fail", `spec ${path.relative(opts.root, specFile)}: ${msg}`);
    }
  }

  return { ok: !findings.some((f) => f.severity === "fail"), findings };
}

/** One-line rendering for runner logs and `results.json` run errors. */
export function formatFinding(f: GuardFinding): string {
  return `[guard:${f.check}${f.severity === "warn" ? ":warn" : ""}] ${f.file}: ${f.message}`;
}
