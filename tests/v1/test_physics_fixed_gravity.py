"""Uniform gravity must keep body, frame, interval and signed direction explicit."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_gravity_requires_the_declared_model_context() -> None:
    result = run_file(PHYSICS / "fixed_gravity.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?distance WHERE position(stone, ground, 1.5 s, ?distance)", "PROVEN"),
        ("FIND ?force WHERE net_force(stone, ground, 0 s, ?force)", "PROVEN"),
        ("PROVE net_force(stone, train, 0 s, -19.6 N)", "UNKNOWN"),
        ("PROVE net_force(stone, ground, 0 s, -19.6 N)", "UNKNOWN"),
    ]
    assert not result.failed
