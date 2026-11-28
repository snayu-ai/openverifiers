"""HSC-aligned mathematics stays a generated, strict concept suite."""

from __future__ import annotations

from pathlib import Path

from openverifiers.bench.exam import run, summary
from openverifiers.objects.engine import Settings

ROOT = Path(__file__).resolve().parents[2]
SUITE = ROOT / "benchmarks/exams/hsc_math_v0"


def test_hsc_aligned_generated_math_cases_are_solved_on_drafts() -> None:
    results = run(SUITE, Settings(drafts=True))     # its library is a draft (packet 5)
    assert [result.outcome for result in results] == ["solved"] * 9
    assert {result.id: result.provisional for result in results if result.provisional} == {
        "hsc-math-v0-determinant": ["math.matrices"],
        "hsc-math-v0-linear-system": ["math.linear"],
        "hsc-math-v0-line-intersection": ["math.coordinate"],
        "hsc-math-v0-arithmetic-progression": ["math.progressions"]}
    strict = run(SUITE, Settings(strict=True))       # the five on approved packages only
    assert [r.id for r in strict if r.outcome == "solved"] == [
        r.id for r in results if not r.provisional]
    assert summary(results)["wrong"] == []
