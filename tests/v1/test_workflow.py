"""C5: agent.workflow (a package since packet 2): plan verification naming the failing steps, the
gate's verdicts, and bounded plan synthesis."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

CASE = Path(__file__).parent / "workflow_repo.ov"
RECEIPT_CASE = Path(__file__).parent / "workflow_receipts.ov"


def test_plans_are_checked_and_synthesised() -> None:
    res = run_file(CASE, files={str(CASE)}, settings=Settings(strict=True))
    assert res.draft_packages == []
    valid, steps, refused, permitted, human, plan = res.answers
    assert valid.verdict == "REFUTED"
    assert sorted(str(s["i"].value) for s, _ in steps.bindings) == ["2", "3"]  # type: ignore[union-attr]
    assert (refused.verdict, permitted.verdict, human.verdict) == ("PROVEN",) * 3
    assert plan.verdict == "PROVEN" and len(plan.bindings) == 1
    found = str(plan.bindings[0][0]["p"])
    assert "push" not in found and "open_pr" in found and "merge" in found
    assert all(a.trust_base == {"kernel"} for a in res.answers if a.verdict == "PROVEN")


def test_checklist_items_need_receipts_bound_to_declared_changes() -> None:
    res = run_file(RECEIPT_CASE, files={str(RECEIPT_CASE)}, settings=Settings(drafts=True))
    assert res.draft_packages == ["agent.checklist"]       # a draft until packet 5
    complete, ready, incomplete, missing = res.answers
    assert (complete.verdict, ready.verdict) == ("PROVEN", "PROVEN")
    assert incomplete.verdict == "REFUTED"
    assert [binding["r"].name for binding, _ in missing.bindings] == ["tests"]  # type: ignore[union-attr]
    proven = (answer for answer in res.answers if answer.verdict == "PROVEN")
    assert all(answer.trust_base == {"kernel"} for answer in proven)
