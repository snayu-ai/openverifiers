"""Frame context is part of a physics claim, not optional metadata."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft until packet 5


def test_frame_package_accepts_only_the_declared_transform_context() -> None:
    result = run_file(ROOT / "drafts/packages/physics/frames.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?v WHERE velocity(ball, ground, 0 s, ?v)", "PROVEN"),
        ("PROVE velocity(ball, ground, 0 s, 10 m/s)", "UNKNOWN"),
        ("PROVE velocity(ball, ground, 0 s, 10 m/s)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(ball, train, 3 s, ?v)", "PROVEN"),
        ("FIND ?x WHERE position(ball, train, 3 s, ?x)", "PROVEN"),
        ("PROVE velocity(ball, train, 3 s, 8 m/s)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(bolt, lab, 0 s, ?v)", "PROVEN"),
        ("PROVE velocity(bolt, lab, 0 s, 3 m/s)", "UNKNOWN"),
        ("PROVE velocity_conflict(cart, lab, 0 s)", "PROVEN"),
        ("PROVE position_conflict(cart, lab, 0 s)", "PROVEN"),
        ("PROVE velocity_conflict(cart, train, 0 s)", "UNKNOWN"),
    ]
    assert not result.failed
