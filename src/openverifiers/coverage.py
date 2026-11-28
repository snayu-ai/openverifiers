"""The executable public capability matrix.

``ov coverage`` reports only the support scope backed by recorded evidence.
It does not run a test suite; CI runs the named tests independently. An entry
whose evidence includes a file under ``drafts/`` rests on an unapproved
library: it is marked DRAFT, whatever its status.
"""

from __future__ import annotations

import sys
import tomllib
from collections.abc import Sequence
from pathlib import Path
from typing import TypedDict

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "coverage" / "capabilities.toml"
STATUSES = {"supported", "partial", "unsupported"}


class Capability(TypedDict):
    status: str
    title: str
    contexts: list[str]
    evidence: list[str]
    exclusions: list[str]
    draft: bool                 # its evidence includes an unapproved drafts/ file


def load(path: Path = MANIFEST) -> dict[str, Capability]:
    """Read and validate the capability manifest before rendering it."""
    data = tomllib.loads(path.read_text())
    entries = data.get("capabilities")
    if not isinstance(entries, dict):
        raise ValueError("coverage manifest needs [capabilities]")
    out: dict[str, Capability] = {}
    for name, raw in entries.items():
        if not isinstance(name, str) or not isinstance(raw, dict):
            raise ValueError("capability entries must be named tables")
        status = raw.get("status")
        title = raw.get("title")
        evidence = raw.get("evidence")
        contexts = raw.get("contexts")
        exclusions = raw.get("exclusions", [])
        if not (isinstance(status, str) and isinstance(title, str) and isinstance(evidence, list)
                and isinstance(contexts, list) and isinstance(exclusions, list)):
            raise ValueError(f"invalid capability {name}")
        if status not in STATUSES or not all(isinstance(value, str)
                                             for group in (evidence, contexts, exclusions)
                                             for value in group):
            raise ValueError(f"invalid capability {name}")
        if status == "supported" and not evidence:
            raise ValueError(f"supported capability {name} has no evidence")
        for item in evidence:
            if not isinstance(item, str) or not (ROOT / item).is_file():
                raise ValueError(f"capability {name} names missing evidence {item!r}")
        out[name] = {"status": status, "title": title, "contexts": contexts,
                     "evidence": evidence, "exclusions": exclusions,
                     "draft": any(item.startswith("drafts/") for item in evidence)}
    return out


def render(path: Path = MANIFEST) -> str:
    """A compact, honest user-facing matrix."""
    rows = []
    for name, entry in load(path).items():
        draft = " [DRAFT: unapproved library]" if entry["draft"] else ""
        rows.append(f"{entry['status'].upper():11} {name}: {entry['title']}{draft}")
        rows.append("  context: " + ", ".join(entry["contexts"]))
        if entry["exclusions"]:
            rows.append("  excludes: " + ", ".join(entry["exclusions"]))
    return "\n".join(rows)


def main(argv: Sequence[str] | None = None) -> int:
    if any(arg in ("-h", "--help") for arg in (sys.argv[1:] if argv is None else argv)):
        print(__doc__.strip())
        return 0
    try:
        print(render())
    except ValueError as exc:
        print(f"ov coverage: {exc}", file=sys.stderr)
        return 1
    return 0
