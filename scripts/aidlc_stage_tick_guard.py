#!/usr/bin/env python3
"""PreToolUse hook: a stage or plan checkbox may be ticked [x] only with evidence on the same line.

Applies to writes of aidlc-docs/aidlc-state.md and aidlc-docs/**/plans/*.md. Only NEWLY ticked lines
are judged (a line that was already ticked before the edit is left alone). Evidence is any of:
`approved <YYYY-MM-DD...>`, `skipped`, `N/A`, `evidence:`.
"""
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

TICK = re.compile(r'^\s*(?:[-*]\s+)?\[[xX]\]|^\s*[-*]\s+\[[xX]\]')
EVIDENCE = re.compile(r'approved\s+\d{4}-\d{2}-\d{2}|\bskipped\b|\bN/A\b|\bevidence\s*:', re.I)


def is_tick(line):
    return bool(re.match(r'^\s*[-*]\s+\[[xX]\]', line))


def untick(line):
    return re.sub(r'\[[xX]\]', '[ ]', line, count=1)


def is_governed(rel):
    return rel == 'aidlc-docs/aidlc-state.md' or (rel.startswith('aidlc-docs/') and '/plans/' in rel and rel.endswith('.md'))


def new_ticks(old, new):
    """Newly ticked lines of new relative to old, as a multiset comparison on the unticked form."""
    pool = {}
    for line in old.splitlines():
        if is_tick(line):
            pool[line.strip()] = pool.get(line.strip(), 0) + 1
    out = []
    for line in new.splitlines():
        if not is_tick(line):
            continue
        key = line.strip()
        if pool.get(key, 0) > 0:
            pool[key] -= 1
            continue
        out.append(line)
    return out


def violations(old, new):
    return [l for l in new_ticks(old, new) if not EVIDENCE.search(l)]


def after_edit(current, ti):
    """Text after an Edit-style change; None if it cannot be computed."""
    if 'content' in ti and isinstance(ti['content'], str):
        return ti['content']
    edits = ti.get('edits') if isinstance(ti.get('edits'), list) else [ti]
    text = current
    for e in edits:
        if not isinstance(e, dict) or 'old_string' not in e or 'new_string' not in e:
            return None
        if e['old_string'] not in text:
            return None
        text = text.replace(e['old_string'], e['new_string'], 1 if not e.get('replace_all') else -1)
    return text


def decide(payload, ok, cwd):
    if not ok:
        return None  # not a file the guard can identify; the frozen-tests guard handles its own undecidable case
    target = c.tool_target(payload)
    if payload.get('tool_name') not in c.WRITE_TOOLS or not target:
        return None
    p = Path(target)
    if not p.is_absolute():
        p = Path(payload.get('cwd') or cwd) / p
    root = c.find_root(p.parent)
    rel = c.rel_to(root, p) if root else None
    if not rel or not is_governed(rel):
        return None
    current = c.read_text(p) if p.is_file() else ''
    new = after_edit(current, payload.get('tool_input') or {})
    if new is None:
        return f'AI-DLC tick guard: cannot compute the result of this edit to {rel}; blocking as undecidable. Re-issue it as a plain Edit.'
    bad = violations(current, new)
    if bad:
        shown = '; '.join(b.strip()[:90] for b in bad[:3])
        return (f'AI-DLC tick guard: {len(bad)} newly ticked line(s) in {rel} carry no evidence ({shown}). Add '
                '"approved <date>", "skipped: <reason>", "N/A: <reason>" or "evidence: <path or result>" on the line.')
    return None


def selftest():
    def pure():
        old = '- [ ] A\n- [x] B approved 2026-01-01\n'
        assert violations(old, '- [x] A\n- [x] B approved 2026-01-01\n') == ['- [x] A']
        assert not violations(old, '- [x] A (approved 2026-02-02)\n- [x] B approved 2026-01-01\n')
        assert not violations(old, '- [x] A skipped: no code\n- [x] B approved 2026-01-01\n')
        assert not violations('- [x] legacy\n', '- [x] legacy\n'), 'already ticked lines are not judged'
    def files():
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / 'aidlc-docs').mkdir()
            st = root / 'aidlc-docs' / 'aidlc-state.md'
            st.write_text('- [ ] Build\n', encoding='utf-8')
            edit = lambda new: {'tool_name': 'Edit', 'tool_input': {'file_path': str(st), 'old_string': '- [ ] Build', 'new_string': new}}
            assert decide(edit('- [x] Build'), True, d), 'bare tick blocks'
            assert not decide(edit('- [x] Build (evidence: build-and-test-summary.md)'), True, d)
            other = root / 'notes.md'
            assert not decide({'tool_name': 'Write', 'tool_input': {'file_path': str(other), 'content': '- [x] x'}}, True, d)
            assert decide(edit('- [x] Build') | {'tool_input': {'file_path': str(st), 'old_string': 'zzz', 'new_string': '- [x]'}}, True, d), \
                'unmatched old_string is undecidable'
    return c.selftest_runner('aidlc_stage_tick_guard', [('line logic', pure), ('file flow', files)])


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    payload, ok = c.read_payload()
    msg = decide(payload, ok, os.getcwd())
    if msg:
        c.block(msg)


if __name__ == '__main__':
    main()
