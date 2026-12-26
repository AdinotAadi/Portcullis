#!/usr/bin/env python3
"""Check the always-on context evidence of a run (napkin, session memory, minimal-code ladder).

  aidlc_context_check.py start [--root DIR]
  aidlc_context_check.py close [--root DIR]
  aidlc_context_check.py --selftest

Reads the '## Always-On Context' section of <root>/aidlc-docs/aidlc-state.md:
  - **Napkin read**: <YYYY-MM-DD>, <n> entries
  - **Napkin curated this run**: yes|no change, <detail>
  - **Memory index read**: <YYYY-MM-DD>, <n> notes
  - **Memory notes written this run**: M-YYYYMMDD-NN[, M-...]
  - **Minimal-code ladder**: lite|full|ultra [, detail]   or   N/A: <reason>
  - **Documentation style (STE)**: checked <n> files, 0 hard, 0 diagram   or   N/A: <reason>
start  needs 'Napkin read' and 'Memory index read', a valid napkin and (when it exists) a valid memory dir.
close  needs all six fields (the style field must show 0 hard and 0 diagram findings, or N/A with a reason), every listed memory note to exist, a valid napkin and a valid memory dir.
A value that is empty, still a <placeholder> or TBD fails. Standard library only; no network.
Exit: 0 pass, 1 fail (each defect printed), 2 usage error, 3 undecidable (no aidlc-state.md).
"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

HERE = Path(__file__).resolve().parent
DATE = re.compile(r'\d{4}-\d{2}-\d{2}')
NOTE_ID = re.compile(r'M-\d{8}-\d{2}')
NAPKIN_READ = 'Napkin read'
MEMORY_READ = 'Memory index read'
NAPKIN_FILE = 'napkin.md'
FIELDS = [NAPKIN_READ, 'Napkin curated this run', MEMORY_READ, 'Memory notes written this run',
          'Minimal-code ladder', 'Documentation style (STE)']
START_FIELDS = [NAPKIN_READ, MEMORY_READ]


def section(text):
    head = re.search(r'^## Always-On Context[ \t]*\n', text, re.M)
    if not head:
        return None
    rest = text[head.end():]
    nxt = re.search(r'^## ', rest, re.M)
    return rest[:nxt.start()] if nxt else rest


def values(sec):
    out = {}
    for f in FIELDS:
        m = re.search(r'^- \*\*' + re.escape(f) + r'\*\*:[ \t]*(.*)$', sec, re.M)
        if m:
            out[f] = m.group(1).strip()
    return out


def placeholder(v):
    return (not v) or bool(re.search(r'<[^>]+>|\{\{|\bTBD\b', v))


def sub(script, args):
    r = subprocess.run([sys.executable, '-I', str(HERE / script), *args], capture_output=True, text=True)
    return r.returncode, (r.stdout + r.stderr).strip().splitlines()[-1:] or ['']


def date_errors(vals, errors):
    """Date checks for the two 'read' fields (the napkin one only when its field had no earlier defect)."""
    out = []
    v = vals.get(NAPKIN_READ, '')
    if (not errors or all(NAPKIN_READ not in e for e in errors)) and v and not placeholder(v) and not DATE.search(v):
        out.append("Napkin read needs a date (YYYY-MM-DD)")
    v = vals.get(MEMORY_READ, '')
    if v and not placeholder(v) and not DATE.search(v):
        out.append("Memory index read needs a date (YYYY-MM-DD)")
    return out


def field_errors(vals, need):
    out = []
    for f in need:
        v = vals.get(f)
        if v is None:
            out.append(f"missing field: {f}")
        elif placeholder(v):
            out.append(f"field not filled: {f}")
    return out


def curated_errors(vals):
    v = vals.get('Napkin curated this run', '')
    if v and not placeholder(v) and not re.match(r'(yes|no change)\b', v, re.I):
        return ["Napkin curated this run must start with 'yes' or 'no change'"]
    return []


def note_errors(vals, root):
    notes = root / 'aidlc-docs' / 'memory' / 'notes'
    ids = NOTE_ID.findall(vals.get('Memory notes written this run', ''))
    if not ids:
        return ["Memory notes written this run lists no note id (at least one note per run)"]
    out = []
    for i in ids:
        if not (notes.is_dir() and any(p.name.startswith(i + '-') or p.name == i + '.md' for p in notes.iterdir())):
            out.append(f"memory note {i} not found under aidlc-docs/memory/notes/")
    return out


def ladder_errors(vals):
    lv = vals.get('Minimal-code ladder', '')
    if lv and not placeholder(lv) and not (re.match(r'(lite|full|ultra)\b', lv) or re.match(r'N/A: .{3,}', lv)):
        return ["Minimal-code ladder must be lite, full or ultra, or 'N/A: <reason>'"]
    return []


def style_errors(vals):
    sv = vals.get('Documentation style (STE)', '')
    if not sv or placeholder(sv):
        return []
    m = re.match(r'checked (\d+) files?, (\d+) hard, (\d+) diagram', sv)
    if m:
        if int(m.group(2)) or int(m.group(3)):
            return ['Documentation style (STE) shows open findings: fix them and run aidlc_ste_check.py again']
        return []
    if not re.match(r'N/A: .{3,}', sv):
        return ["Documentation style (STE) must read 'checked <n> files, 0 hard, 0 diagram' or 'N/A: <reason>'"]
    return []


def close_errors(vals, root):
    return curated_errors(vals) + note_errors(vals, root) + ladder_errors(vals) + style_errors(vals)


def file_errors(root, mode):
    out = []
    napkin = root / 'aidlc-docs' / NAPKIN_FILE
    if not napkin.is_file():
        out.append('aidlc-docs/napkin.md does not exist')
    else:
        rc, last = sub('aidlc_napkin_check.py', [str(napkin)])
        if rc != 0:
            out.append('napkin check failed: ' + last[0])
    memdir = root / 'aidlc-docs' / 'memory'
    if memdir.is_dir():
        rc, last = sub('aidlc_memory.py', ['check', '--root', str(root)])
        if rc != 0:
            out.append('memory check failed: ' + last[0])
    elif mode == 'close':
        out.append('aidlc-docs/memory/ does not exist')
    return out


def check(root, mode):
    root = Path(root)
    state = root / 'aidlc-docs' / 'aidlc-state.md'
    if not state.is_file():
        print('UNDECIDABLE: aidlc-docs/aidlc-state.md not found')
        return c.EXIT_UNDECIDABLE
    sec = section(state.read_text(encoding='utf-8'))
    errors = []
    if sec is None:
        errors.append("aidlc-state.md has no '## Always-On Context' section")
        vals = {}
    else:
        vals = values(sec)
    errors += field_errors(vals, FIELDS if mode == 'close' else START_FIELDS)
    errors += date_errors(vals, errors)
    if mode == 'close':
        errors += close_errors(vals, root)
    errors += file_errors(root, mode)
    for e in errors:
        print('FAIL ' + e)
    print('QA-CONTEXT: ' + mode + ' ' + ('PASS' if not errors else 'FAIL'))
    return c.EXIT_PASS if not errors else c.EXIT_FAIL


STATE_OK = """## Always-On Context
- **Napkin read**: 2026-12-04, 1 entries
- **Napkin curated this run**: yes, 1 added
- **Memory index read**: 2026-12-04, 1 notes
- **Memory notes written this run**: M-20261204-01
- **Minimal-code ladder**: full
- **Documentation style (STE)**: checked 3 files, 0 hard, 0 diagram
"""
NAPKIN = ("# Napkin Runbook\n\n## Curation Rules\n- x\n\n## User Directives\n1. **[2026-12-04] A rule**\n"
          "   Do instead: do the thing.\n")
NOTE = ("# T\n\n- id: M-20261204-01\n- date: 2026-12-04\n- stage: Build and Test\n- tags: a\n- status: active\n\n"
        "## Summary\nS\n\n## Detail\nD\n\n## Evidence\nE\n\n## Verification\nverified against code: yes, 2026-12-04\n")


def selftest():
    def make(d, state=STATE_OK, with_note=True):
        docs = Path(d) / 'aidlc-docs'
        (docs / 'memory' / 'notes').mkdir(parents=True)
        (docs / 'aidlc-state.md').write_text('# state\n\n' + state, encoding='utf-8')
        (docs / 'napkin.md').write_text(NAPKIN, encoding='utf-8')
        if with_note:
            (docs / 'memory' / 'notes' / 'M-20261204-01-t.md').write_text(NOTE, encoding='utf-8')
        sub('aidlc_memory.py', ['rebuild', '--root', str(d)])

    def good():
        with tempfile.TemporaryDirectory() as d:
            make(d)
            assert check(d, 'close') == c.EXIT_PASS and check(d, 'start') == c.EXIT_PASS

    def undecidable():
        with tempfile.TemporaryDirectory() as d:
            assert check(d, 'start') == c.EXIT_UNDECIDABLE

    def missing_section():
        with tempfile.TemporaryDirectory() as d:
            make(d, state='## Other\n- x\n')
            assert check(d, 'start') == c.EXIT_FAIL

    def placeholder_fails():
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('2026-12-04, 1 entries', '<date>, <n> entries'))
            assert check(d, 'start') == c.EXIT_FAIL

    def no_note_fails_close_only():
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('M-20261204-01', 'none'), with_note=False)
            assert check(d, 'start') == c.EXIT_PASS, 'start does not need a note'
            assert check(d, 'close') == c.EXIT_FAIL

    def unknown_note_fails():
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('M-20261204-01', 'M-20261204-09'))
            assert check(d, 'close') == c.EXIT_FAIL

    def ladder_values():
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('full', 'N/A: documentation-only change'))
            assert check(d, 'close') == c.EXIT_PASS
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('full', 'maybe'))
            assert check(d, 'close') == c.EXIT_FAIL

    def style_values():
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('0 hard, 0 diagram', '2 hard, 0 diagram'))
            assert check(d, 'close') == c.EXIT_FAIL
            assert check(d, 'start') == c.EXIT_PASS, 'start does not need the style field'
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('checked 3 files, 0 hard, 0 diagram', 'N/A: no documents written'))
            assert check(d, 'close') == c.EXIT_PASS
        with tempfile.TemporaryDirectory() as d:
            make(d, state=STATE_OK.replace('checked 3 files, 0 hard, 0 diagram', 'done'))
            assert check(d, 'close') == c.EXIT_FAIL

    def bad_napkin_fails():
        with tempfile.TemporaryDirectory() as d:
            make(d)
            (Path(d) / 'aidlc-docs' / 'napkin.md').write_text('# Napkin Runbook\n\n## Curation Rules\n\n## X\n1. bad\n',
                                                              encoding='utf-8')
            assert check(d, 'start') == c.EXIT_FAIL

    return c.selftest_runner('aidlc_context_check', [
        ('good', good), ('undecidable', undecidable), ('missing section', missing_section),
        ('placeholder fails', placeholder_fails), ('note needed at close only', no_note_fails_close_only),
        ('unknown note fails', unknown_note_fails), ('ladder values', ladder_values), ('style values', style_values),
        ('bad napkin fails', bad_napkin_fails)])


def main(argv):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, OSError):
        pass
    if '--selftest' in argv:
        return selftest()
    if not argv or argv[0] not in ('start', 'close') or any(a in ('-h', '--help') for a in argv):
        print(__doc__)
        return 2
    root = argv[argv.index('--root') + 1] if '--root' in argv and argv.index('--root') + 1 < len(argv) else '.'
    return check(root, argv[0])


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
