#!/usr/bin/env python3
"""Blast radius: tier every node reached from the targets (graph / heuristic / inferred).

  aidlc_radius.py [--edges edges.json] [--scan-root DIR] [--co-change] [--ceiling graph|heuristic|inferred]
                  [--min-shared N] [--min-coupling F] <target> [<target> ...]
  aidlc_radius.py --selftest

Edge sources (at least one is required, else exit 3; a tool that reads no input proves nothing):
  --edges FILE      JSON list of {"from": target, "node": path, "resolution": "ast|module|history|llm|missing"}
  --scan-root DIR   built-in reference scan: files in DIR that import/require the target's module name
                    (py, js, ts, tsx, jsx, cs, java), resolution "module"
  --co-change       git history: files changed in at least --min-shared commits with the target and with
                    coupling (shared / target commits) >= --min-coupling, resolution "history"
Tiering: ast/module -> graph, history/llm -> heuristic, missing -> inferred. A node reached by several
edges takes the STRONGEST tier. --ceiling caps every edge; co-change edges are capped at heuristic.
Output: one table row per node, then `RADIUS nodes=N graph=a heuristic=b inferred=c`. Exit 0, or 3.
"""
import json
import os
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import aidlc_common as c  # noqa: E402

RANK = {'inferred': 0, 'heuristic': 1, 'graph': 2}
BASE = {'ast': 'graph', 'module': 'graph', 'history': 'heuristic', 'llm': 'heuristic', 'missing': 'inferred'}
EXTS = {'.py', '.js', '.ts', '.tsx', '.jsx', '.cs', '.java'}
SKIP = {'.git', 'node_modules', '__pycache__', 'bin', 'obj', 'dist', 'venv', '.venv'}
LIB_FILE = 'lib.py'


def edge_tier(resolution, ceiling='graph'):
    tier = BASE.get(resolution, 'inferred')
    if resolution == 'history' and RANK[tier] > RANK['heuristic']:
        tier = 'heuristic'
    return tier if RANK[tier] <= RANK[ceiling] else ceiling


def tier_nodes(edges, ceiling='graph'):
    """edges: iterable of (target, node, resolution). Returns {node: (tier, sorted targets)}; order independent."""
    best, reached = {}, {}
    for target, node, resolution in edges:
        t = edge_tier(resolution, ceiling)
        if node not in best or RANK[t] > RANK[best[node]]:
            best[node] = t
        reached.setdefault(node, set()).add(target)
    return {n: (best[n], sorted(reached[n])) for n in best}


def source_files(scan_root):
    for dirpath, dirs, files in os.walk(scan_root):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for f in files:
            if Path(f).suffix in EXTS:
                yield Path(dirpath, f)


def import_pattern(stem):
    s = re.escape(stem)
    return (r'(?:\bimport\s+[^\n]*\b' + s + r'\b|\bfrom\s+[^\n]*\b' + s +
            r'\b|require\([^)]*' + s + r'|\busing\s+[^\n;]*\b' + s + r'\b)')


def read_source(p):
    try:
        return p.read_text(encoding='utf-8', errors='ignore')
    except OSError:
        return None


def scan_edges(scan_root, targets):
    edges = []
    names = {t: Path(t).stem for t in targets}
    for p in source_files(scan_root):
        text = read_source(p)
        if text is None:
            continue
        for t, stem in names.items():
            if p.name == Path(t).name or not stem:
                continue
            if re.search(import_pattern(stem), text):
                edges.append((t, p.relative_to(scan_root).as_posix(), 'module'))
    return edges


def commit_blocks(repo, target):
    r = subprocess.run(['git', '-C', str(repo), 'log', '--name-only', '--pretty=format:@@%H', '--follow', '--', target],
                       capture_output=True, timeout=120)
    if r.returncode != 0:
        raise OSError('git log failed: ' + r.stderr.decode('utf-8', 'replace').strip())
    return [x for x in r.stdout.decode('utf-8', 'replace').split('@@') if x.strip()]


def shared_counts(commits, target):
    counts = {}
    for block in commits:
        for name in {l.strip() for l in block.splitlines()[1:] if l.strip()}:
            if name != target:
                counts[name] = counts.get(name, 0) + 1
    return counts


def cochange_edges(repo, targets, min_shared=3, min_coupling=0.3):
    edges = []
    for t in targets:
        commits = commit_blocks(repo, t)
        if not commits:
            continue
        for name, n in shared_counts(commits, t).items():
            if n >= min_shared and n / len(commits) >= min_coupling:
                edges.append((t, name, 'history'))
    return edges


