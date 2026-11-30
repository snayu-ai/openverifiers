"""List every generated case whose answer fails substitution or uniqueness.

Run: PYTHONPATH=src python research/t0/list_failures.py
"""
import tempfile
from pathlib import Path

from tests.v1.test_t0_division import SAMPLE, SHAPES, VALUES, program, run

tmp = Path(tempfile.mkdtemp())
n = bad = 0
for path in ("head", "premise", "fact"):
    for shape, f in SHAPES:
        for o in VALUES:
            for r in VALUES:
                ((verdict, vals),) = run(program(shape, path, o, r), tmp)
                n += 1
                sols = [x for x in SAMPLE if f(x, o) == r]
                wrong = (verdict == "PROVEN" and (f(vals[0], o) != r or len(sols) > 1)) or (
                    verdict == "INCONSISTENT" and sols)
                if wrong:
                    bad += 1
                    print(f"{path:8} {shape:14} o={o!s:3} r={r!s:3} {verdict}"
                          f" {[str(v) for v in vals]}"
                          f"  solutions in sample: {[str(s) for s in sols][:3]}")
print(f"{bad} wrong of {n} cases")
