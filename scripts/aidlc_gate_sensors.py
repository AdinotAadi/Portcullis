#!/usr/bin/env python3
"""Mechanical pre-approval sensors for AI-DLC artifacts (standard library only).

  aidlc_gate_sensors.py sections  <artifact.md> <template.md>
  aidlc_gate_sensors.py collisions <plan.md>
  aidlc_gate_sensors.py debt       <known-debt.md> <reference.md>
  aidlc_gate_sensors.py advisories <impact.md> <findings.md> [<findings.md> ...]
  aidlc_gate_sensors.py check      <dir> [--templates DIR] [--debt FILE]
  aidlc_gate_sensors.py --selftest

Conventions (templates/artifacts/*.template.md): required sections are '## ' headings; an unfilled
placeholder is {{like this}}; template guidance is an HTML comment starting '<!-- GUIDANCE:'.
Template headings are read from the template file at runtime, never hardcoded.
Exit: 0 pass, 1 a sensor failed, 3 undecidable (missing template or nothing to read).
"""
import os
import random
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

PLACEHOLDER = re.compile(r'\{\{[^{}\n]*\}\}')
GUIDANCE = re.compile(r'<!--\s*GUIDANCE:')
SPEC_FILE = 'spec.md'
PLAN_FILE = 'plan.md'


def headings(text):
    in_code = False
    out = []
    for line in text.splitlines():
        if line.lstrip().startswith('```'):
            in_code = not in_code
        elif not in_code and line.startswith('## '):
            out.append(line[3:].strip())
    return out


def strip_fences(text):
    return re.sub(r'```.*?```', '', text, flags=re.S)


def sensor_sections(artifact, template):
    """S1: findings list (empty = pass). Template headings must appear in order; no placeholders or guidance remain."""
    findings = []
    want, have = headings(template), headings(artifact)
    pos = 0
    for h in want:
        try:
            pos = have.index(h, pos) + 1
        except ValueError:
            kind = 'out of order' if h in have else 'missing'
            findings.append(f'S1 section "{h}" {kind}')
    body = strip_fences(artifact)
    for m in sorted(set(PLACEHOLDER.findall(body))):
        findings.append(f'S1 placeholder survives: {m}')
    if GUIDANCE.search(body):
        findings.append('S1 template guidance comment survives (<!-- GUIDANCE:)')
    return findings


def _split_files(cell):
    cell = re.sub(r'<br\s*/?>', ',', cell)
    parts = re.split(r'[,;\s]+', cell.replace('`', ''))
    return [c.norm(p) for p in parts if p and p not in ('-', 'n/a', 'N/A')]


def sensor_collisions(plan):
    """S4: tasks of one wave naming one file. Needs a table with Task, File set and Wave columns."""
    waves, seen_table = {}, False
    for header, row in c.table_rows(plan):
        lowered = [h.lower() for h in header]
        idx = {k: next((i for i, h in enumerate(lowered) if k in h), None) for k in ('task', 'file', 'wave')}
        if None in idx.values() or len(row) <= max(idx.values()):
            continue
        seen_table = True
        wave = row[idx['wave']].strip()
        for f in _split_files(row[idx['file']]):
            waves.setdefault(wave, {}).setdefault(f, set()).add(row[idx['task']].strip())
    if not seen_table:
        return None  # undecidable: no task table
    return [f'S4 wave {w}: {f} is named by tasks {", ".join(sorted(t))}'
            for w, files in sorted(waves.items()) for f, t in sorted(files.items()) if len(t) > 1]


def sensor_debt(ledger, reference):
    """D6: every pending-acceptance ledger row must be named in the reference document."""
    pending = []
    for header, row in c.table_rows(ledger):
        lowered = [h.lower() for h in header]
        if 'id' not in lowered or 'status' not in lowered:
            continue
        i, s = lowered.index('id'), lowered.index('status')
        if len(row) > max(i, s) and 'pending-acceptance' in row[s].lower():
            pending.append(row[i])
    return [f'D6 debt {d} is pending-acceptance but not named in the reference document'
            for d in sorted(set(pending)) if d not in reference]


