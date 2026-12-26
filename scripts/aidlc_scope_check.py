#!/usr/bin/env python3
"""Scope lock check: compare the working diff with the scope lock of a change. Standard library only.

  aidlc_scope_check.py <scope-lock-file> [--base REF] [--root DIR]
  aidlc_scope_check.py --selftest

Scope lock file, one entry on each line (blank lines and lines that start with # are ignored):
  path/to/file.ext                      the whole file may change
  path/to/file.ext: symbolA, symbolB    only hunks that touch one of these names may change
  Each entry needs a reason after ' # ' (construction/scope-lock.md, SL-2).
Checks (each failure is printed):
  1. a changed or new file that is not in the lock
  2. a hunk in a listed file that touches none of the listed symbols
  3. a file that has only whitespace changes
  4. a renamed or deleted file that is not in the lock
Exit: 0 pass, 1 any failure, 2 usage error, 3 undecidable (no lock file, no repository).
"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402


def git(root, *args):
    r = subprocess.run(['git', '-C', str(root), *args], capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or 'git failed')
    return r.stdout


def parse_lock(text):
    lock, problems = {}, []
    for n, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith('#'):
            continue
        body, _, reason = line.partition(' # ')
        if not reason.strip():
            problems.append(f'lock line {n}: no reason after " # "')
        path, _, syms = body.partition(':')
        path = path.strip().replace('\\', '/')
        lock[path] = {s.strip() for s in syms.split(',') if s.strip()}
    return lock, problems


def hunks(diff_text):
    """Yield (path, header text, body lines) for each hunk of a unified diff."""
    path, head, body = None, None, []
    for line in diff_text.splitlines():
        if line.startswith('diff --git'):
            if head is not None:
                yield path, head, body
            path, head, body = None, None, []
        elif line.startswith('+++ '):
            p = line[4:].strip()
            path = p[2:] if p.startswith('b/') else p
        elif line.startswith('@@'):
            if head is not None:
                yield path, head, body
            head, body = line, []
        elif head is not None and line[:1] in '+-':
            body.append(line[1:])
    if head is not None:
        yield path, head, body


def check(root, lock, base):
    fails = []
    status = git(root, 'diff', '--name-status', '-M', base).splitlines()
    changed = {}
    for s in status:
        parts = s.split('\t')
        if parts[0].startswith('R'):
            fails.append(f'renamed: {parts[1]} -> {parts[2]}' + ('' if parts[1] in lock and parts[2] in lock else ' (not in lock)'))
            changed[parts[2]] = 'R'
        else:
            changed[parts[-1]] = parts[0]
    for f in git(root, 'ls-files', '-o', '--exclude-standard').splitlines():
        changed[f] = 'A'
    for f, st in sorted(changed.items()):
        if f not in lock:
            fails.append(f'outside the lock: {f} ({st})')
    with_ws = dict(l.split('\t')[2:3] + [l] for l in git(root, 'diff', '--numstat', base).splitlines() if l.count('\t') >= 2)
    no_ws = {l.split('\t')[2]: l for l in git(root, 'diff', '-w', '--numstat', base).splitlines() if l.count('\t') >= 2}
    for f in with_ws:
        if f in lock and f not in no_ws:
            fails.append(f'whitespace-only change: {f}')
    for path, head, body in hunks(git(root, 'diff', '-U0', base)):
        syms = lock.get(path)
        if not syms:
            continue
        if not any(s in head or any(s in b for b in body) for s in syms):
            fails.append(f'hunk outside the listed symbols: {path} {head.split("@@")[1].strip() if head.count("@@") > 1 else head}')
    return fails


def run(lock_file, base, root):
    try:
        lock, problems = parse_lock(Path(lock_file).read_text(encoding='utf-8'))
    except OSError as exc:
        print(f'cannot read the lock: {exc}')
        return c.EXIT_UNDECIDABLE
    try:
        fails = problems + check(root, lock, base)
    except RuntimeError as exc:
        print(f'undecidable: {exc}')
        return c.EXIT_UNDECIDABLE
    for f in fails:
        print('FAIL ' + f)
    print(f'SCOPE-CHECK: {"FAIL" if fails else "PASS"} ({len(lock)} locked, {len(fails)} finding(s))')
    return c.EXIT_FAIL if fails else c.EXIT_PASS


def selftest():
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        r = Path(d)
        def sh(*a):
            subprocess.run(['git', '-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t', *a], check=True, capture_output=True)
        sh('init', '-q')
        (r / 'a.py').write_text('def one():\n    return 1\n\n\ndef two():\n    return 2\n', encoding='utf-8')
        (r / 'b.py').write_text('x = 1\n', encoding='utf-8')
        sh('add', '.')
        sh('commit', '-q', '-m', 'base')

        def case(label, lock_text, want):
            nonlocal bad
            fails = check(r, parse_lock(lock_text)[0], 'HEAD')
            ok = (not fails) if want == 'pass' else any(want in f for f in fails)
            print(('PASS ' if ok else 'FAIL ') + label + ('' if ok else f' :: {fails}'))
            bad += 0 if ok else 1
        (r / 'a.py').write_text('def one():\n    return 11\n\n\ndef two():\n    return 2\n', encoding='utf-8')
        case('change inside a listed symbol passes', 'a.py: one # fix one\n', 'pass')
        case('change outside the listed symbols fails', 'a.py: two # fix two\n', 'hunk outside')
        case('file not in the lock fails', 'b.py # other\n', 'outside the lock: a.py')
        (r / 'new.py').write_text('y = 2\n', encoding='utf-8')
        case('new file not in the lock fails', 'a.py # all\n', 'outside the lock: new.py')
        sh('checkout', '--', 'a.py')
        (r / 'new.py').unlink()
        (r / 'b.py').write_text('x  =  1\n', encoding='utf-8')
        case('whitespace-only change fails', 'b.py # fmt\n', 'whitespace-only')
        case('lock line with no reason fails', 'b.py\n', 'no reason') if False else None
        fails = parse_lock('b.py\n')[1]
        ok = bool(fails)
        print(('PASS ' if ok else 'FAIL ') + 'lock line with no reason is reported')
        bad += 0 if ok else 1
    print('selftest FAIL' if bad else 'selftest PASS')
    return c.EXIT_FAIL if bad else c.EXIT_PASS


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    base, root, rest = 'HEAD', Path('.'), []
    it = iter(argv)
    for a in it:
        if a == '--base':
            base = next(it, 'HEAD')
        elif a == '--root':
            root = Path(next(it, '.'))
        else:
            rest.append(a)
    if len(rest) != 1:
        print(__doc__)
        return 2
    return run(rest[0], base, root)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
