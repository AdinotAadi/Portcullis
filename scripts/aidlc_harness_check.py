#!/usr/bin/env python3
"""Check that the harness files agree with each other. Standard library only.

  aidlc_harness_check.py [--root DIR] [--installer FILE] [--fix]
  aidlc_harness_check.py --selftest
Checks:
  ENTRY      AGENTS.md has the same text as CLAUDE.md. --fix copies CLAUDE.md to AGENTS.md.
  REFERENCE  each rule file that CLAUDE.md names in backticks exists in .aidlc-rule-details
  SKILL      each folder in shared-skills has SKILL.md
  SELFTEST   each scripts/aidlc_*.py that supports --selftest is in the list of scripts/aidlc_hook_selftest.py
  INSTALLER  each shared-skills folder is named in the installer file (default ~/aidlc-install-to-claude.sh, skipped if absent)
Exit: 0 pass, 1 any finding, 2 usage error.
"""
import re
import sys
import tempfile
from pathlib import Path

REF = re.compile(r'`((?:common|inception|construction|operations|extensions)/[A-Za-z0-9_./-]+\.md)`')


def lf(path):
    return path.read_text(encoding='utf-8').replace('\r\n', '\n')


def check(root, installer=None, fix=False):
    root = Path(root)
    out = []
    claude, agents = root / 'CLAUDE.md', root / 'AGENTS.md'
    if claude.is_file():
        if fix and (not agents.is_file() or lf(agents) != lf(claude)):
            agents.write_bytes(claude.read_bytes())
        if not agents.is_file() or lf(agents) != lf(claude):
            out.append('ENTRY: AGENTS.md differs from CLAUDE.md (run with --fix)')
        rules = root / '.aidlc-rule-details'
        for ref in sorted(set(REF.findall(lf(claude)))):
            if '{' not in ref and not (rules / ref).is_file():
                out.append(f'REFERENCE: CLAUDE.md names {ref}, which does not exist')
    else:
        out.append('ENTRY: CLAUDE.md is missing')
    skills = root / 'shared-skills'
    names = sorted(p.name for p in skills.iterdir() if p.is_dir()) if skills.is_dir() else []
    for n in names:
        if not (skills / n / 'SKILL.md').is_file():
            out.append(f'SKILL: shared-skills/{n} has no SKILL.md')
    st = root / 'scripts' / 'aidlc_hook_selftest.py'
    if st.is_file():
        listed = st.read_text(encoding='utf-8')
        for p in sorted((root / 'scripts').glob('aidlc_*.py')):
            if p.name != st.name and '--selftest' in p.read_text(encoding='utf-8') and f"'{p.name}'" not in listed:
                out.append(f'SELFTEST: {p.name} supports --selftest but is not in aidlc_hook_selftest.py')
    if installer is not None and Path(installer).is_file():
        text = Path(installer).read_text(encoding='utf-8', errors='ignore')
        for n in names:
            if f'shared-skills/{n}|' not in text and f'shared-skills/{n}"' not in text and f'shared-skills/{n} ' not in text:
                out.append(f'INSTALLER: {n} is not in {Path(installer).name}')
    return out


def selftest():
    with tempfile.TemporaryDirectory() as d:
        r = Path(d)
        (r / '.aidlc-rule-details' / 'common').mkdir(parents=True)
        (r / '.aidlc-rule-details' / 'common' / 'a.md').write_text('x', encoding='utf-8')
        (r / 'shared-skills' / 's1').mkdir(parents=True)
        (r / 'scripts').mkdir()
        (r / 'CLAUDE.md').write_text('See `common/a.md`.\n', encoding='utf-8')
        (r / 'AGENTS.md').write_bytes(b'See `common/a.md`.\r\n')
        (r / 'shared-skills' / 's1' / 'SKILL.md').write_text('s', encoding='utf-8')
        (r / 'shared-skills' / 's1' / 'INSTALL.md').write_text('i', encoding='utf-8')
        (r / 'scripts' / 'aidlc_hook_selftest.py').write_text("SELFTEST = ['aidlc_one.py']\n", encoding='utf-8')
        (r / 'scripts' / 'aidlc_one.py').write_text("# --selftest\n", encoding='utf-8')
        inst = r / 'inst.sh'
        inst.write_text('"shared-skills/s1|$DEST/skills/s1"\n', encoding='utf-8')
        assert check(r, inst) == [], check(r, inst)
        (r / 'AGENTS.md').write_text('other\n', encoding='utf-8')
        assert any(x.startswith('ENTRY') for x in check(r))
        assert check(r, fix=True) == [] and check(r) == []
        (r / 'CLAUDE.md').write_text('See `common/b.md`.\n', encoding='utf-8')
        assert any(x.startswith('REFERENCE') for x in check(r, fix=True))
        (r / 'CLAUDE.md').write_text('ok\n', encoding='utf-8')
        (r / 'shared-skills' / 's1' / 'SKILL.md').unlink()
        assert any(x.startswith('SKILL') for x in check(r, fix=True))
        (r / 'shared-skills' / 's1' / 'SKILL.md').write_text('s', encoding='utf-8')
        (r / 'scripts' / 'aidlc_two.py').write_text("# --selftest\n", encoding='utf-8')
        assert any(x.startswith('SELFTEST') for x in check(r))
        (r / 'scripts' / 'aidlc_two.py').unlink()
        inst.write_text('nothing\n', encoding='utf-8')
        assert any(x.startswith('INSTALLER') for x in check(r, inst))
    print('OK: aidlc_harness_check selftest (7 cases)')
    return 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    root, installer, fix, i = '.', str(Path.home() / 'aidlc-install-to-claude.sh'), False, 0
    while i < len(argv):
        a = argv[i]
        if a == '--fix':
            fix = True
        elif a in ('--root', '--installer') and i + 1 < len(argv):
            if a == '--root':
                root = argv[i + 1]
            else:
                installer = argv[i + 1]
            i += 1
        else:
            print(__doc__)
            return 2
        i += 1
    found = check(root, installer, fix)
    for x in found:
        print(x)
    print('HARNESS-CHECK: ' + ('PASS' if not found else f'FAIL ({len(found)} finding(s))'))
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
