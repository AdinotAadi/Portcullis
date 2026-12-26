#!/usr/bin/env python3
"""PreToolUse hook: deny writes to tests frozen by the test-first rule.

List: <project root>/aidlc-docs/.frozen-tests, one path per line, relative to the project root.
A line ending in '/' freezes the whole directory. '#' starts a comment. No list or an empty list
means nothing is frozen (allow). A listed path blocks with exit 2. If the payload cannot be parsed
while a list exists, the call is undecidable and is blocked.
"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

FROZEN_FILE = '.frozen-tests'


def load_frozen(root):
    f = Path(root) / 'aidlc-docs' / FROZEN_FILE
    if not f.is_file():
        return []
    out = []
    for line in c.read_text(f).splitlines():
        line = line.split('#', 1)[0].strip()
        if line:
            out.append(c.norm(line))
    return out


def is_frozen(frozen, rel):
    for entry in frozen:
        if entry.endswith('/'):
            if rel.startswith(entry):
                return True
        elif rel == entry or rel.startswith(entry + '/'):
            return True
    return False


def decide(payload, ok, cwd):
    """Return a block message or None."""
    target = c.tool_target(payload) if ok else None
    start = Path(target).parent if target else Path(payload.get('cwd') or cwd)
    root = c.find_root(start) or c.find_root(cwd)
    if root is None:
        return None
    frozen = load_frozen(root)
    if not frozen:
        return None
    if not ok:
        return 'AI-DLC frozen tests: hook input could not be parsed while a frozen-test list exists; blocking as undecidable.'
    if payload.get('tool_name') not in c.WRITE_TOOLS or not target:
        return None
    p = Path(target)
    if not p.is_absolute():
        p = Path(payload.get('cwd') or cwd) / p
    rel = c.rel_to(root, p)
    if rel and is_frozen(frozen, rel):
        return (f'AI-DLC frozen tests: {rel} is frozen (aidlc-docs/.frozen-tests). Change it only through an approved '
                'spec correction and re-transcription, which first removes it from the list (construction/test-first.md).')
    return None


def selftest():
    def case_block():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs').mkdir()
            (root / 'aidlc-docs' / FROZEN_FILE).write_text('tests/a.py\nlocked/\n', encoding='utf-8')
            for t in ('tests/a.py', 'locked/x/b.py'):
                msg = decide({'tool_name': 'Write', 'tool_input': {'file_path': str(root / t)}}, True, str(root))
                assert msg, t
    def case_allow():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs').mkdir()
            (root / 'aidlc-docs' / FROZEN_FILE).write_text('tests/a.py\n', encoding='utf-8')
            for t in ('tests/b.py', 'tests/a.py.bak', 'src/a.py'):
                assert not decide({'tool_name': 'Edit', 'tool_input': {'file_path': str(root / t)}}, True, str(root)), t
            assert not decide({'tool_name': 'Read', 'tool_input': {'file_path': str(root / 'tests/a.py')}}, True, str(root))
    def case_empty():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs').mkdir()
            assert not decide({'tool_name': 'Write', 'tool_input': {'file_path': str(root / 'x.py')}}, True, str(root))
    def case_undecidable():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs').mkdir()
            (root / 'aidlc-docs' / FROZEN_FILE).write_text('tests/a.py\n', encoding='utf-8')
            assert decide({}, False, str(root))
    return c.selftest_runner('aidlc_frozen_tests_guard', [('block listed', case_block), ('allow others', case_allow),
                                                         ('empty list allows', case_empty), ('bad payload blocks', case_undecidable)])


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    payload, ok = c.read_payload()
    msg = decide(payload, ok, os.getcwd())
    if msg:
        c.block(msg)


if __name__ == '__main__':
    main()
