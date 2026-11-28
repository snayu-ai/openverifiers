"""C5: the tool-call gate over MCP, driven as a real stdio server."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "drafts" / "policies" / "repo_policy.ov"
REPOSITORY_POLICY = POLICY


def _session(*calls: tuple[str, str]) -> list[Any]:
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            *({"jsonrpc": "2.0", "id": 10 + k, "method": "tools/call",
               "params": {"name": "check_tool_call", "arguments": {"tool": t, "target": x}}}
              for k, (t, x) in enumerate(calls)),
            {"jsonrpc": "2.0", "id": 99, "method": "no/such"}]
    stdin = "\n".join(json.dumps(m) for m in msgs) + "\nnot json\n"
    out = subprocess.run([sys.executable, "-m", "openverifiers.mcp_gate", str(POLICY),
                          "--drafts"], input=stdin, capture_output=True, text=True, check=True,
                         cwd=ROOT)
    return [json.loads(line) for line in out.stdout.splitlines()]


def test_gate_decides_tool_calls_by_the_policy() -> None:
    replies = _session(("push", "main"), ("open_pr", "feature"), ("deploy", "prod"),
                       ("rm_rf", "home"), ("Bad Name", "x"))
    init, tools, *calls, bad_method, parse = replies
    assert init["result"]["serverInfo"]["name"] == "openverifiers-gate"
    assert tools["result"]["tools"][0]["name"] == "check_tool_call"
    assert tools["result"]["tools"][1]["name"] == "check_bound_tool_call"
    assert tools["result"]["tools"][2]["name"] == "check_repository_change"
    got = [json.loads(c["result"]["content"][0]["text"]) for c in calls]
    assert [g["decision"] for g in got] == ["refused", "permitted", "needs_human",
                                            "needs_human", "unknown"]
    assert got[0]["trust"] == ["kernel"] and got[3]["trust"] == []   # unnamed: no verdict
    assert bad_method["error"]["code"] == -32601 and parse["error"]["code"] == -32700


def test_decisions_under_a_draft_policy_are_provisional() -> None:
    from openverifiers.mcp_gate import decide
    d = decide(POLICY, "push", "main", drafts=True)
    assert d["decision"] == "refused" and d["provisional"] == ["repo_policy"]


def test_repository_change_tool_checks_the_live_bound_state(tmp_path: Path) -> None:
    from openverifiers.agent_intent import parse
    from openverifiers.mcp_gate import handle, policy_version
    from openverifiers.repo_evidence import collect
    from openverifiers.repo_requirements import RepositoryRequirements
    from openverifiers.repo_test_receipt import run

    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (("init", "-q"), ("config", "user.email", "test@example.com"),
                 ("config", "user.name", "Test")):
        subprocess.run(["git", "-C", str(repo), *args], check=True)
    (repo / "README.md").write_text("base\n")
    subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
    (repo / "src.py").write_text("answer = 42\n")
    receipt = run(repo, "smoke", [sys.executable, "-c", "print('ok')"])
    state = collect(repo)
    requirements = RepositoryRequirements.from_json({"allowed_paths": ["src.py"],
                                                       "required_changed_paths": ["src.py"],
                                                           "required_test_labels": ["smoke"],
                                                           "allowed_argument_keys": [],
                                                           "forbid_secret_like_content": True})
    intent = parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                    "arguments": {}, "policy_version": policy_version(REPOSITORY_POLICY),
                    "requirements_sha256": requirements.sha256,
                    "repository_revision": state.revision, "state_version": state.state_version,
                    "evidence": [*[item.to_json() for item in state.evidence],
                                 receipt.evidence().to_json()]})
    msg = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": "check_repository_change", "arguments": {
            "root": str(repo), "intent": intent.to_json(),
            "test_receipts": [receipt.to_json()]}}}    # no requirements: the sidecar's
    reply = json.loads(handle(msg, REPOSITORY_POLICY, False) or "")
    outcome = json.loads(reply["result"]["content"][0]["text"])
    assert outcome["authorized"]
    assert outcome["policy"]["decision"] == "permitted"
    assert outcome["contract"]["status"] == "satisfied" and not reply["result"]["isError"]


def test_repository_change_rejects_a_weaker_agent_supplied_contract(tmp_path: Path) -> None:
    from openverifiers.agent_intent import parse
    from openverifiers.mcp_gate import handle, policy_version
    from openverifiers.repo_evidence import collect
    from openverifiers.repo_requirements import RepositoryRequirements, requirements_for_policy

    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (("init", "-q"), ("config", "user.email", "test@example.com"),
                 ("config", "user.name", "Test")):
        subprocess.run(["git", "-C", str(repo), *args], check=True)
    (repo / "README.md").write_text("base\n")
    subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
    (repo / "src.py").write_text("answer = 42\n")
    state = collect(repo)
    provisional = parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                         "arguments": {}, "repository_revision": state.revision,
                         "state_version": state.state_version,
                         "policy_version": policy_version(REPOSITORY_POLICY),
                         "requirements_sha256": "0" * 64,
                         "evidence": [item.to_json() for item in state.evidence]})
    required = requirements_for_policy(REPOSITORY_POLICY, provisional)
    intent = parse({**provisional.to_json(), "requirements_sha256": required.sha256})
    weaker = RepositoryRequirements.from_json({"allowed_paths": ["src.py"]})
    msg = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {
        "name": "check_repository_change", "arguments": {
            "root": str(repo), "intent": intent.to_json(), "requirements": weaker.to_json()}}}
    reply = json.loads(handle(msg, REPOSITORY_POLICY, False) or "")
    assert reply["error"]["code"] == -32602
    assert "do not match the policy contract" in reply["error"]["message"]


def test_authorization_requires_both_policy_and_repository_contract(tmp_path: Path) -> None:
    from openverifiers.agent_intent import parse
    from openverifiers.mcp_gate import authorize_repository_change, policy_version
    from openverifiers.repo_evidence import collect
    from openverifiers.repo_requirements import requirements_for_policy
    from openverifiers.repo_test_receipt import run

    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (("init", "-q"), ("config", "user.email", "test@example.com"),
                 ("config", "user.name", "Test")):
        subprocess.run(["git", "-C", str(repo), *args], check=True)
    (repo / "README.md").write_text("base\n")
    subprocess.run(["git", "-C", str(repo), "add", "README.md"], check=True)
    subprocess.run(["git", "-C", str(repo), "commit", "-qm", "base"], check=True)
    (repo / "src.py").write_text("answer = 42\n")
    receipt = run(repo, "smoke", [sys.executable, "-c", "print('ok')"])
    state = collect(repo)
    provisional = parse({"actor": "agent", "tool": "open_pr", "target": "feature",
                         "arguments": {}, "policy_version": policy_version(REPOSITORY_POLICY),
                         "requirements_sha256": "0" * 64, "repository_revision": state.revision,
                         "state_version": state.state_version,
                         "evidence": [*[item.to_json() for item in state.evidence],
                                      receipt.evidence().to_json()]})
    required = requirements_for_policy(REPOSITORY_POLICY, provisional)
    intent = parse({**provisional.to_json(), "requirements_sha256": required.sha256})
    outcome = authorize_repository_change(REPOSITORY_POLICY, repo, intent, (receipt,))
    assert outcome["authorized"]
    stale = parse({**intent.to_json(), "state_version": "git:" + "0" * 64})
    rejected = authorize_repository_change(REPOSITORY_POLICY, repo, stale, (receipt,))
    assert not rejected["authorized"]


def test_policy_version_includes_its_repository_contract_profile(tmp_path: Path) -> None:
    from openverifiers.mcp_gate import policy_version

    policy = tmp_path / "policy.ov"
    policy.write_text("package profile_probe\n")
    profile = policy.with_suffix(".requirements.json")
    profile.write_text(json.dumps({"version": 1, "contracts": []}))
    first = policy_version(policy)
    profile.write_text(json.dumps({"version": 1, "contracts": [{
        "tool": "open_pr", "target": "feature", "requirements": {}}]}))
    assert policy_version(policy) != first
