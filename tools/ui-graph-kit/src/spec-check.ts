/**
 * `ui:spec-check` — the mechanical checks a test-spec must pass BEFORE Gate B,
 * while no test file exists yet. The runner guard repeats them before
 * execution; running them here means a human never reviews a spec a script
 * would refuse.
 *
 *   - `open-questions` equals the literal question-queue count;
 *   - no assertion section (test list, per-rule coverage) cites §5.11;
 *   - the `§5.11 Qn` the spec cites and its `source-answers:` frontmatter list
 *     the same answers, and each listed `Qn@hash` is the answer in the packet
 *     today.
 *
 * CLI:
 *   npx tsx spec-check.ts --suite <unit|component|automation> --spec <target-id | path>
 *                         [--root .] [--out ui-graph-out]
 *
 * Exit 0 clean, 2 with findings or a usage error. Library use has no side effects.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  countQuestionRows,
  frontmatterField,
  PACKET_DIR,
  questionQueueFindings,
  SPEC_DIR,
  specSourceAnswerFindings,
  type GuardSuite,
} from "./spec-guard.js";
import { parseSourceAnswers } from "./source-answers.js";

/** Every finding for one spec, given its text and (when on disk) its packet's text. */
export function checkSpec(specText: string, packetText: string | null, qaOut: string): string[] {
  const out: string[] = [];
  const declared = frontmatterField(specText, "open-questions")?.replace(/\s+#.*$/, "").trim() ?? null;
  const rows = countQuestionRows(specText);
  if (declared === null) out.push("frontmatter has no `open-questions`.");
  else if (Number(declared) !== rows)
    out.push(`declares open-questions: ${declared} but its question queue has ${rows} row(s) — the field is the literal count, advisory included.`);
  out.push(...questionQueueFindings(specText));
  out.push(...specSourceAnswerFindings(specText));

  // Each listed answer must be today's answer in the packet's answers file.
  const listed = [...(frontmatterField(specText, "source-answers") ?? "").matchAll(/\b(Q\d+)@([0-9a-f]{16})\b/g)];
  if (listed.length) {
    const fm = packetText ? frontmatterField(packetText, "source-answers") : null;
    const file = fm ? /file:\s*"([^"]+)"/.exec(fm)?.[1] ?? null : null;
    if (!file) out.push("lists §5.11 answers but the packet embeds none.");
    else {
      const abs = path.join(qaOut, "qa", file);
      const blocks = fs.existsSync(abs)
        ? new Map(parseSourceAnswers(fs.readFileSync(abs, "utf8"), "").blocks.map((b) => [b.id, b.hash] as const))
        : new Map<string, string>();
      for (const [, id, hash] of listed) {
        const now = blocks.get(id);
        if (!now) out.push(`lists ${id}, which ${file} does not answer.`);
        else if (now !== hash) out.push(`lists ${id}@${hash} but the answer is now ${id}@${now} — re-read §5.11 and re-design the rows that use it.`);
      }
    }
  }
  return out;
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

export function main(): number {
  const root = path.resolve(arg("root") ?? process.cwd());
  const qaOut = path.resolve(root, arg("out") ?? "ui-graph-out");
  const suite = arg("suite") as GuardSuite | null;
  const spec = arg("spec");
  if (!suite || !(suite in SPEC_DIR) || !spec) {
    console.error("usage: spec-check.ts --suite <unit|component|automation> --spec <target-id | path> [--root .] [--out ui-graph-out]");
    return 2;
  }
  const specFile = spec.endsWith(".md") ? path.resolve(root, spec) : path.join(qaOut, SPEC_DIR[suite], `${spec}.md`);
  if (!fs.existsSync(specFile)) {
    console.error(`[ui:spec-check] spec not found: ${specFile}`);
    return 2;
  }
  const specText = fs.readFileSync(specFile, "utf8");
  const packet = frontmatterField(specText, "packet") ?? path.basename(specFile, ".md");
  const packetFile = path.join(qaOut, PACKET_DIR[suite], `${packet}.md`);
  const findings = checkSpec(specText, fs.existsSync(packetFile) ? fs.readFileSync(packetFile, "utf8") : null, qaOut);
  const rel = path.relative(root, specFile).replace(/\\/g, "/");
  for (const f of findings) console.log(`[ui:spec-check] FAIL ${rel}: ${f}`);
  if (!findings.length) console.log(`[ui:spec-check] PASS ${rel}`);
  return findings.length ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main());
