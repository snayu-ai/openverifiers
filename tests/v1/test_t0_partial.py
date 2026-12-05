"""Backlog T0, partial operations: a value that makes an operation undefined is never PROVEN.

A FIND over a generator keeps every candidate whose statements are not derivably false
and calls the last one left PROVEN. A statement whose term has no value (a divisor 0,
``0 ^ negative``, ``(-4) ^ 0.5``) is neither true nor, by the negated comparison, false,
so that candidate survived and, as the last one, was PROVEN at kernel trust
(``research/t0/sec/p5_pow_frac.ov``, ``p8_interval.ov``, ``p9_atom_arg.ov``). The lowering
now marks such a candidate undecided (``lower.definedness``), and an axiom may not use a
power whose exponent is not an integer number (``lower._integer_powers``).

The generated test enumerates partial operations x positions (equation, inequalities,
interval, atom argument, negated atom argument, rule premise, solved equation, and nested
wrappers) over every ordered pair of candidates from {0, 1/2, 1, 2, -1}, each with a
right-hand side one candidate meets and one none meets, and checks every
answer against an independent exact three-valued evaluator: a PROVEN value must make the
statement true (so every operation in it has a value) and every other candidate false;
INCONSISTENT needs every candidate false. A refusal (an OV error) is never wrong.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

import pytest

from openverifiers.lang import OVError
from openverifiers.objects.engine import Settings
from openverifiers.raw import Num
from openverifiers.runner import FileResult, run_file


class _Irr:
    """A real value the oracle knows exists but is not rational (e.g. 2 ^ 0.5)."""


IRR = _Irr()
V = Fraction | _Irr | None          # None: no value (undefined)
T = bool | None                     # None: truth unknown to the oracle


def _root(x: Fraction, n: int) -> Fraction | None:
    """The rational n-th root of x >= 0, if there is one."""
    def iroot(m: int) -> int | None:
        r: int = round(m ** (1 / n))
        for c in (r - 1, r, r + 1):
            if c >= 0 and c ** n == m:
                return c
        return None
    a, b = iroot(x.numerator), iroot(x.denominator)
    return None if a is None or b is None else Fraction(a, b)


def power(x: V, y: V) -> V:
    if x is None or y is None:
        return None
    if isinstance(x, _Irr) or isinstance(y, _Irr):
        return IRR
    if y.denominator == 1:
        return None if x == 0 and y < 0 else x ** int(y)
    if x < 0:
        return None            # only even-denominator exponents are generated
    r = _root(x ** y.numerator if y > 0 else 1 / x ** -y.numerator, y.denominator) \
        if x != 0 else (Fraction(0) if y > 0 else None)
    return IRR if r is None else r


def div(x: V, y: V) -> V:
    if x is None or y is None:
        return None
    if isinstance(y, _Irr):
        return IRR
    if y == 0:
        return None
    return IRR if isinstance(x, _Irr) else x / y


def _lift(f: Callable[[Fraction], Fraction], zero_kills: bool = False) -> Callable[[V], V]:
    def g(w: V) -> V:
        if w is None:
            return None
        if isinstance(w, _Irr):
            return Fraction(0) if zero_kills else IRR
        return f(w)
    return g


# (OV text in Q, the same expression with partial operations)
EXPRS: list[tuple[str, Callable[[Fraction], V]]] = [
    ("1 / Q", lambda q: div(Fraction(1), q)),
    ("Q / (Q - 1)", lambda q: div(q, q - 1)),
    ("(0 - 4) ^ Q", lambda q: power(Fraction(-4), q)),
    ("4 ^ Q", lambda q: power(Fraction(4), q)),
    ("Q ^ (0 - 1)", lambda q: power(q, Fraction(-1))),
    ("Q ^ 0.5", lambda q: power(q, Fraction(1, 2))),
]
WRAPPERS: list[tuple[str, Callable[[V], V]]] = [
    ("({E}) * 0", _lift(lambda w: w * 0, zero_kills=True)),
    ("abs({E})", _lift(abs)),
    ("0 - ({E})", _lift(lambda w: -w)),
    ("min({E}, 100)", _lift(lambda w: min(w, Fraction(100)))),
    ("({E}) / ({E})", lambda w: div(w, w)),
]
POOL = [Fraction(0), Fraction(1, 2), Fraction(1), Fraction(2), Fraction(-1)]
PAIRS = [(a, b) for a in POOL for b in POOL if a != b]
MISS = Fraction(77, 2)     # a right-hand side no candidate's value meets
CASES = [(a, b, miss) for a, b in PAIRS for miss in (False, True)]


def lit(x: Fraction) -> str:
    s = str(Decimal(x.numerator) / Decimal(x.denominator))
    return s if x >= 0 else f"(0 - {s[1:]})"


def cmp(op: str) -> Callable[[V, Fraction], T]:
    def f(w: V, r: Fraction) -> T:
        if w is None:
            return False       # OV: a comparison over a term with no value is false
        if isinstance(w, _Irr):
            return None
        return {"=": w == r, "!=": w != r, "<": w < r, ">=": w >= r}[op]
    return f


def interval(w: V, r: Fraction) -> T:
    if w is None:
        return False
    return None if isinstance(w, _Irr) else r - 1 <= w <= r


def atom(w: V, r: Fraction) -> T:
    return w == r              # cgood(k, x) holds only for x = r; no value: no atom


def not_atom(w: V, r: Fraction) -> T:
    return None if w is None else w != r


# position: (statement template in W and K, truth of the statement given W's value and R)
POSITIONS: dict[str, tuple[str, Callable[[V, Fraction], T]]] = {
    "equation": ("fact {W} = {R}", cmp("=")),
    "less": ("fact {W} < {R}", cmp("<")),
    "at_least": ("fact {W} >= {R}", cmp(">=")),
    "not_equal": ("fact {W} != {R}", cmp("!=")),
    "interval": ("fact {W} in [{R1}, {R}]", interval),
    "atom_arg": ("fact cgood({K}, {W})", atom),
    "not_atom_arg": ("fact not cgood({K}, {W})", not_atom),
    "rule_premise": ("fact fine({K}, Q)", atom),
    "solved_equation": ("fact sol({K}, Q)", atom),
}


def rhs(f: Callable[[Fraction], V], a: Fraction, b: Fraction, miss: bool) -> Fraction:
    """A right-hand side some candidate meets (so that the undefined one is the other), or
    one none meets (so that the undefined one is the last left)."""
    if miss:
        return MISS
    for q in (a, b):
        w = f(q)
        if isinstance(w, Fraction):
            return w
    return Fraction(2)


def program(pos: str, e: str, f: Callable[[Fraction], V]) -> tuple[str, list[Fraction]]:
    stmt = POSITIONS[pos][0]
    head = ["package gen", "type Key",
            "predicate vals(x: Key) -> {Real} world closed",
            "generator pick(x: Key) yields Real from vals(x)",
            "predicate cgood(k: Key, x: Real) world closed",
            "predicate target(k: Key, r: Real) world closed",
            "predicate cand(k: Key, x: Real) world closed",
            "predicate fine(k: Key, x: Real) world closed",
            "predicate sol(k: Key, x: Real) world closed",
            "axiom rp(k: Key, x: Real, r: Real): cand(k, x), target(k, r), "
            f"{e.replace('Q', 'x')} = r -> fine(k, x)" if pos == "rule_premise" else "",
            "axiom sv(k: Key, r: Real, v: Real): target(k, r), "
            f"{e.replace('Q', 'v')} = r -> sol(k, v)" if pos == "solved_equation" else ""]
    rs = []
    tests = []
    for i, (a, b, miss) in enumerate(CASES):
        r = rhs(f, a, b, miss)
        rs.append(r)
        head += [f"entity k{i}: Key", f"axiom p{i}: vals(k{i}) = {{{lit(a)}, {lit(b)}}}",
                 f"axiom g{i}: cgood(k{i}, {lit(r)})", f"axiom t{i}: target(k{i}, {lit(r)})",
                 f"axiom ca{i}: cand(k{i}, {lit(a)})", f"axiom cb{i}: cand(k{i}, {lit(b)})"]
        s = stmt.format(W=e, R=lit(r), R1=lit(r - 1), K=f"k{i}")
        tests.append(f"test c{i} {{\n  scenario s{i} uses gen {{\n"
                     f"    generator Q from pick(k{i})\n    {s}\n  }}\n  query FIND ?Q\n}}")
    return "\n".join([*head, *tests]) + "\n", rs


def run(src: str, tmp_path: Path) -> FileResult | OVError:
    p = tmp_path / "gen.ov"
    p.write_text(src)
    try:
        return run_file(p, files={str(p)}, settings=Settings(strict=True))
    except OVError as err:
        return err


def check(pos: str, e: str, f: Callable[[Fraction], V], tmp_path: Path,
          counts: dict[str, int]) -> list[tuple[object, ...]]:
    truth = POSITIONS[pos][1]
    src, rs = program(pos, e, f)
    res = run(src, tmp_path)
    if isinstance(res, OVError):
        counts["refused"] += len(CASES)
        return []
    bad: list[tuple[object, ...]] = []
    by_scn = {a.scenario: a for a in res.answers}
    for i, (a, b, _) in enumerate(CASES):
        ans = by_scn[f"s{i}"]
        counts[ans.verdict] += 1
        t = {q: truth(f(q), rs[i]) for q in (a, b)}
        if ans.verdict == "PROVEN":
            vals = [v.value for bd, _ in ans.bindings for v in bd.values()
                    if isinstance(v, Num)]
            (v,) = vals
            if t[v] is not True or any(t[q] is not False for q in (a, b) if q != v):
                bad.append((pos, e, (a, b), rs[i], "PROVEN", v, t))
        elif ans.verdict == "INCONSISTENT" and any(x is not False for x in t.values()):
            bad.append((pos, e, (a, b), rs[i], "INCONSISTENT", None, t))
    return bad


def _report(counts: dict[str, int], capsys: pytest.CaptureFixture[str], what: str) -> None:
    with capsys.disabled():
        print(f"\n[t0 partial] {what}: {sum(counts.values())} generated cases checked "
              f"({', '.join(f'{k} {v}' for k, v in sorted(counts.items()))})")


@pytest.mark.parametrize("pos", sorted(POSITIONS))
def test_undefined_value_is_never_proven(pos: str, tmp_path: Path,
                                         capsys: pytest.CaptureFixture[str]) -> None:
    counts = dict.fromkeys(("PROVEN", "REFUTED", "UNKNOWN", "INCONSISTENT", "refused"), 0)
    bad = []
    for e, f in EXPRS:
        bad += check(pos, e, f, tmp_path, counts)
    _report(counts, capsys, pos)
    assert bad == []
    assert sum(counts.values()) == len(EXPRS) * len(CASES)


@pytest.mark.parametrize("pos", ["equation", "interval", "less"])
def test_nested_undefined_value_is_never_proven(pos: str, tmp_path: Path,
                                                capsys: pytest.CaptureFixture[str]) -> None:
    counts = dict.fromkeys(("PROVEN", "REFUTED", "UNKNOWN", "INCONSISTENT", "refused"), 0)
    bad = []
    for e, f in EXPRS:
        for w, g in WRAPPERS:
            def h(q: Fraction, f: Callable[[Fraction], V] = f,
                  g: Callable[[V], V] = g) -> V:
                return g(f(q))
            bad += check(pos, w.format(E=e), h, tmp_path, counts)
    _report(counts, capsys, f"nested {pos}")
    assert bad == []


def test_generated_cases_are_not_vacuous(tmp_path: Path) -> None:
    # Candidates whose statement holds are still PROVEN: the guard blocks only the
    # undecided ones.
    counts = dict.fromkeys(("PROVEN", "REFUTED", "UNKNOWN", "INCONSISTENT", "refused"), 0)
    for e, f in EXPRS[:2]:
        check("equation", e, f, tmp_path, counts)
    assert counts["PROVEN"] >= 20


# ---------------------------------------------------------------- the named cases


SEC = Path(__file__).resolve().parents[2] / "research" / "t0" / "sec"

POW = """package pw
type Key
entity k: Key
predicate vals(x: Key) -> {Real} world closed
axiom pool: vals(k) = {0.5, 1}
generator pick(x: Key) yields Real from vals(x)
test half {
  scenario t uses pw {
    generator Q from pick(k)
    fact %s ^ Q = %s
  }
  query FIND ?Q
}
"""

INTERVAL = """package iv
type Key
entity k: Key
predicate vals(x: Key) -> {Real} world closed
axiom pool: vals(k) = {0, -1}
generator pick(x: Key) yields Real from vals(x)
test interval_div {
  scenario t uses iv {
    generator Q from pick(k)
    fact 1 / Q in [0, 10]
  }
  query FIND ?Q
}
"""

ATOM = """package aa
type Key
entity k: Key
predicate vals(x: Key) -> {Real} world closed
axiom pool: vals(k) = {0, 2}
generator pick(x: Key) yields Real from vals(x)
predicate good(x: Real) world closed
axiom one: good(1)
test atom_div {
  scenario t uses aa {
    generator Q from pick(k)
    fact good(1 / Q)
  }
  query FIND ?Q
}
"""

PREMISE_POW = """package ppw
type Box { q: Real }
predicate half(b: Box) world closed
axiom a(b: Box): 4 ^ b.q = 2 -> half(b)
test prem {
  scenario t uses ppw {
    entity box: Box
    fact box.q = 0.5
  }
  query PROVE not half(t.box)
}
"""


def verdicts(src: str, tmp_path: Path) -> list[tuple[str, list[Fraction]]]:
    res = run(src, tmp_path)
    assert not isinstance(res, OVError), res
    return [(a.verdict, [v.value for b, _ in a.bindings for v in b.values()
                         if isinstance(v, Num)]) for a in res.answers]


@pytest.mark.parametrize("src", [
    POW % ("(0 - 4)", "2"),   # p5_pow_frac.ov neg_base_half: was PROVEN Q = 0.5
    INTERVAL,                 # p8_interval.ov: was PROVEN Q = 0
    ATOM,                     # p9_atom_arg.ov: was PROVEN Q = 0
    POW % ("4", "3"),         # 4 ^ 0.5 = 2, not 3: was PROVEN Q = 0.5
], ids=["p5_neg_base", "p8_interval", "p9_atom_arg", "pos_base_wrong_rhs"])
def test_named_case_is_not_proven(src: str, tmp_path: Path) -> None:
    assert verdicts(src, tmp_path) == [("UNKNOWN", [])]


def test_named_case_files(tmp_path: Path) -> None:
    for name in ("p5_pow_frac.ov", "p8_interval.ov", "p9_atom_arg.ov"):
        p = SEC / name
        if not p.exists():          # research notes are not part of every checkout
            continue
        res = run_file(p, files={str(p)}, settings=Settings(strict=True))
        assert all(a.verdict in ("UNKNOWN", "REFUTED") for a in res.answers), name


def test_positive_base_twin_is_unknown_not_proven(tmp_path: Path) -> None:
    # 4 ^ 0.5 = 2 is true, but RawOV's ^ computes integer exponents only, so OV cannot
    # check it: PROVEN Q = 0.5 rested on nothing (the same mechanism proved 4 ^ Q = 3).
    # Restoring PROVEN needs rational exponents in raw/builtins.py (trusted code).
    assert verdicts(POW % ("4", "2"), tmp_path) == [("UNKNOWN", [])]


def test_power_with_integer_exponent_still_proven(tmp_path: Path) -> None:
    src = POW.replace("{0.5, 1}", "{2, 3}") % ("2", "8")
    assert verdicts(src, tmp_path) == [("PROVEN", [Fraction(3)])]


def test_axiom_power_with_non_integer_exponent_is_refused(tmp_path: Path) -> None:
    # Was PROVEN `not half(box)` although 4 ^ 0.5 = 2 (the premise has no RawOV value).
    res = run(PREMISE_POW, tmp_path)
    assert isinstance(res, OVError)
    assert "E402" in str(res)
    ok = PREMISE_POW.replace("4 ^ b.q = 2", "b.q ^ 2 = 0.25")
    assert verdicts(ok, tmp_path) == [("REFUTED", [])]


@pytest.mark.parametrize("fn", ["sqrt", "ln", "log", "exp"])
def test_rule_layer_has_no_roots_or_logs(fn: str, tmp_path: Path) -> None:
    # Partial functions the rule layer does not support are refused, never evaluated.
    res = run(INTERVAL.replace("1 / Q in [0, 10]", f"{fn}(Q) = 1"), tmp_path)
    assert isinstance(res, OVError) and "E201" in str(res)
