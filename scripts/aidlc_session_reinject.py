#!/usr/bin/env python3
"""SessionStart / PreCompact hook: re-inject where the work stands. Read-only, always exit 0.

Complements aidlc-session-reminder.py (governance and handover text). This one reports the current
stage, open plan checkboxes, the frozen-test count and whether the diff marker is stale-able.
"""
import os
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

STAGE = re.compile(r'Current Stage\**\s*:\s*(.+)', re.I)


NAPKIN_FILE = 'napkin.md'


def summarize(root):
    root = Path(root)
    docs = root / 'aidlc-docs'
    state = docs / 'aidlc-state.md'
    if not state.is_file():
        return None
    try:
        text = c.read_text(state)
        m = STAGE.search(text)
        parts = [f'AI-DLC position: current stage = {m.group(1).strip() if m else "not recorded in aidlc-state.md"}.']
        unticked = [l.strip() for l in text.splitlines() if re.match(r'^\s*[-*]\s+\[ \]', l)]
        if unticked:
            parts.append(f'{len(unticked)} unticked stage item(s) in aidlc-state.md, first: {unticked[0][:80]}.')
        for plan in sorted(docs.glob('**/plans/*.md'))[:20]:
            t = c.read_text(plan)
            open_n = len(re.findall(r'^\s*[-*]\s+\[ \]', t, re.M))
            done_n = len(re.findall(r'^\s*[-*]\s+\[[xX]\]', t, re.M))
            if open_n:
                parts.append(f'plan {plan.name}: {done_n} done, {open_n} open.')
        frozen = docs / '.frozen-tests'
        if frozen.is_file():
            n = len([l for l in c.read_text(frozen).splitlines() if l.split('#')[0].strip()])
            if n:
                parts.append(f'{n} frozen test path(s) listed in aidlc-docs/.frozen-tests; do not edit them.')
        if (docs / 'collaboration' / 'HANDOVER.md').is_file():
            parts.append('Read aidlc-docs/collaboration/HANDOVER.md, then verify it against git status and the plans.')
        if (docs / 'collaboration' / 'CONTEXT-PACK.md').is_file():
            parts.append('Read aidlc-docs/collaboration/CONTEXT-PACK.md, then run aidlc_context_pack.py verify on it.')
        if (docs / NAPKIN_FILE).is_file():
            parts.append('Read aidlc-docs/napkin.md and apply it silently.')
        if (docs / 'memory' / 'index.md').is_file():
            parts.append('Read aidlc-docs/memory/index.md and open only the notes for the current stage.')
        parts.append('Tick a checkbox only with evidence on the same line.')
        return ' '.join(parts)
    except OSError:
        return None


def selftest():
    def run():
        with tempfile.TemporaryDirectory() as d:
            docs = Path(d) / 'aidlc-docs'
            (docs / 'inception' / 'plans').mkdir(parents=True)
            (docs / 'aidlc-state.md').write_text('- **Current Stage**: Code Generation\n- [ ] Build and Test\n', encoding='utf-8')
            (docs / 'inception' / 'plans' / 'p.md').write_text('- [x] a evidence: x\n- [ ] b\n', encoding='utf-8')
            (docs / '.frozen-tests').write_text('# c\ntests/a.py\n', encoding='utf-8')
            (docs / NAPKIN_FILE).write_text('# Napkin Runbook\n', encoding='utf-8')
            (docs / 'memory').mkdir()
            (docs / 'memory' / 'index.md').write_text('# Memory Index\n', encoding='utf-8')
            out = summarize(d)
            assert out and 'Code Generation' in out and '1 done, 1 open' in out and '1 frozen' in out, out
            assert NAPKIN_FILE in out and 'memory/index.md' in out, out
            assert summarize(tempfile.gettempdir() + os.sep + 'no-such-aidlc-dir') is None
    return c.selftest_runner('aidlc_session_reinject', [('summary', run)])


def main():
    if '--selftest' in sys.argv:
        sys.exit(selftest())
    payload, _ok = c.read_payload()
    cwd = payload.get('cwd') if isinstance(payload, dict) else None
    root = c.find_root(cwd or os.getcwd())
    msg = summarize(root) if root else None
    if msg:
        print(msg)
    sys.exit(0)


if __name__ == '__main__':
    main()
