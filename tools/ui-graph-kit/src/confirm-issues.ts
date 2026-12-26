/**
 * `ui:confirm issues` — turns a run's confirmed failures into the issues a
 * human reads (decision 66, "Output").
 *
 * WHY A RENDERER, NOT A WRITER AGENT
 * ----------------------------------
 * Every sentence an issue needs already exists, written by an agent whose job
 * it was and checked by a tally: the triager's bundle (title, steps, expected,
 * actual — decision 67) and each judge's `plain_summary`. A model asked to
 * "write the issue" would paraphrase them into a fifth, unchecked opinion. So
 * this script only arranges: it adds headings and labels, never words of its
 * own, and the same inputs render byte-identical files.
 *
 * WHAT IT WRITES — all sealed from every agent by the read guard, because an
 * issue's "likely cause" is derived from application source (invariant 10):
 *
 *   runs/<run>/issues/ISSUE-<n>.md       one per confirmed product bug or oracle defect
 *   runs/<run>/issues/issues.md          the roll-up: new, linked, disputed, redesigned, …
 *   runs/<run>/jira-drafts/ISSUE-<n>.md  what a human files — QALC never files
 *
 * and one file that is NOT sealed, so it must stay source-free:
 *
 *   <qaOut>/qa/known-issues.json         the app-wide index — titles come from the
 *                                        triager's bundle only, never from a judge
 *
 * Issue numbers are app-wide and stable: a re-run, or a later run that hits the
 * same failure, links to the same ISSUE-n instead of filing a new one. An open
 * issue whose target has since gone green with its hold cleared is marked
 * `fixed-verified`.
 *
 * Library use — importing this module has NO side effects:
 *
 *   import { renderIssues } from "./confirm-issues.js";
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { errorSignature } from "./confirm-prep.js";
import type { TallyRow } from "./confirm-tally.js";
import { loadLedger } from "./ledger.js";
import { citedOracleRows, type OracleRow } from "./oracle-rows.js";

// ===========================================================================
// Shapes
// ===========================================================================

export interface KnownIssue {
  id: string;
  target: string;
  title: string;
  error_signature: string;
  /** `obsolete` (decision 68): scrapped by a human because the product changed — no longer open, never linked. */
  status: "open" | "fixed-verified" | "closed" | "obsolete";
  runs: string[];
  /**
   * Decision 68: the packet §5.4 rows (id + verbatim text, or `contract:<slug>@<hash>`) the
   * failing test's assertions cite, recorded when the issue is CREATED. Null when the script
   * could not resolve a citation. Absent on an issue created before decision 68 — left alone.
   */
  oracle_rows?: OracleRow[] | null;
  /** Set with status `obsolete`. */
  obsolete_reason?: string;
}

interface TriageFile {
  verdict?: string;
  confidence?: string;
  divergence?: { actual?: string; expected?: string; oracle?: string; step?: string };
  bundle?: {
    title?: string;
    repro_steps?: string[];
    expected?: string;
    actual?: string;
    trace_excerpt?: string;
    scope?: string;
  };
}

interface VoteFile {
  verdict?: string;
  plain_summary?: string;
  divergence?: string;
  env_cause?: string;
}

interface CaseFile {
  key?: string;
  suite?: string;
  target?: string;
  packet?: string;
  spec?: string;
  test_file?: string;
  title?: string;
  error?: { message?: string };
  traces?: string;
  lenses?: string[];
}

interface IndexEntry {
  key: string;
  target: string;
  title?: string;
  file?: string;
  status: string;
}

const readJson = <T>(f: string): T | undefined => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8")) as T;
  } catch {
    return undefined;
  }
};

