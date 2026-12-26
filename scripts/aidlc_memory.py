#!/usr/bin/env python3
"""File-based session memory (aidlc-docs/memory/), standard library only.

  aidlc_memory.py new --stage S --tags a,b --title T [--root DIR]
  aidlc_memory.py rebuild [--root DIR]
  aidlc_memory.py search <terms...> [--tag t] [--stage s] [--status active|all] [--root DIR]   layer 1
  aidlc_memory.py get <id> [--full] [--root DIR]                                               layer 2 / 3
  aidlc_memory.py check [--root DIR]
  aidlc_memory.py --selftest

Layout under <root>/aidlc-docs/memory/ (root defaults to the current directory):
  index.md                    '# Memory Index' + table | id | date | stage | tags | status | title |, newest first
  notes/<id>-<slug>.md        id = M-YYYYMMDD-NN. Line 1 '# <title>', then bullets id, date, stage, tags, status,
                              then '## Summary' (max 5 lines), '## Detail', '## Evidence', '## Verification'
                              ('verified against code: yes|no, <YYYY-MM-DD>').
Three-layer retrieval: `search` prints index rows only (ids and titles), `get <id>` prints metadata and the
Summary only, `get <id> --full` prints the whole note. Memory is not evidence: verify against the code.
`check` fails on: a missing section or bad metadata, an id that is not unique or not equal to the filename
prefix, a stale index.md, a surviving {{placeholder}}, a line that looks like a secret, a superseded-by target
that does not exist. Exit: 0 pass, 1 a check failed, 3 undecidable (no memory directory), 2 usage error.
"""
import contextlib
import datetime
import io
import os
import random
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

SECTIONS = ['Summary', 'Detail', 'Evidence', 'Verification']
META_KEYS = ['id', 'date', 'stage', 'tags', 'status']
ID_RE = re.compile(r'^M-(\d{8})-(\d{2})$')
FILE_RE = re.compile(r'^(M-\d{8}-\d{2})-([a-z0-9][a-z0-9-]*)\.md$')
STATUS_RE = re.compile(r'^(active|superseded by (M-\d{8}-\d{2}))$')
VERIF_RE = re.compile(r'^verified against code: (yes|no), (\d{4}-\d{2}-\d{2})\s*$')
TAG_RE = re.compile(r'^[A-Za-z0-9._-]+$')
HEADER = '| id | date | stage | tags | status | title |'
INDEX_FILE = 'index.md'
CG_STAGE = 'Code Generation'
DETAIL_TEXT = 'Detail text.'
SECRETS = [
    (re.compile(r'(?i)\b(?:password|passwd|api[_-]?key|secret)\s*[:=]\s*(?!\[?redacted|\{\{|<)\S+'), 'credential assignment'),
    (re.compile(r'(?i)\bbearer\s+[a-z0-9._~+/=-]{16,}'), 'bearer token'),
    (re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----'), 'private key header'),
]


def mem_dir(root):
    return Path(root) / 'aidlc-docs' / 'memory'


def valid_date(s):
    try:
        datetime.date.fromisoformat(s)
        return bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}', s))
    except ValueError:
        return False


def parse_note(text):
    """Return dict(title, meta {key: value}, meta_order [keys], sections [(heading, [lines])], errors [str])."""
    lines = text.replace('\r\n', '\n').split('\n')
    errors, meta, order, sections = [], {}, [], []
    title = ''
    if not lines or not lines[0].startswith('# ') or not lines[0][2:].strip():
        errors.append("line 1 must be '# <title>'")
    else:
        title = lines[0][2:].strip()
    i = 1
    while i < len(lines) and not lines[i].strip():
        i += 1
    while i < len(lines):
        m = re.match(r'^- (\w+): ?(.*)$', lines[i])
        if not m:
            break
        meta[m.group(1)] = m.group(2).strip()
        order.append(m.group(1))
        i += 1
    cur = None
    for ln in lines[i:]:
        if ln.startswith('## '):
            cur = (ln[3:].strip(), [])
            sections.append(cur)
        elif cur is not None:
            cur[1].append(ln)
    if order != META_KEYS:
        errors.append(f'metadata bullets must be exactly {META_KEYS} in that order, found {order}')
    heads = [h for h, _ in sections]
    if heads != SECTIONS:
        errors.append(f'sections must be exactly {SECTIONS} in that order, found {heads}')
    return {'title': title, 'meta': meta, 'order': order, 'sections': sections, 'errors': errors}


def section_lines(note, name):
    for h, body in note['sections']:
        if h == name:
            return [x for x in body if x.strip()]
    return []


