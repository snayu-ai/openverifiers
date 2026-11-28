"""Check a proposed repository change against a small, explicit contract.

This is the first repository-change adapter, not a remote executor.  It
re-collects the live Git state, binds it to an :class:`ActionIntent`, and
checks path and evidence requirements.  A satisfied result means only that the
named, machine-checkable contract holds for this exact repository state; it
does *not* establish that a test log is truthful or that an external action
occurred.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING

from .agent_intent import ActionIntent
from .repo_adapters import EXTENSIONS, detect
from .repo_evidence import RepositoryEvidence, collect
from .repo_secret_scan import violations as secret_scan_violations

if TYPE_CHECKING:
    from .repo_test_receipt import TestReceipt


class RequirementError(ValueError):
    """A repository-change contract is ambiguous or malformed."""


_ACTION_NAME = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")


def _canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _paths(name: str, value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise RequirementError(f"{name} must be a list of repository-relative paths")
    out: list[str] = []
    for item in value:
        path = PurePosixPath(item)
        if (not item or path.is_absolute() or "." in path.parts or ".." in path.parts
                or str(path) in ("", ".")):
            raise RequirementError(f"{name} contains an invalid repository-relative path")
        normalized = path.as_posix()
        if normalized in out:
            raise RequirementError(f"{name} must not repeat a path")
        out.append(normalized)
    return tuple(out)


def _branches(value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not item for item in value):
        raise RequirementError("allowed_branches must be a list of non-empty branch names")
    if len(set(value)) != len(value):
        raise RequirementError("allowed_branches must not repeat a branch")
    return tuple(value)


def _actors(value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not item for item in value):
        raise RequirementError("allowed_actors must be a list of non-empty actor names")
    if len(set(value)) != len(value):
        raise RequirementError("allowed_actors must not repeat an actor")
    return tuple(value)


def _kinds(value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not item for item in value):
        raise RequirementError("required_evidence_kinds must be a list of non-empty strings")
    if len(set(value)) != len(value):
        raise RequirementError("required_evidence_kinds must not repeat a kind")
    return tuple(value)


def _labels(value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not item for item in value):
        raise RequirementError("required_test_labels must be a list of non-empty strings")
    if len(set(value)) != len(value):
        raise RequirementError("required_test_labels must not repeat a label")
    return tuple(value)


def _commands(value: object) -> tuple[tuple[str, tuple[str, ...]], ...]:
    """Policy-owned exact argv requirements, keyed by receipt label."""
    if not isinstance(value, dict) or any(not isinstance(label, str) or not label
                                          for label in value):
        raise RequirementError("required_test_commands must map non-empty labels to argv lists")
    out: list[tuple[str, tuple[str, ...]]] = []
    for label, raw_argv in sorted(value.items()):
        if (not isinstance(raw_argv, list) or not raw_argv
                or any(not isinstance(part, str) or not part or "\x00" in part
                       for part in raw_argv)):
            raise RequirementError("required_test_commands values must be non-empty argv lists")
        out.append((label, tuple(raw_argv)))
    return tuple(out)


def _adapter_labels(value: object) -> tuple[tuple[str, tuple[str, ...]], ...]:
    if not isinstance(value, dict):
        raise RequirementError("required_adapter_test_labels must map adapters to test labels")
    unknown = sorted(set(value) - set(EXTENSIONS))
    if unknown:
        raise RequirementError(f"unknown repository adapter(s): {', '.join(unknown)}")
    out: list[tuple[str, tuple[str, ...]]] = []
    for adapter, raw_labels in sorted(value.items()):
        labels = _labels(raw_labels)
        if not labels:
            raise RequirementError("required_adapter_test_labels values must not be empty")
        out.append((adapter, labels))
    return tuple(out)


def _argument_keys(value: object) -> tuple[str, ...]:
    if not isinstance(value, list) or any(not isinstance(item, str) or not item for item in value):
        raise RequirementError("allowed_argument_keys must be a list of non-empty strings")
    if len(set(value)) != len(value):
        raise RequirementError("allowed_argument_keys must not repeat a key")
    return tuple(value)


def _required_arguments(value: object) -> str:
    if (not isinstance(value, dict)
            or any(not isinstance(key, str) or not key for key in value)):
        raise RequirementError("required_arguments must be an object with non-empty string keys")
    try:
        return _canonical(value)
    except (TypeError, ValueError) as exc:
        raise RequirementError("required_arguments must contain finite JSON values") from exc


def _under(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


@dataclass(frozen=True)
class RepositoryRequirements:
    """The exact, declarative restrictions for one repository-change request."""

    allowed_paths: tuple[str, ...] = ()
    allowed_branches: tuple[str, ...] = ()
    allowed_actors: tuple[str, ...] = ()
    forbidden_paths: tuple[str, ...] = ()
    required_changed_paths: tuple[str, ...] = ()
    required_evidence_kinds: tuple[str, ...] = ()
    required_test_labels: tuple[str, ...] = ()
    required_test_commands: tuple[tuple[str, tuple[str, ...]], ...] = ()
    required_adapter_test_labels: tuple[tuple[str, tuple[str, ...]], ...] = ()
    # None means the policy did not constrain keys; () means it explicitly
    # forbids every action argument.
    allowed_argument_keys: tuple[str, ...] | None = None
    required_arguments_json: str = "{}"
    forbid_secret_like_content: bool = False
    require_changes: bool = True

    @classmethod
    def from_json(cls, value: object) -> RepositoryRequirements:
        if not isinstance(value, dict):
            raise RequirementError("repository requirements must be an object")
        known = {"allowed_paths", "allowed_branches", "allowed_actors", "forbidden_paths",
                 "required_changed_paths",
                 "required_evidence_kinds", "required_test_labels", "required_test_commands",
                 "required_adapter_test_labels", "allowed_argument_keys", "required_arguments",
                 "forbid_secret_like_content", "require_changes"}
        unknown = sorted(set(value) - known)
        if unknown:
            raise RequirementError(f"unknown repository requirement field(s): {', '.join(unknown)}")
        require_changes = value.get("require_changes", True)
        if not isinstance(require_changes, bool):
            raise RequirementError("require_changes must be a boolean")
        forbid_secret_like_content = value.get("forbid_secret_like_content", False)
        if not isinstance(forbid_secret_like_content, bool):
            raise RequirementError("forbid_secret_like_content must be a boolean")
        return cls(
            _paths("allowed_paths", value.get("allowed_paths", [])),
            _branches(value.get("allowed_branches", [])),
            _actors(value.get("allowed_actors", [])),
            _paths("forbidden_paths", value.get("forbidden_paths", [])),
            _paths("required_changed_paths", value.get("required_changed_paths", [])),
            _kinds(value.get("required_evidence_kinds", [])),
            _labels(value.get("required_test_labels", [])),
            _commands(value.get("required_test_commands", {})),
            _adapter_labels(value.get("required_adapter_test_labels", {})),
            (_argument_keys(value["allowed_argument_keys"])
             if "allowed_argument_keys" in value else None),
            _required_arguments(value.get("required_arguments", {})),
            forbid_secret_like_content,
            require_changes,
        )

    def to_json(self) -> dict[str, object]:
        out: dict[str, object] = {
            "allowed_paths": list(self.allowed_paths),
            "allowed_branches": list(self.allowed_branches),
            "allowed_actors": list(self.allowed_actors),
            "forbidden_paths": list(self.forbidden_paths),
            "required_changed_paths": list(self.required_changed_paths),
            "required_evidence_kinds": list(self.required_evidence_kinds),
            "required_test_labels": list(self.required_test_labels),
            "required_test_commands": {
                label: list(argv) for label, argv in self.required_test_commands},
            "required_adapter_test_labels": {
                adapter: list(labels) for adapter, labels in self.required_adapter_test_labels},
            "required_arguments": json.loads(self.required_arguments_json),
            "forbid_secret_like_content": self.forbid_secret_like_content,
            "require_changes": self.require_changes}
        if self.allowed_argument_keys is not None:
            out["allowed_argument_keys"] = list(self.allowed_argument_keys)
        return out

    @property
    def sha256(self) -> str:
        return hashlib.sha256(_canonical(self.to_json()).encode()).hexdigest()


@dataclass(frozen=True)
class RepositoryRequirementPolicy:
    """Policy-owned repository contracts, selected by tool and target.

    The OV package decides *whether* an action is allowed; this profile fixes
    the exact machine-checkable obligations for that repository action. Keeping
    it next to the policy makes the contract reviewable and content-addressable
    with that policy, rather than something an agent may weaken per request.
    """

    contracts: tuple[tuple[str, str, RepositoryRequirements], ...]

    @classmethod
    def from_json(cls, value: object) -> RepositoryRequirementPolicy:
        if not isinstance(value, dict):
            raise RequirementError("repository requirement policy must be an object")
        if set(value) != {"version", "contracts"}:
            raise RequirementError("repository requirement policy needs only version and contracts")
        if value["version"] != 1:
            raise RequirementError("unsupported repository requirement policy version")
        rows = value["contracts"]
        if not isinstance(rows, list):
            raise RequirementError("repository requirement policy contracts must be a list")
        out: list[tuple[str, str, RepositoryRequirements]] = []
        for row in rows:
            if not isinstance(row, dict) or set(row) != {"tool", "target", "requirements"}:
                raise RequirementError(
                    "each repository policy contract needs tool, target and requirements")
            tool, target = row["tool"], row["target"]
            if not isinstance(tool, str) or not _ACTION_NAME.fullmatch(tool):
                raise RequirementError("repository policy tool must be a lowercase identifier")
            if not isinstance(target, str) or not _ACTION_NAME.fullmatch(target):
                raise RequirementError("repository policy target must be a lowercase identifier")
            if any((tool, target) == pair[:2] for pair in out):
                raise RequirementError("repository policy must not repeat a tool and target")
            out.append((tool, target, RepositoryRequirements.from_json(row["requirements"])))
        return cls(tuple(out))

    @classmethod
    def from_file(cls, path: str | Path) -> RepositoryRequirementPolicy:
        source = Path(path)
        try:
            value = json.loads(source.read_text())
        except OSError as exc:
            raise RequirementError(f"cannot read repository requirement policy: {source}") from exc
        except json.JSONDecodeError as exc:
            raise RequirementError(f"invalid repository requirement policy JSON: {source}") from exc
        return cls.from_json(value)

    def for_action(self, tool: str, target: str) -> RepositoryRequirements:
        for candidate_tool, candidate_target, requirements in self.contracts:
            if (candidate_tool, candidate_target) == (tool, target):
                return requirements
        raise RequirementError(f"repository policy has no contract for {tool} {target}")


def policy_requirements_path(policy: str | Path) -> Path:
    """The checked-in contract profile belonging to one OV policy file."""
    return Path(policy).with_suffix(".requirements.json")


def requirements_for_policy(policy: str | Path, intent: ActionIntent) -> RepositoryRequirements:
    """Resolve the policy-owned contract for this exact action request."""
    return RepositoryRequirementPolicy.from_file(policy_requirements_path(policy)).for_action(
        intent.tool, intent.target)


@dataclass(frozen=True)
class ChecklistItem:
    """One named machine-checkable repository obligation and its result."""

    name: str
    status: str
    violations: tuple[str, ...] = ()

    def to_json(self) -> dict[str, object]:
        return {"name": self.name, "status": self.status, "violations": list(self.violations)}


def _checklist(requirements: RepositoryRequirements, state: RepositoryEvidence,
               test_receipts: tuple[TestReceipt, ...], violations: tuple[str, ...]) \
        -> tuple[ChecklistItem, ...]:
    """Project contract failures into stable, named checklist items.

    The original violation strings remain the authoritative detail. This
    projection only groups them, so callers can present a todo list without
    parsing prose. Every violation appears in exactly one item.
    """
    remaining = list(violations)

    def item(name: str, prefixes: tuple[str, ...]) -> ChecklistItem:
        matched = tuple(v for v in remaining if v.startswith(prefixes))
        for violation in matched:
            remaining.remove(violation)
        return ChecklistItem(name, "satisfied" if not matched else "unsatisfied", matched)

    items = [item("intent_binding", ("intent repository revision", "intent state version",
                                      "intent requirements digest"))]
    if requirements.allowed_branches:
        items.append(item("allowed_branch", ("repository branch",)))
    if requirements.allowed_actors:
        items.append(item("allowed_actor", ("action actor",)))
    if (requirements.allowed_argument_keys is not None
            or requirements.required_arguments_json != "{}"):
        items.append(item("action_arguments", ("action argument",
                                                "missing required action argument")))
    items.append(item("collector_evidence", ("intent is missing or changes collector evidence",)))
    for kind in requirements.required_evidence_kinds:
        items.append(item(f"evidence_kind:{kind}", (f"missing required evidence kind {kind}",)))
    adapter_requirements = dict(requirements.required_adapter_test_labels)
    labels = tuple(dict.fromkeys([
        *requirements.required_test_labels,
        *(label for label, _ in requirements.required_test_commands),
        *(label for adapter in detect(state.changed_paths)
          for label in adapter_requirements.get(adapter, ())),
    ]))
    if test_receipts:
        items.append(item("test_receipt_labels", ("test receipt labels must be unique",)))
    for label in labels:
        items.append(item(f"test_receipt:{label}", (
            f"missing required test receipt {label}",
            f"test receipt {label} is not bound",
            f"test receipt {label} did not pass",
            f"intent is missing test receipt evidence {label}",
        )))
    for label, _ in requirements.required_test_commands:
        items.append(item(f"test_command:{label}",
                          (f"test receipt {label} command does not match",)))
    if requirements.require_changes:
        items.append(item("changes_present", ("repository has no changes",)))
    if requirements.allowed_paths:
        items.append(item("allowed_paths", ("changed path is outside allowed paths",)))
    if requirements.forbidden_paths:
        items.append(item("forbidden_paths", ("changed path is forbidden",)))
    for path in requirements.required_changed_paths:
        items.append(item(f"changed_path:{path}", (f"required changed path is missing: {path}",)))
    if requirements.forbid_secret_like_content:
        items.append(item("secret_like_content", (
            "secret-like content detected", "cannot inspect changed file",
            "changed file is too large",
            "repository changed while inspecting secret-like content",
        )))
    if remaining:
        items.append(ChecklistItem("contract_integrity", "unsatisfied", tuple(remaining)))
    return tuple(items)


@dataclass(frozen=True)
class RequirementResult:
    """Auditable result for one live repository state and immutable intent."""

    status: str
    requirements_sha256: str
    intent_sha256: str
    state_version: str
    changed_paths: tuple[str, ...]
    detected_adapters: tuple[str, ...]
    violations: tuple[str, ...]
    checklist: tuple[ChecklistItem, ...]

    @property
    def satisfied(self) -> bool:
        return self.status == "satisfied"

    def to_json(self) -> dict[str, object]:
        return {"status": self.status, "requirements_sha256": self.requirements_sha256,
                "intent_sha256": self.intent_sha256, "state_version": self.state_version,
                "changed_paths": list(self.changed_paths),
                "detected_adapters": list(self.detected_adapters),
                "violations": list(self.violations),
                "checklist": [item.to_json() for item in self.checklist]}


def evaluate(intent: ActionIntent, state: RepositoryEvidence,
             requirements: RepositoryRequirements,
             test_receipts: tuple[TestReceipt, ...] = ()) -> RequirementResult:
    """Evaluate a collected state.  ``check`` is safer for production callers.

    This pure form exists so an independently collected, serialized receipt can
    be checked and tested.  It requires all collector evidence to be present in
    the intent exactly; callers cannot replace one Git digest with another.
    """
    violations: list[str] = []
    if intent.repository_revision != state.revision:
        violations.append("intent repository revision does not match collected state")
    if intent.state_version != state.state_version:
        violations.append("intent state version does not match collected state")
    if intent.requirements_sha256 != requirements.sha256:
        violations.append("intent requirements digest does not match contract")
    if requirements.allowed_branches and state.branch not in requirements.allowed_branches:
        violations.append(f"repository branch is not allowed by policy: {state.branch}")
    if requirements.allowed_actors and intent.actor not in requirements.allowed_actors:
        violations.append(f"action actor is not allowed by policy: {intent.actor}")
    arguments = json.loads(intent.arguments_json)
    if requirements.allowed_argument_keys is not None:
        for key in arguments:
            if key not in requirements.allowed_argument_keys:
                violations.append(f"action argument is not allowed by policy: {key}")
    for key, required in json.loads(requirements.required_arguments_json).items():
        if key not in arguments:
            violations.append(f"missing required action argument: {key}")
        elif _canonical(arguments[key]) != _canonical(required):
            violations.append(f"action argument does not match policy requirement: {key}")
    supplied = {(item.kind, item.identifier): item.sha256 for item in intent.evidence}
    for item in state.evidence:
        if supplied.get((item.kind, item.identifier)) != item.sha256:
            violations.append("intent is missing or changes collector evidence "
                              f"{item.kind}:{item.identifier}")
    kinds = {item.kind for item in intent.evidence}
    for kind in requirements.required_evidence_kinds:
        if kind not in kinds:
            violations.append(f"missing required evidence kind {kind}")
    receipts = {receipt.label: receipt for receipt in test_receipts}
    if len(receipts) != len(test_receipts):
        violations.append("test receipt labels must be unique")
    adapters = detect(state.changed_paths)
    adapter_requirements = dict(requirements.required_adapter_test_labels)
    required_labels = tuple(dict.fromkeys([
        *requirements.required_test_labels,
        *(label for label, _ in requirements.required_test_commands),
        *(label for adapter in adapters for label in adapter_requirements.get(adapter, ())),
    ]))
    for label in required_labels:
        receipt = receipts.get(label)
        if receipt is None:
            violations.append(f"missing required test receipt {label}")
            continue
        if (receipt.state_before != state.state_version
                or receipt.state_after != state.state_version):
            violations.append(f"test receipt {label} is not bound to collected state")
        if not receipt.passed:
            violations.append(f"test receipt {label} did not pass on unchanged state")
        evidence = receipt.evidence()
        if supplied.get((evidence.kind, evidence.identifier)) != evidence.sha256:
            violations.append(f"intent is missing test receipt evidence {label}")
    for label, argv in requirements.required_test_commands:
        receipt = receipts.get(label)
        if receipt is not None and receipt.argv != argv:
            violations.append(f"test receipt {label} command does not match policy requirement")
    changed = state.changed_paths
    if requirements.require_changes and not changed:
        violations.append("repository has no changes")
    for path in changed:
        if requirements.allowed_paths and not any(_under(path, prefix)
                                                   for prefix in requirements.allowed_paths):
            violations.append(f"changed path is outside allowed paths: {path}")
        if any(_under(path, prefix) for prefix in requirements.forbidden_paths):
            violations.append(f"changed path is forbidden: {path}")
    for path in requirements.required_changed_paths:
        if path not in changed:
            violations.append(f"required changed path is missing: {path}")
    frozen_violations = tuple(violations)
    return RequirementResult("satisfied" if not frozen_violations else "unsatisfied",
                             requirements.sha256, intent.sha256, state.state_version, changed,
                             adapters, frozen_violations,
                             _checklist(requirements, state, test_receipts, frozen_violations))


def check(root: str | Path, intent: ActionIntent, requirements: RepositoryRequirements,
          test_receipts: tuple[TestReceipt, ...] = ()) -> RequirementResult:
    """Re-collect ``root`` and evaluate it, preventing stale-state approval reuse."""
    state = collect(root)
    result = evaluate(intent, state, requirements, test_receipts)
    if not requirements.forbid_secret_like_content:
        return result
    violations = [*result.violations, *secret_scan_violations(state.root, state.changed_paths)]
    if collect(root).state_version != state.state_version:
        violations.append("repository changed while inspecting secret-like content")
    frozen_violations = tuple(violations)
    return RequirementResult("satisfied" if not frozen_violations else "unsatisfied",
                             result.requirements_sha256, result.intent_sha256, result.state_version,
                             result.changed_paths, result.detected_adapters, frozen_violations,
                             _checklist(requirements, state, test_receipts, frozen_violations))
