#!/usr/bin/env python3
"""Measure a prompt before breaking it down.

Usage: python -B prompt_stats.py <prompt.md|.txt> [--json] [--out <out>/inventory.json]
       python -B prompt_stats.py <prompt.md|.txt> --check <out>/inventory.json

Prints size, an approximate token count, a numbered section inventory
(S1..Sn with line ranges and list-item counts), and signal counts that
hint at which layer a section belongs to:
  agent signals     -> "you are", "act as", "work as", "assume", "mindset", quoted guiding questions
  guideline signals -> must / never / do not / always / only when / mandatory
The counts are hints for the classifier, not verdicts.
It also prints the breakdown's `slug`: the file's name in kebab case, or — for a generic name
(SKILL.md, README.md, prompt.md, AGENTS.md, CLAUDE.md, index.md) — its folder's name.
--out writes the inventory as JSON, with `slug`, `source_path` (absolute) and `source_sha256`.
--check compares the file with an existing inventory: same path and same content → reuse that
breakdown's folder (`AIDLC-PB-SAME: PASS`, exit 0); a different file or changed content → a new
folder (`AIDLC-PB-SAME: FAIL …`, exit 1). Re-invoking a later stage relies on it (SKILL.md).
"""
import hashlib
import json
import os
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True

GENERIC = {"skill.md", "readme.md", "prompt.md", "agents.md", "claude.md", "index.md"}

AGENT_PAT = re.compile(
    r"\b(you are|act as|work as|behave as|assume (?:that|the)|your role|as an? (?:expert|senior|lead|experienced)|mindset|persona|perspective of)\b",
    re.I,
)
QUESTION_PAT = re.compile(r'^\s*>?\s*\**["\u201c].+\?["\u201d]\**\s*$')
RULE_PAT = re.compile(r"\b(must|never|do not|don't|always|only when|only after|mandatory|required|shall)\b", re.I)
NEG_PAT = re.compile(r"\b(do not|don't|never)\b", re.I)
CHECKBOX_PAT = re.compile(r"^\s*[-*]\s*\[[ xX]\]")
LIST_PAT = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s+\S")
HEAD_PAT = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
STOP = set("the a an and or of to in for on with is be are this that it as by from at not do if all any each every must".split())


def analyse(text):
    lines = text.splitlines()
    in_fence = False
    sections = []
    cur = {"title": "(preamble)", "level": 0, "start": 1, "lines": []}
    for i, line in enumerate(lines, 1):
        if line.strip().startswith("```"):
            in_fence = not in_fence
        m = None if in_fence else HEAD_PAT.match(line)
        if m:
            if cur["lines"] or cur["title"] != "(preamble)":
                sections.append(cur)
            cur = {"title": m.group(2), "level": len(m.group(1)), "start": i, "lines": []}
        else:
            cur["lines"].append(line)
    sections.append(cur)

    inventory = []
    for n, s in enumerate(sections, 1):
        body = "\n".join(s["lines"])
        inventory.append({
            "id": f"S{n}",
            "title": s["title"],
            "level": s["level"],
            "line_start": s["start"],
            "line_end": s["start"] + len(s["lines"]),
            "words": len(body.split()),
            "list_items": sum(1 for l in s["lines"] if LIST_PAT.match(l)),
            "checkboxes": sum(1 for l in s["lines"] if CHECKBOX_PAT.match(l)),
            "agent_signals": len(AGENT_PAT.findall(body)) + sum(1 for l in s["lines"] if QUESTION_PAT.match(l)),
            "rule_signals": len(RULE_PAT.findall(body)),
        })

    counts = {}
    for w in re.findall(r"[A-Za-z_.]{4,}", text.lower()):
        if w not in STOP:
            counts[w] = counts.get(w, 0) + 1

    return {
        "chars": len(text),
        "words": len(text.split()),
        "approx_tokens": round(len(text) / 4.2),
        "lines": len(lines),
        "sections": len(inventory),
        "negative_instructions": len(NEG_PAT.findall(text)),
        "all_caps_words": len(re.findall(r"\b[A-Z][A-Z_]{3,}\b", text)),
        "most_repeated_terms": sorted(counts.items(), key=lambda kv: -kv[1])[:8],
        "section_inventory": inventory,
    }


def kebab(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-") or "prompt"


def slug_of(path):
    p = Path(path).resolve()
    return kebab(p.parent.name if p.name.lower() in GENERIC else p.stem)


def source_of(path):
    raw = Path(path).read_bytes()
    return {"source_path": os.path.normcase(str(Path(path).resolve())).replace("\\", "/"),
            "source_sha256": hashlib.sha256(raw).hexdigest(), "slug": slug_of(path)}


def check(path, inventory):
    try:
        old = json.loads(Path(inventory).read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        print(f"AIDLC-PB-SAME: FAIL no readable inventory at {inventory} ({e}) — start a new folder")
        sys.exit(1)
    now = source_of(path)
    if old.get("source_path") != now["source_path"]:
        print(f"AIDLC-PB-SAME: FAIL a different file — the folder holds {old.get('source_path') or 'an inventory with no source_path'}; use the next free -<n> folder")
        sys.exit(1)
    if old.get("source_sha256") != now["source_sha256"]:
        print(f"AIDLC-PB-SAME: FAIL same file, content changed (sha {old.get('source_sha256', '?')[:12]} -> {now['source_sha256'][:12]}); use the next free -<n> folder and say which breakdown it supersedes")
        sys.exit(1)
    print(f"AIDLC-PB-SAME: PASS same file, same content — reuse {Path(inventory).parent}")
    sys.exit(0)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    if "--check" in sys.argv:
        check(sys.argv[1], sys.argv[sys.argv.index("--check") + 1])
    text = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace")
    r = analyse(text)
    r.update(source_of(sys.argv[1]))
    if "--out" in sys.argv:  # the inventory as JSON, written by the script (never redirect)
        dest = sys.argv[sys.argv.index("--out") + 1]
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        Path(dest).write_text(json.dumps(r, indent=2) + "\n", encoding="utf-8")
        print(f"wrote {dest}")
    if "--json" in sys.argv:
        print(json.dumps(r, indent=2))
        return
    print(f"slug: {r['slug']}   source sha256: {r['source_sha256'][:12]}")
    print(f"Size: {r['words']} words, {r['chars']} chars, ~{r['approx_tokens']} tokens, {r['lines']} lines")
    print(f"Negative instructions: {r['negative_instructions']}   ALL-CAPS words: {r['all_caps_words']}")
    print("Most repeated terms: " + ", ".join(f"{w}({c})" for w, c in r["most_repeated_terms"]))
    print()
    print(f"{'ID':<5}{'Lines':<11}{'Words':>6}{'Items':>6}{'Boxes':>6}{'Agent':>6}{'Rule':>6}  Title")
    for s in r["section_inventory"]:
        indent = "  " * max(s["level"] - 1, 0)
        span = f"{s['line_start']}-{s['line_end']}"
        print(f"{s['id']:<5}{span:<11}{s['words']:>6}{s['list_items']:>6}{s['checkboxes']:>6}"
              f"{s['agent_signals']:>6}{s['rule_signals']:>6}  {indent}{s['title'][:60]}")
    print(f"AIDLC-PB-STATS: PASS {r['sections']} sections, {r['words']} words, ~{r['approx_tokens']} tokens (approx: chars/4.2)")


if __name__ == "__main__":
    main()
