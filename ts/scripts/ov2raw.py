"""Write a .ov file's lowered RawOV program as canonical JSON, for the Bun kernel.

    uv run --project .. python scripts/ov2raw.py FILE.ov [--scenario NAME] > program.json

The .ov front end and the lowering are still Python (untrusted glue); this prints
exactly the program text that Python's engine hands its own checker.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))

from openverifiers.raw.canon import program_to_json
from openverifiers.runner import run_file


def main(argv: list[str]) -> int:
    scenario = None
    if "--scenario" in argv:
        i = argv.index("--scenario")
        scenario = argv[i + 1] if i + 1 < len(argv) else ""
        argv = argv[:i] + argv[i + 2:]
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    res = run_file(Path(argv[0]))
    names = [scenario] if scenario else sorted(res.runs)
    if len(names) != 1 or names[0] not in res.runs:
        print(f"name one scenario with --scenario (have: {', '.join(sorted(res.runs))})",
              file=sys.stderr)
        return 2
    print(json.dumps(program_to_json(res.runs[names[0]].model.program), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
