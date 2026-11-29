"""physics.oscillations and physics.rolling: their tests, theorems and JEE case."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from openverifiers.bench import exam
from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
APPROVED = Settings()  # approved (packet 7)
JEE = ROOT / "benchmarks/exams/jee2025"


@pytest.mark.parametrize("name", ["oscillations", "rolling"])
def test_package_tests_and_theorems(name: str) -> None:
    lib = ROOT / f"src/openverifiers/packages/physics/{name}.ov"
    result = run_file(lib, files={str(lib)}, settings=APPROVED)
    assert not result.failed and result.draft_packages == []
    assert [c.verdict for c in result.classes] == ["PROVEN"] * len(result.classes)
    assert [o.verdict for o in result.objects] == ["PROVEN", "PROVEN", "REFUTED"]


def test_rolling_and_energy_decide_jee2025_phys_p1q1_without_drafts() -> None:
    listing = json.loads((JEE / "list.json").read_text())
    prob = next(p for p in listing["problems"] if p["id"] == "jee2025-phys-p1q1")
    r = exam.run_problem(JEE, prob, APPROVED)
    assert (r.outcome, r.got) == ("solved", "A")
    assert r.provisional == []
    strict = exam.run_problem(JEE, prob, Settings(strict=True))
    assert strict.outcome == "unknown"   # option A rests on a solver unsat