def load_notes(root):
    """[(path, text)] for every notes/*.md, sorted by file name."""
    nd = mem_dir(root) / 'notes'
    if not nd.is_dir():
        return []
    return [(p, c.read_text(p)) for p in sorted(nd.glob('*.md'))]


def esc(cell):
    return ' '.join(str(cell).split()).replace('|', '\\|')


def row_of(path, text):
    n = parse_note(text)
    m = n['meta']
    fid = FILE_RE.match(path.name)
    return [m.get('id') or (fid.group(1) if fid else path.stem), m.get('date', ''), m.get('stage', ''),
            m.get('tags', ''), m.get('status', ''), n['title']]


def build_index_text(rows):
    ordered = sorted(rows, key=lambda r: (r[1], r[0]), reverse=True)
    out = ['# Memory Index', '', HEADER, '|---|---|---|---|---|---|']
    out += ['| ' + ' | '.join(esc(x) for x in r) + ' |' for r in ordered]
    return '\n'.join(out) + '\n'


def index_rows(text):
    """Rows (list of 6 strings) of an index.md, honouring \\| escapes."""
    rows = []
    for ln in text.replace('\r\n', '\n').split('\n'):
        s = ln.strip()
        if not s.startswith('|') or s == HEADER or set(s) <= set('|-: '):
            continue
        cells = [x.strip().replace('\\|', '|') for x in re.split(r'(?<!\\)\|', s.strip('|'))]
        if len(cells) == 6:
            rows.append(cells)
    return rows


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(text)


def rebuild(root):
    rows = [row_of(p, t) for p, t in load_notes(root)]
    text = build_index_text(rows)
    write(mem_dir(root) / INDEX_FILE, text)
    return text


def slugify(title):
    s = re.sub(r'[^a-z0-9]+', '-', title.lower()).strip('-')[:50].strip('-')
    return s or 'note'


def next_id(root, day):
    used = []
    for p, _ in load_notes(root):
        m = FILE_RE.match(p.name)
        if m:
            idm = ID_RE.match(m.group(1))
            if idm and idm.group(1) == day.replace('-', ''):
                used.append(int(idm.group(2)))
    n = max(used) + 1 if used else 1
    if n > 99:
        raise ValueError('more than 99 notes for one day')
    return f"M-{day.replace('-', '')}-{n:02d}"


def parse_tags(raw):
    tags = []
    for t in (raw or '').split(','):
        t = t.strip()
        if t and t not in tags:
            tags.append(t)
    return tags


def cmd_new(root, stage, tags, title, day=None):
    day = day or datetime.date.today().isoformat()
    tag_list = parse_tags(tags)
    if not stage.strip() or not title.strip() or not valid_date(day):
        print('usage error: --stage and --title must be non-empty', file=sys.stderr)
        return 2
    bad = [t for t in tag_list if not TAG_RE.match(t)]
    if bad:
        print(f'usage error: tags may use letters, digits, . _ - only: {bad}', file=sys.stderr)
        return 2
    nid = next_id(root, day)
    path = mem_dir(root) / 'notes' / f'{nid}-{slugify(title)}.md'
    text = (f'# {" ".join(title.split())}\n\n- id: {nid}\n- date: {day}\n- stage: {" ".join(stage.split())}\n'
            f'- tags: {", ".join(tag_list)}\n- status: active\n\n'
            '## Summary\n{{summary: at most 5 lines, what a future session must know}}\n\n'
            '## Detail\n{{detail: decision, reason, what was ruled out}}\n\n'
            '## Evidence\n{{evidence: paths and ids in audit.md, plans, commits; never secrets}}\n\n'
            f'## Verification\nverified against code: no, {day}\n')
    write(path, text)
    rebuild(root)
    print(f'wrote {path}')
    print(f'{nid}  (fill every {{{{placeholder}}}}, then run: aidlc_memory.py check)')
    return c.EXIT_PASS


def read_index(root):
    ip = mem_dir(root) / INDEX_FILE
    if ip.is_file():
        return index_rows(c.read_text(ip))
    return [row_of(p, t) for p, t in load_notes(root)]


def cmd_search(root, terms, tag=None, stage=None, status='active'):
    rows = read_index(root)
    terms = [t.lower() for t in terms]
    out = []
    for r in rows:
        blob = ' '.join(r).lower()
        if any(t not in blob for t in terms):
            continue
        if tag and tag.lower() not in [x.strip().lower() for x in r[3].split(',')]:
            continue
        if stage and r[2].lower() != stage.lower():
            continue
        if status == 'active' and r[4] != 'active':
            continue
        out.append(r)
    for r in sorted(out, key=lambda r: (r[1], r[0]), reverse=True):
        print(' | '.join(r))
    print(f'{len(out)} match(es) from {len(rows)} index row(s); next: get <id> for the summary')
    return c.EXIT_PASS