/** Write only when the content changed, so a re-run leaves file times alone too. */
function writeIfChanged(file: string, content: string): void {
  try {
    if (fs.readFileSync(file, "utf8") === content) return;
  } catch {
    /* absent — write it */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf8");
}

const VERDICT_WORDS: Record<string, string> = {
  PRODUCT_BUG: "product bug",
  ORACLE_DEFECT: "oracle defect — the test's expectation itself is wrong; owner: the packet producer",
  TEST_DEFECT: "test defect",
  ENV_FLAKE: "environment flake",
};
const CONFIDENCE_WORDS: Record<string, string> = {
  UNANIMOUS: "unanimous (3/3)",
  MAJORITY: "majority (2/3)",
  ARRANGE: "arrange mismatch — one cited vote the source-blind judges could not contest",
};
const TRIAGE_WORDS: Record<string, string> = {
  CORROBORATED: "corroborates triage",
  "overrode-triage": "overrides triage",
  "settled-at-gate": "settled by a human at the confirm-dispute gate",
  DISPUTED: "disputed with triage",
  none: "no triage verdict",
};

const GREEN = new Set(["executed-green", "executed-green-live", "runtime-proven"]);

/** The tier a backlog gave the target, for a priority hint the owner confirms. */
function tierOf(qaOut: string, target: string): string | null {
  const dir = path.join(qaOut, "qa");
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /backlog\.json$/.test(f)).sort();
  } catch {
    return null;
  }
  for (const f of files) {
    const j = readJson<{ targets?: { id?: string; tier?: string }[] }>(path.join(dir, f));
    const t = j?.targets?.find((x) => x.id === target);
    if (t?.tier) return String(t.tier);
  }
  return null;
}

/**
 * Decision 68: the §5.4 rows the failing test cites, from the Gate-B spec and the packet named by
 * the case file — and nothing else. Never a sealed folder (confirm/code, grants, issues/,
 * jira-drafts): both paths are the case's own `spec` and `packet`, and a path that climbs out of
 * the root is refused. Unresolvable → null.
 */
function resolveOracleRows(root: string, c: CaseFile | undefined): OracleRow[] | null {
  if (!c?.spec || !c.packet || !c.title) return null;
  const inRoot = (p: string): string | null => {
    const abs = path.resolve(root, p);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    // The sealed folders (decision 66 "Firewall") are never a source, whatever the case file says.
    const posix = rel.split(path.sep).join("/");
    return /(^|\/)runs\/[^/]+\/(confirm\/(code|grants)|issues|jira-drafts)(\/|$)/.test(posix) ? null : abs;
  };
  try {
    const specAbs = inRoot(c.spec);
    const packetAbs = inRoot(c.packet);
    if (!specAbs || !packetAbs) return null;
    return citedOracleRows(fs.readFileSync(specAbs, "utf8"), c.title, fs.readFileSync(packetAbs, "utf8"));
  } catch {
    return null;
  }
}

// ===========================================================================
// One issue
// ===========================================================================

