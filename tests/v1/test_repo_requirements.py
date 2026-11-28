"""Repository-change contracts bind path constraints and evidence to live Git state."""

from __future__ import annotations

import subprocess
from pathlib import Path

import pytest

from openverifiers.agent_intent import ActionIntent, parse
from openverifiers.repo_evidence import RepositoryEvidence, collect
from openverifiers.repo_requirements import (
    RepositoryRequirementPolicy,
    RepositoryRequirements,
    RequirementError,
    check,
    evaluate,
)


def git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    root.mkdir()
    git(root, "init", "-q")
    git(root, "config", "user.email", "test@example.com")
    git(root, "config", "user.name", "Test")
    (root / "README.md").write_text("base\n")
    git(root, "add", "README.md")
    git(root, "commit", "-qm", "base")
    return root


def intent_for(state: RepositoryEvidence, requirements: RepositoryRequirements) -> ActionIntent:
    return parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                  "arguments": {"title": "safe change"}, "policy_version": "policy@1",
                  "requirements_sha256": requirements.sha256,
                  "repository_revision": state.revision, "state_version": state.state_version,
                  "evidence": [*[item.to_json() for item in state.evidence],
                               {"kind": "test_report", "identifier": "focused-tests",
                                "sha256": "a" * 64}]})


def test_requirement_contract_accepts_only_the_bound_state_and_scope(repo: Path) -> None:
    (repo / "src").mkdir()
    (repo / "src" / "answer.py").write_text("answer = 42\n")
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({
        "allowed_paths": ["src"], "allowed_branches": [collect(repo).branch],
        "forbidden_paths": ["src/secrets"],
        "required_changed_paths": ["src/answer.py"],
        "required_evidence_kinds": ["test_report"],
    })
    intent = intent_for(state, requirements)
    result = check(str(repo), intent, requirements)
    assert result.satisfied and result.changed_paths == ("src/answer.py",)
    assert result.requirements_sha256 == requirements.sha256
    assert {item.name: item.status for item in result.checklist} == {
        "intent_binding": "satisfied", "allowed_branch": "satisfied",
        "allowed_paths": "satisfied", "forbidden_paths": "satisfied",
        "changed_path:src/answer.py": "satisfied", "evidence_kind:test_report": "satisfied",
        "collector_evidence": "satisfied", "changes_present": "satisfied",
    }
    assert result.to_json()["checklist"]
    weakened = RepositoryRequirements.from_json({"allowed_paths": ["src"]})
    replaced = check(str(repo), intent, weakened)
    assert "intent requirements digest does not match contract" in replaced.violations


def test_requirement_contract_rejects_a_branch_outside_policy(repo: Path) -> None:
    (repo / "src.py").write_text("answer = 42\n")
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({"allowed_branches": ["release"]})
    result = check(repo, intent_for(state, requirements), requirements)
    assert f"repository branch is not allowed by policy: {state.branch}" in result.violations


def test_requirement_contract_rejects_an_actor_outside_policy(repo: Path) -> None:
    (repo / "src.py").write_text("answer = 42\n")
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({"allowed_actors": ["reviewer"]})
    result = check(repo, intent_for(state, requirements), requirements)
    assert "action actor is not allowed by policy: agent" in result.violations


def test_requirement_contract_rejects_out_of_scope_missing_evidence_and_stale_state(
        repo: Path) -> None:
    (repo / "src").mkdir()
    (repo / "src" / "answer.py").write_text("answer = 42\n")
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({
        "allowed_paths": ["src"], "required_evidence_kinds": ["ci_report"],
    })
    intent = intent_for(state, requirements)
    (repo / "README.md").write_text("also changed\n")
    result = check(str(repo), intent, requirements)
    assert not result.satisfied
    assert any("state version" in violation for violation in result.violations)
    assert "missing required evidence kind ci_report" in result.violations
    assert "changed path is outside allowed paths: README.md" in result.violations
    items = {item.name: item for item in result.checklist}
    assert items["intent_binding"].status == "unsatisfied"
    assert items["evidence_kind:ci_report"].status == "unsatisfied"
    assert items["allowed_paths"].status == "unsatisfied"
    found_violations = {violation for item in result.checklist for violation in item.violations}
    assert found_violations == set(result.violations)


def test_requirement_contract_binds_policy_owned_action_arguments(repo: Path) -> None:
    (repo / "src.py").write_text("answer = 42\n")
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({
        "allowed_paths": ["src.py"], "allowed_argument_keys": ["title"],
        "required_arguments": {"title": "safe change"},
    })
    intent = intent_for(state, requirements)
    assert check(repo, intent, requirements).satisfied
    wrong = parse({**intent.to_json(), "arguments": {"title": "unsafe", "admin": True}})
    result = check(repo, wrong, requirements)
    assert "action argument is not allowed by policy: admin" in result.violations
    assert "action argument does not match policy requirement: title" in result.violations
    no_arguments = RepositoryRequirements.from_json({"allowed_argument_keys": []})
    empty_intent = parse({**intent_for(state, no_arguments).to_json(), "arguments": {}})
    no_arguments_result = check(repo, empty_intent, no_arguments)
    assert no_arguments_result.satisfied
    forbidden_argument = parse({**empty_intent.to_json(), "arguments": {"title": "safe change"}})
    forbidden_result = check(repo, forbidden_argument, no_arguments)
    assert "action argument is not allowed by policy: title" in forbidden_result.violations


def test_requirement_contract_does_not_confuse_prefixes_or_accept_invalid_specs(repo: Path) -> None:
    (repo / "src_evil").mkdir()
    (repo / "src_evil" / "answer.py").write_text("answer = 0\n")
    requirements = RepositoryRequirements.from_json({"allowed_paths": ["src"]})
    result = evaluate(intent_for(collect(repo), requirements), collect(repo), requirements)
    assert not result.satisfied
    assert "changed path is outside allowed paths: src_evil/answer.py" in result.violations
    with pytest.raises(RequirementError, match="invalid repository-relative"):
        RepositoryRequirements.from_json({"allowed_paths": ["../outside"]})
    with pytest.raises(RequirementError, match="unknown repository"):
        RepositoryRequirements.from_json({"made_up": []})


def test_policy_owned_contract_selects_only_its_named_action() -> None:
    profile = RepositoryRequirementPolicy.from_json({
        "version": 1,
        "contracts": [{"tool": "open_pr", "target": "feature", "requirements": {
            "allowed_paths": ["src"], "required_test_labels": ["unit"]}}],
    })
    chosen = profile.for_action("open_pr", "feature")
    assert chosen.allowed_paths == ("src",) and chosen.required_test_labels == ("unit",)
    with pytest.raises(RequirementError, match="no contract"):
        profile.for_action("merge", "feature")
    with pytest.raises(RequirementError, match="must not repeat"):
        RepositoryRequirementPolicy.from_json({
            "version": 1,
            "contracts": [
                {"tool": "open_pr", "target": "feature", "requirements": {}},
                {"tool": "open_pr", "target": "feature", "requirements": {}},
            ],
        })
    with pytest.raises(RequirementError, match="argv lists"):
        RepositoryRequirements.from_json({"required_test_commands": {"unit": []}})
    with pytest.raises(RequirementError, match="unknown repository adapter"):
        RepositoryRequirements.from_json({"required_adapter_test_labels": {"rust": ["test"]}})
    with pytest.raises(RequirementError, match="allowed_argument_keys"):
        RepositoryRequirements.from_json({"allowed_argument_keys": ["title", "title"]})
