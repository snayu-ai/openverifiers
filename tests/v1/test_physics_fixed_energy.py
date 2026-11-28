"""Work and kinetic-energy claims must retain their full frame and interval context."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
DRAFTS = Settings(drafts=True)          # an unapproved draft until packet 5


def test_fixed_frame_work_energy_requires_the_full_observation_context() -> None:
    result = run_file(ROOT / "drafts/packages/physics/fixed_energy.ov", settings=DRAFTS)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?initial WHERE kinetic_energy(cart, lab, 0 s, ?initial)", "PROVEN"),
        ("FIND ?work WHERE net_work(cart, lab, 0 s, 5 s, ?work)", "PROVEN"),
        ("FIND ?final WHERE kinetic_energy(cart, lab, 5 s, ?final)", "PROVEN"),
        ("PROVE kinetic_energy(cart, lab, 5 s, 169 J)", "UNKNOWN"),
        ("PROVE net_work(cart, lab, 0 s, 5 s, 16 J)", "UNKNOWN"),
        ("PROVE kinetic_energy_conflict(cart, lab, 5 s)", "PROVEN"),
        ("PROVE velocity_conflict(cart, lab, 5 s)", "UNKNOWN"),
    ]
    assert not result.failed
