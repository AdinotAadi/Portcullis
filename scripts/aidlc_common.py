#!/usr/bin/env python3
"""Shared helpers for the AI-DLC harness scripts (standard library only)."""
import json
import os
import sys
from pathlib import Path

EXIT_PASS, EXIT_FAIL, EXIT_BLOCK, EXIT_UNDECIDABLE = 0, 1, 2, 3
WRITE_TOOLS = {'Edit', 'Write', 'MultiEdit', 'NotebookEdit'}


def read_payload():
    """Return (payload_dict, parse_ok). Empty stdin is a valid empty payload."""
    try:
        raw = sys.stdin.buffer.read().decode('utf-8-sig', errors='replace').strip()
        if not raw:
            return {}, True
        data = json.loads(raw)
        return (data, True) if isinstance(data, dict) else ({}, False)
    except (ValueError, OSError):
        return {}, False


def tool_target(payload):
    """The file path a write-type tool call targets, or None."""
    ti = payload.get('tool_input') if isinstance(payload, dict) else None
    if not isinstance(ti, dict):
        return None
    for key in ('file_path', 'path', 'notebook_path'):
        value = ti.get(key)
        if isinstance(value, str) and value:
            return value
    return None


def find_root(start):
    """Nearest ancestor (inclusive) of start that contains aidlc-docs/, else None."""
    p = Path(start)
    try:
        p = p.resolve()
    except OSError:
        pass
    for parent in [p, *p.parents]:
        if (parent / 'aidlc-docs').is_dir():
            return parent
    return None


def norm(path):
    return os.path.normcase(os.path.normpath(str(path))).replace('\\', '/')


def rel_to(root, target):
    """Normalised path of target relative to root, or None if outside."""
    try:
        return norm(Path(target).resolve().relative_to(Path(root).resolve()))
    except (ValueError, OSError):
        return None


def block(message):
    sys.stderr.write(message.rstrip() + '\n')
    sys.exit(EXIT_BLOCK)


def read_text(path):
    return Path(path).read_text(encoding='utf-8', errors='replace')


def table_rows(text):
    """Yield (header_cells, row_cells) for every markdown table row under its header."""
    header = None
    for line in text.splitlines():
        s = line.strip()
        if not s.startswith('|'):
            header = None
            continue
        cells = [c.strip() for c in s.strip('|').split('|')]
        if header is None:
            header = cells
            continue
        if all(set(c) <= set('-: ') for c in cells):
            continue
        yield header, cells


def selftest_runner(name, cases):
    """cases: list of (label, callable) each raising AssertionError on failure."""
    failed = 0
    for label, fn in cases:
        try:
            fn()
        except AssertionError as exc:
            failed += 1
            print(f'FAIL {name}: {label}: {exc}')
    if failed:
        print(f'{name}: {failed} selftest case(s) failed')
        return EXIT_FAIL
    print(f'OK: {name} selftest ({len(cases)} cases)')
    return EXIT_PASS
