"""Newton's second law must preserve body, frame, instant and mass conditions."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_mechanics_requires_the_full_observation_context() -> None:
    result = run_file(PHYSICS / "fixed_mechanics.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?force WHERE net_force(cart, lab, 0 s, ?force)", "PROVEN"),
        ("PROVE net_force(cart, lab, 0 s, 18 N)", "UNKNOWN"),
        ("PROVE net_force(cart, lab, 0 s, -18 N)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(cart, lab, 5 s, ?v)", "PROVEN"),
        ("FIND ?force WHERE net_force(cart, lab, 0 s, ?force)", "INCONSISTENT"),
    ]
    assert not result.failed
