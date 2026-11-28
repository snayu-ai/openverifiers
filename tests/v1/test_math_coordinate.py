"""Coordinate-line intersections require an explicit nonzero determinant."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft until packet 5


def test_coordinate_line_intersections_are_exact_and_reject_parallel_lines() -> None:
    result = run_file(ROOT / "drafts/packages/math/coordinate.ov", settings=DRAFTS)
    assert [answer.verdict for answer in result.objects] == [
        "PROVEN", "REFUTED", "PROVEN", "PROVEN"]
    assert not result.failed
