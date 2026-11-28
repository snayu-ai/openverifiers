"""Small, explicit language adapters for repository-change contracts.

An adapter does not understand program semantics. It only classifies a changed
repository path by extension so a policy can require the appropriate evidence
receipt. Unknown extensions deliberately classify as nothing; policy authors
must opt into other ecosystems rather than assuming a test command covered it.
"""

from __future__ import annotations

from pathlib import PurePosixPath

EXTENSIONS = {
    "python": frozenset({".py", ".pyi"}),
    "javascript": frozenset({".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx"}),
    "cuda": frozenset({".cu", ".cuh"}),
    "markdown": frozenset({".md", ".mdx"}),
    "openverifiers": frozenset({".ov"}),
}


def detect(paths: tuple[str, ...]) -> tuple[str, ...]:
    """The stable adapter names triggered by repository-relative changed paths."""
    suffixes = {PurePosixPath(path).suffix.lower() for path in paths}
    return tuple(name for name, extensions in EXTENSIONS.items() if suffixes & extensions)
