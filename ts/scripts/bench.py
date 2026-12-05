"""Python side of scripts/bench.ts: the same corpus, the same two measurements.

    uv run --project .. python scripts/bench.py [REPS]      (from ts/)
"""

from __future__ import annotations

import json
import sys
import time
from collections.abc import Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from openverifiers.checker import check_json  # noqa: E402
from openverifiers.engine import run  # noqa: E402
from openverifiers.raw.canon import program_from_json  # noqa: E402

CORPUS = ROOT / "ts" / "corpus"


def timed(f: Callable[[], object], reps: int) -> float:
    f()  # warm up
    t0 = time.perf_counter()
    for _ in range(reps):
        f()
    return (time.perf_counter() - t0) / reps * 1000


def main() -> None:
    cases = [((d / "program.json").read_text(), (d / "trace.jsonl").read_text())
             for d in sorted(CORPUS.iterdir())]
    reps = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    run_all = timed(lambda: [run(program_from_json(json.loads(p))) for p, _ in cases], reps)
    check_all = timed(lambda: [check_json(p, t) for p, t in cases], reps)
    print(json.dumps({"impl": "python", "programs": len(cases), "run_all_ms": round(run_all, 2),
                      "check_all_ms": round(check_all, 2)}))


if __name__ == "__main__":
    main()