function issueBody(o: {
  id: string;
  row: TallyRow;
  run: string;
  triage: TriageFile | undefined;
  c: CaseFile | undefined;
  entry: IndexEntry | undefined;
  oracle: VoteFile | undefined;
  env: VoteFile | undefined;
  envLens: string;
  code: VoteFile | undefined;
  tier: string | null;
  siblings: string[];
}): { title: string; md: string } {
  const { row, triage, c, entry } = o;
  const b = triage?.bundle ?? {};
  const title = b.title || entry?.title || c?.title || row.key;
  const L: string[] = [];
  L.push(`# ${o.id} — ${title}`, "");
  const flags = [
    `**Verdict:** ${VERDICT_WORDS[row.outcome] ?? row.outcome}`,
    `**Confidence:** ${CONFIDENCE_WORDS[row.confidence ?? ""] ?? row.confidence ?? "—"}`,
    ...(row.cause_located ? ["cause located"] : []),
    TRIAGE_WORDS[row.triage] ?? row.triage,
  ];
  L.push(flags.join(" · "));
  L.push(`**Where:** ${b.scope || c?.target || row.target}`);
  L.push(`**Priority hint:** ${o.tier ?? "—"} — owner to confirm`);
  L.push(`**Found by:** \`${c?.test_file ?? entry?.file ?? "—"}\` › "${entry?.title ?? c?.title ?? row.key}" · run ${o.run}`);
  if (o.siblings.length) L.push(`**Also failing for the same reason:** ${o.siblings.map((s) => `\`${s}\``).join(", ")}`);
  L.push("");
  L.push("## What happens", "", b.actual || "—", "");
  L.push("## Steps to reproduce", "");
  if (b.repro_steps?.length) b.repro_steps.forEach((s, i) => L.push(`${i + 1}. ${s}`));
  else L.push("—");
  L.push("");
  L.push("## Expected", "", [b.expected, triage?.divergence?.oracle ? `(oracle: ${triage.divergence.oracle})` : ""].filter(Boolean).join(" ") || "—", "");
  L.push("## Actual", "", triage?.divergence?.actual || b.actual || "—", "");
  L.push("## Likely cause", "");
  L.push(o.code?.plain_summary || "—");
  if (o.code?.divergence && /:\d+/.test(o.code.divergence)) L.push("", `\`${o.code.divergence}\``);
  L.push("");
  L.push(`## Why we believe this is ${row.outcome === "ORACLE_DEFECT" ? "the oracle" : "the app"}, not the test`, "");
  L.push(`- Oracle check (${o.oracle?.verdict ?? "—"}): ${o.oracle?.plain_summary ?? "—"}`);
  L.push(`- Code check (${o.code?.verdict ?? "—"}): ${o.code?.plain_summary ?? "—"}`);
  L.push(`- Environment check (${o.env?.verdict ?? "—"}): ${o.env?.plain_summary ?? o.env?.env_cause ?? "—"}`);
  if (row.settled) L.push(`- Settled by a human: \`${row.gate ?? "—"}\` → ${row.settled}`);
  L.push("");
  L.push("## Evidence", "");
  if (b.trace_excerpt) L.push("```", b.trace_excerpt, "```", "");
  for (const p of [
    `runs/${o.run}/confirm/cases/${row.key}.json`,
    `runs/${o.run}/triage/${row.key}.json`,
    `runs/${o.run}/confirm/judgements/${row.key}-oracle.json`,
    `runs/${o.run}/confirm/judgements/${row.key}-${o.envLens}.json`,
    `runs/${o.run}/confirm/code/${row.key}.json`,
    ...(c?.spec ? [c.spec.replace(/\\/g, "/")] : []),
  ])
    L.push(`- \`${p}\``);
  L.push("");
  return { title, md: L.join("\n") };
}

function jiraDraft(id: string, title: string, issueMd: string, tier: string | null, suite: string | undefined): string {
  return [
    `# Jira draft — ${id}`,
    "",
    "> QALC never files. A human reads this, decides, and files it (gate-policy §5 invariant 2).",
    "",
    `- **Summary:** ${title}`,
    "- **Issue type:** Bug",
    `- **Priority:** ${tier ?? "—"} (hint — owner to confirm)`,
    `- **Labels:** qalc, qalc-${suite ?? "unknown"}, ${id}`,
    "",
    "## Description",
    "",
    // The issue body minus its own H1, so the draft carries the same words.
    issueMd.split("\n").slice(2).join("\n"),
  ].join("\n");
}

// ===========================================================================
// The run
// ===========================================================================

export interface IssuesResult {
  ok: boolean;
  created: string[];
  linked: string[];
  fixed: string[];
  lines: string[];
}

