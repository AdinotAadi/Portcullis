#!/usr/bin/env python3
"""Check the agent roles, the verification evidence, the judge grades and the parallel plan. Standard library only.

  aidlc_roles_check.py roles [ROOT]               table of common/agent-roles.md and the agent brief template agree
  aidlc_roles_check.py evidence FILE              verifier evidence file (templates/artifacts/verify-evidence.template.md)
  aidlc_roles_check.py grades EVIDENCE GRADES     judge grade file against the evidence file
  aidlc_roles_check.py units FILE                 parallel group: lines "Unit: NAME | path, path"
  aidlc_roles_check.py --selftest
Exit: 0 pass, 1 any finding, 2 usage error, 3 file unreadable.
The script checks structure and proof. It does not judge whether the evidence is good.
"""
import re
import sys
import tempfile
from pathlib import Path

ROLES = {'orchestrator': ('opus', 'low'), 'worker': ('sonnet', 'low'), 'verifier': ('sonnet', 'low'),
         'judge': ('sonnet', 'low'), 'memory': ('sonnet', 'low')}
SHARED = ['audit.md', 'aidlc-state.md', 'changelog.md', 'napkin.md', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml',
          'go.sum', 'poetry.lock', 'cargo.lock', '.sln', '.csproj']
MAX_WORKERS = 2


def header(text, name):
    m = re.search(rf'^{name}:[ \t]*(.*)$', text, re.M | re.I)
    v = m.group(1).strip() if m else ''
    return '' if v.startswith('{{') else v


def section(text, name):
    m = re.search(rf'^##\s+{name}\s*$(.*?)(?=^##\s|\Z)', text, re.M | re.S | re.I)
    return m.group(1) if m else None


def rows(body):
    out = []
    for ln in (body or '').splitlines():
        if ln.strip().startswith('|'):
            cells = [c.strip() for c in ln.strip().strip('|').split('|')]
            if cells and not all(re.fullmatch(r':?-{3,}:?', c) for c in cells if c):
                out.append(cells)
    return out[1:] if out else []


def observed(cell):
    """The observation word of a cell. A note after the word is allowed, for example "not met (exit 2, not 3)"."""
    m = re.match(r'(not met|not run|met)\b', cell.strip().lower())
    return m.group(1) if m else cell.strip().lower()


def parent_observations(table):
    """Observation of each criterion. A criterion with sub-rows (AC-3a, AC-3b) is met only when every sub-row is met."""
    groups = {}
    for ac, o in table:
        groups.setdefault(re.sub(r'(?<=\d)[a-z]$', '', ac), []).append(o)
    out = {}
    for ac, obs in groups.items():
        out[ac] = 'met' if all(o == 'met' for o in obs) else ('not met' if 'not met' in obs else 'not run')
    return out


def check_roles(root):
    root = Path(root)
    out = []
    f = root / '.aidlc-rule-details' / 'common' / 'agent-roles.md'
    if not f.is_file():
        return ['ROLES: common/agent-roles.md is missing']
    table = {}
    for c in rows(f.read_text(encoding='utf-8')):
        if len(c) >= 4 and c[0].lower() in ROLES:
            table[c[0].lower()] = (c[2].lower(), c[3].lower())
    for role, want in ROLES.items():
        if table.get(role) != want:
            out.append(f'ROLES: row "{role}" is {table.get(role)}, expected {want}')
    t = root / 'templates' / 'artifacts' / 'agent-brief.template.md'
    if t.is_file():
        text = t.read_text(encoding='utf-8')
        if header(text, 'Model') != ROLES['worker'][0] or header(text, 'Effort') != ROLES['worker'][1]:
            out.append('ROLES: agent-brief.template.md Model and Effort differ from the table')
    return out


