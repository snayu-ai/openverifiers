"""Backlog T0: solving an equation for one slot must not drop a side condition.

``x / o = r`` was solved as ``x = r * o``, which has a value when ``o = 0`` although
``x / 0`` has none, so ``n / d = 7, d = 0`` gave PROVEN ``n = 0`` at kernel trust. The
lowering now re-checks the original equation after every solved assignment.

The generated test runs every inversion ``_solve`` performs (``+ - * /`` and negation,
either side, nested) through the three places an equation is solved (an axiom's
conclusion, an axiom's premise, a scenario fact), over divisors and right-hand sides
including 0, and checks each PROVEN value by substitution against an independent exact
evaluator, and that it is the only value that satisfies the premises.
"""

from __future__ import annotations

from collections.abc import Callable
from fractions import Fraction
from pathlib import Path

import pytest

from openverifiers.objects.engine import Settings
from openverifiers.raw import Num
from openverifiers.runner import run_file

Q = Fraction | None


def run(src: str, tmp_path: Path) -> list[tuple[str, list[Fraction]]]:
    p = tmp_path / "t.ov"
    p.write_text(src)
    res = run_file(p, files={str(p)}, settings=Settings(strict=True))
    out = []
    for a in res.answers:
        vals = [v.value for b, _ in a.bindings for v in b.values() if isinstance(v, Num)]
        out.append((a.verdict, vals))
    return out


# ---------------------------------------------------------------- the three cases


RATIO = """package ratio
type Box { numerator: Real, divisor: Real }
predicate ratio(b: Box, r: Real) world open
axiom quotient(b: Box, r: Real): ratio(b,r) -> b.numerator / b.divisor = r
test zero {
  scenario t uses ratio {
    entity box: Box
    fact ratio(box, 7)
    fact box.%s = 0
  }
  query FIND ?n WHERE t.box.%s = ?n
}
"""

PREMISE = """package prem
type Box { numerator: Real, flag: Real }
predicate scale(b: Box, k: Real) world open
axiom lift(b: Box, k: Real, q: Real): scale(b,k), b.numerator / q = k -> b.flag = q
test premise_zero {
  scenario t uses prem {
    entity box: Box
    fact scale(box, 3)
    fact box.numerator = 0
  }
  query FIND ?f WHERE t.box.flag = ?f
}
"""


@pytest.mark.parametrize("src", [
    RATIO % ("divisor", "numerator"),     # research/experiments/ratio.ov: was PROVEN n = 0
    RATIO % ("numerator", "divisor"),     # research/t0/ratio_divisor.ov: was PROVEN d = 0
    PREMISE,                              # research/t0/premise_div.ov: was PROVEN f = 0
], ids=["ratio", "ratio_divisor", "premise_div"])
def test_zero_divisor_is_not_proven(src: str, tmp_path: Path) -> None:
    assert run(src, tmp_path) == [("UNKNOWN", [])]


def test_nonzero_divisor_still_solved(tmp_path: Path) -> None:
    src = (RATIO % ("divisor", "numerator")).replace("box.divisor = 0", "box.divisor = 2")
    assert run(src, tmp_path) == [("PROVEN", [Fraction(14)])]


CANDIDATES = """package cand
type Key
entity k: Key
predicate vals(x: Key) -> {Real} world closed
axiom pool: vals(k) = {0, 1}
generator pick(x: Key) yields Real from vals(x)
test cand {
  scenario t uses cand {
    generator Q from pick(k)
    fact 3 / Q = 3
  }
  query FIND ?Q
}
"""


def test_candidate_with_zero_divisor_is_eliminated(tmp_path: Path) -> None:
    # 3 / 0 has no value, so the fact is false for Q = 0 (``_undefined``).
    assert run(CANDIDATES, tmp_path) == [("PROVEN", [Fraction(1)])]


# ---------------------------------------------------------------- generated


def div(a: Q, b: Q) -> Q:
    return None if a is None or b is None or b == 0 else a / b


def lift(f: Callable[[Fraction, Fraction], Fraction]) -> Callable[[Q, Q], Q]:
    return lambda a, b: None if a is None or b is None else f(a, b)


