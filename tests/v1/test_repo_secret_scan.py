"""The optional secret-like-content gate reports paths, not credential bytes."""

from __future__ import annotations

import subprocess
from pathlib import Path

from openverifiers.repo_evidence import collect
from openverifiers.repo_requirements import RepositoryRequirements, check
from openverifiers.repo_secret_scan import MAX_FILE_BYTES

from .test_repo_requirements import intent_for


def test_secret_scan_rejects_only_when_a_policy_enables_it(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (("init", "-q"), ("config", "user.email", "test@example.com"),
                 ("config", "user.name", "Test")):
        subprocess.run(["git", "-C", str(repo), *args], check=True)
    (repo / "README.md").write_text("base\n")
    subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
    (repo / "config.py").write_text('key = "AKIA1234567890ABCDEF"\n')
    state = collect(repo)
    guarded = RepositoryRequirements.from_json({"forbid_secret_like_content": True})
    result = check(repo, intent_for(state, guarded), guarded)
    assert "secret-like content detected in changed file: config.py" in result.violations
    permissive = RepositoryRequirements.from_json({})
    assert check(repo, intent_for(state, permissive), permissive).satisfied
    (repo / "large.bin").write_bytes(b"x" * (MAX_FILE_BYTES + 1))
    large_state = collect(repo)
    large_result = check(repo, intent_for(large_state, guarded), guarded)
    assert ("cannot inspect changed path for secret-like content: large.bin"
            in large_result.violations)
