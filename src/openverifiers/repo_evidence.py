"""Collect content-addressed Git evidence for a repository-change request.

The collector is untrusted glue. It makes a repository state explicit and
hashes it for an :class:`agent_intent.ActionIntent`; it does not decide whether
the changes satisfy a requirement or execute a remote action.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .agent_intent import EvidenceRef


class EvidenceError(ValueError):
    """The repository cannot be safely represented as action evidence."""


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def _git(root: Path, *args: str) -> bytes:
    try:
        done = subprocess.run(["git", "-C", str(root), *args], check=True,
                              capture_output=True)
    except (OSError, subprocess.CalledProcessError) as exc:
        raise EvidenceError(f"cannot collect Git evidence: {' '.join(args)}") from exc
    return done.stdout


def _untracked(root: Path) -> tuple[list[str], bytes]:
    paths = [Path(raw.decode()) for raw in _git(root, "ls-files", "--others",
                                                 "--exclude-standard", "-z").split(b"\0") if raw]
    rows: list[tuple[str, str]] = []
    for path in paths:
        full = (root / path).resolve()
        if not full.is_relative_to(root) or not full.is_file() or full.is_symlink():
            raise EvidenceError("untracked evidence must be a regular file inside the "
                                f"repository: {path}")
        rows.append((path.as_posix(), _digest(full.read_bytes())))
    return [name for name, _ in rows], _canonical(rows)


@dataclass(frozen=True)
class RepositoryEvidence:
    """One exact checked-out repository state and its content digests."""

    root: Path
    revision: str
    branch: str
    state_version: str
    changed_paths: tuple[str, ...]
    evidence: tuple[EvidenceRef, ...]

    def intent_context(self) -> dict[str, object]:
        """Fields to merge into an action intent before policy evaluation."""
        return {"repository_revision": self.revision, "state_version": self.state_version,
                "evidence": [item.to_json() for item in self.evidence]}


def collect(root: str | Path) -> RepositoryEvidence:
    """Hash the committed revision, index, worktree and untracked file content.

    A repository without a committed ``HEAD`` is rejected: an action gate needs
    a stable base revision before it can make a reproducible decision.
    """
    repo = Path(root).resolve()
    if not repo.is_dir():
        raise EvidenceError("path is not a Git worktree")
    try:
        inside = _git(repo, "rev-parse", "--is-inside-work-tree").strip()
    except EvidenceError as exc:
        raise EvidenceError("path is not a Git worktree") from exc
    if inside != b"true":
        raise EvidenceError("path is not a Git worktree")
    revision = _git(repo, "rev-parse", "HEAD").decode().strip()
    branch = _git(repo, "branch", "--show-current").decode().strip() or f"detached:{revision}"
    status = _git(repo, "status", "--porcelain=v1", "-z")
    worktree = _git(repo, "diff", "--binary", "--no-ext-diff", "--")
    index = _git(repo, "diff", "--cached", "--binary", "--no-ext-diff", "--")
    untracked_paths, untracked = _untracked(repo)
    changed = set(_git(repo, "diff", "--name-only", "-z", "--").decode().split("\0"))
    changed |= set(_git(repo, "diff", "--cached", "--name-only", "-z", "--").decode().split("\0"))
    changed.discard("")
    changed.update(untracked_paths)
    evidence = (
        EvidenceRef("git_head", "HEAD", _digest(revision.encode())),
        EvidenceRef("git_branch", "name", _digest(branch.encode())),
        EvidenceRef("git_status", "porcelain-v1", _digest(status)),
        EvidenceRef("git_worktree_diff", "unstaged", _digest(worktree)),
        EvidenceRef("git_index_diff", "staged", _digest(index)),
        EvidenceRef("git_untracked", "content", _digest(untracked)),
    )
    state = _digest(_canonical({"revision": revision, "branch": branch,
                               "evidence": [item.to_json() for item in evidence]}))
    return RepositoryEvidence(repo, revision, branch, f"git:{state}", tuple(sorted(changed)),
                              evidence)
