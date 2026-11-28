"""HSC-aligned mathematics stays a generated, strict concept suite."""

from __future__ import annotations

from pathlib import Path

from openverifiers.bench.exam import run, summary
from openverifiers.objects.engine import Settings

ROOT = Path(__file__).resolve().parents[2]
SUITE = ROOT / "benchmarks/exams/hsc_math_v0"


def test_hsc_aligned_generated_math_cases_are_strictly_solved() -> None:
    results = run(SUITE, Settings(strict=True))
    assert [result.outcome for result in results] == ["solved"] * 9
    assert summary(results)["wrong"] == []
