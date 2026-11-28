"""Deterministic, deliberately narrow scanning of changed repository files.

This is not a general secret detector.  It recognizes only a few high-signal
credential formats and fails closed when a changed file cannot be inspected.
The caller records only a path, never matching content.
"""

from __future__ import annotations

import re
from pathlib import Path, PurePosixPath

MAX_FILE_BYTES = 1_000_000
_PATTERNS = (
    re.compile(br"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----"),
    re.compile(br"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),
    re.compile(br"\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b"),
)


def violations(root: Path, changed_paths: tuple[str, ...]) -> tuple[str, ...]:
    """Return non-secret diagnostic text for high-signal credentials or unreadable files."""
    out: list[str] = []
    for name in changed_paths:
        raw = root / PurePosixPath(name)
        if raw.is_symlink():
            out.append(f"cannot inspect changed path for secret-like content: {name}")
            continue
        path = raw.resolve()
        if not path.is_relative_to(root) or not path.exists():
            continue  # deleted files cannot introduce live secret content
        if not path.is_file() or path.stat().st_size > MAX_FILE_BYTES:
            out.append(f"cannot inspect changed path for secret-like content: {name}")
            continue
        try:
            content = path.read_bytes()
        except OSError:
            out.append(f"cannot inspect changed path for secret-like content: {name}")
            continue
        if any(pattern.search(content) for pattern in _PATTERNS):
            out.append(f"secret-like content detected in changed file: {name}")
    return tuple(out)
