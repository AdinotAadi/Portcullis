#!/bin/sh
# Repro for STE-1-01: --changed with --root set to a subfolder of the repository finds no file.
# Run from the harness repository root. Expected (bug): "checked 0 files" and "QA-STE: PASS".
S="$PWD/scripts/aidlc_ste_check.py"
T=$(mktemp -d)
cd "$T" && git init -q && mkdir -p sub/docs
printf 'Open the file; read it.\n' > sub/docs/a.md
python "$S" --changed --root sub | tail -2
python "$S" --changed --root . | tail -2
rm -rf "$T"
