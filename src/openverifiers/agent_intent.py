"""Immutable identities for proposed agent actions.

Policy evaluation is meaningful only for one exact request. This module
canonicalizes that request before any policy gate sees it. It does not verify
the underlying evidence or execute the action; those are separate adapters.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

VERSION = 1


class IntentError(ValueError):
    """A caller omitted information needed to identify an action exactly."""


def _canonical(value: object) -> str:
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise IntentError("intent values must be finite JSON") from exc


def _text(name: str, value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise IntentError(f"{name} must be a non-empty string")
    return value


def _sha256(name: str, value: object) -> str:
    text = _text(name, value)
    if len(text) != 64 or any(ch not in "0123456789abcdef" for ch in text):
        raise IntentError(f"{name} must be a lowercase SHA-256 digest")
    return text


@dataclass(frozen=True)
class EvidenceRef:
    """A content-addressed item supplied to the policy decision."""

    kind: str
    identifier: str
    sha256: str

    @classmethod
    def from_json(cls, value: object) -> EvidenceRef:
        if not isinstance(value, dict):
            raise IntentError("evidence must be objects")
        return cls(_text("evidence.kind", value.get("kind")),
                   _text("evidence.identifier", value.get("identifier")),
                   _sha256("evidence.sha256", value.get("sha256")))

    def to_json(self) -> dict[str, str]:
        return {"kind": self.kind, "identifier": self.identifier, "sha256": self.sha256}


@dataclass(frozen=True)
class ActionIntent:
    """The complete identity of a proposed action, before dispatch."""

    actor: str
    tool: str
    target: str
    arguments_json: str
    repository_revision: str
    state_version: str
    policy_version: str
    requirements_sha256: str | None
    evidence: tuple[EvidenceRef, ...]

    @classmethod
    def from_json(cls, value: object) -> ActionIntent:
        if not isinstance(value, dict):
            raise IntentError("intent must be an object")
        arguments = value.get("arguments")
        if not isinstance(arguments, dict):
            raise IntentError("arguments must be a JSON object")
        raw_evidence = value.get("evidence")
        if not isinstance(raw_evidence, list) or not raw_evidence:
            raise IntentError("evidence must contain at least one content-addressed item")
        evidence = tuple(EvidenceRef.from_json(item) for item in raw_evidence)
        if len({(item.kind, item.identifier) for item in evidence}) != len(evidence):
            raise IntentError("evidence identifiers must be unique within a kind")
        raw_requirements = value.get("requirements_sha256")
        if raw_requirements is not None:
            raw_requirements = _sha256("requirements_sha256", raw_requirements)
        return cls(
            _text("actor", value.get("actor")),
            _text("tool", value.get("tool")),
            _text("target", value.get("target")),
            _canonical(arguments),
            _text("repository_revision", value.get("repository_revision")),
            _text("state_version", value.get("state_version")),
            _text("policy_version", value.get("policy_version")),
            raw_requirements,
            evidence,
        )

    def to_json(self) -> dict[str, object]:
        return {
            "version": VERSION,
            "actor": self.actor,
            "tool": self.tool,
            "target": self.target,
            "arguments": json.loads(self.arguments_json),
            "repository_revision": self.repository_revision,
            "state_version": self.state_version,
            "policy_version": self.policy_version,
            "requirements_sha256": self.requirements_sha256,
            "evidence": [item.to_json() for item in self.evidence],
        }

    @property
    def sha256(self) -> str:
        return hashlib.sha256(_canonical(self.to_json()).encode()).hexdigest()


def parse(value: object) -> ActionIntent:
    """Parse an untrusted JSON-like action request into its immutable identity."""
    return ActionIntent.from_json(value)