export function renderIssues(opts: { root: string; run: string; qaOut?: string }): IssuesResult {
  const qaOut = opts.qaOut ?? path.join(opts.root, "ui-graph-out");
  const runDir = path.join(opts.root, "runs", opts.run);
  const confirm = path.join(runDir, "confirm");
  const tally = readJson<{ rows?: TallyRow[] }>(path.join(confirm, "tally.json"));
  const index = readJson<{ failures?: IndexEntry[]; suite?: string }>(path.join(confirm, "index.json"));
  if (!tally?.rows || !index?.failures)
    return { ok: false, created: [], linked: [], fixed: [], lines: ["QALC-CONFIRM-ISSUES: FAIL no tally.json / index.json — run ui:confirm prep, select and tally first"] };

  const knownFile = path.join(qaOut, "qa", "known-issues.json");
  const known: KnownIssue[] = readJson<{ issues?: KnownIssue[] }>(knownFile)?.issues ?? [];
  const nextId = () => `ISSUE-${known.reduce((m, k) => Math.max(m, Number(/\d+$/.exec(k.id)?.[0] ?? 0)), 0) + 1}`;
  const entryOf = new Map(index.failures.map((e) => [e.key, e]));
  const rows = [...tally.rows].sort((a, b) => a.key.localeCompare(b.key));

  const created: string[] = [];
  const linked: string[] = [];
  const issueOfKey = new Map<string, string>();

  // 1. One issue per confirmed representative — linked when the index already knows it.
  for (const row of rows) {
    if (row.status !== "case" || !["PRODUCT_BUG", "ORACLE_DEFECT"].includes(row.outcome) || row.needs_gate) continue;
    const c = readJson<CaseFile>(path.join(confirm, "cases", `${row.key}.json`));
    const triage = readJson<TriageFile>(path.join(runDir, "triage", `${row.key}.json`));
    const entry = entryOf.get(row.key);
    const sig = errorSignature(c?.error?.message ?? "");
    // An obsolete issue (decision 68) is retired: the same failure on the new packet is a new issue.
    let k = known.find((x) => x.target === row.target && x.error_signature === sig && x.status !== "closed" && x.status !== "obsolete");
    const isNew = !k;
    if (!k) {
      k = {
        id: nextId(),
        target: row.target,
        // Source-free by contract: the triager's title, or the test's own.
        title: triage?.bundle?.title || entry?.title || row.key,
        error_signature: sig,
        status: "open",
        runs: [],
        oracle_rows: resolveOracleRows(opts.root, c),
      };
      known.push(k);
    }
    k.status = "open";
    if (!k.runs.includes(opts.run)) k.runs.push(opts.run);
    issueOfKey.set(row.key, k.id);

    const envLens = c?.lenses?.includes("env-harness") ? "env-harness" : "env";
    const siblings = rows.filter((r) => r.inherited_from === row.key).map((r) => entryOf.get(r.key)?.title ?? r.key);
    const tier = tierOf(qaOut, row.target);
    const { title, md } = issueBody({
      id: k.id,
      row,
      run: opts.run,
      triage,
      c,
      entry,
      oracle: readJson<VoteFile>(path.join(confirm, "judgements", `${row.key}-oracle.json`)),
      env: readJson<VoteFile>(path.join(confirm, "judgements", `${row.key}-${envLens}.json`)),
      envLens,
      code: readJson<VoteFile>(path.join(confirm, "code", `${row.key}.json`)),
      tier,
      siblings,
    });
    writeIfChanged(path.join(runDir, "issues", `${k.id}.md`), md);
    writeIfChanged(path.join(runDir, "jira-drafts", `${k.id}.md`), jiraDraft(k.id, title, md, tier, c?.suite ?? index.suite));
    (isNew ? created : linked).push(k.id);
  }
  // Prep already matched these to an open issue; record that this run saw it again.
  for (const row of rows) {
    if (row.outcome !== "KNOWN_ISSUE" || !row.known_issue) continue;
    const k = known.find((x) => x.id === row.known_issue);
    if (k && !k.runs.includes(opts.run)) k.runs.push(opts.run);
    if (k) linked.push(k.id);
    issueOfKey.set(row.key, row.known_issue);
  }
  for (const row of rows) if (row.inherited_from && issueOfKey.has(row.inherited_from)) issueOfKey.set(row.key, issueOfKey.get(row.inherited_from)!);

  // 2. Open issues whose target went green and lost its hold are fixed — verified by a run, not a claim.
  const fixed: string[] = [];
  let ledger: ReturnType<typeof loadLedger> | null = null;
  try {
    ledger = loadLedger(qaOut);
  } catch {
    ledger = null;
  }
  const seenThisRun = new Set(issueOfKey.values());
  for (const k of known) {
    const t = ledger?.targets?.[k.target];
    if (k.status === "open" && t && !t.held && t.lastVerdict && GREEN.has(t.lastVerdict) && !seenThisRun.has(k.id)) {
      k.status = "fixed-verified";
      // The verifying run is recorded, so a re-run of this step renders the same "fixed since".
      if (!k.runs.includes(opts.run)) k.runs.push(opts.run);
      fixed.push(k.id);
    }
  }
  const fixedThisRun = known.filter((k) => k.status === "fixed-verified" && k.runs.at(-1) === opts.run).map((k) => k.id);

  known.sort((a, b) => Number(/\d+$/.exec(a.id)?.[0]) - Number(/\d+$/.exec(b.id)?.[0]));
  writeIfChanged(knownFile, JSON.stringify({ issues: known }, null, 2) + "\n");

  // 3. The roll-up.
  const by = (pred: (r: TallyRow) => boolean) => rows.filter(pred);
  const titleOf = (r: TallyRow) => entryOf.get(r.key)?.title ?? r.key;
  const R: string[] = [];
  R.push(`# Issues — run ${opts.run}`, "");
  R.push("> QALC never files. Each issue below has a Jira draft beside it; a human decides.", "");
  const sec = (h: string, list: TallyRow[], line: (r: TallyRow) => string) => {
    if (!list.length) return;
    R.push(`## ${h} (${list.length})`, "");
    for (const r of list) R.push(line(r));
    R.push("");
  };
  // "New" means first seen in THIS run — not "created by this invocation" — so a re-run renders
  // the same roll-up instead of moving its own issues to "already known".
  const newIds = new Set(known.filter((k) => k.runs[0] === opts.run).map((k) => k.id));
  sec("New issues", by((r) => newIds.has(issueOfKey.get(r.key) ?? "") && r.status === "case"), (r) =>
    `- **${issueOfKey.get(r.key)}** — ${known.find((k) => k.id === issueOfKey.get(r.key))?.title} · ${VERDICT_WORDS[r.outcome]?.split(" — ")[0]} · ${CONFIDENCE_WORDS[r.confidence ?? ""] ?? "—"} · \`issues/${issueOfKey.get(r.key)}.md\``);
  sec("Already known — linked, not re-filed", by((r) => !newIds.has(issueOfKey.get(r.key) ?? "") && !!issueOfKey.get(r.key) && r.status !== "inherited"), (r) =>
    `- **${issueOfKey.get(r.key)}** — ${known.find((k) => k.id === issueOfKey.get(r.key))?.title} · \`${r.target}\``);
  // Confirm never pauses a run for a human (2026-10-15). An undecided case is laid out here with
  // everything needed to decide it later — this file is sealed, so the code judge's words may appear.
  const undecided = by((r) => r.needs_gate);
  if (undecided.length) {
    R.push(`## Undecided — your call (${undecided.length})`, "");
    R.push("The run did not wait. Each target below stays where triage left it until a decision is written");
    R.push('beside its gate packet (`{ "gate": "confirm-dispute", "target", "decision", "by": "human" }`);');
    R.push("the next `ui:confirm tally` applies it. Options: `product-bug`, `test-defect`, `oracle-defect`, `env-flake`, `unresolved`.", "");
    for (const r of undecided) {
      const c = readJson<CaseFile>(path.join(confirm, "cases", `${r.key}.json`));
      const envLens = c?.lenses?.includes("env-harness") ? "env-harness" : "env";
      const v = (f: string) => readJson<VoteFile>(f);
      const oracle = v(path.join(confirm, "judgements", `${r.key}-oracle.json`));
      const env = v(path.join(confirm, "judgements", `${r.key}-${envLens}.json`));
      const code = v(path.join(confirm, "code", `${r.key}.json`));
      const tri = readJson<TriageFile>(path.join(runDir, "triage", `${r.key}.json`));
      R.push(`### \`${r.key}\` — ${tri?.bundle?.title || titleOf(r)}`, "");
      R.push(`- **Tally:** ${r.outcome}${r.veto ? ` (veto ${r.veto})` : ""} · triage said ${r.triage_verdict ?? "—"}`);
      R.push(`- **Oracle judge (${oracle?.verdict ?? "—"}):** ${oracle?.plain_summary ?? "—"}`);
      R.push(`- **Code judge (${code?.verdict ?? "—"}):** ${code?.plain_summary ?? "—"}${code?.divergence && /:\d+/.test(code.divergence) ? ` (\`${code.divergence}\`)` : ""}`);
      R.push(`- **Environment judge (${env?.verdict ?? "—"}):** ${env?.plain_summary ?? env?.env_cause ?? "—"}`);
      R.push(`- **Decide in:** \`${(r.gate ?? "").replace(/\.packet\.json$/, ".decision.json") || "—"}\``, "");
    }
  }
  sec("Pending — a vote is missing or void", by((r) => r.outcome === "PENDING"), (r) => `- \`${r.key}\` — re-dispatch ${r.missing_lenses.join(", ") || "—"}`);
  sec("Test defects — sent back to design", by((r) => r.outcome === "TEST_DEFECT" && !r.needs_gate && r.status !== "inherited"), (r) =>
    `- \`${r.key}\` — ${titleOf(r)}${r.confidence === "DETERMINISTIC" ? " (compile or collection failure)" : ""}`);
  sec("Environment flakes — quarantined", by((r) => r.outcome === "ENV_FLAKE" && !r.needs_gate && r.status !== "inherited"), (r) => `- \`${r.key}\` — ${titleOf(r)}`);
  sec("Unconfirmed — over budget, the triage verdict stands", by((r) => r.outcome === "UNCONFIRMED"), (r) => `- \`${r.key}\` — ${titleOf(r)} · triage: ${r.triage_verdict ?? "—"}`);
  sec("Unsettled — the human answered `unresolved`", by((r) => r.settled === "unresolved"), (r) => `- \`${r.key}\` — ${titleOf(r)}`);
  sec("Could not attribute to a target", by((r) => r.outcome === "UNMAPPED"), (r) => `- \`${r.key}\` — ${titleOf(r)}`);
  sec("Quarantined — not judged", by((r) => r.outcome === "QUARANTINED"), (r) => `- \`${r.key}\` — ${titleOf(r)}`);
  if (fixedThisRun.length)
    R.push(`## Fixed since — verified green this run (${fixedThisRun.length})`, "", ...fixedThisRun.map((id) => `- **${id}**`), "");
  writeIfChanged(path.join(runDir, "issues", "issues.md"), R.join("\n"));

  const uniq = (a: string[]) => [...new Set(a)];
  // The orchestrator cannot read issues/ (sealed), yet `ui:ledger record-verdict --held` needs the
  // id: one HOLD line per target whose roll-up holds it, ids only.
  const holds: string[] = [];
  for (const t of readJson<{ targets?: { target: string; next: string; issue_keys: string[] }[] }>(path.join(confirm, "tally.json"))?.targets ?? []) {
    if (t.next !== "product-bug" && t.next !== "oracle-defect") continue;
    const id = t.issue_keys.map((k) => issueOfKey.get(k)).find(Boolean);
    if (id) holds.push(`HOLD ${t.target} ${id}`);
  }
  const lines = [
    ...holds,
    `issues: runs/${opts.run}/issues/issues.md (sealed — read it in an editor)`,
    `QALC-CONFIRM-ISSUES: PASS ${uniq(created).length} new, ${uniq(linked).length} linked, ${fixed.length} fixed-verified`,
  ];
  return { ok: true, created: uniq(created), linked: uniq(linked), fixed, lines };
}

// ===========================================================================
// CLI — `ui:confirm issues --run <id> [--root .] [--out ui-graph-out]`
// ===========================================================================

export const ISSUES_USAGE = "usage: ui:confirm issues --run <run-id> [--root .] [--out ui-graph-out]";

export function issuesMain(argv: string[]): number {
  const arg = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i !== -1 ? argv[i + 1] : undefined;
  };
  const run = arg("run");
  if (!run) {
    console.error(ISSUES_USAGE);
    return 2;
  }
  const root = path.resolve(arg("root") ?? ".");
  const r = renderIssues({ root, run, qaOut: path.resolve(root, arg("out") ?? "ui-graph-out") });
  for (const l of r.lines) console.log(l);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(issuesMain(process.argv.slice(2)));
}
