"""Impulse and momentum keep body, inertial frame, instant and duration bound."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft (packet 5 held it)


def test_fixed_frame_momentum_requires_the_full_observation_context() -> None:
    result = run_file(ROOT / "drafts/packages/physics/fixed_momentum.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?p WHERE momentum(cart, lab, 0 s, ?p)", "PROVEN"),
        ("FIND ?j WHERE net_impulse(cart, lab, 0 s, 5 s, ?j)", "PROVEN"),
        ("FIND ?v WHERE velocity(cart, lab, 5 s, ?v)", "PROVEN"),
        ("PROVE velocity(cart, lab, 5 s, 13 m/s)", "UNKNOWN"),
        ("PROVE velocity(cart, lab, 4 s, 11 m/s)", "UNKNOWN"),
    ]
    assert not result.failed
