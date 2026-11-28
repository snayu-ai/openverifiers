"""The tool-call gate over MCP (C5): an agent asks before it calls a tool.

    python -m openverifiers.mcp_gate POLICY.ov [--drafts]

A Model Context Protocol server on stdio (JSON-RPC 2.0, one message per line),
standard library only. It offers ``check_tool_call(tool, target)``,
``check_bound_tool_call(intent)`` and a read-only repository contract check.
The first two are decided by the OV policy package
POLICY.ov (which imports ``agent.workflow`` and states ``forbidden(t, x)``,
``needs_approval(t)``):

- ``refused``: the call is forbidden;
- ``needs_human``: it needs a human's approval first;
- ``permitted``: neither;
- ``unknown``: the policy does not decide it (an error, or names it cannot read).

A tool or target the policy does not name is never permitted by default: the
answer is ``needs_human`` (with no kernel verdict, so no trust is claimed).

Every decision is a verdict of the kernel (trust ``{kernel}``) on the scenario
"this one call is requested", with the policy's facts and rules. The server
never runs the tool; it only answers.

Untrusted glue: the verdicts are the kernel's.
"""

from __future__ import annotations

import json
import re
import sys
from collections.abc import Iterator, Sequence
from hashlib import sha256
from pathlib import Path
from typing import Any, TextIO

from .agent_intent import ActionIntent, IntentError, parse
from .lang.check import load
from .lang.errors import OVError
from .objects.engine import Settings
from .repo_evidence import EvidenceError
from .repo_requirements import (
    RepositoryRequirements,
    RequirementError,
    policy_requirements_path,
    requirements_for_policy,
)
from .repo_requirements import check as check_repository
from .repo_test_receipt import TestReceipt, TestReceiptError
from .runner import run_file

PROTOCOL = "2024-11-05"
_NAME = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")
TOOL = {
    "name": "check_tool_call",
    "description": "Ask OpenVerifiers whether a tool call is allowed by the policy before "
                   "making it. Returns refused, needs_human or permitted, with the trust base.",
    "inputSchema": {"type": "object", "required": ["tool", "target"], "properties": {
        "tool": {"type": "string", "description": "the tool, as named in the policy"},
        "target": {"type": "string", "description": "what it acts on, as named in the policy"},
    }},
}


BOUND_TOOL = {
    "name": "check_bound_tool_call",
    "description": "Check one exact, content-addressed action request. The returned intent "
                   "digest must be bound by the executor before dispatch.",
    "inputSchema": {"type": "object", "required": ["intent"], "properties": {
        "intent": {"type": "object", "required": [
            "actor", "tool", "target", "arguments", "repository_revision", "state_version",
            "policy_version", "evidence"], "properties": {
                "actor": {"type": "string"}, "tool": {"type": "string"},
                "target": {"type": "string"}, "arguments": {"type": "object"},
                "repository_revision": {"type": "string"}, "state_version": {"type": "string"},
                "policy_version": {"type": "string"}, "requirements_sha256": {"type": "string"},
                "evidence": {"type": "array"},
            }},
    }},
}


REPOSITORY_CHANGE_TOOL = {
    "name": "check_repository_change",
    "description": "Re-collect a repository state and check its exact bound intent against "
                   "the policy-owned path and evidence requirements. This does not execute an "
                   "action.",
    "inputSchema": {"type": "object", "required": ["root", "intent"],
                    "properties": {"root": {"type": "string"},
                                   "intent": {"type": "object"},
                                   "requirements": {"type": "object", "description":
                                       "optional legacy echo; must exactly equal the policy "
                                       "profile"},
                                   "test_receipts": {"type": "array"}}},
}


FILES_TOOL = {
    "name": "check_files",
    "description": "Run the OpenVerifiers commit gate on OV files: each must load and its "
                   "expectations, theorems and classes must hold.",
    "inputSchema": {"type": "object", "required": ["paths"], "properties": {
        "paths": {"type": "array", "items": {"type": "string"}}}},
}


