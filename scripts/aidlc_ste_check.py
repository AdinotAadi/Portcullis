#!/usr/bin/env python3
"""Check documentation against the STE rules and our diagram rules, standard library only.

  aidlc_ste_check.py [--changed] [--strict] [--baseline N] [--disable RULE[,RULE]] [--root DIR] [FILE ...]
  aidlc_ste_check.py --selftest

Runs the vendored STE linter (shared-skills/asd-ste100/scripts/ste-lint.py) on each file, then checks
every fenced diagram. Linter lookup order: <root>/shared-skills/asd-ste100/scripts/ste-lint.py, then
~/.claude/skills/asd-ste100/scripts/ste-lint.py. The script reads no environment variable. No linter found: exit 3.
--changed   Markdown files that git reports as modified or untracked under --root, minus audit.md,
            napkin.md, vendored and third-party text (see EXCLUDE). FILE arguments are always checked.
--baseline  hard findings tolerated per file (passed to the linter; default 0).
--strict    count every hard finding of a file. Without it, hard findings that the committed (HEAD)
            version of the file already has are not counted, so only NEW findings fail (existing
            documents are not rewritten, a changed passage is written in STE).
Diagram checks, for fenced blocks:
  mermaid     ERROR more than 15 nodes; ERROR a node label of more than 6 words; ERROR no line that starts
              with 'Text alternative:' within 4 lines after the block; WARN a flowchart with more than 5
              edges and an unlabeled edge; WARN style/classDef lines and no 'Legend:' line in the document
  ASCII       a fence with no language that holds '+--' or '-->': ERROR without a 'Text alternative:' line
Output: one line per file, the linter lines indented, then 'checked K files, N hard, D diagram' and
'QA-STE: PASS' or 'QA-STE: FAIL ...'. Exit: 0 pass, 1 fail, 2 usage error, 3 undecidable.
"""
import contextlib
import io
import itertools
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

LINTER_REL = Path('shared-skills') / 'asd-ste100' / 'scripts' / 'ste-lint.py'
HOME_LINTER = Path.home() / '.claude' / 'skills' / 'asd-ste100' / 'scripts' / 'ste-lint.py'
MAX_NODES, MAX_LABEL_WORDS, MAX_UNLABELED_EDGES_AT = 15, 6, 5
KEYWORDS = {'subgraph', 'end', 'style', 'classdef', 'class', 'click', 'linkstyle', 'direction', 'flowchart', 'graph'}
AUDIT_REL = 'aidlc-docs/audit.md'
OLD_DOC = 'docs/old.md'
NEW_DOC = 'docs/new.md'
X_DOC = 'scripts/x.md'
ARROW = re.compile(r'<?(?:-\.+-|={2,}|-{2,})>|-{3,}|--[xo]')
LABELLED = re.compile(r'(?:-{2,}|={2,}|-\.)[^|>\n]*[>|]')
NODE_LABEL = re.compile(r'\b[A-Za-z_]\w*[ \t]*[\[({]{1,2}[ \t]*([^\])}\n]*?)[ \t]*[\])}]{1,2}(?=\s|$|;|-|=|:)')
UNLABELED_BEFORE = re.compile(r'--[ \t]*[^-|>\s][^>\n]*-->')
SKILLS_DIR = 'shared-skills/'
HARNESS_DIRS = ('.aidlc-rule-details/', 'templates/artifacts/', 'templates/testing/', SKILLS_DIR, 'scripts/')
EXCLUDE_SUFFIX = (AUDIT_REL, 'aidlc-docs/napkin.md')


def excluded(rel):
    p = rel.replace('\\', '/')
    return (p.endswith(EXCLUDE_SUFFIX) or (p.startswith(SKILLS_DIR) and '/references/' in p)
            or p.startswith('shared-skills/asd-ste100/') or p == '.aidlc-rule-details/operations/security-ruleset.md'
            or p.startswith('tools/') or p.startswith('templates/testing/') or 'node_modules/' in p)


def find_linter(root):
    return next((cand for cand in (Path(root) / LINTER_REL, HOME_LINTER) if cand.is_file()), None)


def harness_dir(rel):
    return next((d for d in HARNESS_DIRS if rel.startswith(d)), None)


