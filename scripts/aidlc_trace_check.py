#!/usr/bin/env python3
"""Traceability: requirement -> test-spec -> test -> plan step. Orphans fail.

  aidlc_trace_check.py <feature-dir> [--requirements FILE] [--root PROJECT_ROOT]
  aidlc_trace_check.py --selftest

Reads, in <feature-dir>: requirements (default requirements.md, else requirements-spec.md, else spec.md), plan.md, and
test-specs/*.test-spec.md. Requirement IDs: table rows `| FR-1 | ...` or bullets `- **FR-1** ...`.
A test-spec has a table with a "Traces to" column and, optionally, a "Test" column whose backticked
paths must exist under --root. Findings:
  ORPHAN-REQUIREMENT     requirement no test-spec row traces to                       (fatal)
  UNPLANNED-REQUIREMENT  requirement ID not named anywhere in plan.md                 (fatal)
  DANGLING-TRACE         a trace to an ID that is not a requirement                   (fatal)
  MISSING-TEST           a backticked test path that does not exist                   (fatal)
  MISSING-DOCUMENT       requirements or plan.md absent                               (fatal)
  UNTRACED-TEST          a test-spec row with an empty Traces to cell                 (reported)
  INSPECTED              a requirement marked (verified by inspection: <evidence>)    (reported)
IDs under a heading that contains the word acceptance are criteria, not requirements. A requirement with the mark
(3 characters of evidence or more) needs no test-spec row. It still needs a plan step.
Exit: 0 pass, 1 fatal finding, 3 nothing readable.
"""
import itertools
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

ID = r'[A-Z][A-Z0-9]*-\d+|[A-Z]{1,4}\d+'
ID_RE = re.compile(r'\b(?:' + ID + r')\b')
PLAN_FILE = 'plan.md'
REQUIREMENT_NAMES = ('requirements.md', 'requirements-spec.md', 'spec.md')
SPEC_FILE = 'a.test-spec.md'
MARK_RE = re.compile(r'\(verified by inspection:([^)]*)\)', re.I)
MIN_EVIDENCE = 3
FATAL = {'ORPHAN-REQUIREMENT', 'UNPLANNED-REQUIREMENT', 'DANGLING-TRACE', 'MISSING-TEST', 'MISSING-DOCUMENT'}


def line_id(line):
    m = re.match(r'^\s*\|\s*\**(' + ID + r')\**\s*\|', line) or re.match(r'^\s*[-*]\s+\**(' + ID + r')\**[\s:.]', line)
    return m.group(1) if m else None


def id_lines(text):
    """Yield (id, line, is_criterion). Lines under a heading with the word acceptance are criteria."""
    criteria = fenced = False
    for line in text.splitlines():
        if line.lstrip().startswith('```'):
            fenced = not fenced
        elif fenced:
            continue
        elif line.lstrip().startswith('#'):
            criteria = 'acceptance' in line.lower()
        elif line_id(line):
            yield line_id(line), line, criteria


PREFIX_RE = re.compile(r'^Requirement prefixes:[ \t]*(.+)$', re.M)


def requirement_lines(text):
    """Lines with an ID outside the acceptance sections. A line 'Requirement prefixes: FR, NFR' limits them to those prefixes."""
    m = PREFIX_RE.search(text)
    allowed = {p.strip() for p in m.group(1).split(',') if p.strip()} if m else None
    return ((i, line) for i, line, criterion in id_lines(text)
            if not criterion and (allowed is None or i.split('-')[0] in allowed))


def requirement_ids(text):
    return {i for i, _ in requirement_lines(text)}


def criteria_ids(text):
    return {i for i, _, criterion in id_lines(text) if criterion}


def inspected_marks(text):
    """{id: evidence} for each requirement with (verified by inspection: <evidence>), evidence of 3 characters or more."""
    out = {}
    for i, line in requirement_lines(text):
        m = MARK_RE.search(line)
        evidence = m.group(1).strip() if m else ''
        if len(evidence) >= MIN_EVIDENCE and not evidence.startswith('<'):
            out[i] = evidence
    return out


