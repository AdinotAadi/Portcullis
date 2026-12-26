#!/usr/bin/env python3
"""Build a condensed context pack from the files of a run (no model, standard library only).

  aidlc_context_pack.py [--root DIR] [--audit-lines N] [--write]
  aidlc_context_pack.py verify <pack.md> [--root DIR]
  aidlc_context_pack.py --selftest

The pack lists, in under about 100 lines: the git position, the stage and the open stages, the
always-on context fields, open plan steps, approvals that still wait, the last audit entries
(titles only), the napkin categories and the newest memory notes. It never copies raw user input.
audit.md keeps the raw text. The pack is derived data: code, git and the state file win.
--write saves it as aidlc-docs/collaboration/CONTEXT-PACK.md. verify exits 1 when the pack
no longer matches the git head or the stage (the pack is stale), 3 when it cannot decide.
Exit: 0 ok, 1 stale, 2 usage error, 3 undecidable.
"""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

DOCS = 'aidlc-docs'
STATE_FILE = 'aidlc-state.md'
PACK_REL = f'{DOCS}/collaboration/CONTEXT-PACK.md'
MAX_OPEN_STEPS = 6
CHECKBOX_OPEN = re.compile(r'^\s*- \[ \]\s*(.+)$')
CHECKBOX_DONE = re.compile(r'^\s*- \[[xX]\]')
ITEM_START = re.compile(r'^\d+\. ', re.M)
HEAD_LINE = re.compile(r'^- git head: (\S+)', re.M)
STAGE_LINE = re.compile(r'^- stage: (.*)$', re.M)


def read(path):
    try:
        return Path(path).read_text(encoding='utf-8', errors='replace')
    except OSError:
        return ''