def split_paths(rels, committed):
    """Return (kept paths, {harness folder: count of skipped paths}). Nothing is skipped when a commit exists."""
    kept, skipped = [], {}
    for rel in rels:
        folder = None if committed else harness_dir(rel)
        if folder:
            skipped[folder] = skipped.get(folder, 0) + 1
        else:
            kept.append(rel)
    return kept, skipped


def has_commit(root):
    try:
        r = subprocess.run(['git', '-C', str(root), 'rev-parse', '--verify', '-q', 'HEAD'], capture_output=True,
                           timeout=60)
    except (OSError, subprocess.SubprocessError):
        return False
    return r.returncode == 0


def repo_prefix(root):
    """The path of root inside its git repository ('' at the top level, 'sub/' in a subfolder)."""
    try:
        r = subprocess.run(['git', '-C', str(root), 'rev-parse', '--show-prefix'], capture_output=True, text=True,
                           timeout=60)
    except (OSError, subprocess.SubprocessError):
        return ''
    return r.stdout.strip() if r.returncode == 0 else ''


def changed_files(root):
    """Return (changed Markdown files, {skipped harness folder: count}), or None when git fails."""
    try:
        r = subprocess.run(['git', '-C', str(root), 'status', '--porcelain', '-uall', '--', '.'], capture_output=True,
                           text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    rels, prefix = [], repo_prefix(root)
    for ln in r.stdout.splitlines():
        if len(ln) < 4:
            continue
        path = ln[3:].split(' -> ')[-1].strip().strip('"').removeprefix(prefix)
        if path.lower().endswith('.md') and not excluded(path) and (Path(root) / path).is_file():
            rels.append(path)
    kept, skipped = split_paths(rels, has_commit(root))
    return sorted(Path(root) / p for p in kept), skipped


def lint(linter, path, baseline, disable=''):
    cmd = [sys.executable, '-I', str(linter), '--json', '--baseline', str(baseline)]
    if disable:
        cmd += ['--disable', disable]
    r = subprocess.run(cmd + [str(path)], capture_output=True, text=True)
    try:
        data = json.loads(r.stdout)
    except ValueError:
        return None, [f'linter produced no JSON (exit {r.returncode}): {(r.stderr or r.stdout).strip()[:200]}']
    lines = [f"{v['line']}:{v['col']} {v['rule']} ({v['level']}): {v['match']}" for v in data.get('violations', [])]
    hard = data.get('hard_count', 0)
    adv = data.get('count', 0) - hard
    return (hard, adv), lines


def head_hard(root, path, linter, disable=''):
    """(hard findings, diagram errors) of the committed (HEAD) version of a file, or None if it is not in HEAD."""
    try:
        rel = str(Path(path).resolve().relative_to(Path(root).resolve())).replace('\\', '/')
    except ValueError:
        return None
    try:
        r = subprocess.run(['git', '-C', str(root), 'show', 'HEAD:' + rel], capture_output=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d) / 'head.md'
        tmp.write_bytes(r.stdout)
        res, _ = lint(linter, tmp, 10 ** 6, disable)
    if res is None:
        return None
    derr, _w = diagram_check(r.stdout.decode('utf-8', errors='replace'))
    return res[0], len(derr)


def clean_label(s):
    s = re.sub(r'<br\s*/?>', ' ', s, flags=re.I)
    s = re.sub(r'</?[a-z]+>', '', s, flags=re.I)
    return s.replace('"', '').replace("'", '').strip()


def text_alt_follows(lines, end_idx):
    for ln in lines[end_idx + 1:end_idx + 5]:
        if ln.strip().lstrip('*_> ').startswith('Text alternative'):
            return True
    return False


def blocks(lines):
    """Yield (info, start_idx, end_idx, body_lines) for each fenced block."""
    i = 0
    while i < len(lines):
        m = re.match(r'^\s*(`{3,}|~{3,})\s*([\w-]*)', lines[i])
        if not m:
            i += 1
            continue
        fence, info = m.group(1), m.group(2)
        j = i + 1
        while j < len(lines) and not lines[j].strip().startswith(fence):
            j += 1
        yield info.lower(), i, j, lines[i + 1:j]
        i = j + 1


def node_label_errors(line):
    out = []
    for lab in NODE_LABEL.findall(line):
        n = len(clean_label(lab).split())
        if n > MAX_LABEL_WORDS:
            out.append(f'node label has {n} words (limit {MAX_LABEL_WORDS}): {clean_label(lab)[:50]}')
    return out


def is_labelled(line, arrow):
    if line[arrow.end():].lstrip().startswith('|'):
        return True
    if LABELLED.match(line[max(0, arrow.start() - 40):arrow.end()]) and '|' in line:
        return True
    return bool(UNLABELED_BEFORE.search(line))


def line_nodes(line):
    out = set()
    for seg in ARROW.split(line):
        seg = re.sub(r'^\s*\|[^|]*\|', '', seg).strip()
        m = re.match(r'([A-Za-z_]\w*)', seg)
        if m and m.group(1).lower() not in KEYWORDS:
            out.add(m.group(1))
    return out


def mermaid_lines(body):
    """Yield the stripped statement lines that follow the diagram type line."""
    for ln in body[1:]:
        s = ln.strip()
        if s and not s.startswith('%%') and s.split()[0].lower().rstrip(':') not in KEYWORDS:
            yield s


def mermaid_findings(body):
    errors, warns = [], []
    first = next((ln.strip() for ln in body if ln.strip() and not ln.strip().startswith('%%')), '')
    if not re.match(r'(flowchart|graph)\b', first):
        return errors, warns, False
    nodes, edges, unlabeled = set(), 0, 0
    for s in mermaid_lines(body):
        errors += node_label_errors(s)
        arrows = list(ARROW.finditer(s))
        edges += len(arrows)
        unlabeled += sum(1 for a in arrows if not is_labelled(s, a))
        nodes |= line_nodes(s)
    if len(nodes) > MAX_NODES:
        errors.append(f'{len(nodes)} nodes (limit {MAX_NODES}): split the diagram')
    if edges > MAX_UNLABELED_EDGES_AT and unlabeled:
        warns.append(f'{unlabeled} unlabeled edge(s) in a flowchart with {edges} edges')
    return errors, warns, True


def mermaid_block_findings(where, body, lines, end, has_legend):
    e, w, _ = mermaid_findings(body)
    errors = [f'{where} mermaid: {x}' for x in e]
    warns = [f'{where} mermaid: {x}' for x in w]
    if not text_alt_follows(lines, end):
        errors.append(f"{where} mermaid: no 'Text alternative:' line within 4 lines after the diagram")
    if any(b.strip().lower().startswith(('style ', 'classdef ', 'linkstyle ')) for b in body) and not has_legend:
        warns.append(f"{where} mermaid: style lines without a 'Legend:' line")
    return errors, warns


def diagram_check(text):
    lines = text.splitlines()
    errors, warns = [], []
    has_legend = any(ln.strip().lstrip('*_> ').startswith('Legend:') for ln in lines)
    for info, start, end, body in blocks(lines):
        where = f'line {start + 1}'
        if info == 'mermaid':
            e, w = mermaid_block_findings(where, body, lines, end, has_legend)
            errors += e
            warns += w
        elif info == '' and any('+--' in b or '-->' in b for b in body) and not text_alt_follows(lines, end):
            errors.append(f"{where} ascii diagram: no 'Text alternative:' line within 4 lines after the diagram")
    return errors, warns


def parse_args(argv):
    """Return (options, message_printed). options is None on a usage error."""
    opts = {'root': '.', 'baseline': 0, 'files': [], 'changed': False, 'strict': False, 'disable': ''}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == '--strict':
            opts['strict'] = True
        elif a == '--changed':
            opts['changed'] = True
        elif a in ('--root', '--baseline', '--disable'):
            if i + 1 >= len(argv):
                return None, False
            if a == '--root':
                opts['root'] = argv[i + 1]
            elif a == '--disable':
                opts['disable'] = argv[i + 1]
            elif argv[i + 1].isdigit():
                opts['baseline'] = int(argv[i + 1])
            else:
                print('usage error: --baseline needs a whole number', file=sys.stderr)
                return None, True
            i += 1
        elif a.startswith('--'):
            return None, False
        else:
            opts['files'].append(Path(a))
        i += 1
    return opts, False


def shown_path(p, root):
    try:
        return str(p.resolve().relative_to(Path(root).resolve())).replace('\\', '/')
    except ValueError:
        return str(p)


def summary_line(shown, hard, existing, existing_diag, adv, ndiag):
    text = f'{shown}: {hard} hard'
    if existing:
        text += f' ({existing} existing, not counted)'
    if existing_diag:
        text += f', {existing_diag} existing diagram error(s) not counted'
    return text + f', {adv} advisory, {ndiag} diagram errors'


def check_file(f, root, linter, baseline, strict, disable=''):
    """Check one file and print its report. Return (hard, diagram errors, failed) or None when the linter fails."""
    p = f if f.is_absolute() else (f if f.exists() else Path(root) / f)
    if not p.is_file():
        print(f'{f}: FAIL file not found')
        return 0, 1, True
    res, lines = lint(linter, p, baseline, disable)
    if res is None:
        print(f'{f}: linter error')
        for ln in lines:
            print('    ' + ln)
        return None
    hard, adv = res
    old, old_diag = (0, 0) if strict else (head_hard(root, p, linter, disable) or (0, 0))
    existing = min(hard, old)
    hard -= existing
    derr, dwarn = diagram_check(p.read_text(encoding='utf-8', errors='replace'))
    existing_diag = min(len(derr), old_diag)
    derr = derr[existing_diag:]
    print(summary_line(shown_path(p, root), hard, existing, existing_diag, adv, len(derr)))
    for ln in lines:
        print('    ' + ln)
    for e in derr:
        print('    ERROR ' + e)
    for w in dwarn:
        print('    WARN ' + w)
    return hard, len(derr), (hard > baseline or bool(derr))


def select_files(opts):
    """The files to check: the named files, plus the changed ones with --changed. None when git fails."""
    files = list(opts['files'])
    if not opts['changed']:
        return files
    ch = changed_files(opts['root'])
    if ch is None:
        return None
    kept, skipped = ch
    if skipped:
        print(f'skipped {sum(skipped.values())} harness file(s): no commit yet ({", ".join(sorted(skipped))})')
    return files + [f for f in kept if f not in files]


def run(argv):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, OSError):
        pass
    opts, printed = parse_args(argv)
    if opts is None or (not opts['files'] and not opts['changed']):
        if not printed:
            print(__doc__)
        return 2
    root = opts['root']
    linter = find_linter(root)
    if linter is None:
        print('UNDECIDABLE: STE linter not found (shared-skills/asd-ste100/scripts/ste-lint.py or ~/.claude/skills/asd-ste100)')
        return c.EXIT_UNDECIDABLE
    files = select_files(opts)
    if files is None:
        print('UNDECIDABLE: git status failed under --root')
        return c.EXIT_UNDECIDABLE
    tot_hard = tot_diag = bad_files = 0
    for f in files:
        res = check_file(f, root, linter, opts['baseline'], opts['strict'], opts['disable'])
        if res is None:
            return c.EXIT_UNDECIDABLE
        tot_hard += res[0]
        tot_diag += res[1]
        bad_files += int(res[2])
    print(f'checked {len(files)} files, {tot_hard} hard, {tot_diag} diagram')
    if bad_files:
        print(f'QA-STE: FAIL {tot_hard} hard finding(s), {tot_diag} diagram error(s) in {bad_files} file(s)')
        return c.EXIT_FAIL
    print('QA-STE: PASS')
    return c.EXIT_PASS


