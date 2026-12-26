/**
 * Source-oracle answers folded into packets (§5.11 "Arrange facts").
 *
 * The `qa-source-oracle` answers, from application source, the questions a
 * packet structurally cannot: declared types, member signatures, guard
 * preconditions, literals, markup. The runner writes its answers to
 * `<qa-out>/qa/source-answers/<target-id>.md` — named by the PARENT target id
 * for a §7-split component, since the oracle is asked about the component, not
 * about one split of it.
 *
 * Before this module the answers were written and cited by nothing: SKILL.md
 * said they were "cited by the packet like any other file", and no emitter
 * read them, so a designer re-raised every question the oracle had already
 * closed.
 *
 * The section embeds the answer file's body VERBATIM inside a fence. It is a
 * list of declared facts a designer may ARRANGE from — provider stubs, member
 * state, element tags, openers, guards — and never an oracle: an assertion
 * still cites §5.4 and nothing else. The frontmatter names the file and its
 * own hash for tools, and a spec records it as `source-answers-hash`.
 *
 * PACKET-HASH (gate 008, `packet-hash-churn`)
 * -------------------------------------------
 * The component `packet-hash` is versioned (`packet-hash-version`, defined in
 * spec-guard.ts). Version 1 was sha256 of the whole body. Version 2, today's,
 * is `componentPacketHash`: an ALLOWLIST of the sections a designer turns into
 * code or assertions for one split (`HASHED_SECTIONS`). It "changes only when
 * oracle rows, branches, mocks or imports change": an oracle pass growing
 * §5.11, promotion flipping §5.7, a stale prior adding §5.8, a sibling split
 * moving §5.1 or §9 — none of these moves it. A section that is neither hashed
 * nor declared context (`CONTEXT_SECTIONS_UNHASHED`) stops the emitter.
 *
 * While the lane branch was in use the definition passed through three
 * intermediate forms (§5.11 content placeholder; §5.7/§5.8/§5.11 placeholders
 * with headings kept; the three sections removed). No guard accepts those any
 * more. `legacyComponentReadings` recomputes them for one purpose only:
 * `ui:rehash`, proving a test stamped under one of them may be migrated.
 *
 * Library use — importing this module has NO side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

export interface SourceAnswers {
  /** The target id the file is named by (the parent id for a split packet). */
  id: string;
  /** Relative to `qa/`: `source-answers/<id>.md`. */
  file: string;
  /** sha256 of the file's raw content. */
  hash: string;
  /** Frontmatter `by:` / `run:`, when stated. */
  by: string | null;
  run: string | null;
  /** Everything after the frontmatter, trimmed — embedded verbatim. */
  body: string;
  /** The question ids the body answers, in order (`Q1`, `Q2`, …). */
  questions: string[];
  /** The answer blocks, each with its own hash — what a spec cites. */
  blocks: AnswerBlock[];
  /** Why the file breaks the answer format (`validateSourceAnswers`); empty when it is usable. */
  errors: string[];
}

/**
 * One `Q<n>:` block: the question, `ANSWER:`, one or more `CITE:` lines and
 * `CONF:`. Its hash covers exactly those lines, so a spec that used `Q14`
 * goes stale when Q14's answer changes and never when another answer does.
 */
export interface AnswerBlock {
  id: string;
  /** The block's lines, trailing spaces removed, joined with LF. */
  text: string;
  /** First 16 hex characters of sha256(text). */
  hash: string;
}

/** Longest `ANSWER:` text accepted: one or two sentences, never a pasted body. */
export const ANSWER_MAX_CHARS = 600;

const Q_LINE = /^Q(\d+):\s*\S/;
const PASS_LINE = /^<!--\s*pass\s+\d+\b[^\n]*-->\s*$/;
const REFUSED_LINE = /^REFUSED\s+Q\d+:\s*\S/;

/** The `Q<n>:` blocks of an answers body, in order. A block ends at a blank line or any non-field line. */
export function answerBlocks(body: string): AnswerBlock[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
  const out: AnswerBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = Q_LINE.exec(lines[i]);
    if (!m) continue;
    const block = [lines[i]];
    while (i + 1 < lines.length && /^(ANSWER|CITE|CONF):/.test(lines[i + 1])) block.push(lines[++i]);
    const text = block.join("\n");
    out.push({ id: `Q${m[1]}`, text, hash: sha256(text).slice(0, 16) });
  }
  return out;
}