def git(root, *args):
    try:
        r = subprocess.run(['git', '-C', str(root), *args], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def git_position(root):
    head = git(root, 'rev-parse', '--short', 'HEAD')
    if head is None:
        return None, 'not a git repository'
    branch = git(root, 'branch', '--show-current') or 'detached'
    dirty = len((git(root, 'status', '--porcelain') or '').splitlines())
    return head, f'{branch}, {dirty} uncommitted path(s)'


def current_stage(state):
    m = re.search(r'\*\*Current Stage\*\*:\s*(.+)', state)
    return m.group(1).strip() if m else 'unknown'


def open_stages(state):
    out = []
    for line in state.splitlines():
        m = CHECKBOX_OPEN.match(line)
        if m:
            out.append(m.group(1).strip())
    return out


def field_lines(state):
    m = re.search(r'^## Always-On Context[ \t]*\n(.*?)(?=^## |\Z)', state, re.S | re.M)
    if not m:
        return ['not recorded']
    return [ln.strip() for ln in m.group(1).splitlines() if ln.strip().startswith('- **')]


def plan_lines(docs):
    out = []
    for plan in sorted(docs.rglob('plans/*.md')) + sorted(docs.glob('operations/commit-plan/*.md')):
        lines = read(plan).splitlines()
        done = sum(1 for ln in lines if CHECKBOX_DONE.match(ln))
        opened = [m.group(1).strip() for m in map(CHECKBOX_OPEN.match, lines) if m]
        pending = [ln.strip() for ln in lines if 'Approved by human' in ln and 'pending' in ln]
        if not (opened or pending):
            continue
        out.append(f'- {plan.relative_to(docs).as_posix()}: {done} done, {len(opened)} open')
        out += [f'    open: {t[:100]}' for t in opened[:MAX_OPEN_STEPS]]
        out += [f'    waits: {p[:100]}' for p in pending[:2]]
    return out or ['- no open plan step']


def audit_titles(docs, count):
    heads = re.findall(r'^## (.+?)\n\*\*Timestamp\*\*: (\S+)', read(docs / 'audit.md'), re.M)
    return [f'- {ts} {title[:90]}' for title, ts in heads[-count:]] or ['- no audit entry']


def napkin_lines(docs):
    out = []
    for name, body in re.findall(r'^## (.+?)\n(.*?)(?=^## |\Z)', read(docs / 'napkin.md'), re.S | re.M):
        if name.strip() != 'Curation Rules':
            count = len(ITEM_START.findall(body))
            out.append(f'- {name.strip()}: {count} item(s)')
    return out or ['- no napkin']


def memory_lines(docs):
    rows = [ln for ln in read(docs / 'memory' / 'index.md').splitlines() if ln.startswith('| M-')]
    return [ln[:140] for ln in rows[:5]] or ['- no memory note']


def build(root, audit_lines=8):
    root = Path(root)
    docs = root / DOCS
    state = read(docs / STATE_FILE)
    head, where = git_position(root)
    stage = current_stage(state)
    lines = ['# Context Pack (derived data: code, git and aidlc-state.md win)', '',
             '## Position', f'- git head: {head or "none"}', f'- git: {where}', f'- stage: {stage}', '',
             '## Open stages'] + [f'- {s[:100]}' for s in open_stages(state)[:12]]
    lines += ['', '## Always-on context'] + field_lines(state)
    lines += ['', '## Plans and approvals'] + plan_lines(docs)
    lines += ['', '## Last audit entries (titles only, raw text stays in audit.md)'] + audit_titles(docs, audit_lines)
    lines += ['', '## Napkin'] + napkin_lines(docs) + ['', '## Newest memory notes'] + memory_lines(docs)
    lines += ['', 'After a compaction: read this pack, then the state file, then check git. Report any difference.']
    return '\n'.join(lines) + '\n'


def verify(pack_path, root):
    text = read(pack_path)
    if not text:
        print(f'UNDECIDABLE: {pack_path} not found or empty')
        return c.EXIT_UNDECIDABLE
    hm, sm = HEAD_LINE.search(text), STAGE_LINE.search(text)
    if not (hm and sm):
        print('UNDECIDABLE: the pack has no git head or stage line')
        return c.EXIT_UNDECIDABLE
    head, _ = git_position(root)
    stage = current_stage(read(Path(root) / DOCS / STATE_FILE))
    problems = []
    if (head or 'none') != hm.group(1):
        problems.append(f'git head changed: pack {hm.group(1)}, now {head or "none"}')
    if stage != sm.group(1).strip():
        problems.append(f'stage changed: pack "{sm.group(1).strip()}", now "{stage}"')
    for p in problems:
        print('STALE ' + p)
    print('QA-PACK: ' + ('STALE' if problems else 'CURRENT'))
    return c.EXIT_FAIL if problems else c.EXIT_PASS


STATE = ('# State\n- **Current Stage**: Build and Test\n\n## Always-On Context\n- **Napkin read**: 2026-12-04, 1 entries\n'
         '\n## Stage Progress\n- [x] Workspace Detection\n- [ ] Commit Plan (awaiting approval)\n')
AUDIT = '# Audit\n\n## First entry\n**Timestamp**: 2026-12-04T08:00:00Z\n**User Input**: "SECRET RAW TEXT"\n\n---\n'
PLAN = '# Plan\n- [x] one\n- [ ] two\n\n**Approved by human**: pending\n'
NAPKIN = '# Napkin Runbook\n\n## Curation Rules\n- x\n\n## User Directives\n1. **[2026-12-04] A**\n   Do instead: b.\n'


def make_tree(d):
    docs = Path(d) / DOCS
    (docs / 'inception' / 'plans').mkdir(parents=True)
    (docs / 'memory').mkdir()
    (docs / STATE_FILE).write_text(STATE, encoding='utf-8')
    (docs / 'audit.md').write_text(AUDIT, encoding='utf-8')
    (docs / 'inception' / 'plans' / 'p.md').write_text(PLAN, encoding='utf-8')
    (docs / 'napkin.md').write_text(NAPKIN, encoding='utf-8')
    (docs / 'memory' / 'index.md').write_text('# Memory Index\n\n| id | date |\n|---|---|\n| M-20261204-01 | x |\n',
                                              encoding='utf-8')


def selftest():
    def content():
        with tempfile.TemporaryDirectory() as d:
            make_tree(d)
            out = build(d)
            assert 'stage: Build and Test' in out and 'Commit Plan (awaiting approval)' in out, out
            assert 'inception/plans/p.md: 1 done, 1 open' in out and 'waits:' in out, out
            assert 'User Directives: 1 item(s)' in out and 'M-20261204-01' in out, out
            assert 'SECRET RAW TEXT' not in out, 'raw input must not be copied'

    def deterministic():
        with tempfile.TemporaryDirectory() as d:
            make_tree(d)
            assert build(d) == build(d)

    def verify_cases():
        with tempfile.TemporaryDirectory() as d:
            make_tree(d)
            pack = Path(d) / 'pack.md'
            pack.write_text(build(d), encoding='utf-8')
            assert verify(pack, d) == c.EXIT_PASS
            (Path(d) / DOCS / STATE_FILE).write_text(STATE.replace('Build and Test', 'Operations'), encoding='utf-8')
            assert verify(pack, d) == c.EXIT_FAIL
            assert verify(Path(d) / 'none.md', d) == c.EXIT_UNDECIDABLE

    def empty_root():
        with tempfile.TemporaryDirectory() as d:
            out = build(d)
            assert 'stage: unknown' in out and 'no napkin' in out, out

    return c.selftest_runner('aidlc_context_pack', [('content', content), ('deterministic', deterministic),
                                                    ('verify', verify_cases), ('empty root', empty_root)])


def option(argv, name, default):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default


def main(argv):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, OSError):
        pass
    if '--selftest' in argv:
        return selftest()
    if any(a in ('-h', '--help') for a in argv):
        print(__doc__)
        return 2
    root = option(argv, '--root', '.')
    if argv and argv[0] == 'verify':
        if len(argv) < 2 or argv[1].startswith('--'):
            print(__doc__)
            return 2
        return verify(argv[1], root)
    text = build(root, int(option(argv, '--audit-lines', '8')) if option(argv, '--audit-lines', '8').isdigit() else 8)
    if '--write' in argv:
        target = Path(root) / PACK_REL
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding='utf-8', newline='\n')
        print(f'wrote {target}')
        return 0
    sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