def spec_rows(text):
    """Yield (traces_cell, test_cell or None) for each row of a table that has a 'Traces to' column."""
    for header, row in c.table_rows(text):
        low = [h.lower() for h in header]
        t = next((i for i, h in enumerate(low) if 'traces to' in h), None)
        if t is None or len(row) <= t:
            continue
        k = next((i for i, h in enumerate(low) if h in ('test', 'tests', 'test file', 'test path')), None)
        yield row[t], (row[k] if k is not None and len(row) > k else None)


def missing_tests(test, root):
    """Backticked test paths in a Test cell that do not exist under root."""
    out = []
    for p in re.findall(r'`([^`]+)`', test or ''):
        if ('/' in p or '.' in p) and not (Path(root) / p.split('::')[0]).exists():
            out.append(('MISSING-TEST', p))
    return out


def spec_findings(spec_texts, reqs, root, criteria=frozenset()):
    """Return (traced requirement IDs, findings) for the test-spec tables."""
    traced, out = set(), []
    for st in spec_texts:
        for traces, test in spec_rows(st):
            ids = set(ID_RE.findall(traces))
            traced |= ids
            if not ids:
                out.append(('UNTRACED-TEST', f'row with empty Traces to cell (test: {test or "?"})'))
            out += [('DANGLING-TRACE', f'{i} is not a requirement') for i in sorted(ids - reqs - criteria)]
            if root and test:
                out += missing_tests(test, root)
    return traced, out


def requirement_findings(reqs, traced, plan_text, marks):
    out = []
    for r in sorted(reqs):
        if r in marks:
            out.append(('INSPECTED', f'{r}: {marks[r]}'))
        elif r not in traced:
            out.append(('ORPHAN-REQUIREMENT', r))
        if not re.search(r'\b' + re.escape(r) + r'\b', plan_text):
            out.append(('UNPLANNED-REQUIREMENT', r))
    return out


def analyze(req_text, plan_text, spec_texts, root=None):
    """Return a sorted list of (code, detail)."""
    reqs = requirement_ids(req_text)
    traced, out = spec_findings(spec_texts, reqs, root, criteria_ids(req_text))
    out += requirement_findings(reqs, traced, plan_text, inspected_marks(req_text))
    return sorted(set(out))


def find_documents(d, req_file):
    """Return (requirements path or None, plan path, spec paths, MISSING-DOCUMENT findings)."""
    req = Path(req_file) if req_file else next((d / n for n in REQUIREMENT_NAMES if (d / n).is_file()), None)
    plan = d / PLAN_FILE
    specs = sorted((d / 'test-specs').glob('*.test-spec.md')) if (d / 'test-specs').is_dir() else []
    docs = []
    if req is None or not Path(req).is_file():
        docs.append(('MISSING-DOCUMENT', 'requirements.md, requirements-spec.md or spec.md'))
    if not plan.is_file():
        docs.append(('MISSING-DOCUMENT', PLAN_FILE))
    return req, plan, specs, docs


def run(directory, req_file=None, root=None):
    d = Path(directory)
    if not d.is_dir():
        print(f'UNDECIDABLE: {d} is not a directory')
        return c.EXIT_UNDECIDABLE
    req, plan, specs, docs = find_documents(d, req_file)
    if docs and not specs and len(docs) == 2:
        print('UNDECIDABLE: no requirements, plan or test-specs were read, so nothing was checked')
        return c.EXIT_UNDECIDABLE
    if docs:
        for code, detail in docs:
            print(f'{code} {detail}')
        return c.EXIT_FAIL
    if not specs:
        print('MISSING-DOCUMENT test-specs/*.test-spec.md')
        return c.EXIT_FAIL
    findings = analyze(c.read_text(req), c.read_text(plan), [c.read_text(s) for s in specs], root)
    for code, detail in findings:
        print(f'{code} {detail}' + ('' if code in FATAL else ' (reported)'))
    fatal = [f for f in findings if f[0] in FATAL]
    print(('FAIL' if fatal else 'PASS') + f': {len(requirement_ids(c.read_text(req)))} requirement(s), {len(specs)} test-spec(s)')
    return c.EXIT_FAIL if fatal else c.EXIT_PASS