add, sub, mul = lift(lambda a, b: a + b), lift(lambda a, b: a - b), lift(lambda a, b: a * b)


def neg(a: Q) -> Q:
    return None if a is None else -a


C = Fraction(3)
# (OV text in X and O, the same expression exactly, with partial division)
SHAPES: list[tuple[str, Callable[[Q, Q], Q]]] = [
    ("X + O", lambda x, o: add(x, o)),
    ("O + X", lambda x, o: add(o, x)),
    ("X - O", lambda x, o: sub(x, o)),
    ("O - X", lambda x, o: sub(o, x)),
    ("-X", lambda x, o: neg(x)),
    ("X * O", lambda x, o: mul(x, o)),
    ("O * X", lambda x, o: mul(o, x)),
    ("X / O", lambda x, o: div(x, o)),
    ("O / X", lambda x, o: div(o, x)),
    ("(X / O) * 3", lambda x, o: mul(div(x, o), C)),
    ("3 / (X / O)", lambda x, o: div(C, div(x, o))),
    ("(O / X) / O", lambda x, o: div(div(o, x), o)),
    ("(X - O) / O", lambda x, o: div(sub(x, o), o)),
    ("O / (X + O)", lambda x, o: div(o, add(x, o))),
    ("-(O / X) + 3", lambda x, o: add(neg(div(o, x)), C)),
    ("(X * O) / O", lambda x, o: div(mul(x, o), o)),
    ("O / (3 * X)", lambda x, o: div(o, mul(C, x))),
]
VALUES = [Fraction(v) for v in (0, 1, -2, 6)]
SAMPLE = sorted({Fraction(n, d) for n in range(-12, 13) for d in (1, 2, 3)})


def program(shape: str, path: str, o: Fraction, r: Fraction) -> str:
    lhs = shape.replace("X", "b.x").replace("O", "b.o")
    if path == "head":
        rule = f"axiom eq(b: Box, r: Real): rel(b, r) -> {lhs} = r"
        facts = f"fact rel(box, {r})\n    fact box.o = {o}"
        query = "t.box.x = ?v"
    elif path == "premise":
        rule = (f"axiom eq(b: Box, r: Real, v: Real): rel(b, r), "
                f"{lhs.replace('b.x', 'v')} = r -> b.y = v")
        facts = f"fact rel(box, {r})\n    fact box.o = {o}"
        query = "t.box.y = ?v"
    else:
        rule = ""
        facts = f"fact {lhs.replace('b.', 'box.')} = {r}\n    fact box.o = {o}"
        query = "t.box.x = ?v"
    return f"""package gen
type Box {{ x: Real, o: Real, y: Real }}
predicate rel(b: Box, r: Real) world open
{rule}
test gen {{
  scenario t uses gen {{
    entity box: Box
    {facts}
  }}
  query FIND ?v WHERE {query}
}}
""".replace("{-", "{ -")


@pytest.mark.parametrize("path", ["head", "premise", "fact"])
def test_every_solved_value_satisfies_the_equation(path: str, tmp_path: Path) -> None:
    failures = []
    proven = 0
    for shape, f in SHAPES:
        for o in VALUES:
            for r in VALUES:
                src = program(shape, path, o, r)
                ((verdict, vals),) = run(src, tmp_path)
                if verdict == "INCONSISTENT":
                    # only when no x satisfies the equation (an over-approximation of
                    # "no solution": none in the sample)
                    if any(f(x, o) == r for x in SAMPLE):
                        failures.append((shape, o, r, verdict, vals))
                    continue
                if verdict != "PROVEN":
                    continue
                proven += 1
                (v,) = vals
                others = [x for x in SAMPLE if x != v and f(x, o) == r]
                if f(v, o) != r or others:
                    failures.append((shape, o, r, verdict, vals))
    assert failures == []
    if path != "fact":   # a scenario fact is a constraint; its equation is not solved
        assert proven >= len(SHAPES) * len(VALUES)   # not vacuous: most cases are solved
