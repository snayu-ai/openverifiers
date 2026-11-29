"""Two-body momentum derives only with both bodies in the same fixed frame."""

from __future__ import annotations

from pathlib import Path

from openverifiers.objects.engine import Settings
from openverifiers.runner import run_file

ROOT = Path(__file__).resolve().parents[2]
PHYSICS = ROOT / "src/openverifiers/packages/physics"
STRICT = Settings(strict=True)  # approved (packet 6)


def test_fixed_frame_collisions_keep_the_full_pair_context() -> None:
    result = run_file(PHYSICS / "fixed_collisions.ov", settings=STRICT)
    assert [(answer.plan.query.text, answer.verdict) for answer in result.answers] == [
        ("FIND ?initial WHERE pair_momentum(left, right, lab, 0 s, ?initial)", "PROVEN"),
        ("FIND ?final WHERE pair_momentum(left, right, lab, 2 s, ?final)", "PROVEN"),
        ("FIND ?v WHERE velocity(right, lab, 2 s, ?v)", "PROVEN"),
        ("PROVE pair_momentum(left, right, lab, 2 s, 12 kg*m/s)", "UNKNOWN"),
        ("PROVE net_impulse(cart, lab, 0 s, 2 s, 4 kg*m/s)", "UNKNOWN"),
        ("FIND ?v WHERE velocity(left, lab, 2 s, ?v)", "INCONSISTENT"),
    ]
    assert not result.failed
