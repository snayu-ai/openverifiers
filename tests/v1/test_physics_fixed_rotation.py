"""Fixed-axis rotational mechanics keeps rigid body, axis, frame and time explicit."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft until packet 5


def test_fixed_rotation_requires_its_full_observation_context() -> None:
    result = run_file(ROOT / "drafts/packages/physics/fixed_rotation.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?torque WHERE net_torque(wheel, axle, lab, 0 s, ?torque)", "PROVEN"),
        ("FIND ?omega WHERE angular_velocity(wheel, axle, lab, 4 s, ?omega)", "PROVEN"),
        ("PROVE net_torque(wheel, axle, lab, 0 s, 12 J)", "UNKNOWN"),
    ]
    assert not result.failed