def advisory_ids(findings_text):
    ids = []
    for header, row in c.table_rows(findings_text):
        low = [h.lower() for h in header]
        if 'id' not in low:
            continue
        i = low.index('id')
        if any('advisory' in cell.lower() for j, cell in enumerate(row) if j != i) and len(row) > i:
            ids.append(row[i])
    return ids


def sensor_advisories(impact, findings_texts):
    """R5: every ADVISORY finding ID is named in the impact document."""
    missing = sorted({a for t in findings_texts for a in advisory_ids(t) if a and a not in impact})
    return [f'R5 advisory {a} is not named in the impact document' for a in missing]


def _read(path):
    return c.read_text(path)


def template_results(d, templates):
    """Return (results, checked), or None when the template directory is missing (the message is printed)."""
    results, checked = [], 0
    tdir = Path(templates) if templates else None
    if tdir and tdir.is_dir():
        for t in sorted(tdir.glob('*.template.md')):
            a = d / (t.name.replace('.template.md', '.md'))
            if a.is_file():
                checked += 1
                results.append((a.name, sensor_sections(_read(a), _read(t))))
    elif templates:
        print(f'UNDECIDABLE: template directory {templates} not found')
        return None
    return results, checked


def plan_results(d):
    """Return (checked, results, undecidable) for the wave collision sensor."""
    plan = d / PLAN_FILE
    if not plan.is_file():
        return 0, [], False
    col = sensor_collisions(_read(plan))
    if col is None:
        print('UNCHECKED S4: plan.md has no task table with Task, File set and Wave columns')
        return 1, [], True
    return 1, [('plan.md collisions', col)], False


def debt_results(d, debt):
    ref = d / SPEC_FILE
    if debt and Path(debt).is_file() and ref.is_file():
        return 1, [('known-debt', sensor_debt(_read(debt), _read(ref)))]
    return 0, []


def advisory_results(d):
    impact = d / 'impact.md'
    finds = sorted((d / 'reviews').glob('*.md')) if (d / 'reviews').is_dir() else []
    if impact.is_file() and finds:
        return 1, [('advisories', sensor_advisories(_read(impact), [_read(f) for f in finds]))]
    return 0, []


def report(results):
    """Print each result and return True when any sensor found something."""
    failed = False
    for name, findings in results:
        print(f'{"FAIL" if findings else "PASS"} {name}')
        for f in findings:
            print('  ' + f)
            failed = True
    return failed


def exit_code(failed, undecidable):
    if failed:
        return c.EXIT_FAIL
    if undecidable:
        return c.EXIT_UNDECIDABLE
    return c.EXIT_PASS


def run_check(directory, templates, debt):
    d = Path(directory)
    if not d.is_dir():
        print(f'UNDECIDABLE: {d} is not a directory')
        return c.EXIT_UNDECIDABLE
    tr = template_results(d, templates)
    if tr is None:
        return c.EXIT_UNDECIDABLE
    results, checked = tr
    n, res, undecidable = plan_results(d)
    checked += n
    results += res
    n, res = debt_results(d, debt)
    checked += n
    results += res
    n, res = advisory_results(d)
    checked += n
    results += res
    if checked == 0:
        print('UNDECIDABLE: no artifact was read, so nothing was checked')
        return c.EXIT_UNDECIDABLE
    return exit_code(report(results), undecidable)


