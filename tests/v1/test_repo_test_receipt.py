"""A repository test receipt binds successful test execution to unchanged Git state."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from openverifiers.agent_intent import ActionIntent, parse
from openverifiers.repo_evidence import collect
from openverifiers.repo_requirements import RepositoryRequirements, check
from openverifiers.repo_test_receipt import TestReceipt, TestReceiptError, run


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    git(root, "init", "-q")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    (root / "src.py").write_text("answer = 42\n")
    git(root, "add", "src.py")
    git(root, "commit", "-qm", "base")
    (root / "src.py").write_text("answer = 43\n")
    return root


def bound_intent(repo: Path, receipt: TestReceipt,
                 requirements: RepositoryRequirements) -> ActionIntent:
    state = collect(repo)
    return parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                  "arguments": {}, "policy_version": "ovsrc:" + "a" * 64,
                  "requirements_sha256": requirements.sha256,
                  "repository_revision": state.revision, "state_version": state.state_version,
                  "evidence": [*[item.to_json() for item in state.evidence],
                               receipt.evidence().to_json()]})


def test_successful_test_receipt_satisfies_a_bound_requirement(repo: Path) -> None:
    command = [sys.executable, "-c", "print('ok')"]
    receipt = run(repo, "unit", command)
    requirements = RepositoryRequirements.from_json({"allowed_paths": ["src.py"],
                                                       "required_test_commands": {"unit": command}})
    intent = bound_intent(repo, receipt, requirements)
    result = check(repo, intent, requirements, (receipt,))
    assert receipt.passed and result.satisfied
    assert receipt.evidence().kind == "test_receipt"
    assert TestReceipt.from_json(receipt.to_json()) == receipt


def test_policy_required_test_command_rejects_a_different_passing_command(repo: Path) -> None:
    receipt = run(repo, "unit", [sys.executable, "-c", "print('other')"])
    requirements = RepositoryRequirements.from_json({"required_test_commands": {
        "unit": [sys.executable, "-c", "print('expected')"]}})
    result = check(repo, bound_intent(repo, receipt, requirements), requirements, (receipt,))
    assert not result.satisfied
    assert "test receipt unit command does not match policy requirement" in result.violations


def test_changed_language_requires_its_policy_adapter_receipt(repo: Path) -> None:
    receipt = run(repo, "python-unit", [sys.executable, "-c", "print('ok')"])
    requirements = RepositoryRequirements.from_json({"required_adapter_test_labels": {
        "python": ["python-unit"], "javascript": ["js-unit"]}})
    result = check(repo, bound_intent(repo, receipt, requirements), requirements, (receipt,))
    assert result.satisfied and result.detected_adapters == ("python",)
    missing = RepositoryRequirements.from_json({"required_adapter_test_labels": {
        "python": ["missing-python"]}})
    missing_result = check(repo, bound_intent(repo, receipt, missing), missing, (receipt,))
    assert "missing required test receipt missing-python" in missing_result.violations


def test_test_receipt_rejects_tampered_pass_status(repo: Path) -> None:
    receipt = run(repo, "unit", [sys.executable, "-c", "print('ok')"])
    bad = {**receipt.to_json(), "passed": False}
    with pytest.raises(TestReceiptError, match="passed flag"):
        TestReceipt.from_json(bad)


def test_failed_or_state_changing_test_receipts_do_not_satisfy_requirement(repo: Path) -> None:
    failed = run(repo, "unit", [sys.executable, "-c", "raise SystemExit(1)"])
    requirements = RepositoryRequirements.from_json({"required_test_labels": ["unit"]})
    failed_result = check(repo, bound_intent(repo, failed, requirements), requirements, (failed,))
    assert not failed.passed
    assert "test receipt unit did not pass on unchanged state" in failed_result.violations

    changed = run(repo, "mutation", [sys.executable, "-c", "open('generated.txt', 'w').write('x')"])
    changed_requirements = RepositoryRequirements.from_json({"required_test_labels": ["mutation"]})
    changed_result = check(repo, bound_intent(repo, changed, changed_requirements),
                           changed_requirements, (changed,))
    assert not changed.passed
    assert any("not bound to collected state" in item for item in changed_result.violations)
