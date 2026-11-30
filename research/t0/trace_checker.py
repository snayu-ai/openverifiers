"""T0 Phase 1 evidence: what program the checker receives, and that it enforces it.

Run: PYTHONPATH=src python research/t0/trace_checker.py  (at bae06b1, without the T0 fix)
"""
import json
from dataclasses import replace

from openverifiers.checker import TraceRejected, check_json
from openverifiers.engine import run
from openverifiers.lang.check import load
from openverifiers.lower.lower import lower
from openverifiers.raw.canon import program_to_json
from openverifiers.raw.program import Compare
from openverifiers.raw.terms import Num
from openverifiers.raw.trace import dumps

env = load("research/experiments/ratio.ov")
(lw,) = lower(env, None)
prog = lw.program
for r in prog.rules:
    if r.id.startswith("ratio.quotient"):
        print("RULE", r.id, ":", r.head, ":-", ", ".join(map(str, r.body)))

r = run(prog)
trace = r.trace
pj = json.dumps(program_to_json(prog), sort_keys=True)
check_json(pj, dumps(trace))
print("checker on (lowered program, trace): ACCEPTED")

# Same trace, but the numerator rule carries the side condition divisor != 0.
rules = []
for rule in prog.rules:
    if rule.id == "ratio.quotient#numerator":
        d = next(lit for lit in rule.body if hasattr(lit, "atom") and "divisor" in lit.atom.pred)
        dv = d.atom.args[-1]
        rule = replace(rule, body=(*rule.body, Compare("!=", dv, Num(0))))
        print("GUARDED", rule.id, ":", rule.head, ":-", ", ".join(map(str, rule.body)))
    rules.append(rule)
guarded = replace(prog, rules=tuple(rules))
try:
    check_json(json.dumps(program_to_json(guarded), sort_keys=True), dumps(trace))
    print("checker on (guarded program, old trace): ACCEPTED  <-- would implicate the checker")
except TraceRejected as e:
    print("checker on (guarded program, old trace): REJECTED:", e.reasons[0])
