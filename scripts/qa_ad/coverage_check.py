#!/usr/bin/env python3
"""Validate worker returns and compute coverage, so the gate is never self-assessed (qa-ad-audit).

Usage:
  python coverage_check.py --validate <findings_dir> [--sha <commit>]
  python coverage_check.py --loc <loc.json> --findings <findings_dir> [--sha <commit>]
                           [--min-loc 200] [--correlation <correlation.json>] [--out <summary.json>]

--validate  checks every *.json return against templates/finding.schema.json's required fields
            and enums (no external libraries). `reviewed_paths` and `read_outside_scope` must
            name FILES: a directory, a trailing slash or a glob is rejected, because one entry
            would otherwise mark a whole tree reviewed. `not_reviewed` may use a directory or
            glob, with a reason.
--loc       additionally compares production files in loc.json with the union of
            reviewed_paths and reports reviewed LOC, significant files (>= --min-loc) nobody
            accounted for, reviewed paths that are not files in loc.json, duplicate finding
            fingerprints, and CITED BUT UNOWNED files: a file a finding's files[] cites, or a
            return lists in read_outside_scope, that is not in loc.json's production set (with a
            --include-list scope, every file outside the scope). Each needs a shard or a line in
            the report's unreviewed areas (completion-gate.md item 13). --out writes the summary
            as JSON (the script writes it; never redirect).
--correlation  the lead's merge record (default: correlation.json beside <findings_dir>, if any):
            {"merges": [{"finding": "<id>", "merged_into": "<id>", "reason": "..."}]}. Merged
            findings are not counted as distinct; an unknown id or a cycle is an error.
--sha       every return's commit_sha must equal it (a return from an older commit is stale).
Paths are compared with forward slashes and no leading './'.
Exit 1 if any return is invalid, stale, names an unknown file, any significant file is
unaccounted for, the correlation file is invalid, or a Critical or High finding cites an unowned
file that NO return has in reviewed_paths or read_outside_scope (nobody read the place the bug
sits). Other cited-but-unowned files are reported, not failed. Last line: QA-AD-COVERAGE: PASS|FAIL.
"""
import fnmatch
import glob
import json
import os
import sys
from collections import defaultdict

sys.dont_write_bytecode = True

REQUIRED = ["agent_id", "pass", "commit_sha", "scope", "reviewed_paths", "not_reviewed",
            "workflows", "tests_run", "findings"]
FINDING_REQUIRED = ["id", "title", "severity", "confidence", "component", "files", "root_cause",
                    "reproduction", "expected", "actual", "impact", "evidence", "fingerprint",
                    "intent"]
ENUMS = {"severity": {"Critical", "High", "Medium", "Low"},
         "confidence": {"CONFIRMED", "HIGH_CONFIDENCE", "NEEDS_VERIFICATION"},
         "intent": {"clear", "unknown"}}
PASSES = {"first", "second", "boundary"}
WORKFLOW_STATUS = {"COMPLETE", "PARTIAL", "NOT_STARTED"}
GLOB_CHARS = set("*?[")


