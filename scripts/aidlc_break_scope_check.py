#!/usr/bin/env python3
"""Check a break-test authorization record (operations/break-test.md, AB-1 and AB-2). Standard library only.

  aidlc_break_scope_check.py <authorization.md>
  aidlc_break_scope_check.py --selftest
Required header lines: Repo, Owner, Approval, Time box (each filled in), and three lines that must say yes:
  No third-party systems, No real credentials, No production data.
Targets: one line each under '## Targets', starting with '- '. A target passes alone when it is in-process,
localhost or a loopback address (127.x.x.x, ::1) with an optional scheme and port. Any other target needs
' # owner-approved: "<words>"' at the end of its line.
Exit: 0 pass, 1 any failure (each printed), 2 usage error, 3 file unreadable.
"""
import re
import sys
import tempfile
from pathlib import Path

REQUIRED = ['Repo', 'Owner', 'Approval', 'Time box']
YES = ['No third-party systems', 'No real credentials', 'No production data']
APPROVED = re.compile(r'#\s*owner-approved:\s*"[^"]+"')


def host_of(target):
    t = re.sub(r'^[a-z][a-z0-9+.-]*://', '', target.strip(), flags=re.I)
    t = t.split('/')[0]
    if t.startswith('['):
        return t[1:t.find(']')] if ']' in t else t
    return t.rsplit(':', 1)[0] if t.count(':') == 1 else t


def is_local(target):
    h = host_of(target).lower()
    return h in ('in-process', 'localhost', '::1') or re.fullmatch(r'127(\.\d{1,3}){3}', h) is not None


def check(text):
    fails = []
    fields = {m.group(1).strip(): m.group(2).strip() for m in re.finditer(r'^([A-Za-z][A-Za-z -]*):[ \t]*(.*)$', text, re.M)}
    for k in REQUIRED:
        v = fields.get(k, '')
        if not v or '{{' in v:
            fails.append(f'missing or unfilled: {k}')
    for k in YES:
        if fields.get(k, '').lower() != 'yes':
            fails.append(f'must say yes: {k}')
    m = re.search(r'^## Targets\s*$(.*?)(?=^## |\Z)', text, re.M | re.S)
    targets = [l[2:].strip() for l in (m.group(1).splitlines() if m else []) if l.startswith('- ')]
    if not targets:
        fails.append('no targets listed')
    for line in targets:
        body = APPROVED.split(line)[0].strip()
        if not is_local(body) and not APPROVED.search(line):
            fails.append(f'target needs an owner-approved line: {body}')
    return fails


def selftest():
    good = ('# A\nRepo: r\nOwner: o\nApproval: "ok" 2026-12-10\nTime box: 60 minutes\n'
            'No third-party systems: yes\nNo real credentials: yes\nNo production data: yes\n\n'
            '## Targets\n- in-process\n- http://127.0.0.1:5000\n- [::1]:8080\n- localhost\n')
    bad = 0

    def case(label, text, want):
        nonlocal bad
        fails = check(text)
        ok = (not fails) if want is None else any(want in f for f in fails)
        print(('PASS ' if ok else 'FAIL ') + label + ('' if ok else f' :: {fails}'))
        bad += 0 if ok else 1
    case('complete record passes', good, None)
    case('public host fails', good + '- example.com:22\n', 'owner-approved')
    case('public ip fails', good + '- 8.8.8.8\n', 'owner-approved')
    case('public host with owner words passes', good + '- 10.0.0.5 # owner-approved: "test lab, mine"\n', None)
    case('unfilled approval fails', good.replace('"ok" 2026-12-10', '{{words}}'), 'Approval')
    case('a no-answer fails', good.replace('No real credentials: yes', 'No real credentials: no'), 'No real credentials')
    case('no targets fails', good.split('## Targets')[0], 'no targets')
    case('lookalike host fails', good + '- 127.0.0.1.evil.com\n', 'owner-approved')
    print('selftest FAIL' if bad else 'selftest PASS')
    return 1 if bad else 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    if len(argv) != 1 or argv[0].startswith('-'):
        print(__doc__)
        return 2
    try:
        text = Path(argv[0]).read_text(encoding='utf-8')
    except OSError as exc:
        print(f'cannot read: {exc}')
        return 3
    fails = check(text)
    for f in fails:
        print('FAIL ' + f)
    print(f'BREAK-SCOPE: {"FAIL" if fails else "PASS"} ({len(fails)} finding(s))')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
