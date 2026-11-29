"""Planar Newton's law preserves body, both components, frame and instant."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_plane_mechanics_requires_full_context() -> None:
    result = run_file(PHYSICS / "fixed_plane_mechanics.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?fx WHERE planar_net_force(cart, lab, 0 s, ?fx, -8 N)", "PROVEN"),
        ("PROVE planar_net_force(cart, lab, 0 s, 6 N, -8 N)", "UNKNOWN"),
    ]
    assert not result.failed
