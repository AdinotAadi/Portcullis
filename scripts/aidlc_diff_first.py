#!/usr/bin/env python3
"""Hook pair enforcing "read the diff before writing the review".

PostToolUse (Bash/PowerShell running `git diff` or `git show`): records a marker holding a hash of
`git diff HEAD` for the project at that moment. PreToolUse (Write/Edit of a file under
aidlc-docs/operations/code-review/): blocks unless the marker exists and still equals the current
tree hash. A changed tree makes the marker stale. Override the mode with --mark or --check.
"""
import hashlib
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

DIFF_CMD = re.compile(r'\bgit\s+(?:-C\s+\S+\s+)?(?:--no-pager\s+)?(?:diff|show)\b')
REVIEW_DIR = 'aidlc-docs/operations/code-review/'


def marker_path(root):
    return Path(root) / 'aidlc-docs' / '.markers' / 'diff-read'


def tree_hash(root):
    """Hash of tracked changes plus the list of untracked files; None if git cannot answer."""
    def git(*args):
        r = subprocess.run(['git', '-C', str(root), *args], capture_output=True, timeout=60)
        if r.returncode != 0:
            raise OSError(r.stderr.decode('utf-8', 'replace'))
        return r.stdout
    try:
        untracked = [l for l in git('ls-files', '--others', '--exclude-standard').splitlines()
                     if not l.replace(b'\\', b'/').startswith(b'aidlc-docs/.markers/')]
        data = git('diff', 'HEAD') + b'\0' + b'\n'.join(untracked)
    except (OSError, subprocess.SubprocessError):
        return None
    return hashlib.sha256(data).hexdigest()


def mark(root):
    h = tree_hash(root)
    if h is None:
        return 'AI-DLC diff-first: git could not report the diff; no marker written.'
    p = marker_path(root)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(h, encoding='utf-8')
    return None


def check(root):
    p = marker_path(root)
    if not p.is_file():
        return ('AI-DLC diff-first: run `git diff` (or `git show`) and read it before writing the code review file '
                '(operations/reviewer-discipline.md, read-the-diff-first).')
    h = tree_hash(root)
    if h is None:
        return 'AI-DLC diff-first: git could not report the diff, so the marker cannot be verified; blocking as undecidable.'
    if c.read_text(p).strip() != h:
        return 'AI-DLC diff-first: the working tree changed since the diff was read; re-run `git diff` before writing the review.'
    return None


def mark_decision(payload, base):
    """PostToolUse: record the marker after a `git diff` or `git show` command."""
    ti = payload.get('tool_input') or {}
    cmd = ti.get('command') if isinstance(ti, dict) else None
    if payload.get('tool_name') not in ('Bash', 'PowerShell') or not isinstance(cmd, str) or not DIFF_CMD.search(cmd):
        return None, None
    root = c.find_root(base)
    if not root:
        return None, None
    msg = mark(root)
    return ('info', msg) if msg else (None, None)


def check_decision(payload, base):
    """PreToolUse: block a write under the code review folder unless the marker is fresh."""
    target = c.tool_target(payload)
    if payload.get('tool_name') not in c.WRITE_TOOLS or not target:
        return None, None
    p = Path(target)
    if not p.is_absolute():
        p = base / p
    root = c.find_root(p.parent)
    if not root:
        return None, None
    rel = c.rel_to(root, p)
    msg = check(root) if rel and rel.startswith(REVIEW_DIR) else None
    return ('block', msg) if msg else (None, None)


def decide(payload, ok, cwd, mode=None):
    """Return ('block'|'info'|None, message)."""
    if not ok:
        return None, None
    mode = mode or ('mark' if payload.get('hook_event_name', '') == 'PostToolUse' else 'check')
    base = Path(payload.get('cwd') or cwd)
    if mode == 'mark':
        return mark_decision(payload, base)
    return check_decision(payload, base)


def _git_repo(d):
    env = dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@t', GIT_COMMITTER_NAME='t', GIT_COMMITTER_EMAIL='t@t')
    for args in (['init', '-q'], ['commit', '--allow-empty', '-q', '-m', 'i']):
        subprocess.run(['git', '-C', d, *args], check=True, capture_output=True, env=env)


def selftest():
    def flow():
        with tempfile.TemporaryDirectory() as d:
            _git_repo(d)
            root = Path(d)
            (root / 'aidlc-docs' / 'operations' / 'code-review').mkdir(parents=True)
            review = str(root / 'aidlc-docs' / 'operations' / 'code-review' / 'x.md')
            pre = {'hook_event_name': 'PreToolUse', 'tool_name': 'Write', 'tool_input': {'file_path': review}, 'cwd': d}
            assert decide(pre, True, d)[0] == 'block', 'no marker must block'
            post = {'hook_event_name': 'PostToolUse', 'tool_name': 'Bash', 'tool_input': {'command': 'git diff'}, 'cwd': d}
            assert decide(post, True, d) == (None, None)
            assert decide(pre, True, d)[0] is None, 'fresh marker must allow'
            (root / 'new.txt').write_text('x', encoding='utf-8')
            assert decide(pre, True, d)[0] == 'block', 'stale marker must block'
    def other_file():
        with tempfile.TemporaryDirectory() as d:
            _git_repo(d)
            (Path(d) / 'aidlc-docs').mkdir()
            pre = {'hook_event_name': 'PreToolUse', 'tool_name': 'Write',
                   'tool_input': {'file_path': str(Path(d) / 'a.py')}, 'cwd': d}
            assert decide(pre, True, d)[0] is None
    def not_git():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs' / 'operations' / 'code-review').mkdir(parents=True)
            (root / 'aidlc-docs' / '.markers').mkdir()
            marker_path(root).write_text('abc', encoding='utf-8')
            pre = {'hook_event_name': 'PreToolUse', 'tool_name': 'Write',
                   'tool_input': {'file_path': str(root / 'aidlc-docs' / 'operations' / 'code-review' / 'x.md')}, 'cwd': d}
            assert decide(pre, True, d)[0] == 'block', 'undecidable hash must block'
    return c.selftest_runner('aidlc_diff_first', [('marker flow', flow), ('other files ignored', other_file),
                                                 ('no git is undecidable', not_git)])


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    mode = None
    if '--mark' in sys.argv:
        mode = 'mark'
    elif '--check' in sys.argv:
        mode = 'check'
    payload, ok = c.read_payload()
    kind, msg = decide(payload, ok, os.getcwd(), mode)
    if kind == 'block':
        c.block(msg)
    if kind == 'info':
        print(msg)


if __name__ == '__main__':
    main()