def check_evidence(text):
    out = []
    for h in ('Unit', 'Author', 'Verifier', 'Model', 'Effort', 'Source'):
        if not header(text, h):
            out.append(f'EVIDENCE: header "{h}:" is missing or empty')
    if header(text, 'Author') and header(text, 'Author').lower() == header(text, 'Verifier').lower():
        out.append('EVIDENCE: the author and the verifier are the same agent (VJ-1)')
    if header(text, 'Model') and (header(text, 'Model').lower(), header(text, 'Effort').lower()) != ROLES['verifier']:
        out.append('EVIDENCE: model and effort differ from the verifier row. Record a user instruction (AR-4)')
    body = section(text, 'Evidence')
    rs = rows(body)
    if not rs:
        out.append('EVIDENCE: the Evidence table has no row')
    seen = set()
    for c in rs:
        if len(c) < 5:
            out.append(f'EVIDENCE: row {c[:1]} has fewer than 5 columns')
            continue
        ac, cmd, ex, outp, obs = c[:5]
        if not re.fullmatch(r'[A-Z]+-\d+[a-z]?', ac):
            out.append(f'EVIDENCE: "{ac}" is not an id')
        if ac in seen:
            out.append(f'EVIDENCE: {ac} appears twice')
        seen.add(ac)
        if observed(obs) not in ('met', 'not met', 'not run'):
            out.append(f'EVIDENCE: {ac} observed must be met, not met or not run')
        if observed(obs) != 'not run':
            if len(cmd.strip('` ')) < 3:
                out.append(f'EVIDENCE: {ac} has no command')
            if not re.fullmatch(r'-?\d+(\s*(,|then)\s*(then\s*)?-?\d+)*', ex):
                out.append(f'EVIDENCE: {ac} exit must be a number, or numbers for several runs (for example "1, then 0")')
            if len(outp) < 3:
                out.append(f'EVIDENCE: {ac} has no output excerpt')
    nr = section(text, 'Not run')
    if nr is None or not nr.strip():
        out.append('EVIDENCE: section "Not run" is missing or empty (VJ-4)')
    return out


def check_grades(ev, gr):
    out = []
    for h in ('Unit', 'Judge', 'Model', 'Effort', 'Evidence file'):
        if not header(gr, h):
            out.append(f'GRADES: header "{h}:" is missing or empty')
    judge = header(gr, 'Judge').lower()
    if judge and judge in (header(ev, 'Verifier').lower(), header(ev, 'Author').lower()):
        out.append('GRADES: the judge is the verifier or the author (VJ-1)')
    if header(gr, 'Model') and (header(gr, 'Model').lower(), header(gr, 'Effort').lower()) != ROLES['judge']:
        out.append('GRADES: model and effort differ from the judge row. Record a user instruction (AR-4)')
    obs = parent_observations([(c[0], observed(c[4])) for c in rows(section(ev, 'Evidence')) if len(c) >= 5])
    graded, must_open = {}, False
    for c in rows(section(gr, 'Grades')):
        if len(c) < 4:
            out.append(f'GRADES: row {c[:1]} has fewer than 4 columns')
            continue
        ac, pri, grade = c[0], c[1].lower(), c[2].lower()
        if ac not in obs:
            out.append(f'GRADES: {ac} has no row in the evidence')
        if grade not in ('pass', 'fail', 'unproven'):
            out.append(f'GRADES: {ac} grade must be pass, fail or unproven')
        if pri not in ('must', 'should', 'could'):
            out.append(f'GRADES: {ac} priority must be Must, Should or Could')
        if grade == 'pass' and obs.get(ac) != 'met':
            out.append(f'GRADES: {ac} is graded pass but the evidence does not show met (VJ-6)')
        if len(c[3]) < 5:
            out.append(f'GRADES: {ac} has no reason')
        graded[ac] = grade
        if pri == 'must' and grade != 'pass':
            must_open = True
    for ac in obs:
        if ac not in graded:
            out.append(f'GRADES: {ac} is in the evidence and has no grade')
    verdict = header(gr, 'Verdict').lower()
    if verdict not in ('approve', 'rework'):
        out.append('GRADES: Verdict must be Approve or Rework')
    elif verdict == 'approve' and must_open:
        out.append('GRADES: Verdict is Approve but a Must criterion is not pass (VJ-7)')
    elif verdict == 'rework' and not must_open and graded:
        out.append('GRADES: Verdict is Rework but every Must criterion is pass. Say why in Open items or approve')
    if not header(gr, 'Open items'):
        out.append('GRADES: "Open items:" is missing. Write None when there are none')
    return out


