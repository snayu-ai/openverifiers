"""Fixed-axis rotational mechanics keeps rigid body, axis, frame and time explicit."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_rotation_requires_its_full_observation_context() -> None:
    result = run_file(PHYSICS / "fixed_rotation.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?torque WHERE net_torque(wheel, axle, lab, 0 s, ?torque)", "PROVEN"),
        ("FIND ?omega WHERE angular_velocity(wheel, axle, lab, 4 s, ?omega)", "PROVEN"),
        ("PROVE net_torque(wheel, axle, lab, 0 s, 12 N*m)", "UNKNOWN"),
        ("FIND ?e WHERE kinetic_energy(wheel, lab, 0 s, ?e)", "PROVEN"),
        ("FIND ?w WHERE angular_velocity(wheel, axle, lab, 0 s, ?w)", "INCONSISTENT"),
        ("FIND ?w WHERE angular_velocity(wheel, axle, lab, 0 s, ?w)", "INCONSISTENT"),
        ("FIND ?e WHERE kinetic_energy(wheel, lab, 0 s, ?e)", "INCONSISTENT"),
        ("FIND ?w WHERE angular_velocity(wheel, axle, lab, 4 s, ?w)", "PROVEN"),
    ]
    assert not result.failed
