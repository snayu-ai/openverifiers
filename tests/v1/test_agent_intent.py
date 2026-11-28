"""An action identity includes every context its executor must preserve."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from openverifiers.agent_intent import IntentError, parse
from openverifiers.mcp_gate import BOUND_TOOL, decide_intent, handle, policy_version

DIGEST = "a" * 64
ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "drafts/policies/repo_policy.ov"


def request(**changes: object) -> dict[str, object]:
    value: dict[str, object] = {
        "actor": "build_agent", "tool": "open_pr", "target": "feature",
        "arguments": {"title": "Safe change", "draft": True},
        "repository_revision": "503c54e", "state_version": "worktree:503c54e",
        "policy_version": policy_version(POLICY),
        "evidence": [{"kind": "git_diff", "identifier": "working_tree", "sha256": DIGEST}],
    }
    value.update(changes)
    return value


def test_intent_is_stable_for_equal_json_and_changes_for_any_material_change() -> None:
    base = parse(request())
    reordered = parse(request(arguments={"draft": True, "title": "Safe change"}))
    changed = parse(request(arguments={"draft": False, "title": "Safe change"}))
    assert base.sha256 == reordered.sha256
    assert base.sha256 != changed.sha256
    assert base.sha256 != parse(request(state_version="worktree:next")).sha256
    assert base.sha256 != parse(request(policy_version="repo_policy@0.2")).sha256
    assert base.sha256 != parse(request(requirements_sha256=DIGEST)).sha256


@pytest.mark.parametrize("bad", [
    {"evidence": []},
    {"arguments": []},
    {"actor": ""},
    {"evidence": [{"kind": "git_diff", "identifier": "working_tree", "sha256": "bad"}]},
])
def test_intent_refuses_incomplete_or_ambiguous_identity(bad: dict[str, object]) -> None:
    with pytest.raises(IntentError):
        parse(request(**bad))


def test_policy_decision_is_returned_with_the_exact_intent_digest() -> None:
    intent = parse(request())
    result = decide_intent(POLICY, intent, drafts=True)
    assert result["decision"] == "permitted"
    assert result["intent_sha256"] == intent.sha256
    assert result["policy_version"] == policy_version(POLICY)


def test_policy_decision_rejects_an_intent_bound_to_other_policy_contents() -> None:
    intent = parse(request(policy_version="ovsrc:" + "0" * 64))
    result = decide_intent(POLICY, intent, drafts=True)
    assert result["decision"] == "unknown"
    assert "does not match" in result["why"]


def test_mcp_bound_tool_rejects_incomplete_intent_and_returns_digest() -> None:
    invalid = handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": BOUND_TOOL["name"], "arguments": {"intent": {}}}}, POLICY, True)
    assert json.loads(invalid or "{}")["error"]["code"] == -32602
    valid = handle({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {
        "name": BOUND_TOOL["name"], "arguments": {"intent": request()}}}, POLICY, True)
    body = json.loads(json.loads(valid or "{}")["result"]["content"][0]["text"])
    assert body["decision"] == "permitted" and len(body["intent_sha256"]) == 64