def find_note(root, nid):
    for p, t in load_notes(root):
        if p.name.startswith(nid + '-') or p.stem == nid:
            return p, t
    return None, None


def cmd_get(root, nid, full=False):
    p, t = find_note(root, nid)
    if p is None:
        print(f'{nid} not found')
        return c.EXIT_FAIL
    if full:
        sys.stdout.write(t if t.endswith('\n') else t + '\n')
        return c.EXIT_PASS
    n = parse_note(t)
    print(f'# {n["title"]}')
    for k in n['order']:
        print(f'- {k}: {n["meta"][k]}')
    print('\n## Summary')
    for ln in section_lines(n, 'Summary'):
        print(ln)
    print(f'\n(layer 2 only; full note: get {nid} --full)')
    return c.EXIT_PASS


def id_problems(name, m, fm, ids):
    out = []
    nid = m.get('id', '')
    if not ID_RE.match(nid):
        out.append(f'{name}: id {nid!r} is not M-YYYYMMDD-NN')
    elif fm and nid != fm.group(1):
        out.append(f'{name}: id {nid} differs from the file name prefix {fm.group(1)}')
    if nid in ids:
        out.append(f'{name}: duplicate id {nid} (also {ids[nid]})')
    ids.setdefault(nid, name)
    return out


def date_problems(name, m):
    out = []
    d, nid = m.get('date', ''), m.get('id', '')
    if not valid_date(d):
        out.append(f'{name}: date {d!r} is not YYYY-MM-DD')
    elif ID_RE.match(nid) and nid[2:10] != d.replace('-', ''):
        out.append(f'{name}: id date {nid[2:10]} differs from date {d}')
    return out


def field_problems(name, m, n):
    out = []
    if not m.get('stage', '').strip():
        out.append(f'{name}: stage is empty')
    for tg in parse_tags(m.get('tags', '')):
        if not TAG_RE.match(tg):
            out.append(f'{name}: tag {tg!r} has characters outside letters, digits, . _ -')
    if not STATUS_RE.match(m.get('status', '')):
        out.append(f"{name}: status must be 'active' or 'superseded by M-YYYYMMDD-NN'")
    if len(section_lines(n, 'Summary')) > 5:
        out.append(f'{name}: Summary has more than 5 lines')
    v = section_lines(n, 'Verification')
    if not v or not VERIF_RE.match(v[0]):
        out.append(f"{name}: Verification must start with 'verified against code: yes|no, <YYYY-MM-DD>'")
    return out


def text_problems(name, t):
    out = []
    for i, ln in enumerate(t.replace('\r\n', '\n').split('\n'), 1):
        if '{{' in ln:
            out.append(f'{name}:{i}: surviving placeholder')
        out += [f'{name}:{i}: looks like a secret ({what}); write [REDACTED]' for rx, what in SECRETS if rx.search(ln)]
    return out


def superseded_problems(parsed, ids):
    out = []
    for p, _t, n, _fm in parsed:
        sm = re.match(r'^superseded by (M-\d{8}-\d{2})$', n['meta'].get('status', ''))
        if sm and sm.group(1) not in ids:
            out.append(f'{p.name}: superseded by {sm.group(1)} which does not exist')
    return out


def index_problems(root, notes):
    ip = mem_dir(root) / INDEX_FILE
    want = build_index_text([row_of(p, t) for p, t in notes])
    if not ip.is_file():
        return ['index.md is missing; run: aidlc_memory.py rebuild']
    if c.read_text(ip).replace('\r\n', '\n') != want:
        return ['index.md is stale; run: aidlc_memory.py rebuild']
    return []


def check_notes(root):
    problems = []
    notes = load_notes(root)
    ids, parsed = {}, []
    for p, t in notes:
        name = p.name
        fm = FILE_RE.match(name)
        if not fm:
            problems.append(f'{name}: file name must be M-YYYYMMDD-NN-<slug>.md')
        n = parse_note(t)
        parsed.append((p, t, n, fm))
        problems += [f'{name}: {e}' for e in n['errors']]
        problems += id_problems(name, n['meta'], fm, ids)
        problems += date_problems(name, n['meta'])
        problems += field_problems(name, n['meta'], n)
        problems += text_problems(name, t)
    problems += superseded_problems(parsed, ids)
    problems += index_problems(root, notes)
    return problems, len(notes)