def selftest():
    req = '| ID | Requirement |\n|---|---|\n| FR-1 | a |\n| FR-2 | b |\n- **FR-3** c\n'
    plan = '- [ ] step for FR-1\n- [ ] step for FR-2 and FR-3\n'
    spec = '| Test | Traces to |\n|---|---|\n| `tests/t1.py` | FR-1 |\n| `tests/t2.py` | FR-2, FR-9 |\n| `tests/t3.py` | |\n'
    PREFIXED = 'Requirement prefixes: FR, NFR\n| ID | R |\n|---|---|\n| FR-1 | a |\n| NFR-1 | b |\n| EC-1 | edge case |\n- **UF-1** a flow\n'
    PLAN12 = '- [ ] FR-1 and FR-2'
    MARKED = '| ID | R |\n|---|---|\n| FR-1 | a |\n- **FR-2** a text rule (verified by inspection: grep of the rule numbers)\n'
    SPEC1 = '| Test | Traces to |\n|---|---|\n| `tests/t1.py` | FR-1 |\n'
    def ids():
        assert requirement_ids(req) == {'FR-1', 'FR-2', 'FR-3'}
        assert requirement_ids(PREFIXED) == {'FR-1', 'NFR-1'}, requirement_ids(PREFIXED)
    def findings():
        res = analyze(req, plan, [spec])
        got = {x[0] + ' ' + x[1] for x in res}
        assert ('ORPHAN-REQUIREMENT', 'FR-3') in res and ('DANGLING-TRACE', 'FR-9 is not a requirement') in res, got
        assert any(g.startswith('UNTRACED-TEST') for g in got) and not any('UNPLANNED' in g for g in got), got
        assert any(x[0] == 'UNPLANNED-REQUIREMENT' for x in analyze(req, '- [ ] only FR-1', [spec]))
    def missing_test():
        with tempfile.TemporaryDirectory() as d:
            Path(d, 'tests').mkdir()
            Path(d, 'tests', 't1.py').write_text('', encoding='utf-8')
            got = analyze(req, plan, [spec], d)
            assert ('MISSING-TEST', 'tests/t2.py') in got and ('MISSING-TEST', 'tests/t1.py') not in got, got
    def cli():
        with tempfile.TemporaryDirectory() as d:
            assert run(d) == c.EXIT_UNDECIDABLE, 'empty dir reads nothing'
            f = Path(d)
            (f / 'test-specs').mkdir()
            (f / 'requirements.md').write_text('| ID | R |\n|---|---|\n| FR-1 | a |\n', encoding='utf-8')
            (f / PLAN_FILE).write_text('- [ ] FR-1\n', encoding='utf-8')
            (f / 'test-specs' / SPEC_FILE).write_text('| Traces to |\n|---|\n| FR-1 |\n', encoding='utf-8')
            assert run(d) == c.EXIT_PASS
            (f / 'test-specs' / SPEC_FILE).write_text('| Traces to |\n|---|\n| FR-7 |\n', encoding='utf-8')
            assert run(d) == c.EXIT_FAIL
        with tempfile.TemporaryDirectory() as d2:
            g = Path(d2)
            (g / 'test-specs').mkdir()
            (g / 'requirements-spec.md').write_text('| ID | R |\n|---|---|\n| FR-1 | a |\n', encoding='utf-8')
            (g / PLAN_FILE).write_text('- [ ] FR-1\n', encoding='utf-8')
            (g / 'test-specs' / SPEC_FILE).write_text('| Traces to |\n|---|\n| FR-1 |\n', encoding='utf-8')
            assert run(d2) == c.EXIT_PASS, 'requirements-spec.md is found by default'
    def acceptance_section():
        text = '## Requirements\n- **FR-1** a\n## Acceptance criteria\n- **AC-1** (FR-1) x\n'
        assert requirement_ids(text) == {'FR-1'}, requirement_ids(text)

    def inspected_covered():
        res = analyze(MARKED, PLAN12, [SPEC1])
        assert ('INSPECTED', 'FR-2: grep of the rule numbers') in res, res
        assert not [x for x in res if x[0] in FATAL], res

    def short_evidence():
        res = analyze(MARKED.replace('grep of the rule numbers', 'ab'), PLAN12, [SPEC1])
        assert ('ORPHAN-REQUIREMENT', 'FR-2') in res and not any(x[0] == 'INSPECTED' for x in res), res

    def inspected_needs_plan():
        res = analyze(MARKED, '- [ ] only FR-1', [SPEC1])
        assert any(x[0] == 'UNPLANNED-REQUIREMENT' for x in res) and ('ORPHAN-REQUIREMENT', 'FR-2') not in res, res

    def inspected_traced():
        spec = SPEC1 + '| `tests/t2.py` | FR-2 |\n'
        res = analyze(MARKED, PLAN12, [spec])
        assert not [x for x in res if x[0] in FATAL], res

    def cli_inspected():
        with tempfile.TemporaryDirectory() as d:
            f = Path(d)
            (f / 'test-specs').mkdir()
            (f / REQUIREMENT_NAMES[0]).write_text(MARKED, encoding='utf-8')
            (f / PLAN_FILE).write_text('- [ ] FR-1 and FR-2\n', encoding='utf-8')
            (f / 'test-specs' / SPEC_FILE).write_text(SPEC1, encoding='utf-8')
            assert run(d) == c.EXIT_PASS

    def section_order():
        lines = ['- **AC-1** (FR-1) x', '- **AC-2** (FR-2) y', '- **AC-3** z']
        for order in itertools.permutations(lines):
            text = '## Requirements\n- **FR-1** a\n- **FR-2** b\n## Acceptance criteria\n' + '\n'.join(order) + '\n'
            assert requirement_ids(text) == {'FR-1', 'FR-2'}, order

    def placeholder_not_accepted():
        res = analyze(MARKED.replace('grep of the rule numbers', '<evidence>'), PLAN12, [SPEC1])
        assert ('ORPHAN-REQUIREMENT', 'FR-2') in res and not any(x[0] == 'INSPECTED' for x in res), res

    def criterion_may_be_traced():
        req = '## Requirements\n- **FR-1** a\n## Acceptance criteria\n- **AC-1** (FR-1) x\n'
        spec = '| Test | Traces to |\n|---|---|\n| `tests/t1.py` | FR-1, AC-1 |\n'
        res = analyze(req, '- [ ] FR-1', [spec])
        assert not [x for x in res if x[0] in FATAL], res

    def fenced_comment_is_not_heading():
        text = '## Requirements\n- **FR-1** a\n## Acceptance criteria\n```sh\n# run it\n```\n- **AC-1** (FR-1) x\n'
        assert requirement_ids(text) == {'FR-1'}, requirement_ids(text)

    return c.selftest_runner('aidlc_trace_check', [('ids', ids), ('findings', findings), ('missing test path', missing_test), ('cli exits', cli),
        ('acceptance section is not a requirement', acceptance_section), ('inspected requirement is covered', inspected_covered),
        ('short evidence is not accepted', short_evidence), ('inspected requirement needs a plan step', inspected_needs_plan),
        ('inspected requirement may be traced', inspected_traced), ('cli passes with an inspected requirement', cli_inspected),
        ('section order does not matter', section_order),
        ('placeholder evidence is not accepted', placeholder_not_accepted),
        ('a criterion may be traced', criterion_may_be_traced),
        ('a comment in a code block is not a heading', fenced_comment_is_not_heading)])


def main(argv):
    if '--selftest' in argv:
        return selftest()
    if not argv or argv[0].startswith('--'):
        print(__doc__)
        return c.EXIT_UNDECIDABLE
    opts = {argv[i]: argv[i + 1] for i in range(1, len(argv) - 1, 2)}
    return run(argv[0], opts.get('--requirements'), opts.get('--root'))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
