#!/usr/bin/env python3
"""Scan security reports and captured files for secrets and personal data. Standard library only.

  aidlc_evidence_scan.py FILE [FILE ...]
  aidlc_evidence_scan.py --selftest
Prints the file, the line number and the kind of each finding. It never prints the value.
A line that carries "evidence-scan: allow <reason>" is skipped. The reason is required.
Exit: 0 pass, 1 any finding, 2 usage error, 3 file unreadable.
The scan finds known shapes only. A pass does not prove that a report is clean (common/evidence-hygiene.md).
"""
import re
import sys
import tempfile
from pathlib import Path

PLACEHOLDER = re.compile(r'\[REDACTED\]|<[^>]*>|\{\{[^}]*\}\}|\*{3,}|x{4,}|\.{3}|\bexample\b|\bplaceholder\b|\bchangeme\b|\bcanary\b', re.I)
SAFE_MAIL = re.compile(r'@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|test|invalid|localhost)\b|@users\.noreply\.github\.com', re.I)
RULES = [
    ('jwt', re.compile(r'\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*')),
    ('private-key', re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----')),
    ('cloud-key', re.compile(r'\b(?:AKIA|ASIA)[0-9A-Z]{16}\b')),
    ('service-token', re.compile(r'\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bsk-[A-Za-z0-9]{20,}|\bAIza[0-9A-Za-z_-]{30,}')),
    ('bearer', re.compile(r'\bBearer\s+([A-Za-z0-9._~+/=-]{16,})', re.I)),
    ('auth-header', re.compile(r'\bAuthorization\s*[:=]\s*(?!Bearer\b)(?:Basic|Digest|Token)?\s*([A-Za-z0-9._~+/=-]{12,})', re.I)),
    ('cookie', re.compile(r'\b(?:Set-)?Cookie\s*:\s*([^\r\n]{12,})', re.I)),
    ('secret-value', re.compile(r'\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\b["\']?\s*[:=]\s*["\']?([^\s"\',;]{8,})', re.I)),
    ('email', re.compile(r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+\b')),
]
ALLOW = re.compile(r'evidence-scan:\s*allow\b(.*)', re.I)


def scan(text):
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        m = ALLOW.search(line)
        if m:
            if len(re.sub(r'[\s\-:>*/#]+', '', m.group(1))) < 4:
                out.append((n, 'allow-without-reason'))
            continue
        for kind, rx in RULES:
            for hit in rx.finditer(line):
                val = hit.group(1) if hit.groups() else hit.group(0)
                if kind in ('bearer', 'auth-header', 'cookie', 'secret-value') and PLACEHOLDER.search(val):
                    continue
                if kind == 'email' and (SAFE_MAIL.search(hit.group(0)) or PLACEHOLDER.search(hit.group(0))):
                    continue
                out.append((n, kind))
    return sorted(set(out))


def selftest():
    bad = 0

    def expect(name, text, kinds):
        nonlocal bad
        got = sorted({k for _, k in scan(text)})
        if got != sorted(kinds):
            print('FAIL', name, got, 'expected', sorted(kinds))
            bad += 1

    jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.abcdefghijk'
    expect('clean', 'The control returned 401. Trace id 7f3a. Token is [REDACTED]. Test user alice@example.com.', [])
    expect('jwt', f'token {jwt}', ['jwt'])
    expect('bearer', 'Authorization: Bearer abcdEFGH1234abcdEFGH1234', ['bearer'])
    expect('bearer redacted', 'Authorization: Bearer [REDACTED]', [])
    expect('private key', '-----BEGIN RSA PRIVATE KEY-----', ['private-key'])
    expect('cloud key', 'key AKIAIOSFODNN7EXAMPLQ here', ['cloud-key'])
    expect('github token', 'ghp_' + 'a1B2' * 9, ['service-token'])
    expect('cookie', 'Cookie: session=9f8e7d6c5b4a39281706', ['cookie'])
    expect('cookie redacted', 'Cookie: session=[REDACTED]', [])
    expect('password', 'password = hunter2hunter2', ['secret-value'])
    expect('password placeholder', 'password = <test password>', [])
    expect('api key colon', 'api_key: "s3cr3tvalue99"', ['secret-value'])
    expect('real email', 'user bob@acme-customer.com saw it', ['email'])
    expect('test email', 'user bob@example.org saw it', [])
    expect('canary', 'secret: CANARY-1234-abcd', [])
    expect('allow with reason', f'token {jwt} evidence-scan: allow fixed test vector from the RFC', [])
    expect('allow without reason', f'token {jwt} evidence-scan: allow', ['allow-without-reason'])
    expect('line numbers', 'ok\nok\n' + f'x {jwt}', ['jwt'])
    if scan('ok\nok\n' + f'x {jwt}') != [(3, 'jwt')]:
        print('FAIL line number')
        bad += 1
    with tempfile.TemporaryDirectory() as d:
        a, b = Path(d) / 'a.md', Path(d) / 'b.md'
        a.write_text('clean text', encoding='utf-8')
        b.write_text(f'token {jwt}', encoding='utf-8')
        if main([str(a)]) != 0 or main([str(a), str(b)]) != 1 or main([str(Path(d) / 'none.md')]) != 3:
            print('FAIL main')
            bad += 1
    print('selftest FAIL' if bad else 'OK: aidlc_evidence_scan selftest')
    return 1 if bad else 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    if not argv or any(a.startswith('-') for a in argv):
        print(__doc__)
        return 2
    total = 0
    for f in argv:
        try:
            text = Path(f).read_text(encoding='utf-8', errors='replace')
        except OSError as e:
            print(f'UNREADABLE: {e}')
            return 3
        for n, kind in scan(text):
            print(f'{f}:{n}: {kind}')
            total += 1
    print(f'EVIDENCE-SCAN: {"FAIL (%d finding(s))" % total if total else "PASS"}')
    return 1 if total else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
