/**
 * §5.4 oracle rows as the bug index records them (decision 68).
 *
 * WHY THIS EXISTS
 * ---------------
 * A test held on a confirmed bug (decision 66) stays staged until the bug is
 * fixed. If the product changes that feature on purpose, the packet moves and
 * the held test can never go green. Decision 68 settles it by script: the issue
 * records WHAT the bug rests on (the packet §5.4 rows the failing assertion
 * cites), and every later backlog compares those rows with the new packet.
 *
 * Packets give §5.4 rows no numbering, and specs cite them in free text
 * ("§5.4 oracle: `accountSchemaBase.password`"). So a row's id is derived, the
 * same way on both sides of the comparison:
 *
 *   - a table row: `<context>.<first cell>` — `context` is the nearest bold line or
 *     sub-heading above it (a schema's name, "Toasts", …), first cell with
 *     backticks stripped;
 *   - a bullet: `<context>: <first backticked token, else the bullet text>`;
 *   - a duplicate id gets `#2`, `#3` …;
 *   - a backend contract the spec's header cites: `contract:<slug>@<hash>`.
 *
 * `text` is the row exactly as the packet prints it (trimmed) — verbatim, so the
 * comparison needs no judgement. Everything here is source-free: packet text is
 * agent-readable already (decision 66 "Firewall").
 *
 * Library use — importing this module has NO side effects.
 */

export interface OracleRow {
  id: string;
  text: string;
}

export type ReevalVerdict = "keep" | "proposed-obsolete" | "unclear";

export interface ReevalRow {
  id: string;
  was: string;
  /** The row now, or null when the packet no longer has it. */
  now: string | null;
}

