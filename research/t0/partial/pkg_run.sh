#!/bin/sh
# Run every approved package file, --strict and default, with proofs (--verbose).
# Usage (from the worktree root): research/t0/partial/pkg_run.sh OUTPREFIX
PY=../openverifiers/.venv/bin/python
OUT=$1
: > "$OUT.strict.out"; : > "$OUT.default.out"
for f in $(find src/openverifiers/packages -name '*.ov' | sort); do
  echo "=== $f" >> "$OUT.strict.out"
  PYTHONPATH=src $PY -m openverifiers.cli run --strict --verbose "$f" >> "$OUT.strict.out" 2>&1
  echo "exit $?" >> "$OUT.strict.out"
  echo "=== $f" >> "$OUT.default.out"
  PYTHONPATH=src $PY -m openverifiers.cli run --verbose "$f" >> "$OUT.default.out" 2>&1
  echo "exit $?" >> "$OUT.default.out"
done
