#!/usr/bin/env python3
"""Lint a sub-agent prompt for the fields of templates/artifacts/agent-brief.template.md.

  aidlc_agent_brief_check.py <prompt-file>
  aidlc_agent_brief_check.py --selftest
Exit: 0 all fields present, 1 any field missing (each printed), 2 usage error, 3 file unreadable.
Standard library only. The check looks for words, so it proves presence, not quality.
"""
import re
import sys
from pathlib import Path

FIELDS = [
    ('role', r'^\s*role:\s*(worker|verifier|judge|memory)\b'),
    ('model sonnet (table of common/agent-roles.md)', r'^\s*model:\s*sonnet\b'),
    ('effort low (table of common/agent-roles.md)', r'^\s*effort:\s*low\b'),
    ('ticket and gate', r'ticket'),
    ('files the agent may touch', r'may touch'),
    ('napkin rules', r'napkin'),
    ('minimal-code ladder level', r'ladder\W+.{0,40}\b(lite|full|ultra)\b|\b(lite|full|ultra)\b.{0,40}ladder'),
    ('test first with red counts', r'red count'),
    ('append-only rule (no sed -i)', r'append-only[\s\S]*sed -i|sed -i[\s\S]*append-only'),
    ('no staging of aidlc-docs', r'(not|never)\s+stage[\s\S]{0,40}aidlc-docs'),
    ('no trailer', r'trailer'),
    ('no push', r'(not|never)\s+push'),
    ('build limit', r'build[\s\S]{0,60}\bone\b|\bone\b[\s\S]{0,60}build'),
    ('round number', r'round\s+\d+\s+of\s+\d+'),
    ('report format', r'report format'),
]


def missing(text):
    return [name for name, pat in FIELDS if not re.search(pat, text, re.I | re.M)]


FULL = """Role: worker
Model: sonnet
Effort: low
Ticket and gate: ADV-2. Files you may touch: a.cs. Napkin rules: 1. Minimal-code ladder level: full.
Test first. Your report must have the red count. audit.md is append-only. Do not use sed -i.
Do not stage anything under aidlc-docs. Do not add a trailer. Do not push.
Build limit: one build process at a time. Round 1 of 2. Report format: commits."""


def selftest():
    bad = 0
    if missing(FULL):
        print('FAIL complete brief:', missing(FULL))
        bad += 1
    for name, pat in FIELDS:
        cut = re.sub(pat, 'X', FULL, flags=re.I | re.M)
        if name not in missing(cut):
            print('FAIL field not detected as missing:', name)
            bad += 1
    print('selftest FAIL' if bad else 'selftest PASS')
    return 1 if bad else 0


def main(argv):
    if argv == ['--selftest']:
        return selftest()
    if len(argv) != 1 or argv[0].startswith('-'):
        print(__doc__)
        return 2
    try:
        text = Path(argv[0]).read_text(encoding='utf-8', errors='replace')
    except OSError as exc:
        print(f'cannot read: {exc}')
        return 3
    gaps = missing(text)
    for g in gaps:
        print('MISSING: ' + g)
    print('BRIEF FAIL' if gaps else 'BRIEF PASS')
    return 1 if gaps else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