/**
 * Why an answers file cannot be embedded, or `[]`. The format is the oracle's
 * contract (agents/qa-source-oracle.md): YAML frontmatter, then only
 *
 *   Q<n>: <question>          n unique across the WHOLE file — passes continue the numbering
 *   ANSWER: <one or two sentences, at most ANSWER_MAX_CHARS>
 *   CITE: <path>:<line> `<verbatim declaring line>`     (one or more)
 *   CONF: certain | inferred (<from what>)
 *
 * plus `<!-- pass N … -->` markers, `---` separators, blank lines, and
 * `REFUSED Q<n>: <question> — <why>` lines. Anything else — a heading, prose,
 * a "Consequence:" telling the designer what to build, a pasted function body
 * — is refused: §5.11 must carry declared facts only, in a form a script can
 * check and a spec can cite.
 */
export function validateSourceAnswers(body: string): string[] {
  const errors: string[] = [];
  const lines = body.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+$/, ""));
  const seen = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || l === "---" || PASS_LINE.test(l) || REFUSED_LINE.test(l)) continue;
    const q = Q_LINE.exec(l);
    if (!q) {
      errors.push(`line ${i + 1}: text outside an answer block (${JSON.stringify(l.slice(0, 60))})`);
      continue;
    }
    const id = `Q${q[1]}`;
    if (seen.has(id)) errors.push(`${id} appears twice — number questions across passes`);
    seen.add(id);
    const fields: string[] = [];
    let answer = "";
    while (i + 1 < lines.length && /^(ANSWER|CITE|CONF):/.test(lines[i + 1])) {
      const f = lines[++i];
      fields.push(f.slice(0, f.indexOf(":")));
      if (f.startsWith("ANSWER:")) answer = f.slice(7).trim();
    }
    const order = fields.join(",");
    if (!/^ANSWER(,CITE)+,CONF$/.test(order))
      errors.push(`${id}: fields must be ANSWER, then CITE (one or more), then CONF — found ${order || "none"}`);
    if (answer.length > ANSWER_MAX_CHARS)
      errors.push(`${id}: ANSWER is ${answer.length} characters (at most ${ANSWER_MAX_CHARS}) — a fact, not a body`);
    const conf = lines[i].startsWith("CONF:") ? lines[i].slice(5).trim() : "";
    if (fields.includes("CONF") && !/^(certain|inferred\s*\(.+\))$/.test(conf))
      errors.push(`${id}: CONF must be "certain" or "inferred (<from what>)"`);
  }
  if (!seen.size) errors.push("no Q<n>: answer blocks");
  return errors;
}

