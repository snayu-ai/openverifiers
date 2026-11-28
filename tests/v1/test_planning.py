"""Finite workflow synthesis returns checked paths or its declared frontier."""

from __future__ import annotations

from pathlib import Path

from openverifiers.planning import synthesize

ROOT = Path(__file__).resolve().parents[2]


def test_bounded_planning_returns_only_permitted_goal_paths() -> None:
    result = synthesize(Path(__file__).parent / "workflow_repo.ov", "repo")
    assert result.status == "solved" and len(result.plans) == 1
    assert "open_pr" in result.plans[0] and "push" not in result.plans[0]


def test_bounded_planning_returns_frontier_when_goal_is_unreachable() -> None:
    result = synthesize(ROOT / "tests/v1/planning_unreachable.ov", "no_path")
    assert result.status == "unreachable" and result.plans == ()
    assert any("state=Sym(name='middle')" in row for row in result.frontier)
