#!/usr/bin/env python3
"""Split a prompt verbatim into skill reference files (Stage 6).

Usage: python split_prompt.py <prompt.md> <map.json> <out_dir> [--no-shift]

map.json:
{
  "files": {
    "state-protocol.md": {
      "title": "State protocol",
      "reader": "Read by: the lead, at START and before every phase.",
      "ranges": [[13, 338, "Persistent state and resume rules"]]
    }
  }
}

Copies each line range unchanged (headings shifted down one level unless
--no-shift; code fences untouched), adds a title, a "Read by" note and, for
files over 100 source lines, a contents list. Exits 1 if any non-blank,
non-rule line of the prompt is not in some range, or if ranges overlap.
"""
import json
import os
import re
import sys

sys.dont_write_bytecode = True


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    lines = open(sys.argv[1], encoding='utf-8').read().splitlines()
    spec = json.load(open(sys.argv[2], encoding='utf-8'))['files']
    out_dir = sys.argv[3]
    shift = '--no-shift' not in sys.argv
    os.makedirs(out_dir, exist_ok=True)
    owner = {}
    problems = []
    for name, f in spec.items():
        body = [f"# {f.get('title', name)}", ""]
        if f.get('reader'):
            body += [f"> {f['reader']}", ""]
        total = sum(b - a + 1 for a, b, *_ in f['ranges'])
        if total > 100:
            body += ["## Contents", ""]
            for a, b, *_ in f['ranges']:
                for ln in lines[a - 1:b]:
                    m = re.match(r'^#{1,2}\s+(.*)', ln)
                    if m:
                        body.append(f"- {m.group(1).strip()}")
            body.append("")
        for a, b, *label in f['ranges']:
            for i in range(a, b + 1):
                if i in owner:
                    problems.append(f"line {i} mapped to both {owner[i]} and {name}")
                owner[i] = name
            out, fence = [], False
            for ln in lines[a - 1:b]:
                if ln.strip().startswith('```'):
                    fence = not fence
                if shift and not fence and re.match(r'^#{1,5}\s', ln):
                    ln = '#' + ln
                out.append(ln)
            while out and out[-1].strip() in ('', '---'):
                out.pop()
            tag = label[0] if label else ''
            body += [f"<!-- Original prompt lines {a}-{b}: {tag} (verbatim) -->", "", "\n".join(out).strip('\n'), ""]
        with open(os.path.join(out_dir, name), 'w', encoding='utf-8') as fh:
            fh.write("\n".join(body).rstrip() + "\n")
        print(f"wrote {name} ({total} source lines)")
    unmapped = [i for i in range(1, len(lines) + 1) if i not in owner and lines[i - 1].strip() not in ('', '---')]
    if unmapped:
        problems.append(f"{len(unmapped)} non-blank lines unmapped, first: {unmapped[:10]}")
    for p in problems:
        print("✗", p)
    print("Coverage OK: every non-blank line placed exactly once" if not problems else "Coverage FAILED")
    print(f"AIDLC-PB-SPLIT: {'FAIL' if problems else 'PASS'} {len(spec)} files, {len(problems)} problems")
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