def arg(name, default=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv and sys.argv.index(name) + 1 < len(sys.argv) else default


def norm(p):
    p = str(p).replace('\\', '/').strip()
    while p.startswith('./'):
        p = p[2:]
    return p


def file_list_errors(name, key, values):
    out = []
    for i, rp in enumerate(values or []):
        n = norm(rp)
        if not n or n.endswith('/') or GLOB_CHARS & set(n):
            out.append(f"{name}: {key}[{i}] '{rp}' is not a file path (no directories or globs)")
    return out


def load_returns(d, sha):
    out, errors = [], []
    paths = sorted(glob.glob(os.path.join(d, '*.json')))
    if not paths:
        errors.append(f"{d}: no *.json returns found")
    for p in paths:
        name = os.path.basename(p)
        try:
            with open(p, encoding='utf-8') as fh:
                data = json.load(fh)
        except Exception as e:  # noqa: BLE001
            errors.append(f"{name}: not valid JSON ({e})")
            continue
        if not isinstance(data, dict):
            errors.append(f"{name}: top level must be an object")
            continue
        for k in REQUIRED:
            if k not in data:
                errors.append(f"{name}: missing '{k}'")
        if data.get('pass') not in PASSES:
            errors.append(f"{name}: pass must be one of {sorted(PASSES)}")
        c = str(data.get('commit_sha', '')).strip()
        if sha and not (c and (c.startswith(sha) or sha.startswith(c))):
            errors.append(f"{name}: stale return — commit_sha '{c}' != {sha}")
        errors += file_list_errors(name, 'reviewed_paths', data.get('reviewed_paths', []))
        if 'read_outside_scope' in data and not isinstance(data['read_outside_scope'], list):
            errors.append(f"{name}: read_outside_scope must be a list of file paths")
        else:
            errors += file_list_errors(name, 'read_outside_scope', data.get('read_outside_scope', []))
        for i, nr in enumerate(data.get('not_reviewed', []) or []):
            if not isinstance(nr, dict) or not nr.get('path') or not str(nr.get('reason', '')).strip():
                errors.append(f"{name}: not_reviewed[{i}] needs a path and a reason")
        for i, w in enumerate(data.get('workflows', []) or []):
            if not isinstance(w, dict) or w.get('status') not in WORKFLOW_STATUS:
                errors.append(f"{name}: workflows[{i}] needs a name and status in {sorted(WORKFLOW_STATUS)}")
        prefix = str(data.get('agent_id', ''))
        for i, f in enumerate(data.get('findings', []) or []):
            fid = f.get('id', i) if isinstance(f, dict) else i
            if not isinstance(f, dict):
                errors.append(f"{name}: finding {i} is not an object")
                continue
            for k in FINDING_REQUIRED:
                if k not in f:
                    errors.append(f"{name}: finding {fid} missing '{k}'")
            for k, allowed in ENUMS.items():
                if k in f and f[k] not in allowed:
                    errors.append(f"{name}: finding {fid} has {k}={f[k]!r}")
            if 'id' in f and not str(f['id']).startswith(prefix + '-'):
                errors.append(f"{name}: finding id {f['id']} is not prefixed with '{prefix}-'")
            if f.get('confidence') == 'CONFIRMED' and not f.get('repro_artifact'):
                errors.append(f"{name}: finding {fid} is CONFIRMED with no repro_artifact "
                              f"(a worker may claim CONFIRMED only with a failing test or repro)")
            if f.get('confidence') == 'NEEDS_VERIFICATION' and not str(f.get('settles_with', '')).strip():
                errors.append(f"{name}: finding {fid} is NEEDS_VERIFICATION with no settles_with check")
        out.append((name, data))
    return out, errors


def load_merges(path, ids):
    """{duplicate id: target id} from the lead's correlation.json, and its errors."""
    merges, errors = {}, []
    if not path or not os.path.exists(path):
        return merges, errors
    try:
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
    except Exception as e:  # noqa: BLE001
        return merges, [f"{os.path.basename(path)}: not valid JSON ({e})"]
    for i, m in enumerate(data.get('merges', []) if isinstance(data, dict) else []):
        if not isinstance(m, dict) or not m.get('finding') or not m.get('merged_into'):
            errors.append(f"correlation merges[{i}] needs finding and merged_into")
            continue
        a, b = m['finding'], m['merged_into']
        for x in (a, b):
            if x not in ids:
                errors.append(f"correlation merges[{i}]: no finding {x} in the returns")
        if a in merges:
            errors.append(f"correlation merges[{i}]: {a} is merged twice")
        merges[a] = b
    for a in merges:
        seen, x = {a}, merges[a]
        while x in merges:
            if x in seen:
                errors.append(f"correlation: merge cycle through {a}")
                break
            seen.add(x)
            x = merges[x]
    return merges, errors


def covered(path, patterns):
    for pat in patterns:
        if path == pat or fnmatch.fnmatch(path, pat) or path.startswith(pat.rstrip('/') + '/'):
            return True
    return False


def finish(ok, msg):
    print(f"QA-AD-COVERAGE: {'PASS' if ok else 'FAIL'} {msg}")
    sys.exit(0 if ok else 1)


def main():
    fdir = arg('--validate') or arg('--findings')
    if not fdir:
        print(__doc__)
        finish(False, 'usage')
    sha = arg('--sha')
    returns, errors = load_returns(fdir, sha)
    print(f"Returns: {len(returns)}  Validation errors: {len(errors)}")
    for e in errors:
        print("  x", e)
    if '--validate' in sys.argv:
        finish(not errors, f"{len(returns)} returns, {len(errors)} errors")

    loc_path = arg('--loc')
    if not loc_path:
        finish(False, '--findings needs --loc')
    with open(loc_path, encoding='utf-8') as fh:
        loc = json.load(fh)
    min_loc = int(arg('--min-loc', 200))
    known = {norm(f['path']) for f in loc['files']}
    prod = [dict(f, path=norm(f['path'])) for f in loc['files'] if f['category'] == 'production']
    prod_paths = {f['path'] for f in prod}
    reviewed = {norm(p) for _, d in returns for p in d.get('reviewed_paths', []) or []}
    outside = {norm(p) for _, d in returns for p in d.get('read_outside_scope', []) or []}
    unknown = sorted(p for p in reviewed if p not in known)
    explained = {}
    for _, d in returns:
        for nr in d.get('not_reviewed', []) or []:
            if isinstance(nr, dict) and nr.get('path'):
                explained[norm(nr['path'])] = nr.get('reason', '')
    total = sum(f['loc'] for f in prod) or 1
    done = [f for f in prod if f['path'] in reviewed]
    done_loc = sum(f['loc'] for f in done)
    gaps = [f for f in prod if f['loc'] >= min_loc and f['path'] not in reviewed
            and not covered(f['path'], explained)]
    findings = [f for _, d in returns for f in d.get('findings', []) or [] if isinstance(f, dict)]
    corr = arg('--correlation') or os.path.join(os.path.dirname(os.path.normpath(fdir)), 'correlation.json')
    merges, merge_errors = load_merges(corr, {f.get('id') for f in findings})
    fps = defaultdict(list)
    for f in findings:
        if f.get('fingerprint'):
            fps[f['fingerprint']].append(f.get('id'))
    dups = {k: v for k, v in fps.items() if len(v) > 1}
    # Cited but unowned: in a finding's files[] or a read_outside_scope list, not production in
    # loc.json. Severe = a Critical/High finding cites it and no return read it at all.
    cited = defaultdict(set)
    for f in findings:
        for ref in f.get('files', []) or []:
            if isinstance(ref, dict) and ref.get('path'):
                cited[norm(ref['path'])].add(f.get('id'))
    unowned = {}
    for p in sorted(set(cited) | outside):
        if p in prod_paths:
            continue
        sev = sorted(x for x in cited.get(p, ()) if
                     next((f.get('severity') for f in findings if f.get('id') == x), None) in ('Critical', 'High'))
        unowned[p] = {'cited_by': sorted(cited.get(p, ())), 'critical_or_high': sev,
                      'read_by_a_reviewer': p in reviewed or p in outside}
    severe = sorted(p for p, u in unowned.items() if u['critical_or_high'] and not u['read_by_a_reviewer'])
    summary = {
        'production_files': len(prod), 'production_loc': total,
        'reviewed_files': len(done), 'reviewed_loc': done_loc,
        'reviewed_pct': round(100 * done_loc / total, 1),
        'significant_unaccounted': [f['path'] for f in gaps],
        'reviewed_paths_not_in_loc': unknown,
        'explained_not_reviewed': explained,
        'duplicate_fingerprints': dups,
        'cited_but_unowned': unowned,
        'cited_but_unowned_unread_critical_high': severe,
        'merged': merges,
        'findings_total': len(findings),
        'findings_distinct': len(findings) - len(merges),
        'validation_errors': errors + merge_errors,
    }
    out = arg('--out')
    if out:
        os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
        with open(out, 'w', encoding='utf-8') as fh:
            json.dump(summary, fh, indent=2)
    print(f"Production LOC reviewed: {done_loc}/{total} ({summary['reviewed_pct']}%) across {len(done)}/{len(prod)} files")
    print(f"Significant files (>= {min_loc} LOC) unaccounted for: {len(gaps)}")
    for f in gaps[:50]:
        print(f"  - {f['path']} ({f['loc']} LOC)")
    print(f"Reviewed paths that are not files in loc.json: {len(unknown)}")
    for p in unknown[:20]:
        print(f"  - {p}")
    print(f"Explained as not reviewed: {len(explained)}")
    print(f"Duplicate fingerprints (merge these): {len(dups)}")
    for k, v in list(dups.items())[:20]:
        print(f"  - {k}: {', '.join(map(str, v))}")
    print(f"Cited but unowned (assign to a shard, or list in the report as unreviewed): {len(unowned)}")
    for p, u in list(unowned.items())[:50]:
        mark = ' -- Critical/High, read by NO reviewer' if p in severe else ''
        print(f"  - {p} (cited by {', '.join(u['cited_by']) or 'read_outside_scope only'}){mark}")
    for e in merge_errors:
        print("  x", e)
    print(f"Findings in returns: {summary['findings_total']} ({summary['findings_distinct']} distinct, {len(merges)} merged)")
    ok = not errors and not merge_errors and not gaps and not unknown and not severe
    finish(ok, f"{summary['reviewed_pct']}% production LOC reviewed, {len(gaps)} significant gaps, "
               f"{len(unknown)} unknown paths, {len(unowned)} cited but unowned "
               f"({len(severe)} Critical/High unread), {len(errors) + len(merge_errors)} errors")


if __name__ == '__main__':
    main()