def check_units(text):
    out, units = [], []
    for ln in text.splitlines():
        m = re.match(r'^\s*Unit:\s*([^|]+)\|(.*)$', ln)
        if m:
            units.append((m.group(1).strip(), [p.strip().strip('`').replace('\\', '/').rstrip('/') for p in m.group(2).split(',') if p.strip()]))
    if len(units) < 2:
        out.append('UNITS: a parallel group needs 2 units. Run a single unit serially')
    if len(units) > MAX_WORKERS:
        out.append(f'UNITS: {len(units)} units in one group. The limit is {MAX_WORKERS} (PW-2)')
    for name, paths in units:
        if not paths:
            out.append(f'UNITS: {name} lists no file')
        for p in paths:
            if any(p.lower().endswith(s) or p.lower().split('/')[-1] == s for s in SHARED):
                out.append(f'UNITS: {name} lists the shared file {p}. Only the orchestrator edits it (PW-3)')
    for i, (a, pa) in enumerate(units):
        for b, pb in units[i + 1:]:
            for x in pa:
                for y in pb:
                    if x == y or x.startswith(y + '/') or y.startswith(x + '/'):
                        out.append(f'UNITS: {a} and {b} overlap on {x} and {y} (PW-3)')
    return out


EV = """# Verification evidence: U1
Unit: U1
Author: worker-1
Verifier: verifier-1
Model: sonnet
Effort: low
Source: frs.md

## Evidence
| AC | Command | Exit | Output excerpt | Observed |
|---|---|---|---|---|
| AC-1 | `pytest -k login` | 0 | 3 passed | met |
| AC-2 | `pytest -k lockout` | 1 | 1 failed | not met |

## Not run
- Load test
"""
GR = """# Judge grades: U1
Unit: U1
Judge: judge-1
Model: sonnet
Effort: low
Evidence file: ev.md

## Grades
| AC | Priority | Grade | Reason |
|---|---|---|---|
| AC-1 | Must | pass | Row AC-1 shows 3 passed |
| AC-2 | Must | fail | Row AC-2 shows 1 failed |

## Verdict
Verdict: Rework
Open items: AC-2
"""