/** Split a `---` frontmatter block off a markdown file. */
function splitFrontmatter(raw: string): { fm: Record<string, string>; body: string } {
  const text = raw.replace(/^﻿/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { fm: {}, body: text };
  const fm: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return { fm, body: m[2] };
}

/** Parse one answer file's text. Exported for tests. */
export function parseSourceAnswers(raw: string, id: string): SourceAnswers {
  const { fm, body } = splitFrontmatter(raw);
  const b = body.replace(/\r\n/g, "\n").trim();
  const questions = [...new Set([...b.matchAll(/^\s*(Q\d+)\s*:/gm)].map((m) => m[1]))];
  return {
    id,
    file: `source-answers/${id}.md`,
    hash: sha256(raw),
    by: fm["by"] || null,
    run: fm["run"] || null,
    body: b,
    questions,
    blocks: answerBlocks(b),
    errors: validateSourceAnswers(b),
  };
}

/**
 * The answers for a packet: `<target-id>.md` first (a split asked about
 * directly), then each fallback id in order (the split's parent). The first
 * file that exists wins — one file per packet, so `§5.11 Qn` is unambiguous.
 */
export function readSourceAnswers(qaDir: string, ids: (string | null | undefined)[]): SourceAnswers | null {
  const dir = path.join(qaDir, "source-answers");
  for (const id of ids) {
    if (!id) continue;
    const f = path.join(dir, `${id}.md`);
    if (!fs.existsSync(f)) continue;
    try {
      return parseSourceAnswers(fs.readFileSync(f, "utf8"), id);
    } catch {
      /* an unreadable file is the same as none */
    }
  }
  return null;
}

/**
 * The answers a packet may embed: the file when it passes
 * `validateSourceAnswers`, else null — with the reason, so the emitter can
 * say so loudly instead of embedding prose a designer would build from.
 */
export function usableSourceAnswers(sa: SourceAnswers | null): { use: SourceAnswers | null; rejected: string | null } {
  if (!sa) return { use: null, rejected: null };
  if (!sa.errors.length) return { use: sa, rejected: null };
  const more = sa.errors.length > 1 ? ` (+${sa.errors.length - 1} more)` : "";
  return { use: null, rejected: `${sa.file}: ${sa.errors[0]}${more}` };
}

/** The frontmatter line: `source-answers: {file: "…", hash: …}`. */
export const sourceAnswersFrontmatter = (sa: SourceAnswers | null | undefined): string[] =>
  sa ? [`source-answers: {file: "${sa.file}", hash: ${sa.hash}}`] : [];

/** The frontmatter line naming a rejected answers file, so a designer knows its questions are still open. */
export const rejectedAnswersFrontmatter = (why: string | null | undefined): string[] =>
  why ? [`source-answers-rejected: "${why.replace(/"/g, "'")}"`] : [];

/** A fence longer than any backtick run that opens a line of the body. */
function fenceFor(body: string): string {
  let n = 3;
  for (const m of body.matchAll(/^\s*(`{3,})/gm)) n = Math.max(n, m[1].length + 1);
  return "`".repeat(n);
}

/**
 * The §5.11 section. `section` lets a packet family number it differently;
 * both component and module packets use `5.11`.
 *
 * Lists every answer's hash: a spec copies the `Qn@hash` of each answer it
 * uses into its `source-answers:` frontmatter, the transcriber copies those
 * into the test header, and the runner guard re-checks them — no agent
 * computes a hash.
 */
export function renderSourceAnswers(sa: SourceAnswers, section = "5.11"): string[] {
  const fence = fenceFor(sa.body);
  return [
    `## ${section} Arrange facts (qa-source-oracle)`,
    ``,
    `\`${sa.file}\` — answered${sa.by ? ` by \`${sa.by}\`` : ""}${sa.run ? ` in run \`${sa.run}\`` : ""}, hash \`${sa.hash}\`.`,
    ``,
    `Answer hashes — copy the \`Qn@hash\` of every answer you use into the spec's \`source-answers:\` frontmatter:`,
    ``,
    ...sa.blocks.map((b) => `- \`${b.id}@${b.hash}\``),
    ``,
    `> **Declared facts for ARRANGE only — never an oracle.** Each answer below was read from`,
    `> application source: a declared type, a signature, a precondition, a literal, a piece of markup.`,
    `> Use them to build provider stubs, set member state and visibility, pick element tags, open`,
    `> overlays and satisfy guards. **Never turn one into an assertion** — an assertion cites §5.4 and`,
    `> nothing else, and a test row that cites §${section} is refused. Cite a fact as \`§${section} Qn\` where`,
    `> you use it. A question whose answer is here is no longer open.`,
    ``,
    fence,
    sa.body,
    fence,
    ``,
  ];
}

/**
 * The §5.11 section exactly as the lane-branch emitter rendered it (no answer
 * hashes). MIGRATION ONLY: `ui:rehash` reconstructs packets stamped by that
 * emitter with it.
 */
export function renderSourceAnswersLegacy(sa: SourceAnswers, section = "5.11"): string[] {
  const fence = fenceFor(sa.body);
  const qs = sa.questions.length ? ` It answers ${sa.questions.join(", ")}.` : "";
  return [
    `## ${section} Arrange facts (qa-source-oracle)`,
    ``,
    `\`${sa.file}\` — answered${sa.by ? ` by \`${sa.by}\`` : ""}${sa.run ? ` in run \`${sa.run}\`` : ""}, hash \`${sa.hash}\`.${qs}`,
    ``,
    `> **Declared facts for ARRANGE only — never an oracle.** Each answer below was read from`,
    `> application source: a declared type, a signature, a precondition, a literal, a piece of markup.`,
    `> Use them to build provider stubs, set member state and visibility, pick element tags, open`,
    `> overlays and satisfy guards. **Never turn one into an assertion** — an assertion cites §5.4 and`,
    `> nothing else. Cite a fact as \`§${section} Qn\`. A question whose answer is here is no longer open.`,
    ``,
    fence,
    sa.body,
    fence,
    ``,
  ];
}

// ===========================================================================
// §5.11 inside a packet body — locate, replace, hash without its content
// ===========================================================================

/** The section's heading line, exactly as `renderSourceAnswers` writes it. */
export const arrangeFactsHeading = (section = "5.11"): string => `## ${section} Arrange facts (qa-source-oracle)`;

/** What stands in for the section's content when a packet is hashed. */
export const ARRANGE_FACTS_PLACEHOLDER =
  "<!-- arrange facts: content excluded from packet-hash; tracked by source-answers-hash -->";

/**
 * The section text as it sits in a packet body: `renderSourceAnswers` lines
 * joined, plus the newline that joins it to the next section.
 */
export function arrangeFactsSection(sa: SourceAnswers, section = "5.11", legacy = false): string {
  return (legacy ? renderSourceAnswersLegacy : renderSourceAnswers)(sa, section).join("\n") + "\n";
}

/**
 * The module `packet-hash`: sha256 of the body with §5.11 removed entirely.
 * The answers are tracked per answer by the spec's `source-answers:` hashes
 * (W4), so an oracle pass never moves the packet. A body without §5.11 — every
 * module packet written before §5.11 existed — hashes exactly as before, so no
 * version change is needed. The §5.8 confirm feedback (decision 66) is left
 * out the same way, for the same reason.
 */
export function modulePacketHash(body: string): string {
  return sha256(stripConfirmFeedback(replaceArrangeFacts(body, "")));
}

/**
 * The automation `packet-hash`: sha256 of the body with the §5.8 confirm
 * feedback removed entirely. Automation packets have no §5.11, so this is the
 * only exclusion; a body without the block — every automation packet written
 * before decision 66 — hashes exactly as the plain sha256 did, so no version
 * change is needed.
 */
export function automationPacketHash(body: string): string {
  return sha256(stripConfirmFeedback(body));
}

// ===========================================================================
// §5.8 confirm feedback (decision 66) — outside packet-hash, like §5.11
// ===========================================================================

/**
 * The block's delimiters. When the confirm stage sends a target back to design
 * as a confirmed `test-defect`, the maintenance packet's §5.8 carries the
 * source-blind oracle judge's finding and the assertions to keep
 * (`confirmFeedback`, maintenance.ts). It is feedback about the PRIOR test,
 * never an oracle, and it appears and disappears with ledger verdicts — so it
 * is out of every packet-hash: a spec designed against the packet must not go
 * stale because feedback was added. Component packets need nothing here (§5.8
 * is outside the allowlist); module and automation packets strip it.
 */
export const CONFIRM_FEEDBACK_OPEN =
  "<!-- confirm-feedback: the source-blind oracle judge's finding (decision 66) — excluded from packet-hash; never an oracle -->";
export const CONFIRM_FEEDBACK_CLOSE = "<!-- /confirm-feedback -->";

/**
 * The body with every confirm-feedback block removed — from its opening line
 * through its closing line and the one blank line the emitters put after it,
 * which is exactly what an emitter added. Each delimiter must be a whole line,
 * so text quoted inside the block can never end it early.
 */
export function stripConfirmFeedback(body: string): string {
  if (!body.includes(CONFIRM_FEEDBACK_OPEN)) return body;
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(`^${esc(CONFIRM_FEEDBACK_OPEN)}\\n[\\s\\S]*?^${esc(CONFIRM_FEEDBACK_CLOSE)}(?:\\n|$)\\n?`, "gm");
  return body.replace(block, "");
}

/**
 * Where the §5.11 section sits in a packet body: `[start, end)`, from the
 * heading line through the closing fence and the blank line after it. Null
 * when the body has no such section.
 *
 * The fence is found, not assumed: `renderSourceAnswers` picks a fence longer
 * than any backtick run that opens a line of the answers, so the first line
 * that equals the opening fence after it is the closing one.
 */
export function locateArrangeFacts(body: string, section = "5.11"): { start: number; end: number } | null {
  const head = arrangeFactsHeading(section);
  let start = -1;
  for (let i = body.indexOf(head); i >= 0; i = body.indexOf(head, i + 1)) {
    const lineStart = i === 0 || body[i - 1] === "\n";
    const after = body[i + head.length];
    if (lineStart && (after === undefined || after === "\n")) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const open = /^(`{3,})$/gm;
  open.lastIndex = start + head.length;
  const o = open.exec(body);
  let end = -1;
  if (o) {
    const close = new RegExp(`^${o[1]}$`, "gm");
    close.lastIndex = o.index + o[1].length;
    const c = close.exec(body);
    if (c) {
      end = c.index + c[0].length;
      if (body[end] === "\n") end++;
      if (body[end] === "\n") end++;
    }
  }
  if (end < 0) {
    // No fence: the section runs to the next `## ` heading or the end.
    const next = body.indexOf("\n## ", start + head.length);
    end = next < 0 ? body.length : next + 1;
  }
  return { start, end };
}

/** The §5.11 section text of a body, or null. */
export function extractArrangeFacts(body: string, section = "5.11"): string | null {
  const at = locateArrangeFacts(body, section);
  return at ? body.slice(at.start, at.end) : null;
}

/**
 * Replace a body's §5.11 section with `replacement` (a full section text, or
 * "" to drop it). A body without the section is returned unchanged.
 */
export function replaceArrangeFacts(body: string, replacement: string, section = "5.11"): string {
  const at = locateArrangeFacts(body, section);
  return at ? body.slice(0, at.start) + replacement + body.slice(at.end) : body;
}

/** The body with §5.11's content replaced by the fixed placeholder (heading kept). */
export function neutralizeArrangeFacts(body: string, section = "5.11"): string {
  return replaceArrangeFacts(body, `${arrangeFactsHeading(section)}\n\n${ARRANGE_FACTS_PLACEHOLDER}\n\n`, section);
}

/** The first (gate 008 `packet-hash-churn`) definition: §5.11 content excluded only. Still accepted. */
export function arrangeOnlyPacketHash(body: string): string {
  return sha256(neutralizeArrangeFacts(body));
}

/** Context sections whose content is excluded from the component packet-hash (heading kept). */
export const CONTEXT_SECTIONS = ["5.7", "5.8"] as const;

/** What stands in for a context section's content when a packet is hashed. */
export const CONTEXT_PLACEHOLDER = "<!-- context: content excluded from packet-hash; never an oracle -->";

/**
 * Where a context section (`## 5.7 …`, `## 5.8 …`) sits: from its heading
 * line to the next `## ` heading (or the end). Neither section carries a
 * level-2 heading or a fence of its own, and both precede §5.11.
 */
export function locateContextSection(body: string, section: string): { start: number; end: number; heading: string } | null {
  const m = new RegExp(`(^|\\n)(## ${section.replace(/\./g, "\\.")} [^\\n]*)(\\n|$)`).exec(body);
  if (!m) return null;
  const start = m.index + m[1].length;
  const next = body.indexOf("\n## ", start + m[2].length);
  return { start, end: next < 0 ? body.length : next + 1, heading: m[2] };
}

/** The body with every context section's content replaced by the placeholder (headings kept). */
export function neutralizeContextSections(body: string): string {
  let out = body;
  for (const s of CONTEXT_SECTIONS) {
    const at = locateContextSection(out, s);
    if (at) out = out.slice(0, at.start) + `${at.heading}\n\n${CONTEXT_PLACEHOLDER}\n\n` + out.slice(at.end);
  }
  return out;
}

/**
 * The second definition (gate 008, `packet-hash-scope-extension`, first cut):
 * the CONTENT of §5.7, §5.8 and §5.11 replaced by placeholders, headings kept.
 * Superseded because a counted heading still moved the hash when a section
 * appeared (§5.8 on every promoted test at the next rebuild). Still accepted.
 */
export function headingKeptPacketHash(body: string): string {
  return sha256(neutralizeContextSections(neutralizeArrangeFacts(body)));
}

/**
 * The body with §5.7, §5.8 and §5.11 removed ENTIRELY, heading included —
 * so "section absent" and "section present, any content" read the same.
 */
export function stripContextSections(body: string): string {
  let out = replaceArrangeFacts(body, "");
  for (const s of CONTEXT_SECTIONS) {
    const at = locateContextSection(out, s);
    if (at) out = out.slice(0, at.start) + out.slice(at.end);
  }
  return out;
}

/**
 * The third definition (gate 008, exclusion list): §5.7, §5.8 and §5.11
 * removed entirely, headings included. Superseded by the allowlist because
 * §5.1 (sibling split ids) and §9 (component-wide surfaces) still moved it
 * for every split when nothing this split states had changed. Still accepted.
 */
export function contextStrippedPacketHash(body: string): string {
  return sha256(stripContextSections(body));
}

// ---------------------------------------------------------------------------
// The allowlist (gate 008: the hash "changes only when oracle rows, branches,
// mocks or imports change"). See contracts/component-packet.md §5.8 for the
// reason each section is in or out.
// ---------------------------------------------------------------------------

/**
 * The sections whose content a designer turns into code or assertions for
 * THIS split: §5.2 import & render (inputs, outputs), §5.3 surface to cover
 * (this split's rows), §5.4 oracle rows and branch table, §5.5 mocks,
 * providers and imports, §5.6 hazards, §5.9 designer rules, §5.10 endpoints
 * and contracts. Everything else — §5.1 mission (sibling ids), §5.7 coverage,
 * §5.8 maintenance, §5.11 arrange facts, §9 non-coverage, and any section not
 * listed here — is context and is not hashed.
 */
export const HASHED_SECTIONS = ["5.2", "5.3", "5.4", "5.5", "5.6", "5.9", "5.10"] as const;

/**
 * The sections deliberately left out of the hash: context, never an oracle
 * for this split (contracts/component-packet.md §5.8 lists why each is out).
 */
export const CONTEXT_SECTIONS_UNHASHED = ["5.1", "5.7", "5.8", "5.11", "9"] as const;

/**
 * `## ` headings in a component packet body that are neither hashed nor
 * declared context. The emitter refuses such a packet: a new section must be
 * classified on purpose, or an oracle-bearing section could go unhashed and a
 * test built on it would never be flagged stale.
 */
export function unknownSections(body: string): string[] {
  const known = new Set<string>([...HASHED_SECTIONS, ...CONTEXT_SECTIONS_UNHASHED]);
  return packetSections(body)
    .filter((s) => s.heading.startsWith("## ") && (s.key === null || !known.has(s.key)))
    .map((s) => s.heading);
}

export interface PacketSection {
  /** `5.4`, `9`, …; null for text before the first `## ` heading. */
  key: string | null;
  heading: string;
  text: string;
}

/**
 * A body cut at its `## ` headings — exactly: the texts concatenate back to
 * the body. §5.11 is located fence-aware first and kept as ONE section, so a
 * `## ` line inside the embedded answers never starts a section.
 */
export function packetSections(body: string): PacketSection[] {
  const fence = locateArrangeFacts(body);
  const cuts = new Set<number>([0]);
  for (let i = body.indexOf("## "); i >= 0; i = body.indexOf("## ", i + 1)) {
    if (i > 0 && body[i - 1] !== "\n") continue;
    if (fence && i > fence.start && i < fence.end) continue;
    cuts.add(i);
  }
  if (fence) cuts.add(fence.end);
  const at = [...cuts].filter((i) => i <= body.length).sort((a, b) => a - b);
  const out: PacketSection[] = [];
  for (let n = 0; n < at.length; n++) {
    const text = body.slice(at[n], n + 1 < at.length ? at[n + 1] : body.length);
    if (!text) continue;
    const heading = text.startsWith("## ") ? text.slice(0, (text.indexOf("\n") + 1 || text.length + 1) - 1) : "";
    const key = /^## (\d+(?:\.\d+)?)\s/.exec(heading)?.[1] ?? null;
    out.push({ key, heading: heading || "(before the first section)", text });
  }
  return out;
}

/**
 * Inside a hashed section, a sentence that is a component-wide count rather
 * than a fact of this split is normalised out: §5.4's "N surface(s) yielded no
 * row" (the §9 count, shared by every split) and §5.10's "N element(s)"
 * reach count (the component's endpoints, shared by every split).
 */
export function normalizeHashedSection(key: string, text: string): string {
  if (key === "5.4") return text.replace(/^\d+ surface\(s\) yielded no row[^\n]*\n\n?/m, "");
  if (key === "5.10") return text.replace(/\b\d+ element\(s\)/g, "N element(s)");
  return text;
}

/** The text the component packet-hash is taken over: the allowlisted sections, normalised, in order. */
export function hashedPacketText(body: string): string {
  const keep = new Set<string>(HASHED_SECTIONS);
  return packetSections(body)
    .filter((s) => s.key !== null && keep.has(s.key))
    .map((s) => normalizeHashedSection(s.key!, s.text))
    .join("");
}

/**
 * THE component `packet-hash`: sha256 of the allowlisted sections
 * (`HASHED_SECTIONS`), normalised. It moves only when what this split states
 * — rows, branches, render, mocks, imports, hazards, rules, endpoints —
 * moves. Used by the emitter's stamp, the lane decision, the runner guard and
 * the ledger — one definition, so the four cannot drift apart.
 */
export function componentPacketHash(body: string): string {
  return sha256(hashedPacketText(body));
}

/**
 * MIGRATION ONLY (`ui:rehash`). Every definition a component test header has
 * ever been stamped under for `body`, oldest first and the current one last:
 * version 1 (plain sha256), the three intermediate lane-branch forms
 * (§5.11-only, headings-kept, context-stripped), version 2 (allowlist).
 * Duplicates removed. No guard or lane decision may accept these: they accept
 * exactly one reading per `packet-hash-version`.
 */
export function legacyComponentReadings(body: string): string[] {
  const now = componentPacketHash(body);
  const older = [sha256(body), arrangeOnlyPacketHash(body), headingKeptPacketHash(body), contextStrippedPacketHash(body)].filter(
    (h) => h !== now,
  );
  return [...new Set(older), now];
}

/**
 * `frozen` carrying `today`'s §5.7, §5.8 and §5.11 text: each is replaced by
 * today's, removed when today has none, or inserted (after §5.7 for §5.8,
 * before `## 9 ` for §5.11) when only today has it. The packet-hash is
 * unchanged by construction — none of the three is in it.
 */
export function withTodaysContext(frozen: string, today: string): string {
  let out = frozen;
  // §5.11 (fence-aware locator).
  const t11 = extractArrangeFacts(today);
  if (locateArrangeFacts(out)) out = replaceArrangeFacts(out, t11 ?? "");
  else if (t11) {
    const nine = out.search(/(^|\n)## 9 /);
    if (nine >= 0) {
      const at = out[nine] === "\n" ? nine + 1 : nine;
      out = out.slice(0, at) + t11 + out.slice(at);
    }
  }
  // §5.7, then §5.8.
  for (const s of CONTEXT_SECTIONS) {
    const tAt = locateContextSection(today, s);
    const tText = tAt ? today.slice(tAt.start, tAt.end) : "";
    const fAt = locateContextSection(out, s);
    if (fAt) out = out.slice(0, fAt.start) + tText + out.slice(fAt.end);
    else if (tText) {
      const anchor = s === "5.8" ? locateContextSection(out, "5.7") : null;
      if (anchor) out = out.slice(0, anchor.end) + tText + out.slice(anchor.end);
    }
  }
  return out;
}

/** `into` with its context section `section` replaced by the one in `from`; null when either lacks it. */
export function transplantContextSection(into: string, from: string, section: string): string | null {
  const src = locateContextSection(from, section);
  const dst = locateContextSection(into, section);
  if (!src || !dst) return null;
  return into.slice(0, dst.start) + from.slice(src.start, src.end) + into.slice(dst.end);
}
