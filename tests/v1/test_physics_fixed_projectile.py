"""Projectile motion keeps frame, axes, interval, and signed gravity explicit."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_projectile_requires_one_declared_cartesian_frame() -> None:
    result = run_file(PHYSICS / "fixed_projectile.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?x WHERE planar_position(ball, field, 2 s, ?x, 10 m)", "PROVEN"),
        ("FIND ?vy WHERE planar_velocity(ball, field, 2 s, 12 m/s, ?vy)", "PROVEN"),
        ("PROVE planar_position(ball, train, 2 s, 24 m, 10 m)", "UNKNOWN"),
    ]
    assert not result.failed
