"""Frame context is part of a physics claim, not optional metadata."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_frame_package_accepts_only_the_declared_transform_context() -> None:
    result = run_file(PHYSICS / "frames.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?v WHERE velocity(ball, ground, 0 s, ?v)", "PROVEN"),
        ("PROVE velocity(ball, ground, 0 s, 10 m/s)", "UNKNOWN"),
        ("PROVE velocity(ball, ground, 0 s, 10 m/s)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(ball, train, 3 s, ?v)", "PROVEN"),
        ("FIND ?x WHERE position(ball, train, 3 s, ?x)", "PROVEN"),
        ("FIND ?a WHERE acceleration(ball, train, 0 s, ?a)", "PROVEN"),
        ("PROVE velocity(ball, train, 3 s, 8 m/s)", "UNKNOWN"),
        ("PROVE acceleration(ball, lab, 0 s, 2 m/s^2)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(bolt, lab, 0 s, ?v)", "PROVEN"),
        ("PROVE velocity(bolt, lab, 0 s, 3 m/s)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(cart, ground, 0 s, ?v)", "INCONSISTENT"),
        ("PROVE velocity(cart, lab, 0 s, 3 m/s)", "PROVEN"),
        ("PROVE frame_cycle(train, 0 s)", "PROVEN"),
        ("PROVE velocity(ball, ground, 0 s, 10 m/s)", "UNKNOWN"),
        ("PROVE frame_cycle(train, 0 s)", "INCONSISTENT"),
        ("FIND ?v WHERE velocity(ball, ground, 2 s, ?v)", "INCONSISTENT"),
        ("PROVE frame_cycle(lab, 0 s)", "INCONSISTENT"),
    ]
    assert not result.failed