def cmd_check(root):
    if not mem_dir(root).is_dir():
        print(f'UNDECIDABLE: {mem_dir(root)} does not exist')
        return c.EXIT_UNDECIDABLE
    problems, n = check_notes(root)
    for p in problems:
        print(f'FAIL {p}')
    print(('FAIL' if problems else 'PASS') + f': {n} note(s), {len(problems)} problem(s)')
    return c.EXIT_FAIL if problems else c.EXIT_PASS


def filled(path):
    t = c.read_text(path)
    t = re.sub(r'\{\{summary[^}]*\}\}', 'Short summary.', t)
    t = re.sub(r'\{\{detail[^}]*\}\}', DETAIL_TEXT, t)
    t = re.sub(r'\{\{evidence[^}]*\}\}', 'audit.md 2026-12-04', t)
    write(path, t)


FAKE_SECRET = 'pass' + 'word=hunter2hunter2'


def make_notes(tmp, n, day='2026-12-04', stage=CG_STAGE, tags='a,b', fill=True):
    for i in range(n):
        assert cmd_new(tmp, stage, tags, f'Note number {i} | pipe', day) == 0
    if fill:
        for p, _ in load_notes(tmp):
            filled(p)
        rebuild(tmp)

def t_new_and_check():
    with tempfile.TemporaryDirectory() as d:
        assert cmd_new(d, CG_STAGE, 'a,b', 'First note', '2026-12-04') == 0
        assert cmd_new(d, CG_STAGE, 'a', 'Second note', '2026-12-04') == 0
        ids = [FILE_RE.match(p.name).group(1) for p, _ in load_notes(d)]
        assert ids == ['M-20261204-01', 'M-20261204-02'], ids
        assert cmd_check(d) == c.EXIT_FAIL, 'scaffold placeholders must fail check'
        for p, _ in load_notes(d):
            filled(p)
        assert cmd_check(d) == c.EXIT_PASS

def t_undecidable():
    with tempfile.TemporaryDirectory() as d:
        assert cmd_check(d) == c.EXIT_UNDECIDABLE

def t_rebuild_idempotent_order_independent():
    with tempfile.TemporaryDirectory() as d:
        make_notes(d, 3, '2026-12-04')
        make_notes(d, 2, '2026-12-05')
        a = rebuild(d)
        assert rebuild(d) == a, 'rebuild must be idempotent'
        rows = [row_of(p, t) for p, t in load_notes(d)]
        rnd = random.Random(7)
        for _ in range(20):
            rnd.shuffle(rows)
            assert build_index_text(rows) == a, 'index must not depend on listing order'
        dates = [r[1] for r in index_rows(a)]
        assert dates == sorted(dates, reverse=True), 'newest first'

def t_search_subset():
    with tempfile.TemporaryDirectory() as d:
        make_notes(d, 3, '2026-12-04', tags='alpha,beta')
        make_notes(d, 2, '2026-12-05', stage='Build and Test', tags='beta')
        index = {r[0] for r in index_rows((mem_dir(d) / INDEX_FILE).read_text(encoding='utf-8'))}
        for terms, tag, stage in [([], None, None), (['note'], 'beta', None), (['number', '1'], None, None),
                                  ([], 'alpha', None), ([], None, 'build and test'), (['zzz'], None, None)]:
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                cmd_search(d, terms, tag, stage, 'all')
            got = [ln for ln in buf.getvalue().splitlines() if ln.startswith('M-')]
            for ln in got:
                assert ln.split(' | ')[0] in index, f'search result not in index: {ln}'
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            cmd_search(d, [], 'alpha', None, 'all')
        assert len([x for x in buf.getvalue().splitlines() if x.startswith('M-')]) == 3

def t_get_layers():
    with tempfile.TemporaryDirectory() as d:
        make_notes(d, 1)
        nid = 'M-20261204-01'
        b2, b3 = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(b2):
            assert cmd_get(d, nid) == 0
        with contextlib.redirect_stdout(b3):
            assert cmd_get(d, nid, True) == 0
        assert 'Short summary.' in b2.getvalue() and DETAIL_TEXT not in b2.getvalue()
        assert DETAIL_TEXT in b3.getvalue()
        assert cmd_get(d, 'M-20990101-01') == c.EXIT_FAIL