def policy_version(policy: Path) -> str:
    """Content-address the policy and every OV package it imports.

    A policy's meaning is its transitive source closure, not the version label
    in its package declaration.  The digest deliberately records paths as well
    as source bytes: replacing one imported source with another is material.
    """
    env = load(policy)
    rows = [{"path": path, "sha256": sha256(text.encode()).hexdigest()}
            for path, text in sorted(env.sources().items())]
    requirements = policy_requirements_path(policy)
    if requirements.is_file():
        rows.append({"path": str(requirements.resolve()),
                     "sha256": sha256(requirements.read_bytes()).hexdigest()})
    encoded = json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()
    return "ovsrc:" + sha256(encoded).hexdigest()


def decide(policy: Path, tool: str, target: str, drafts: bool = False) -> dict[str, Any]:
    """The policy's verdict on one requested call."""
    if not (_NAME.match(tool) and _NAME.match(target)):
        return {"decision": "unknown", "why": "names must be lowercase identifiers"}
    text = policy.read_text()
    m = re.search(r"^\s*package\s+([\w.]+)", text, re.M)
    if m is None:
        return {"decision": "unknown", "why": "the policy file declares no package"}
    pkg = m.group(1)
    known = set(re.findall(r"\b(\w+)\b", text))
    unnamed = [n for n in (tool, target) if n not in known]
    if unnamed:
        return {"decision": "needs_human", "trust": [],
                "why": f"{', '.join(unnamed)} not named by the policy; ask a human"}
    decls = ""
    source = (f"package gate_request\nimport {pkg}\nscenario gate uses {pkg} {{\n{decls}"
              f"  fact request({tool}, {target})\n  query PROVE refused({tool}, {target})\n"
              f"  query PROVE needs_human({tool}, {target})\n"
              f"  query PROVE permitted({tool}, {target})\n}}\n")
    path = policy.parent / "__gate_request__.ov"
    try:
        res = run_file(path, source=source, files={str(path)},
                       settings=Settings(drafts=drafts))
    except OVError as e:
        return {"decision": "unknown", "why": "; ".join(d.message for d in e.diagnostics)}
    for a, name in zip(res.answers, ("refused", "needs_human", "permitted"), strict=True):
        if a.verdict == "PROVEN":
            draft = [pkg] if "drafts" in policy.resolve().parts else []   # an unapproved policy
            return {"decision": name, "trust": sorted(a.trust_base),
                    "provisional": sorted({*res.draft_packages, *draft})}
    return {"decision": "unknown", "why": "the policy decides nothing for this call"}


def decide_intent(policy: Path, intent: ActionIntent, drafts: bool = False) -> dict[str, Any]:
    """Return a name-policy decision bound to the complete request identity.

    The current policy language decides tool and target names. The digest stops
    an executor from reusing that decision after any request field changes;
    evidence verification and dispatch remain separate adapters.
    """
    try:
        actual = policy_version(policy)
    except OVError as exc:
        return {"decision": "unknown", "why": "; ".join(d.message for d in exc.diagnostics),
                "intent_sha256": intent.sha256}
    if intent.policy_version != actual:
        return {"decision": "unknown", "why": "intent policy version does not match policy source",
                "intent_sha256": intent.sha256, "policy_version": actual}
    return {**decide(policy, intent.tool, intent.target, drafts), "intent_sha256": intent.sha256,
            "policy_version": actual}


def authorize_repository_change(policy: Path, root: str | Path, intent: ActionIntent,
                                test_receipts: tuple[TestReceipt, ...] = (),
                                drafts: bool = False) -> dict[str, Any]:
    """One fail-closed gate for the exact policy and live repository state.

    This deliberately returns an authorization receipt rather than dispatching
    anything. A credential-owning executor must consume ``authorized`` and the
    returned intent digest without substituting a different request.
    """
    requirements = requirements_for_policy(policy, intent)
    contract = check_repository(root, intent, requirements, test_receipts).to_json()
    decision = decide_intent(policy, intent, drafts)
    authorized = decision["decision"] == "permitted" and contract["status"] == "satisfied"
    return {"authorized": authorized, "policy": decision, "contract": contract}


