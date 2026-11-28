"""Git-state evidence changes whenever an action-relevant repository input changes."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from openverifiers.agent_intent import parse
from openverifiers.repo_evidence import EvidenceError, collect


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    git(root, "init", "-q")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    (root / "tracked.txt").write_text("base\n")
    git(root, "add", "tracked.txt")
    git(root, "commit", "-qm", "base")
    return root


def test_repository_evidence_captures_committed_staged_unstaged_and_untracked_state(
        repo: Path) -> None:
    clean = collect(repo)
    assert clean.changed_paths == () and len(clean.evidence) == 6
    assert clean.branch
    (repo / "tracked.txt").write_text("changed\n")
    unstaged = collect(repo)
    assert unstaged.state_version != clean.state_version
    assert unstaged.changed_paths == ("tracked.txt",)
    git(repo, "add", "tracked.txt")
    staged = collect(repo)
    assert staged.state_version != unstaged.state_version
    (repo / "new.txt").write_text("new\n")
    untracked = collect(repo)
    assert untracked.state_version != staged.state_version
    assert untracked.changed_paths == ("new.txt", "tracked.txt")
    assert untracked.intent_context()["repository_revision"] == untracked.revision
    intent = parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                    "arguments": {"draft": True}, "policy_version": "policy@1",
                    **untracked.intent_context()})
    assert intent.repository_revision == untracked.revision


def test_repository_evidence_refuses_a_non_repository(tmp_path: Path) -> None:
    with pytest.raises(EvidenceError, match="not a Git worktree"):
        collect(tmp_path)