def t_check_catches():
    with tempfile.TemporaryDirectory() as d:
        make_notes(d, 2)
        assert cmd_check(d) == 0
        p1 = load_notes(d)[0][0]
        good = c.read_text(p1)
        write(p1, good.replace('audit.md 2026-12-04', FAKE_SECRET))
        assert cmd_check(d) == c.EXIT_FAIL, 'secret must fail'
        write(p1, good.replace('## Detail', '## Zeta', 1))
        assert cmd_check(d) == c.EXIT_FAIL, 'bad section order must fail'
        write(p1, good.replace('status: active', 'status: superseded by M-20261231-09'))
        assert cmd_check(d) == c.EXIT_FAIL, 'missing superseded target must fail'
        write(p1, good)
        assert cmd_check(d) == 0
        (mem_dir(d) / INDEX_FILE).write_text('# Memory Index\n', encoding='utf-8')
        assert cmd_check(d) == c.EXIT_FAIL, 'stale index must fail'
        rebuild(d)
        assert cmd_check(d) == 0
        p2 = load_notes(d)[1][0]
        write(p2, c.read_text(p2).replace('id: M-20261204-02', 'id: M-20261204-01'))
        assert cmd_check(d) == c.EXIT_FAIL, 'duplicate / mismatched id must fail'

def t_superseded_ok():
    with tempfile.TemporaryDirectory() as d:
        make_notes(d, 2)
        p1 = load_notes(d)[0][0]
        write(p1, c.read_text(p1).replace('status: active', 'status: superseded by M-20261204-02'))
        rebuild(d)
        assert cmd_check(d) == 0

def t_usage():
    with tempfile.TemporaryDirectory() as d:
        assert cmd_new(d, '', 'a', 'T') == 2
        assert cmd_new(d, 'S', 'bad tag!', 'T') == 2


def selftest():
    def quiet(fn):
        def run():
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                fn()
        return run

    cases = [
        ('new, ids, placeholders then check', t_new_and_check), ('undecidable without memory dir', t_undecidable),
        ('rebuild idempotent and order independent', t_rebuild_idempotent_order_independent),
        ('search results subset of index', t_search_subset), ('get layers', t_get_layers),
        ('check catches defects', t_check_catches), ('superseded target', t_superseded_ok), ('usage errors', t_usage)]
    return c.selftest_runner('aidlc_memory', [(label, quiet(fn)) for label, fn in cases])


def opt(argv, name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default


def positional(argv, value_opts):
    out, skip = [], False
    for i, a in enumerate(argv):
        if skip:
            skip = False
        elif a in value_opts:
            skip = True
        elif not a.startswith('--'):
            out.append(a)
    return out


def main_new(root, rest):
    stage, title = opt(rest, '--stage'), opt(rest, '--title')
    if not stage or not title:
        print('usage error: new needs --stage and --title (and optionally --tags)', file=sys.stderr)
        return 2
    return cmd_new(root, stage, opt(rest, '--tags', ''), title, opt(rest, '--date'))


def main_rebuild(root):
    rebuild(root)
    print(f'wrote {mem_dir(root) / INDEX_FILE}')
    return c.EXIT_PASS


def main_search(root, rest):
    status = opt(rest, '--status', 'active')
    if status not in ('active', 'all'):
        print('usage error: --status is active or all', file=sys.stderr)
        return 2
    if not mem_dir(root).is_dir():
        print(f'UNDECIDABLE: {mem_dir(root)} does not exist')
        return c.EXIT_UNDECIDABLE
    return cmd_search(root, positional(rest, {'--tag', '--stage', '--status', '--root'}),
                      opt(rest, '--tag'), opt(rest, '--stage'), status)


def main_get(root, rest):
    ids = positional(rest, {'--root'})
    if len(ids) != 1 or not ID_RE.match(ids[0]):
        print('usage error: get <id> with id like M-20261204-01', file=sys.stderr)
        return 2
    if not mem_dir(root).is_dir():
        print(f'UNDECIDABLE: {mem_dir(root)} does not exist')
        return c.EXIT_UNDECIDABLE
    return cmd_get(root, ids[0], '--full' in rest)


def main(argv):
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except (AttributeError, OSError):
        pass
    if '--selftest' in argv:
        return selftest()
    if not argv or argv[0] not in ('new', 'rebuild', 'search', 'get', 'check'):
        print(__doc__)
        return 2
    cmd, rest = argv[0], argv[1:]
    root = opt(rest, '--root', '.')
    handlers = {'new': lambda: main_new(root, rest), 'rebuild': lambda: main_rebuild(root),
                'search': lambda: main_search(root, rest), 'get': lambda: main_get(root, rest),
                'check': lambda: cmd_check(root)}
    return handlers[cmd]()


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