def selftest():
    repo = Path(__file__).resolve().parent.parent
    vend = find_linter(repo) or (repo / LINTER_REL)
    CLEAN = 'Open the file. Read line 3.\n\nThe agent writes the report to disk.\n'
    SEMI = 'Open the file; read line 3.\n'
    LONG = ('The agent reads every file in the repository and then writes a long report about each one of them '
            'for the team to read later today.\n')
    OKMM = '```mermaid\nflowchart TD\n  A[Read file] -->|data| B[Write report]\n```\nText alternative: Read the file, then write the report.\n'
    BADMM = '```mermaid\nflowchart TD\n  A[one two three four five six seven] -->|data| B[Write report]\n```\nText alternative: x.\n'
    NOALT = OKMM.split('\nText alternative')[0] + '\n'

    def go(args, linter=None):
        global HOME_LINTER
        saved, buf = HOME_LINTER, io.StringIO()
        if linter is not None:
            HOME_LINTER = Path(linter)
        try:
            with contextlib.redirect_stdout(buf):
                rc = run(args)
        finally:
            HOME_LINTER = saved
        return rc, buf.getvalue()

    def doc(d, name, text):
        p = Path(d) / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding='utf-8')
        return str(p)

    assert vend.is_file(), 'vendored linter missing: ' + str(vend)

    def clean():
        with tempfile.TemporaryDirectory() as d:
            assert go([doc(d, 'a.md', CLEAN)], str(vend))[0] == c.EXIT_PASS

    def semicolon():
        with tempfile.TemporaryDirectory() as d:
            rc, out = go([doc(d, 'a.md', SEMI)], str(vend))
            assert rc == c.EXIT_FAIL and 'semicolon' in out, out

    def long_sentence():
        with tempfile.TemporaryDirectory() as d:
            rc, out = go([doc(d, 'a.md', LONG)], str(vend))
            assert rc == c.EXIT_FAIL, out

    def label_words():
        with tempfile.TemporaryDirectory() as d:
            rc, out = go([doc(d, 'a.md', BADMM)], str(vend))
            assert rc == c.EXIT_FAIL and 'words' in out, out

    def too_many_nodes():
        body = ''.join(f'  N{i}[Step {i}] -->|go| N{i + 1}[Step {i + 1}]\n' for i in range(16))
        text = '```mermaid\nflowchart TD\n' + body + '```\nText alternative: sixteen steps in a row.\n'
        with tempfile.TemporaryDirectory() as d:
            rc, out = go([doc(d, 'a.md', text)], str(vend))
            assert rc == c.EXIT_FAIL and 'nodes (limit 15)' in out, out

    def alt_line():
        with tempfile.TemporaryDirectory() as d:
            rc, out = go([doc(d, 'a.md', NOALT)], str(vend))
            assert rc == c.EXIT_FAIL and 'Text alternative' in out, out
            assert go([doc(d, 'b.md', OKMM)], str(vend))[0] == c.EXIT_PASS

    def ascii_alt():
        with tempfile.TemporaryDirectory() as d:
            art = '```\n+--+   +--+\n|A |-->|B |\n+--+   +--+\n```\n'
            assert go([doc(d, 'a.md', art)], str(vend))[0] == c.EXIT_FAIL
            assert go([doc(d, 'b.md', art + 'Text alternative: A sends data to B.\n')], str(vend))[0] == c.EXIT_PASS

    def changed_excludes():
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['git', '-C', d, 'init', '-q'], capture_output=True)
            doc(d, AUDIT_REL, SEMI)
            doc(d, NEW_DOC, CLEAN)
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_PASS and NEW_DOC in out and 'audit.md' not in out, out

    def explicit_checked():
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['git', '-C', d, 'init', '-q'], capture_output=True)
            p = doc(d, AUDIT_REL, SEMI)
            rc, out = go(['--changed', '--root', d, p], str(vend))
            assert rc == c.EXIT_FAIL and 'audit.md' in out, out

    def existing_not_counted():
        with tempfile.TemporaryDirectory() as d:
            git = ['git', '-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t']
            subprocess.run(git + ['init', '-q'], capture_output=True)
            doc(d, OLD_DOC, SEMI)
            subprocess.run(git + ['add', '.'], capture_output=True)
            subprocess.run(git + ['commit', '-q', '-m', 'x'], capture_output=True)
            doc(d, OLD_DOC, SEMI + 'Close the file.\n')
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_PASS and 'existing' in out, out
            rc, out = go(['--changed', '--strict', '--root', d], str(vend))
            assert rc == c.EXIT_FAIL, out
            doc(d, OLD_DOC, SEMI + 'Close the file; stop.\n')
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_FAIL, out

    def missing_linter():
        with tempfile.TemporaryDirectory() as d:
            assert go(['--root', d, doc(d, 'a.md', CLEAN)], str(Path(d) / 'nope.py'))[0] == c.EXIT_UNDECIDABLE

    def disabled_rule():
        with tempfile.TemporaryDirectory() as d:
            p = doc(d, 'a.md', SEMI)
            assert go([p], str(vend))[0] == c.EXIT_FAIL
            assert go(['--disable', 'semicolon', p], str(vend))[0] == c.EXIT_PASS

    def new_repo(d, commit=False):
        git = ['git', '-C', d, '-c', 'user.name=t', '-c', 'user.email=t@t']
        subprocess.run(git + ['init', '-q'], capture_output=True)
        if commit:
            doc(d, OLD_DOC, CLEAN)
            subprocess.run(git + ['add', '.'], capture_output=True)
            subprocess.run(git + ['commit', '-q', '-m', 'x'], capture_output=True)

    def no_commit_skips_harness():
        with tempfile.TemporaryDirectory() as d:
            new_repo(d)
            for name in (X_DOC, '.aidlc-rule-details/y.md', 'shared-skills/z.md'):
                doc(d, name, SEMI)
            doc(d, NEW_DOC, CLEAN)
            doc(d, 'templates/custom/n.md', CLEAN)
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_PASS and 'checked 2 files' in out, out
            assert 'skipped 3 harness file(s): no commit yet (.aidlc-rule-details/, scripts/, shared-skills/)' in out, out

    def no_skip_line_when_nothing_skipped():
        with tempfile.TemporaryDirectory() as d:
            new_repo(d)
            doc(d, NEW_DOC, CLEAN)
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_PASS and 'skipped' not in out, out

    def commit_present_checks_harness():
        with tempfile.TemporaryDirectory() as d:
            new_repo(d, commit=True)
            doc(d, '.aidlc-rule-details/a.md', SEMI)
            rc, out = go(['--changed', '--root', d], str(vend))
            assert rc == c.EXIT_FAIL and '.aidlc-rule-details/a.md' in out and 'skipped' not in out, out

    def explicit_file_checked():
        with tempfile.TemporaryDirectory() as d:
            new_repo(d)
            p = doc(d, X_DOC, SEMI)
            rc, out = go(['--changed', '--root', d, p], str(vend))
            assert rc == c.EXIT_FAIL and X_DOC in out, out

    def root_is_subfolder():
        with tempfile.TemporaryDirectory() as d:
            new_repo(d)
            doc(d, 'sub/docs/a.md', SEMI)
            doc(d, 'sub/' + X_DOC, SEMI)
            rc, out = go(['--changed', '--root', str(Path(d) / 'sub')], str(vend))
            assert rc == c.EXIT_FAIL and 'a.md' in out and 'checked 1 files' in out, out
            assert 'skipped 1 harness file(s): no commit yet (scripts/)' in out, out

    def split_order_independent():
        paths = ('docs/a.md', 'scripts/b.md', 'shared-skills/c.md', 'templates/custom/d.md')
        for order in itertools.permutations(paths):
            kept, skipped = split_paths(list(order), False)
            assert sorted(kept) == ['docs/a.md', 'templates/custom/d.md'], kept
            assert skipped == {'scripts/': 1, SKILLS_DIR: 1}, skipped
            assert split_paths(list(order), True) == (list(order), {})

    def variable_ignored():
        with tempfile.TemporaryDirectory() as d:
            old = os.environ.get('AIDLC_STE_LINTER')
            os.environ['AIDLC_STE_LINTER'] = str(Path(d) / 'nope.py')
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    rc = run(['--root', str(repo), doc(d, 'a.md', CLEAN)])
            finally:
                if old is None:
                    os.environ.pop('AIDLC_STE_LINTER', None)
                else:
                    os.environ['AIDLC_STE_LINTER'] = old
            assert rc == c.EXIT_PASS, rc

    def usage():
        assert go([], str(vend))[0] == 2

    return c.selftest_runner('aidlc_ste_check', [
        ('clean passes', clean), ('semicolon fails', semicolon), ('26-word sentence fails', long_sentence),
        ('mermaid label words', label_words), ('mermaid node limit', too_many_nodes), ('text alternative line', alt_line), ('ascii text alternative', ascii_alt),
        ('--changed excludes audit.md', changed_excludes), ('explicit file is checked', explicit_checked),
        ('existing findings not counted', existing_not_counted), ('--disable passes a rule name', disabled_rule), ('missing linter is undecidable', missing_linter), ('usage error', usage), ('environment variable is ignored', variable_ignored),
        ('no commit: harness files skipped', no_commit_skips_harness), ('no skip line when nothing skipped', no_skip_line_when_nothing_skipped),
        ('commit present: harness files checked', commit_present_checks_harness), ('explicit harness file is checked', explicit_file_checked),
        ('skip rule ignores input order', split_order_independent), ('--root may be a subfolder', root_is_subfolder)])


if __name__ == '__main__':
    if '--selftest' in sys.argv[1:]:
        sys.exit(selftest())
    sys.exit(run(sys.argv[1:]))
