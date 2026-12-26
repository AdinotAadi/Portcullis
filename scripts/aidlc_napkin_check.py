#!/usr/bin/env python3
"""Validate the napkin runbook (aidlc-docs/napkin.md), standard library only.

  aidlc_napkin_check.py [<napkin.md>] [--root DIR]
  aidlc_napkin_check.py --selftest

Shape (from common/napkin.md):
  # Napkin Runbook
  ## Curation Rules          (first section; free text)
  ## <Category>              (one or more categories, each at most 10 numbered items)
  1. **[YYYY-MM-DD] Short rule**
     Do instead: <concrete repeatable action>
A category may be empty. Items are numbered 1..n without gaps; every item has a valid date and an
indented 'Do instead:' line directly after it. Any other unindented line in a category is a defect.
Exit: 0 pass, 1 fail (each defect printed with its line), 3 undecidable (file missing), 2 usage error.
"""
import datetime
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

MAX_ITEMS = 10
HEADER = '# Napkin Runbook'
RULES_SECTION = 'Curation Rules'
ITEM_RE = re.compile(r'^(\d+)\. (.*)$')
TITLE_RE = re.compile(r'^\*\*\[(\d{4}-\d{2}-\d{2})\] (\S.*?)\*\*\s*$')
DO_RE = re.compile(r'^\s{2,}Do instead: \S')


def valid_date(s):
    try:
        datetime.date.fromisoformat(s)
        return True
    except ValueError:
        return False


def structure_problems(lines, heads, cats):
    """Problems with the header line, the first section and the presence of a category."""
    out = []
    first = next((i for i, ln in enumerate(lines) if ln.strip()), None)
    if first is None or lines[first].strip() != HEADER:
        out.append(((first or 0) + 1, f"first line must be '{HEADER}'"))
    if not heads or heads[0][1] != RULES_SECTION:
        out.append((heads[0][0] + 1 if heads else 1, f"first '## ' section must be '{RULES_SECTION}'"))
    if not cats:
        out.append((1, f'at least one category section (## <name>) is required after {RULES_SECTION}'))
    return out


def check_item(lines, i, end, name, m, expect, problems):
    """Validate the numbered item at line i. Return (next line index, next expected number)."""
    if int(m.group(1)) != expect:
        problems.append((i + 1, f'[{name}] item numbered {m.group(1)}, expected {expect}'))
    nxt = int(m.group(1)) + 1
    tm = TITLE_RE.match(m.group(2))
    if not tm:
        problems.append((i + 1, f"[{name}] item must be '**[YYYY-MM-DD] Short rule**'"))
    elif not valid_date(tm.group(1)):
        problems.append((i + 1, f'[{name}] {tm.group(1)} is not a valid date'))
    j = i + 1
    while j < end and not lines[j].strip():
        j += 1
    has_do = j < end and bool(DO_RE.match(lines[j]))
    if not has_do:
        problems.append((i + 1, f"[{name}] item has no indented 'Do instead: ...' line after it"))
    return (j if has_do else i + 1), nxt


def check_category(lines, name, start, end, problems):
    """Validate one category section. Return its item count."""
    count, expect, i = 0, 1, start + 1
    while i < end:
        ln = lines[i]
        m = ITEM_RE.match(ln)
        if m:
            count += 1
            i, expect = check_item(lines, i, end, name, m, expect, problems)
            continue
        if ln.strip() and not ln.startswith((' ', '\t')):
            problems.append((i + 1, f'[{name}] unexpected line (only numbered items belong here)'))
        i += 1
    if count > MAX_ITEMS:
        problems.append((start + 1, f'[{name}] has {count} items, the cap is {MAX_ITEMS}; drop the lowest priority'))
    return count


def analyze(text):
    """Return (problems [(line, reason)], categories, items)."""
    lines = text.replace('\r\n', '\n').split('\n')
    heads = [(i, ln[3:].strip()) for i, ln in enumerate(lines) if ln.startswith('## ')]
    cats = [h for h in heads if h[1] != RULES_SECTION]
    problems = structure_problems(lines, heads, cats)
    total = 0
    bounds = [h[0] for h in heads] + [len(lines)]
    for k, (start, name) in enumerate(heads):
        if name != RULES_SECTION:
            total += check_category(lines, name, start, bounds[k + 1], problems)
    return problems, len(cats), total


