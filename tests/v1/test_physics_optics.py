"""physics.optics: its own tests, its theorems, and the JEE case it decides."""

from __future__ import annotations

import json
from pathlib import Path

from openverifiers.bench import exam
from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
LIB = ROOT / "src/openverifiers/packages/physics/optics.ov"
APPROVED = Settings()  # approved (packet 7)
JEE = ROOT / "benchmarks/exams/jee2025"


def test_optics_package_tests_and_theorems() -> None:
    result = run_file(LIB, files={str(LIB)}, settings=APPROVED)
    assert not result.failed and result.draft_packages == []
    assert [c.verdict for c in result.classes] == ["PROVEN"] * len(result.classes)
    assert sorted({o.verdict for o in result.objects}) == ["PROVEN", "REFUTED"]


def test_optics_decides_jee2025_phys_p2q6_without_drafts() -> None:
    listing = json.loads((JEE / "list.json").read_text())
    prob = next(p for p in listing["problems"] if p["id"] == "jee2025-phys-p2q6")
    r = exam.run_problem(JEE, prob, APPROVED)
    assert (r.outcome, r.got, r.provisional) == ("solved", "A, B", [])
    strict = exam.run_problem(JEE, prob, Settings(strict=True))
    assert strict.outcome == "unknown"   # its true options rest on a solver unsat