const KEY_MAX = 80;
const lines = (s: string): string[] => s.replace(/\r\n/g, "\n").split("\n");
const stripTicks = (s: string): string => s.replace(/`/g, "").replace(/\s+/g, " ").trim();
const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

/** Packet §5.4 section lines: heading `## 5.4 Oracle inventory` (automation: `## Oracle inventory`) up to the next `## `. */
function oracleSection(packetText: string): string[] {
  const all = lines(packetText);
  const start = all.findIndex((l) => /^##\s+(?:5\.4\s+)?Oracle inventory\b/i.test(l));
  if (start < 0) return [];
  let end = all.length;
  for (let i = start + 1; i < all.length; i++)
    if (/^##\s/.test(all[i])) {
      end = i;
      break;
    }
  return all.slice(start + 1, end);
}

interface KeyedRow extends OracleRow {
  /** The bare key, for matching a backticked citation. */
  key: string;
}

/** The §5.4 rows of one packet, in packet order. */
function keyedRows(packetText: string): KeyedRow[] {
  const sec = oracleSection(packetText);
  const out: KeyedRow[] = [];
  const seen = new Map<string, number>();
  let context = "";
  const push = (id: string, key: string, text: string): void => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    out.push({ id: n === 1 ? id : `${id}#${n}`, key, text });
  };
  for (let i = 0; i < sec.length; i++) {
    const raw = sec[i];
    const l = raw.trim();
    if (!l) continue;
    const bold = /^\*\*(.+?)\*\*:?$/.exec(l);
    if (bold) {
      context = stripTicks(bold[1]).replace(/:$/, "");
      continue;
    }
    const heading = /^#{3,6}\s+(.+)$/.exec(l);
    if (heading) {
      context = stripTicks(heading[1]);
      continue;
    }
    if (l.startsWith("|")) {
      // A separator row, or the header the separator follows, is not a row.
      if (/^\|?\s*:?-{3,}/.test(l)) continue;
      if (/^\|?\s*:?-{3,}/.test((sec[i + 1] ?? "").trim())) continue;
      const cells = l.replace(/^\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
      const key = clip(stripTicks(cells[0] ?? ""), KEY_MAX);
      if (!key) continue;
      push(context ? `${context}.${key}` : key, key, l);
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(l);
    if (bullet) {
      if (/^_?none_?\.?$|^—$/i.test(bullet[1].trim())) continue;
      const tick = /`([^`]+)`/.exec(bullet[1]);
      const key = clip(stripTicks(tick ? tick[1] : bullet[1]), KEY_MAX);
      if (!key) continue;
      push(context ? `${context}: ${key}` : key, key, l);
    }
  }
  return out;
}

/** The §5.4 rows of a packet (id + verbatim text), for tests and the comparison. */
export function oracleRowsOf(packetText: string): OracleRow[] {
  return keyedRows(packetText).map(({ id, text }) => ({ id, text }));
}

const CONTRACT_CITE = /contract\s*:\s*([A-Za-z0-9._-]+)@([0-9a-f]{8,64})/g;

/** `contract:<slug>@<hash>` row id → its parts, or null. */
const contractParts = (id: string): { slug: string; hash: string } | null => {
  const m = /^contract:([A-Za-z0-9._-]+)@([0-9a-f]{8,64})$/.exec(id);
  return m ? { slug: m[1], hash: m[2] } : null;
};

/** A contract is still stated by a packet when both its slug and its full hash appear in the text. */
const packetStatesContract = (packetText: string, c: { slug: string; hash: string }): boolean =>
  packetText.includes(c.hash) && packetText.includes(c.slug);

const squash = (s: string): string => s.replace(/\r/g, "").trim();

/** `word` appears in `text` as a whole slug (not inside a longer one). */
function mentions(text: string, word: string): boolean {
  const ok = (c: string | undefined): boolean => c === undefined || !/[A-Za-z0-9_-]/.test(c);
  for (let i = text.indexOf(word); i >= 0; i = text.indexOf(word, i + 1))
    if (ok(text[i - 1]) && ok(text[i + word.length])) return true;
  return false;
}

/**
 * The rows the failing test's assertions cite, resolved from the Gate-B spec
 * and the packet — or null when nothing resolves (decision 68: unresolvable
 * leaves `oracle_rows: null`).
 *
 * The test's block in the spec is the line that names its title plus its
 * continuation lines (up to a blank line, table row, heading or bullet). A row
 * is cited when the block holds its id, or its key in backticks; a backend contract is
 * cited when the block names its slug (or `contract: <slug>@<hash>`) and it is still in the packet.
 */
export function citedOracleRows(specText: string, title: string, packetText: string): OracleRow[] | null {
  const needle = title.replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) return null;
  const sl = lines(specText);
  const blocks: string[] = [];
  for (let i = 0; i < sl.length; i++) {
    if (!sl[i].replace(/\s+/g, " ").toLowerCase().includes(needle)) continue;
    const b = [sl[i]];
    for (let j = i + 1; j < sl.length && j < i + 7; j++) {
      const n = sl[j].trim();
      if (!n || /^(\||#|[-*]\s)/.test(n)) break;
      b.push(sl[j]);
    }
    blocks.push(b.join("\n"));
  }
  if (!blocks.length) return null;
  const block = blocks.join("\n");

  const out = new Map<string, OracleRow>();
  for (const r of keyedRows(packetText)) {
    const cited = block.includes(r.id) || (r.key.length >= 3 && block.includes(`\`${r.key}\``));
    if (cited) out.set(r.id, { id: r.id, text: r.text });
  }
  // A backend contract: named in the test's block (`contract: <slug>@<hash>`, or just its slug), with the
  // hash the spec's provenance states anywhere (else the packet's). It must still be in the packet.
  const stated = new Map<string, string>();
  for (const m of specText.matchAll(CONTRACT_CITE)) stated.set(m[1], m[2]);
  for (const m of packetText.matchAll(/file:\s*"(?:[^"]*\/)?([A-Za-z0-9._-]+)\.md"\s*,\s*contract-hash:\s*"([0-9a-f]{8,64})"/g))
    if (!stated.has(m[1])) stated.set(m[1], m[2]);
  for (const [slug, hash] of stated) {
    if (!mentions(block, slug) || !packetStatesContract(packetText, { slug, hash })) continue;
    const id = `contract:${slug}@${hash}`;
    out.set(id, { id, text: id });
  }
  return out.size ? [...out.values()].sort((a, b) => a.id.localeCompare(b.id)) : null;
}

/**
 * Compare an issue's recorded rows with a new packet (decision 68).
 *
 *  - every row present with identical text → `keep`;
 *  - every row gone or changed → `proposed-obsolete`;
 *  - some of each, or no recorded rows (`null`) → `unclear`.
 */
export function compareOracleRows(
  recorded: readonly OracleRow[] | null | undefined,
  packetText: string,
): { verdict: ReevalVerdict; rows: ReevalRow[] } {
  if (!recorded || !recorded.length) return { verdict: "unclear", rows: [] };
  const now = new Map(oracleRowsOf(packetText).map((r) => [r.id, r.text] as const));
  const rows: ReevalRow[] = recorded.map((r) => {
    const c = contractParts(r.id);
    const cur = c ? (packetStatesContract(packetText, c) ? r.id : null) : (now.get(r.id) ?? null);
    return { id: r.id, was: r.text, now: cur };
  });
  const same = rows.filter((r) => r.now !== null && squash(r.now) === squash(r.was)).length;
  const verdict: ReevalVerdict = same === rows.length ? "keep" : same === 0 ? "proposed-obsolete" : "unclear";
  return { verdict, rows };
}