def selftest():
    tpl = '# T\n## Intent\n<!-- GUIDANCE: say why -->\n## Scope\n{{scope}}\n## Risks\n'
    good = '# T\n## Intent\nwhy\n## Scope\nsmall\n## Risks\nnone\n'
    plan = ('| Task | Component | File set | Wave |\n|---|---|---|---|\n| t1 | a | src/a.py, src/b.py | 1 |\n'
            '| t2 | b | src/b.py | 1 |\n| t3 | c | src/b.py | 2 |\n')
    def s1():
        assert sensor_sections(good, tpl) == []
        f = sensor_sections('## Scope\nx\n## Intent\ny\n', tpl)
        assert any('missing' in x for x in f) and any('out of order' in x for x in f), f
        f = sensor_sections(good.replace('small', '{{scope}}') + '<!-- GUIDANCE: x -->', tpl)
        assert any('placeholder' in x for x in f) and any('guidance' in x for x in f), f
        assert sensor_sections('## Intent\n```\n{{in code}}\n```\n## Scope\na\n## Risks\nb\n', tpl) == []
    def s4():
        f = sensor_collisions(plan)
        assert len(f) == 1 and 'src/b.py' in f[0] and 'wave 1' in f[0], f
        assert sensor_collisions('no table') is None
    def d6():
        ledger = '| id | status | note |\n|---|---|---|\n| KD-1 | pending-acceptance | x |\n| KD-2 | accepted | y |\n'
        assert len(sensor_debt(ledger, 'mentions KD-2 only')) == 1
        assert sensor_debt(ledger, 'KD-1 named') == []
    def r5():
        finds = '| ID | Severity |\n|---|---|\n| F-1 | BLOCKING |\n| F-2 | ADVISORY |\n'
        assert sensor_advisories('nothing', [finds]) == ['R5 advisory F-2 is not named in the impact document']
        assert sensor_advisories('F-2 handled', [finds]) == []
    def idempotent_and_order_free():
        rng = random.Random(7)
        lines = plan.splitlines()
        head, rows = lines[:2], lines[2:]
        base = sensor_collisions(plan)
        for _ in range(25):
            rng.shuffle(rows)
            shuffled = '\n'.join(head + rows) + '\n'
            assert sorted(sensor_collisions(shuffled)) == sorted(base)
            assert sensor_collisions(shuffled) == sensor_collisions(shuffled)
            assert sensor_sections(good, tpl) == sensor_sections(good, tpl)
    def cli():
        with tempfile.TemporaryDirectory() as d:
            t, f = Path(d, 'tpl'), Path(d, 'feat')
            t.mkdir(); f.mkdir()
            (t / 'spec.template.md').write_text(tpl, encoding='utf-8')
            assert run_check(f, str(t), None) == c.EXIT_UNDECIDABLE, 'nothing read must be undecidable'
            (f / SPEC_FILE).write_text(good, encoding='utf-8')
            assert run_check(f, str(t), None) == c.EXIT_PASS
            (f / SPEC_FILE).write_text('## Intent\n', encoding='utf-8')
            assert run_check(f, str(t), None) == c.EXIT_FAIL
            assert run_check(f, str(Path(d, 'nope')), None) == c.EXIT_UNDECIDABLE
    return c.selftest_runner('aidlc_gate_sensors', [('S1 sections', s1), ('S4 collisions', s4), ('D6 debt', d6),
                                                    ('R5 advisories', r5), ('property: idempotent, order free', idempotent_and_order_free),
                                                    ('check CLI exits', cli)])


def sensor_findings(cmd, args):
    """Return (status, findings). status is 'ok', 'usage' or 'undecidable'."""
    if cmd == 'sections' and len(args) == 2:
        return 'ok', sensor_sections(_read(args[0]), _read(args[1]))
    if cmd == 'collisions' and len(args) == 1:
        found = sensor_collisions(_read(args[0]))
        return ('ok', found) if found is not None else ('undecidable', None)
    if cmd == 'debt' and len(args) == 2:
        return 'ok', sensor_debt(_read(args[0]), _read(args[1]))
    if cmd == 'advisories' and len(args) >= 2:
        return 'ok', sensor_advisories(_read(args[0]), [_read(a) for a in args[1:]])
    return 'usage', None


def main(argv):
    if '--selftest' in argv:
        return selftest()
    if not argv:
        print(__doc__)
        return c.EXIT_UNDECIDABLE
    cmd, args = argv[0], argv[1:]
    try:
        if cmd == 'check' and args:
            opts = {args[i]: args[i + 1] for i in range(1, len(args) - 1, 2)}
            return run_check(args[0], opts.get('--templates'), opts.get('--debt'))
        status, f = sensor_findings(cmd, args)
    except OSError as exc:
        print(f'UNDECIDABLE: {exc}')
        return c.EXIT_UNDECIDABLE
    if status == 'usage':
        print(__doc__)
        return c.EXIT_UNDECIDABLE
    if status == 'undecidable':
        print('UNDECIDABLE: no task table with Task, File set and Wave columns')
        return c.EXIT_UNDECIDABLE
    for line in f:
        print(line)
    print('FAIL' if f else 'PASS')
    return c.EXIT_FAIL if f else c.EXIT_PASS


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