def render(nodes):
    lines = ['| Node | Tier | Reached from |', '|---|---|---|']
    for n in sorted(nodes, key=lambda k: (-RANK[nodes[k][0]], k)):
        lines.append(f'| {n} | {nodes[n][0]} | {", ".join(nodes[n][1])} |')
    counts = {k: sum(1 for v in nodes.values() if v[0] == k) for k in RANK}
    lines.append(f'RADIUS nodes={len(nodes)} graph={counts["graph"]} heuristic={counts["heuristic"]} inferred={counts["inferred"]}')
    return '\n'.join(lines)


def selftest():
    def tiers():
        assert edge_tier('ast') == 'graph' and edge_tier('module') == 'graph'
        assert edge_tier('history') == 'heuristic' and edge_tier('llm') == 'heuristic'
        assert edge_tier('missing') == 'inferred' and edge_tier('weird') == 'inferred'
        assert edge_tier('ast', 'heuristic') == 'heuristic' and edge_tier('history', 'inferred') == 'inferred'
    def strongest():
        r = tier_nodes([('t', 'a', 'missing'), ('t', 'a', 'ast'), ('t', 'b', 'history'), ('u', 'b', 'llm')])
        assert r['a'][0] == 'graph' and r['b'][0] == 'heuristic' and r['b'][1] == ['t', 'u'], r
    def order_independent():
        rng = random.Random(11)
        res = ['ast', 'module', 'history', 'llm', 'missing']
        for _ in range(60):
            edges = [(rng.choice('tu'), rng.choice('abcde'), rng.choice(res)) for _ in range(rng.randint(1, 15))]
            base = tier_nodes(edges, 'graph')
            for ceiling in RANK:
                capped = tier_nodes(edges, ceiling)
                assert all(RANK[v[0]] <= RANK[ceiling] for v in capped.values())
            for _ in range(5):
                rng.shuffle(edges)
                assert tier_nodes(edges, 'graph') == base
    def scan():
        with tempfile.TemporaryDirectory() as d:
            Path(d, LIB_FILE).write_text('x=1\n', encoding='utf-8')
            Path(d, 'user.py').write_text('from lib import x\n', encoding='utf-8')
            Path(d, 'other.py').write_text('import os\n', encoding='utf-8')
            assert scan_edges(d, [LIB_FILE]) == [(LIB_FILE, 'user.py', 'module')]
    def render_line():
        out = render(tier_nodes([('t', 'a', 'ast'), ('t', 'b', 'missing')]))
        assert out.splitlines()[-1] == 'RADIUS nodes=2 graph=1 heuristic=0 inferred=1', out
    return c.selftest_runner('aidlc_radius', [('edge tiers', tiers), ('strongest wins', strongest),
                                              ('property: order independent, ceiling caps', order_independent),
                                              ('reference scan', scan), ('machine line', render_line)])


def parse_options(argv):
    """Return (options, targets, flags), or None when an option has no value (the message is printed)."""
    opts, targets, flags, i = {}, [], set(), 0
    while i < len(argv):
        a = argv[i]
        if a == '--co-change':
            flags.add(a)
        elif a.startswith('--'):
            if i + 1 >= len(argv):
                print(f'UNDECIDABLE: {a} needs a value')
                return None
            opts[a] = argv[i + 1]
            i += 1
        else:
            targets.append(a)
        i += 1
    return opts, targets, flags


def collect_edges(opts, flags, targets):
    """Return (edges, number of edge sources). May raise OSError, ValueError, KeyError, TypeError or SubprocessError."""
    edges, sources = [], 0
    if '--edges' in opts:
        sources += 1
        for e in json.loads(c.read_text(opts['--edges'])):
            if e.get('from') in targets:
                edges.append((e['from'], e['node'], e.get('resolution', 'missing')))
    if '--scan-root' in opts:
        sources += 1
        edges += scan_edges(opts['--scan-root'], targets)
    if '--co-change' in flags:
        sources += 1
        edges += cochange_edges(opts.get('--repo', '.'), targets, int(opts.get('--min-shared', 3)),
                                float(opts.get('--min-coupling', 0.3)))
    return edges, sources


def main(argv):
    if '--selftest' in argv:
        return selftest()
    parsed = parse_options(argv)
    if parsed is None:
        return c.EXIT_UNDECIDABLE
    opts, targets, flags = parsed
    ceiling = opts.get('--ceiling', 'graph')
    if ceiling not in RANK or not targets:
        print(__doc__)
        return c.EXIT_UNDECIDABLE
    try:
        edges, sources = collect_edges(opts, flags, targets)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as exc:
        print(f'UNDECIDABLE: {exc}')
        return c.EXIT_UNDECIDABLE
    if sources == 0:
        print('UNDECIDABLE: no edge source given (--edges, --scan-root or --co-change)')
        return c.EXIT_UNDECIDABLE
    print(render(tier_nodes(edges, ceiling)))
    return c.EXIT_PASS


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
