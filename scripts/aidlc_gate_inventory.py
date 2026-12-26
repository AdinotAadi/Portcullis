#!/usr/bin/env python3
"""Prove that a move or trim of rule text lost no rule. Standard library only.

  aidlc_gate_inventory.py snapshot <snapshot.json> [--root DIR]
  aidlc_gate_inventory.py check <snapshot.json> [--root DIR]
  aidlc_gate_inventory.py --selftest
An inventory holds two sets, taken over CLAUDE.md, the rule-details folder and the shared-skills folder:
  ids    rule and clause IDs (FL-, PA-, SF-, GP-, SL-, IF-, AB-, FRS-, AIDLC-XX-nnnn)
  lines  each normative line (MANDATORY, DO NOT, NEVER, MUST, CRITICAL, BLOCKING, hard constraint,
         Wait for Explicit Approval), reduced to lower-case words so a reflow does not count as a change
'check' passes when each item of the snapshot still exists somewhere in the current files. A rule that moved
to another file passes. A rule that was deleted or reworded is LOST and needs a human decision.
Exit: 0 pass, 1 lost items (printed), 2 usage error, 3 snapshot unreadable.
"""
import json
import re
import sys
import tempfile
from pathlib import Path

NORMATIVE = re.compile(r'MANDATORY|DO NOT|NEVER|MUST|CRITICAL|BLOCKING|hard constraint|Wait for Explicit Approval')
ID_RE = re.compile(r'\b(?:FL|PA|SF|GP|SL|IF|AB|FRS)-\d+\b|AIDLC-[A-Z]+-\d{4}')
GLOBS = ['CLAUDE.md', '.aidlc-rule-details/**/*.md', 'shared-skills/**/*.md']


def norm(line):
    return ' '.join(re.findall(r'[a-z0-9]+', line.lower()))


def inventory(root):
    ids, lines = set(), set()
    seen = set()
    for pat in GLOBS:
        for p in sorted(Path(root).glob(pat)):
            if p in seen or not p.is_file():
                continue
            seen.add(p)
            for line in p.read_text(encoding='utf-8', errors='ignore').splitlines():
                ids.update(ID_RE.findall(line))
                if NORMATIVE.search(line) and norm(line):
                    lines.add(norm(line))
    return {'ids': sorted(ids), 'lines': sorted(lines)}


def lost(snapshot, now):
    out = [('ID', i) for i in snapshot['ids'] if i not in set(now['ids'])]
    out += [('LINE', s) for s in snapshot['lines'] if s not in set(now['lines'])]
    return out


def selftest():
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / '.aidlc-rule-details').mkdir()
        a, b = root / 'CLAUDE.md', root / '.aidlc-rule-details' / 'x.md'
        a.write_text('# t\nNEVER skip the gate FL-1.\nplain line\n', encoding='utf-8')
        b.write_text('MUST keep the log. AIDLC-AB-0001\n', encoding='utf-8')
        snap = inventory(root)
        assert snap['ids'] == ['AIDLC-AB-0001', 'FL-1'], snap
        assert len(snap['lines']) == 2
        assert lost(snap, inventory(root)) == []
        # a move to another file and a reflow pass
        a.write_text('# t\nplain line\n', encoding='utf-8')
        b.write_text('MUST keep the log. AIDLC-AB-0001\n**NEVER**   skip the gate (FL-1).\n', encoding='utf-8')
        assert lost(snap, inventory(root)) == [], lost(snap, inventory(root))
        # a deletion fails, an ID loss fails, a reword fails
        b.write_text('MUST keep the log. AIDLC-AB-0001\n', encoding='utf-8')
        got = lost(snap, inventory(root))
        assert ('ID', 'FL-1') in got and any(k == 'LINE' for k, _ in got), got
        b.write_text('MUST keep the log. AIDLC-AB-0001\nNEVER skip the gate sometimes FL-1.\n', encoding='utf-8')
        assert any(k == 'LINE' for k, _ in lost(snap, inventory(root)))
        # files outside the globs are ignored
        (root / 'notes.md').write_text('NEVER skip the gate FL-1.\n', encoding='utf-8')
        b.write_text('MUST keep the log. AIDLC-AB-0001\n', encoding='utf-8')
        assert ('ID', 'FL-1') in lost(snap, inventory(root))
        # CLI
        s = root / 'snap.json'
        a.write_text('NEVER skip the gate FL-1.\n', encoding='utf-8')
        assert main(['snapshot', str(s), '--root', str(root)]) == 0
        assert main(['check', str(s), '--root', str(root)]) == 0
        a.write_text('x\n', encoding='utf-8')
        assert main(['check', str(s), '--root', str(root)]) == 1
        assert main(['check', str(root / 'none.json'), '--root', str(root)]) == 3
        assert main(['bogus']) == 2
    print('OK: aidlc_gate_inventory selftest (8 cases)')
    return 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    root = '.'
    if '--root' in argv:
        i = argv.index('--root')
        if i + 1 >= len(argv):
            print(__doc__)
            return 2
        root = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
    if len(argv) != 2 or argv[0] not in ('snapshot', 'check'):
        print(__doc__)
        return 2
    path = Path(argv[1])
    if argv[0] == 'snapshot':
        inv = inventory(root)
        path.write_text(json.dumps(inv, indent=1), encoding='utf-8')
        print(f'SNAPSHOT: {len(inv["ids"])} ids, {len(inv["lines"])} normative lines')
        return 0
    try:
        snap = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as e:
        print(f'UNREADABLE: {e}')
        return 3
    missing = lost(snap, inventory(root))
    for kind, item in missing:
        print(f'LOST {kind}: {item[:160]}')
    print('GATE-INVENTORY: ' + ('PASS' if not missing else f'FAIL ({len(missing)} lost)'))
    return 1 if missing else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