def run(path):
    p = Path(path)
    if not p.is_file():
        print(f'UNDECIDABLE: {p} does not exist')
        return c.EXIT_UNDECIDABLE
    problems, cats, items = analyze(c.read_text(p))
    for line, why in sorted(problems):
        print(f'FAIL line {line}: {why}')
    print(('FAIL' if problems else 'PASS') + f': {cats} categor(ies), {items} item(s), {len(problems)} problem(s)')
    return c.EXIT_FAIL if problems else c.EXIT_PASS


GOOD = ('# Napkin Runbook\n\n## Curation Rules\n- Re-prioritize on every read.\n\n## Execution\n'
        '1. **[2026-12-04] Run the self-test first**\n   Do instead: python scripts/aidlc_hook_selftest.py\n'
        '2. **[2026-12-04] Quote Windows paths**\n   Do instead: wrap paths with spaces in double quotes.\n\n'
        '## User Directives\n1. **[2026-12-04] No co-author trailers**\n   Do instead: conventional commits only.\n')


def selftest():
    def good():
        assert analyze(GOOD)[0] == [], analyze(GOOD)[0]
        assert analyze(GOOD)[1:] == (2, 3)

    def empty_category_ok():
        assert analyze(GOOD + '\n## Empty\n')[0] == []

    def over_cap():
        items = ''.join(f'{n}. **[2026-12-04] Rule {n}**\n   Do instead: act {n}.\n' for n in range(1, 12))
        got = analyze('# Napkin Runbook\n\n## Curation Rules\n- x\n\n## Big\n' + items)[0]
        assert any('cap' in w for _, w in got), got
        ok = ''.join(f'{n}. **[2026-12-04] Rule {n}**\n   Do instead: act {n}.\n' for n in range(1, 11))
        assert analyze('# Napkin Runbook\n\n## Curation Rules\n- x\n\n## Ten\n' + ok)[0] == []

    def missing_do_instead():
        got = analyze(GOOD.replace('   Do instead: python scripts/aidlc_hook_selftest.py\n', ''))[0]
        assert any('Do instead' in w for _, w in got), got

    def bad_date():
        assert any('valid date' in w for _, w in analyze(GOOD.replace('2026-12-04', '2026-13-45', 1))[0])
        assert any('[YYYY-MM-DD]' in w for _, w in analyze(GOOD.replace('[2026-12-04]', '[YYYY-MM-DD]', 1))[0])

    def structure():
        assert analyze(GOOD.replace('# Napkin Runbook', '# Notes', 1))[0]
        assert analyze(GOOD.replace('## Curation Rules', '## Rules', 1))[0]
        assert analyze('# Napkin Runbook\n\n## Curation Rules\n- x\n')[0]
        assert any('unexpected' in w for _, w in analyze(GOOD + '\nstray text\n')[0])
        assert any('numbered' in w for _, w in analyze(GOOD.replace('2. **', '3. **', 1))[0])

    def exit_codes():
        with tempfile.TemporaryDirectory() as d:
            assert run(os.path.join(d, 'nope.md')) == c.EXIT_UNDECIDABLE
            f = os.path.join(d, 'napkin.md')
            Path(f).write_text(GOOD, encoding='utf-8')
            assert run(f) == c.EXIT_PASS
            Path(f).write_text(GOOD.replace('# Napkin Runbook', '# Other'), encoding='utf-8')
            assert run(f) == c.EXIT_FAIL

    return c.selftest_runner('aidlc_napkin_check', [
        ('good napkin passes', good), ('empty category allowed', empty_category_ok), ('cap of 10', over_cap),
        ('Do instead required', missing_do_instead), ('dates', bad_date), ('structure', structure),
        ('exit codes', exit_codes)])


def main(argv):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, OSError):
        pass
    if '--selftest' in argv:
        return selftest()
    if any(a in ('-h', '--help') for a in argv):
        print(__doc__)
        return 2
    root = argv[argv.index('--root') + 1] if '--root' in argv and argv.index('--root') + 1 < len(argv) else '.'
    pos = [a for i, a in enumerate(argv) if not a.startswith('--') and (i == 0 or argv[i - 1] != '--root')]
    return run(pos[0] if pos else Path(root) / 'aidlc-docs' / 'napkin.md')


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