def _reply(id_: Any, result: Any = None, error: dict[str, Any] | None = None) -> str:
    msg: dict[str, Any] = {"jsonrpc": "2.0", "id": id_}
    msg["error" if error else "result"] = error or result
    return json.dumps(msg)


def handle(msg: dict[str, Any], policy: Path, drafts: bool) -> str | None:
    method, id_ = msg.get("method"), msg.get("id")
    if id_ is None:                                   # a notification: no reply
        return None
    if method == "initialize":
        return _reply(id_, {"protocolVersion": PROTOCOL, "capabilities": {"tools": {}},
                            "serverInfo": {"name": "openverifiers-gate", "version": "0.1"}})
    if method == "tools/list":
        return _reply(id_, {"tools": [TOOL, BOUND_TOOL, REPOSITORY_CHANGE_TOOL, FILES_TOOL]})
    if method == "tools/call":
        params = msg.get("params") or {}
        args = params.get("arguments") or {}
        if params.get("name") == FILES_TOOL["name"]:
            from .gate import check_file
            rows = [check_file(Path(str(p)), drafts) for p in args.get("paths") or []]
            return _reply(id_, {"content": [{"type": "text", "text": json.dumps(
                {"ok": all(ok for ok, _ in rows), "files": [line for _, line in rows]})}],
                "isError": not all(ok for ok, _ in rows)})
        if params.get("name") == BOUND_TOOL["name"]:
            try:
                intent = parse(args.get("intent"))
            except IntentError as exc:
                return _reply(id_, error={"code": -32602, "message": str(exc)})
            out = decide_intent(policy, intent, drafts)
            return _reply(id_, {"content": [{"type": "text", "text": json.dumps(out)}],
                                "isError": out["decision"] == "unknown"})
        if params.get("name") == REPOSITORY_CHANGE_TOOL["name"]:
            root = args.get("root")
            if not isinstance(root, str) or not Path(root).is_absolute():
                return _reply(id_, error={"code": -32602,
                                          "message": "root must be an absolute repository path"})
            try:
                intent = parse(args.get("intent"))
                requirements = requirements_for_policy(policy, intent)
                supplied_requirements = args.get("requirements")
                if supplied_requirements is not None:
                    supplied = RepositoryRequirements.from_json(supplied_requirements)
                    if supplied.sha256 != requirements.sha256:
                        raise RequirementError(
                            "supplied requirements do not match the policy contract")
                raw_receipts = args.get("test_receipts", [])
                if not isinstance(raw_receipts, list):
                    raise TestReceiptError("test_receipts must be an array")
                receipts = tuple(TestReceipt.from_json(item) for item in raw_receipts)
                outcome = authorize_repository_change(policy, root, intent, receipts, drafts)
            except (EvidenceError, IntentError, RequirementError, TestReceiptError) as exc:
                return _reply(id_, error={"code": -32602, "message": str(exc)})
            return _reply(id_, {"content": [{"type": "text", "text": json.dumps(outcome)}],
                                "isError": not outcome["authorized"]})
        if params.get("name") != TOOL["name"]:
            return _reply(id_, error={"code": -32602, "message": "unknown tool"})
        out = decide(policy, str(args.get("tool", "")), str(args.get("target", "")), drafts)
        return _reply(id_, {"content": [{"type": "text", "text": json.dumps(out)}],
                            "isError": out["decision"] == "unknown"})
    if method == "ping":
        return _reply(id_, {})
    return _reply(id_, error={"code": -32601, "message": f"unknown method {method}"})


def serve(policy: Path, drafts: bool, inp: TextIO, out: TextIO) -> None:
    for line in _lines(inp):
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            out.write(_reply(None, error={"code": -32700, "message": "parse error"}) + "\n")
            out.flush()
            continue
        r = handle(msg, policy, drafts)
        if r is not None:
            out.write(r + "\n")
            out.flush()


def _lines(inp: TextIO) -> Iterator[str]:
    for line in inp:
        if line.strip():
            yield line


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    pos = [a for a in args if not a.startswith("--")]
    if len(pos) != 1:
        print(__doc__.strip(), file=sys.stderr)
        return 2
    serve(Path(pos[0]).resolve(), "--drafts" in args, sys.stdin, sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
