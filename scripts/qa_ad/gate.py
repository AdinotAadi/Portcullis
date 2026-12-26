#!/usr/bin/env python3
"""Run the QA-AD completion gate in one command so it is never skipped (qa-ad-audit).

Usage:
  gate.py scaffold --run <run-dir> --shard <LABEL> --sha <state-id> --prefix <path> [--prefix <path> ...]
                   [--pass first|second|boundary] [--scope "<text>"]
  gate.py run --run <run-dir> --sha <state-id> [--min-loc 200]
  gate.py --selftest

scaffold  writes <run-dir>/findings/<LABEL>.json: a schema-valid return with an EMPTY findings list,
          whose reviewed_paths holds every production file of <run-dir>/loc.json under the prefixes.
          It claims that you read every one of those files in full. Remove any you did not read
          and list it in not_reviewed with a reason; add each finding to "findings" by hand.
          It never overwrites an existing return.
run       runs coverage_check.py --validate, then coverage_check.py --loc ... --findings ... --out
          <run-dir>/coverage.json, and prints both results. Exit 0 only if both pass.
          It checks completion-gate items 1, 2 and 13 by script. Items 3-12 still need their
          evidence in status.md; AUDIT_COMPLETE is not written until every item is YES.
Standard library only; no network. Exit codes: 0 pass, 1 a check failed, 2 usage error.
"""
import json
import os
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
COVERAGE = os.path.join(HERE, "coverage_check.py")
PASSES = ("first", "second", "boundary")


def opt(argv, name, default=None):
    return argv[argv.index(name) + 1] if name in argv and argv.index(name) + 1 < len(argv) else default


def opts(argv, name):
    return [argv[i + 1] for i, a in enumerate(argv) if a == name and i + 1 < len(argv)]


def norm(p):
    p = str(p).replace("\\", "/").strip()
    while p.startswith("./"):
        p = p[2:]
    return p


def scaffold(argv):
    run, shard, sha = opt(argv, "--run"), opt(argv, "--shard"), opt(argv, "--sha")
    prefixes = [norm(p).rstrip("/") for p in opts(argv, "--prefix")]
    pass_name = opt(argv, "--pass", "first")
    if not (run and shard and sha and prefixes) or pass_name not in PASSES:
        print("usage error: --run, --shard, --sha and at least one --prefix are required; "
              f"--pass is one of {PASSES}", file=sys.stderr)
        return 2
    loc_path = os.path.join(run, "loc.json")
    if not os.path.isfile(loc_path):
        print(f"QA-AD-GATE: FAIL {loc_path} not found: run loc_count.py first", file=sys.stderr)
        return 1
    with open(loc_path, encoding="utf-8") as fh:
        loc = json.load(fh)
    files = sorted(norm(f["path"]) for f in loc.get("files", []) if f.get("category") == "production"
                   and any(norm(f["path"]) == p or norm(f["path"]).startswith(p + "/") for p in prefixes))
    if not files:
        print("QA-AD-GATE: FAIL no production file of loc.json is under the given prefixes", file=sys.stderr)
        return 1
    out_dir = os.path.join(run, "findings")
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, f"{shard}.json")
    if os.path.exists(out):
        print(f"QA-AD-GATE: FAIL {out} exists; edit it by hand, scaffold never overwrites", file=sys.stderr)
        return 1
    ret = {
        "agent_id": shard, "pass": pass_name, "commit_sha": sha,
        "scope": opt(argv, "--scope", ", ".join(prefixes)),
        "reviewed_paths": files, "read_outside_scope": [], "not_reviewed": [], "workflows": [], "tests_run": [],
        "notes": "SCAFFOLD: reviewed_paths lists every production file under the prefixes. Remove any file not "
                 "read in full and list it in not_reviewed with a reason. Add findings by hand.",
        "findings": [],
    }
    with open(out, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(ret, fh, indent=2)
        fh.write("\n")
    print(f"wrote {out} ({len(files)} files listed as reviewed, 0 findings)")
    for f in files:
        print("  " + f)
    print("QA-AD-GATE: SCAFFOLDED (verify reviewed_paths, then add findings)")
    return 0


def call(args):
    r = subprocess.run([sys.executable, "-I", COVERAGE, *args], capture_output=True, text=True)
    sys.stdout.write(r.stdout)
    sys.stderr.write(r.stderr)
    return r.returncode


def run(argv):
    run_dir, sha = opt(argv, "--run"), opt(argv, "--sha")
    if not (run_dir and sha):
        print("usage error: --run and --sha are required", file=sys.stderr)
        return 2
    findings, loc = os.path.join(run_dir, "findings"), os.path.join(run_dir, "loc.json")
    for p in (findings, loc):
        if not os.path.exists(p):
            print(f"QA-AD-GATE: FAIL {p} not found", file=sys.stderr)
            return 1
    print("== validate returns")
    a = call(["--validate", findings, "--sha", sha])
    print("== coverage")
    b = call(["--loc", loc, "--findings", findings, "--sha", sha, "--min-loc", opt(argv, "--min-loc", "200"),
              "--out", os.path.join(run_dir, "coverage.json")])
    ok = a == 0 and b == 0
    print("Scripted checks cover completion-gate items 1, 2 and 13. Items 3-12 still need their evidence in "
          "status.md; do not write AUDIT_COMPLETE until every item is YES.")
    print("QA-AD-GATE: SCRIPTED CHECKS " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


def selftest():
    cases = []
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(os.path.join(d, "r"))
        loc = {"files": [{"path": "src/a.py", "category": "production", "loc": 10},
                         {"path": "src/b.py", "category": "production", "loc": 20},
                         {"path": "docs/x.md", "category": "docs", "loc": 5}]}
        with open(os.path.join(d, "r", "loc.json"), "w", encoding="utf-8") as fh:
            json.dump(loc, fh)
        r = os.path.join(d, "r")
        cases.append(("scaffold", scaffold(["--run", r, "--shard", "S1", "--sha", "abc+1", "--prefix", "src"]) == 0))
        with open(os.path.join(r, "findings", "S1.json"), encoding="utf-8") as fh:
            got = json.load(fh)
        cases.append(("lists production only", got["reviewed_paths"] == ["src/a.py", "src/b.py"]))
        cases.append(("no overwrite", scaffold(["--run", r, "--shard", "S1", "--sha", "abc+1", "--prefix", "src"]) == 1))
        cases.append(("gate passes", run(["--run", r, "--sha", "abc+1"]) == 0))
        cases.append(("stale sha fails", run(["--run", r, "--sha", "zzz"]) == 1))
        cases.append(("empty prefix fails", scaffold(["--run", r, "--shard", "S2", "--sha", "abc+1", "--prefix", "none"]) == 1))
        cases.append(("usage error", run(["--run", r]) == 2))
    bad = [n for n, ok in cases if not ok]
    print("OK: gate selftest (%d cases)" % len(cases) if not bad else "FAIL: " + ", ".join(bad))
    return 0 if not bad else 1


def main(argv):
    if "--selftest" in argv:
        return selftest()
    if argv and argv[0] == "scaffold":
        return scaffold(argv[1:])
    if argv and argv[0] == "run":
        return run(argv[1:])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