def selftest():
    bad = 0

    def expect(name, got, want_sub=None):
        nonlocal bad
        ok = (not got) if want_sub is None else any(want_sub in g for g in got)
        if not ok:
            print('FAIL', name, got)
            bad += 1

    expect('evidence good', check_evidence(EV))
    expect('evidence same agent', check_evidence(EV.replace('Verifier: verifier-1', 'Verifier: worker-1')), 'same agent')
    expect('evidence no command', check_evidence(EV.replace('`pytest -k login`', '')), 'no command')
    expect('evidence two runs', check_evidence(EV.replace('| 0 | 3 passed', '| 1, then 0 | 3 passed')))
    expect('evidence bad exit', check_evidence(EV.replace('| 0 | 3 passed', '| ok | 3 passed')), 'exit must be')
    expect('evidence note after observed', check_evidence(EV.replace('| not met |', '| not met (exit 1, not 0) |')))
    expect('evidence sub rows', check_evidence(EV.replace('| AC-2 |', '| AC-2a |')))
    expect('evidence no output', check_evidence(EV.replace('3 passed', '')), 'no output')
    expect('evidence bad observed', check_evidence(EV.replace('| met |', '| ok |')), 'observed must be')
    expect('evidence no not-run', check_evidence(EV.split('## Not run')[0]), 'Not run')
    expect('evidence other model', check_evidence(EV.replace('Model: sonnet', 'Model: opus')), 'differ from the verifier row')
    expect('evidence placeholder', check_evidence(EV.replace('Source: frs.md', 'Source: {{path}}')), 'Source')
    expect('grades good', check_grades(EV, GR))
    expect('grades judge is verifier', check_grades(EV, GR.replace('judge-1', 'verifier-1')), 'judge is the verifier')
    expect('grades pass without proof', check_grades(EV, GR.replace('| AC-2 | Must | fail |', '| AC-2 | Must | pass |')), 'does not show met')
    expect('grades approve with open must', check_grades(EV, GR.replace('Rework', 'Approve')), 'Approve but')
    expect('grades missing ac', check_grades(EV, GR.replace('| AC-2 | Must | fail | Row AC-2 shows 1 failed |\n', '')), 'has no grade')
    expect('grades unknown ac', check_grades(EV, GR.replace('AC-2', 'AC-9')), 'no row in the evidence')
    expect('grades bad grade', check_grades(EV, GR.replace('| fail |', '| ok |')), 'grade must be')
    ev2 = EV.replace('1 failed | not met', '2 passed | met').replace('| 1 |', '| 0 |')
    sub_ev = EV.replace('| AC-1 | `pytest -k login` | 0 | 3 passed | met |', '| AC-1a | `pytest -k login` | 0 | 3 passed | met |\n| AC-1b | `pytest -k logout` | 0 | 2 passed | met |')
    expect('grades sub rows all met', check_grades(sub_ev, GR))
    expect('grades sub row not met', check_grades(sub_ev.replace('2 passed | met', '1 failed | not met'), GR), 'does not show met')
    expect('grades approve ok', check_grades(ev2, GR.replace('| fail | Row AC-2 shows 1 failed', '| pass | Row AC-2 shows 2 passed').replace('Rework', 'Approve').replace('Open items: AC-2', 'Open items: None')))
    expect('units good', check_units('Unit: A | src/a, tests/a\nUnit: B | src/b, tests/b'))
    expect('units overlap', check_units('Unit: A | src/a\nUnit: B | src/a/x.py'), 'overlap')
    expect('units same file', check_units('Unit: A | src/a.py\nUnit: B | src/a.py'), 'overlap')
    expect('units shared file', check_units('Unit: A | src/a\nUnit: B | CHANGELOG.md'), 'shared file')
    expect('units three', check_units('Unit: A | a\nUnit: B | b\nUnit: C | c'), 'limit is 2')
    expect('units one', check_units('Unit: A | a'), 'needs 2 units')
    with tempfile.TemporaryDirectory() as d:
        r = Path(d)
        (r / '.aidlc-rule-details' / 'common').mkdir(parents=True)
        (r / 'templates' / 'artifacts').mkdir(parents=True)
        tab = '| Role | Job | Model | Effort |\n|---|---|---|---|\n' + ''.join(f'| {k} | x | {m} | {e} |\n' for k, (m, e) in ROLES.items())
        (r / '.aidlc-rule-details' / 'common' / 'agent-roles.md').write_text(tab, encoding='utf-8')
        (r / 'templates' / 'artifacts' / 'agent-brief.template.md').write_text('Model: sonnet\nEffort: low\n', encoding='utf-8')
        expect('roles good', check_roles(r))
        (r / '.aidlc-rule-details' / 'common' / 'agent-roles.md').write_text(tab.replace('| judge | x | sonnet', '| judge | x | opus'), encoding='utf-8')
        expect('roles drift', check_roles(r), 'judge')
        (r / '.aidlc-rule-details' / 'common' / 'agent-roles.md').write_text(tab, encoding='utf-8')
        (r / 'templates' / 'artifacts' / 'agent-brief.template.md').write_text('Model: opus\nEffort: low\n', encoding='utf-8')
        expect('roles brief drift', check_roles(r), 'agent-brief')
        p = r / 'e.md'
        p.write_text(EV, encoding='utf-8')
        q = r / 'g.md'
        q.write_text(GR, encoding='utf-8')
        if main(['evidence', str(p)]) != 0 or main(['grades', str(p), str(q)]) != 0 or main(['evidence', str(r / 'none.md')]) != 3:
            print('FAIL main')
            bad += 1
    print('selftest FAIL' if bad else f'OK: aidlc_roles_check selftest')
    return 1 if bad else 0


def read(path):
    return Path(path).read_text(encoding='utf-8').replace('\r\n', '\n')


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    try:
        if argv[:1] == ['roles'] and len(argv) in (1, 2):
            found = check_roles(argv[1] if len(argv) == 2 else '.')
        elif argv[:1] == ['evidence'] and len(argv) == 2:
            found = check_evidence(read(argv[1]))
        elif argv[:1] == ['grades'] and len(argv) == 3:
            found = check_grades(read(argv[1]), read(argv[2]))
        elif argv[:1] == ['units'] and len(argv) == 2:
            found = check_units(read(argv[1]))
        else:
            print(__doc__)
            return 2
    except OSError as e:
        print(f'UNREADABLE: {e}')
        return 3
    for f in found:
        print(f)
    print(f'ROLES-CHECK: {"FAIL" if found else "PASS"}')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
