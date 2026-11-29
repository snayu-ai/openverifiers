"""The HSC-aligned suite is deliberately a generated concept slice, not an exam claim."""

from __future__ import annotations

from pathlib import Path

from openverifiers.bench.exam import run, summary
from openverifiers.objects.engine import Settings

ROOT = Path(__file__).resolve().parents[2]
SUITE = ROOT / "benchmarks/exams/hsc_kinematics_v0"


def test_hsc_aligned_fixed_frame_kinematics_cases_are_solved_strictly() -> None:
    results = run(SUITE, Settings(strict=True))     # its library is approved (packet 6)
    assert [result.outcome for result in results] == ["solved"] * 11
    assert not any(result.provisional for result in results)
    assert summary(results)["wrong"] == []
