"""Declared targets are executable present-state assessments, not inert syntax."""

from __future__ import annotations

from pathlib import Path

import pytest

from openverifiers.objects.engine import Settings
from openverifiers.targets import TargetError, assess

ROOT = Path(__file__).resolve().parents[2]
CASE = ROOT / "tests/v1/target_assessment.ov"
DRAFTS = Settings(drafts=True)          # agent.checklist is a draft until packet 5


def test_target_assessment_reports_satisfied_and_missing_clauses() -> None:
    complete = assess(CASE, "release_ready", "complete", settings=DRAFTS)
    assert (complete.status, complete.must_satisfied, complete.must_total) == ("satisfied", 1, 1)
    assert (complete.prefer_satisfied, complete.prefer_total) == (1, 1)
    assert [clause.verdict for clause in complete.clauses] == ["PROVEN", "PROVEN"]
    assert complete.to_json()["status"] == "satisfied"

    incomplete = assess(CASE, "release_ready", "missing_receipt", settings=DRAFTS)
    assert (incomplete.status, incomplete.must_satisfied, incomplete.must_total) == (
        "incomplete", 0, 1)
    assert incomplete.clauses[0].verdict == "UNKNOWN"
    assert incomplete.clauses[0].missing


def test_target_assessment_rejects_unknown_target_or_scenario() -> None:
    with pytest.raises(TargetError, match="no target"):
        assess(CASE, "missing", "complete", settings=DRAFTS)
    with pytest.raises(TargetError, match="no scenario"):
        assess(CASE, "release_ready", "missing", settings=DRAFTS)
