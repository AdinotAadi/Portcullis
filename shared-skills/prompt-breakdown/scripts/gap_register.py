#!/usr/bin/env python3
"""Render a gap register from JSON so every count is computed (Stage 5).

Usage: python gap_register.py <gaps.json> --out <register.md> [--title "Gap register"]

The script writes --out itself (a shell redirect into a file may be refused by a
shell-write guard). Without --out the markdown goes to stdout. Exit 1 on an invalid severity or a
top-N row citing an unknown ID. Last line: AIDLC-PB-REGISTER: PASS|FAIL.

gaps.json:
{
  "categories": [
    {"name": "Scale and architecture", "prefix": "SC", "lead": "optional sentence",
     "gaps": [
       {"gap": "...", "evidence": "...", "wrong": "...", "severity": "High|Medium|Low",
        "fix": "...", "status": "optional, e.g. Closed in v2 / Partly / Open"}
     ]}
  ],
  "top": [["SG-03", "why first"], ...],              # optional
  "checklist": [["Safety", ["item", "item"]], ...]   # optional
}
IDs are assigned as <prefix>-<nn> in order.
"""
import json
import os
import sys
from collections import Counter

sys.dont_write_bytecode = True

SEVS = ["High", "Medium", "Low"]


def cell(s):
    return str(s).replace("|", "\\|").replace("\n", " ")


def main():
    if len(sys.argv) < 2 or sys.argv[1].startswith("--"):
        print(__doc__)
        print("AIDLC-PB-REGISTER: FAIL usage")
        sys.exit(1)
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
    title = sys.argv[sys.argv.index("--title") + 1] if "--title" in sys.argv else "Gap register"
    cats = data["categories"]
    index = {}
    for c in cats:
        for i, g in enumerate(c["gaps"], 1):
            g["id"] = f"{c['prefix']}-{i:02d}"
            index[g["id"]] = g
    allg = [g for c in cats for g in c["gaps"]]
    bad = [g["id"] for g in allg if g.get("severity") not in SEVS]
    if bad:
        print(f"Invalid severity on: {', '.join(bad)}")
        print("AIDLC-PB-REGISTER: FAIL invalid severity")
        sys.exit(1)
    unknown_top = [x.strip() for t, _ in data.get("top", []) for x in t.split("/") if x.strip() not in index]
    if unknown_top:
        print(f"Top-N cites unknown IDs: {', '.join(unknown_top)}")
        print("AIDLC-PB-REGISTER: FAIL unknown top-N id")
        sys.exit(1)
    sev = Counter(g["severity"] for g in allg)
    has_status = any("status" in g for g in allg)
    statuses = sorted({g.get("status", "") for g in allg} - {""})
    out = [f"# {title}", "",
           f"**{len(allg)} gaps across {len(cats)} categories; {sev['High']} high, {sev['Medium']} medium, {sev['Low']} low.**", "",
           "## Summary by category", ""]
    head = ["Category", "Gaps"] + SEVS + statuses
    out += ["| " + " | ".join(head) + " |", "|" + " --- |" * len(head)]
    for c in cats:
        cs = Counter(g["severity"] for g in c["gaps"]); ss = Counter(g.get("status", "") for g in c["gaps"])
        out.append("| " + " | ".join([f"{c['name']} ({c['prefix']})", str(len(c["gaps"]))] + [str(cs[s]) for s in SEVS] + [str(ss[s]) for s in statuses]) + " |")
    st = Counter(g.get("status", "") for g in allg)
    out.append("| " + " | ".join(["**Total**", f"**{len(allg)}**"] + [f"**{sev[s]}**" for s in SEVS] + [f"**{st[s]}**" for s in statuses]) + " |")
    cols = ["ID", "Gap", "Evidence in the prompt", "What goes wrong", "Severity", "Fix"] + (["Status"] if has_status else [])
    for c in cats:
        out += ["", f"## {c['name']}", ""]
        if c.get("lead"):
            out += [c["lead"], ""]
        out += ["| " + " | ".join(cols) + " |", "|" + " --- |" * len(cols)]
        for g in c["gaps"]:
            row = [g["id"], g["gap"], g["evidence"], g["wrong"], g["severity"], g["fix"]] + ([g.get("status", "")] if has_status else [])
            out.append("| " + " | ".join(cell(x) for x in row) + " |")
    if data.get("top"):
        out += ["", f"## Top {len(data['top'])} gaps to fix first", "", "| Rank | ID | Gap | Why first |", "| --- | --- | --- | --- |"]
        for r, (gid, why) in enumerate(data["top"], 1):
            name = " / ".join(index[x.strip()]["gap"] for x in gid.split("/") if x.strip() in index) or "?"
            out.append(f"| {r} | {gid} | {cell(name)} | {cell(why)} |")
    if data.get("checklist"):
        out += ["", "## Acceptance checklist", ""]
        for group, items in data["checklist"]:
            out += [f"**{group}**", ""] + [f"- [ ] {i}" for i in items] + [""]
    md = "\n".join(out).rstrip() + "\n"
    dest = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else None
    if dest:
        os.makedirs(os.path.dirname(dest) or ".", exist_ok=True)
        with open(dest, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(md)
        print(f"wrote {dest}")
    else:
        sys.stdout.write(md)
    print(f"AIDLC-PB-REGISTER: PASS {len(allg)} gaps, {len(cats)} categories, {sev['High']} high")


if __name__ == "__main__":
    main()
