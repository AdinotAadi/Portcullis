# Build Instructions: ste-changed

## Prerequisites
- Python 3.11 or later. Git on the path.
- No dependency to install. The script uses the standard library only (NFR-1).

## Build steps
1. There is no build step. The script runs from source.
2. Check that the file compiles: `python -m py_compile scripts/aidlc_ste_check.py`.

## Expected result
The command ends with no output and exit code 0. Result on 2026-12-05: compiled.
