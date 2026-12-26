#!/usr/bin/env python3
"""Check that a breakdown accounts for every section of the prompt (Stage 1, step 5).

Usage: python -B check_coverage.py <prompt.md> <breakdown.md> [--min-words 5]

Uses the same section inventory as prompt_stats.py (S1..Sn). A section counts as covered only
when a MAPPING ROW places it: a markdown table row whose first cell starts with its ID or a range
holding it (`| S12 … |`, `| S36–S50 … |`) and whose second cell — the layer — is filled (not empty,
`…`, `-` or a `[placeholder]`). That is the Overview table of references/output-template.md.
A mention in prose, a heading, or a file that merely lists the IDs (the inventory itself) maps
nothing: until 2.13 any text containing the IDs passed, and a parent heading's mention covered its
whole subtree, so the gate passed on inventory.json. Sections with fewer than --min-words words
(sub-headings with no body) are ignored. Exit code 1 if anything is unmapped.
Last line: AIDLC-PB-COVERAGE: PASS|FAIL.
"""
import os
import re
import sys

sys.dont_write_bytecode = True          # before the import below: no __pycache__ in the skill folder
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from prompt_stats import analyse  # noqa: E402

ROW_ID = re.compile(r'^S(\d+)(?:\s*[–-]\s*S?(\d+))?\b')
EMPTY_LAYER = re.compile(r'^(|…|\.\.\.|-+|—|–|\[.*\]|<.*>)$')


def mapped_ids(text):
    """IDs placed by a mapping row: first cell S<n>[–S<m>], second cell a filled layer."""
    found = set()
    for line in text.splitlines():
        s = line.strip()
        if not s.startswith('|') or re.match(r'^\|[\s:|-]+\|?$', s):
            continue
        cells = [c.strip().strip('*`').strip() for c in s.strip('|').split('|')]
        if len(cells) < 2:
            continue
        m = ROW_ID.match(cells[0])
        if not m or EMPTY_LAYER.match(cells[1]):
            continue
        a, b = int(m.group(1)), int(m.group(2) or m.group(1))
        found.update(range(a, b + 1))
    return found


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    min_words = int(sys.argv[sys.argv.index('--min-words') + 1]) if '--min-words' in sys.argv else 5
    with open(sys.argv[1], encoding='utf-8') as fh:
        inv = analyse(fh.read())['section_inventory']
    with open(sys.argv[2], encoding='utf-8') as fh:
        ids = mapped_ids(fh.read())
    missing = [s for s in inv if s['words'] >= min_words and int(s['id'][1:]) not in ids]
    checked = sum(1 for s in inv if s['words'] >= min_words)
    print(f"Sections checked: {checked}   unmapped: {len(missing)}")
    for s in missing:
        print(f"  {s['id']:<5} lines {s['line_start']}-{s['line_end']:<6} {s['words']:>4} words  {s['title'][:60]}")
    print(f"AIDLC-PB-COVERAGE: {'FAIL' if missing else 'PASS'} {checked} sections checked, {len(missing)} not placed by a mapping row")
    sys.exit(1 if missing else 0)


if __name__ == '__main__':
    main()
