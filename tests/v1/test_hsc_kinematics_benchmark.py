"""The HSC-aligned suite is deliberately a generated concept slice, not an exam claim."""

from __future__ import annotations

from pathlib import Path

from openverifiers.bench.exam import run, summary
from openverifiers.objects.engine import Settings

ROOT = Path(__file__).resolve().parents[2]
SUITE = ROOT / "benchmarks/exams/hsc_kinematics_v0"


def test_hsc_aligned_fixed_frame_kinematics_cases_are_solved_on_drafts() -> None:
    results = run(SUITE, Settings(drafts=True))     # its library is a draft (packet 5)
    assert [result.outcome for result in results] == ["solved"] * 11
    assert all(result.provisional for result in results)
    assert summary(results)["wrong"] == []
