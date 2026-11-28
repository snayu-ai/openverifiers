"""Planar Newton's law preserves body, both components, frame and instant."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft (packet 5 held it)


def test_fixed_plane_mechanics_requires_full_context() -> None:
    result = run_file(ROOT / "drafts/packages/physics/fixed_plane_mechanics.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?fx WHERE planar_net_force(cart, lab, 0 s, ?fx, -8 N)", "PROVEN"),
        ("PROVE planar_net_force(cart, lab, 0 s, 6 N, -8 N)", "UNKNOWN"),
    ]
    assert not result.failed
