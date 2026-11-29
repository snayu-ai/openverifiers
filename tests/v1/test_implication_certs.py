"""Implication theorems P -> Q get kernel certificates: Q is proved with P's
comparisons as hypotheses, and the trusted checker takes P from the compiled class,
never from the record."""

from __future__ import annotations

import copy
import dataclasses
from pathlib import Path

from openverifiers.checker.objects import check_records
from openverifiers.objects.engine import ObjAnswer, implication
from openverifiers.runner import FileResult, run_file

FIXTURE = Path(__file__).resolve().parent / "implication_certs.ov"


def _run() -> tuple[FileResult, dict[str, ObjAnswer]]:
    res = run_file(FIXTURE, files={str(FIXTURE)})
    return res, {a.title.removeprefix("theorem "): a for a in res.classes if a.kind == "theorem"}


def test_implications_are_certified_at_kernel_trust() -> None:
    res, th = _run()
    got = {n: (a.verdict, sorted(a.trust_base)) for n, a in th.items()}
    assert got == {"Line.through_three": ("PROVEN", ["kernel"]),
                   "Line.not_through_four": ("REFUTED", ["kernel"]),
                   "Line.two_parts": ("PROVEN", ["kernel"]),
                   "Line.above": ("PROVEN", ["z3_unsat"]),   # a >= premise is no factor
                   "Line.no_premise": ("PROVEN", ["kernel"])}
    assert not res.failed
    recs = [r for a in res.classes for r in a.records]
    assert not check_records(recs, res.env.objects.defs)


def test_the_premise_comes_from_the_class_not_the_record() -> None:
    res, th = _run()
    rec = next(r for r in th["Line.through_three"].records if r["kind"] == "certificate")
    defs = res.env.objects.defs
    line = defs["Line"]
    # The same theorem without its premise (y = 3 on every line) is false: the
    # record's certificate, which uses the premise, must not prove it.
    bare = [(n, implication(f)[1] if n == "Line.through_three" else f)
            for n, f in line.theorems]
    weakened = {**defs, "Line": dataclasses.replace(line, theorems=tuple(bare))}
    assert check_records([rec], weakened)
    # Pointed at the false implication, the certificate is rejected too.
    moved = copy.deepcopy(rec)
    moved["theorem"] = "Line.not_through_four"
    assert check_records([moved], defs)
