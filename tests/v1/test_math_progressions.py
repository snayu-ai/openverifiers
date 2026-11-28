"""Arithmetic-progression formulas use explicit first term, difference and index."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft until packet 5


def test_arithmetic_progressions_are_exact_and_need_a_positive_index() -> None:
    result = run_file(ROOT / "drafts/packages/math/progressions.ov", settings=DRAFTS)
    assert [answer.verdict for answer in result.objects] == [
        "PROVEN", "PROVEN", "REFUTED", "PROVEN",
        "REFUTED"]                      # 20 is not a term of 3, 7, 11, ... (review R041)
    assert not result.failed
