"""Planar kinematics keeps both components, frame and time explicit."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft (packet 5 held it)


def test_fixed_plane_requires_one_declared_cartesian_frame() -> None:
    result = run_file(ROOT / "drafts/packages/physics/fixed_plane.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?vx WHERE planar_velocity(ball, ground, 0 s, ?vx, 2 m/s)", "PROVEN"),
        ("FIND ?x WHERE planar_position(ball, lab, 2 s, ?x, -20 m)", "PROVEN"),
        ("FIND ?vy WHERE planar_velocity(ball, lab, 2 s, 4 m/s, ?vy)", "PROVEN"),
        ("PROVE planar_velocity(ball, lab, 2 s, 4 m/s, -20 m/s)", "UNKNOWN"),
        ("FIND ?vx WHERE planar_velocity(ball, ground, 0 s, ?vx, 1 m/s)", "INCONSISTENT"),
    ]
    assert not result.failed
