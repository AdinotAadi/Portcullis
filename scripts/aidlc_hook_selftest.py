#!/usr/bin/env python3
"""Run every harness script's self-test, hook behaviour cases through real stdin/exit codes, and a
registration check against templates/claude-settings-hooks.example.json.

  python aidlc_hook_selftest.py        exit 0 all pass, 1 any failure
The property-style cases (tiering order independence, sensor idempotence) live in the scripts'
own --selftest and run here as part of them.
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import aidlc_common as c  # noqa: E402

SELFTEST = ['aidlc_frozen_tests_guard.py', 'aidlc_diff_first.py', 'aidlc_stage_tick_guard.py', 'aidlc_session_reinject.py',
            'aidlc_gate_sensors.py', 'aidlc_trace_check.py', 'aidlc_radius.py', 'qa_ad/gate.py',
            'aidlc_memory.py', 'aidlc_napkin_check.py', 'aidlc_context_check.py', 'aidlc_context_pack.py', 'aidlc_ste_check.py',
            'aidlc_agent_brief_check.py', 'aidlc_append.py', 'aidlc_scope_check.py', 'aidlc_break_scope_check.py', 'aidlc_frs_check.py', 'aidlc_gate_inventory.py', 'aidlc_harness_check.py', 'aidlc_roles_check.py', 'aidlc_evidence_scan.py', 'aidlc_sonar_scan.py']
LEGACY = [('aidlc-governance-guard.py', '--self-test'), ('aidlc-session-reminder.py', '--self-test')]
HOOKS = ['aidlc_frozen_tests_guard.py', 'aidlc_diff_first.py', 'aidlc_stage_tick_guard.py', 'aidlc_session_reinject.py']
failures = []


def run(script, args=(), stdin='', cwd=None):
    return subprocess.run([sys.executable, '-I', str(HERE / script), *args], input=stdin.encode('utf-8'),
                          capture_output=True, timeout=180, cwd=cwd)


def check(label, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + label + ('' if ok else f' :: {detail}'))
    if not ok:
        failures.append(label)


def hook_cases():
    with tempfile.TemporaryDirectory() as d:
        root = Path(d)
        (root / 'aidlc-docs').mkdir()
        (root / 'aidlc-docs' / '.frozen-tests').write_text('tests/frozen.py\n', encoding='utf-8')
        st = root / 'aidlc-docs' / 'aidlc-state.md'
        st.write_text('- [ ] Build and Test\n', encoding='utf-8')
        def payload(tool, **ti):
            return json.dumps({'hook_event_name': 'PreToolUse', 'tool_name': tool, 'tool_input': ti, 'cwd': d})
        r = run('aidlc_frozen_tests_guard.py', stdin=payload('Write', file_path=str(root / 'tests' / 'frozen.py'), content='x'))
        check('frozen guard blocks a listed path (exit 2)', r.returncode == 2 and b'frozen' in r.stderr, r.stderr)
        r = run('aidlc_frozen_tests_guard.py', stdin=payload('Write', file_path=str(root / 'tests' / 'new.py'), content='x'))
        check('frozen guard allows an unlisted path (exit 0)', r.returncode == 0, r.stderr)
        r = run('aidlc_frozen_tests_guard.py', stdin='not json', cwd=d)
        check('frozen guard blocks unparseable input while a list exists', r.returncode == 2, r.returncode)
        r = run('aidlc_stage_tick_guard.py', stdin=payload('Edit', file_path=str(st), old_string='- [ ] Build', new_string='- [x] Build'))
        check('tick guard blocks a bare tick', r.returncode == 2, r.stderr)
        r = run('aidlc_stage_tick_guard.py', stdin=payload('Edit', file_path=str(st), old_string='- [ ] Build',
                                                           new_string='- [x] Build (approved 2026-01-01)'))
        check('tick guard allows a ticked line with evidence', r.returncode == 0, r.stderr)
        r = run('aidlc_session_reinject.py', stdin=json.dumps({'cwd': d}))
        check('reinject prints position and exits 0', r.returncode == 0 and b'AI-DLC position' in r.stdout, r.stdout)


def registration_check():
    p = HERE.parent / 'templates' / 'claude-settings-hooks.example.json'
    try:
        data = json.loads(p.read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        check('example settings is valid JSON', False, exc)
        return
    text = json.dumps(data)
    for h in HOOKS:
        check(f'example settings registers {h}', h in text)
    for h in ('SessionStart', 'PreCompact', 'PreToolUse', 'PostToolUse'):
        check(f'example settings has {h}', h in data.get('hooks', {}))


def main():
    for s in SELFTEST:
        r = run(s, ['--selftest'])
        check(f'{s} --selftest', r.returncode == 0, (r.stdout + r.stderr).decode('utf-8', 'replace')[-400:])
    for s, flag in LEGACY:
        if (HERE / s).is_file():
            r = run(s, [flag])
            check(f'{s} {flag}', r.returncode == 0, (r.stdout + r.stderr).decode('utf-8', 'replace')[-400:])
    hook_cases()
    registration_check()
    print(f'{len(failures)} failure(s)' if failures else 'ALL OK')
    return c.EXIT_FAIL if failures else c.EXIT_PASS


if __name__ == '__main__':
    sys.exit(main())
