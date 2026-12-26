#!/usr/bin/env python3
"""Append to a protected file (audit.md, aidlc-state.md, known-debt.md) without touching older lines.

  aidlc_append.py append <file> <text-file|->   add the text at the end, in the file's own line endings
  aidlc_append.py count <file>                  print the line count
  aidlc_append.py check <file> <min-lines>      exit 1 if the file has fewer lines than min-lines
  aidlc_append.py --selftest
Exit: 0 pass, 1 refused or failed check, 2 usage error, 3 file unreadable.
Standard library only. The script opens the file in append mode and then proves that the old bytes are the same.
"""
import sys
import tempfile
from pathlib import Path


def eol_of(data):
    return b'\r\n' if b'\r\n' in data else b'\n'


def do_append(path, text):
    old = path.read_bytes() if path.exists() else b''
    eol = eol_of(old)
    new = text.replace('\r\n', '\n').replace('\n', eol.decode()).encode('utf-8')
    if old and not old.endswith(b'\n'):
        new = eol + new
    if new and not new.endswith(b'\n'):
        new += eol
    with open(path, 'ab') as fh:
        fh.write(new)
    if path.read_bytes()[:len(old)] != old:
        print('REFUSED: older bytes changed')
        return 1
    return 0


def lines(path):
    return len(path.read_bytes().splitlines())


def selftest():
    bad = 0
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / 'audit.md'
        p.write_bytes(b'one\r\ntwo')
        do_append(p, 'three\nfour\n')
        if p.read_bytes() != b'one\r\ntwo\r\nthree\r\nfour\r\n':
            print('FAIL crlf append', p.read_bytes())
            bad += 1
        q = Path(d) / 'lf.md'
        q.write_bytes(b'a\n')
        do_append(q, 'b')
        if q.read_bytes() != b'a\nb\n':
            print('FAIL lf append', q.read_bytes())
            bad += 1
        if lines(p) != 4:
            print('FAIL count')
            bad += 1
        p.write_bytes(b'one\r\n')
        if not lines(p) < 4:
            print('FAIL drop not seen')
            bad += 1
    print('selftest FAIL' if bad else 'selftest PASS')
    return 1 if bad else 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    try:
        cmd, path = argv[0], Path(argv[1])
        if cmd == 'append' and len(argv) == 3:
            src = sys.stdin.read() if argv[2] == '-' else Path(argv[2]).read_text(encoding='utf-8')
            return do_append(path, src)
        if cmd == 'count' and len(argv) == 2:
            print(lines(path))
            return 0
        if cmd == 'check' and len(argv) == 3:
            n = lines(path)
            print(f'{n} lines (minimum {int(argv[2])})')
            return 0 if n >= int(argv[2]) else 1
    except (IndexError, ValueError):
        pass
    except OSError as exc:
        print(f'cannot read: {exc}')
        return 3
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
