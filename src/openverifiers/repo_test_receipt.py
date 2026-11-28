"""Content-addressed receipts for a repository test command.

This adapter deliberately executes an argv list, never a shell string. It
records the exact command, before/after Git state, result code and hashes of
captured output. A receipt passes only when the command succeeds and the
repository's action-relevant state did not change while it ran.

It is an honesty/reproducibility adapter, not a sandbox: the command remains
code supplied by the repository operator. A credential-owning executor still
needs to constrain which commands it will run.
"""

from __future__ import annotations

import hashlib
import json
import subprocess
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from .agent_intent import EvidenceRef
from .repo_evidence import collect


class TestReceiptError(ValueError):
    """A test request cannot be represented as a reproducible receipt."""

    __test__ = False


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _digest(value: object) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def _bytes_digest(value: bytes | None) -> str:
    return hashlib.sha256(value or b"").hexdigest()


def _sha256(name: str, value: object) -> str:
    if not isinstance(value, str) or len(value) != 64 \
            or any(char not in "0123456789abcdef" for char in value):
        raise TestReceiptError(f"{name} must be a lowercase SHA-256 digest")
    return value


def _argv(value: Sequence[str]) -> tuple[str, ...]:
    if not value or any(not isinstance(part, str) or not part or "\x00" in part for part in value):
        raise TestReceiptError("test argv must contain non-empty strings without NUL bytes")
    return tuple(value)


@dataclass(frozen=True)
class TestReceipt:
    """One command result bound to one unchanged repository state."""

    __test__ = False

    label: str
    argv: tuple[str, ...]
    state_before: str
    state_after: str
    exit_code: int | None
    timed_out: bool
    runner_error: str
    stdout_sha256: str
    stderr_sha256: str
    elapsed_ms: int

    @classmethod
    def from_json(cls, value: object) -> TestReceipt:
        """Parse a receipt from a trusted runner's serialized output.

        Parsing establishes only its shape and content identity. An MCP caller
        must receive this data from an approved test runner or executor; a
        detached JSON object does not authenticate who ran the command.
        """
        if not isinstance(value, dict):
            raise TestReceiptError("test receipt must be an object")
        label = value.get("label")
        argv = value.get("argv")
        state_before = value.get("state_before")
        state_after = value.get("state_after")
        exit_code = value.get("exit_code")
        timed_out = value.get("timed_out")
        runner_error = value.get("runner_error")
        elapsed_ms = value.get("elapsed_ms")
        if not isinstance(label, str) or not label.strip():
            raise TestReceiptError("test receipt label must be a non-empty string")
        if not isinstance(argv, list) or any(not isinstance(part, str) for part in argv):
            raise TestReceiptError("test receipt argv must be a list of strings")
        if not isinstance(state_before, str) or not isinstance(state_after, str):
            raise TestReceiptError("test receipt state versions must be strings")
        if exit_code is not None and (not isinstance(exit_code, int)
                                      or isinstance(exit_code, bool)):
            raise TestReceiptError("test receipt exit_code must be an integer or null")
        if not isinstance(timed_out, bool) or not isinstance(runner_error, str):
            raise TestReceiptError("test receipt timed_out and runner_error have invalid types")
        if not isinstance(elapsed_ms, int) or isinstance(elapsed_ms, bool) or elapsed_ms < 0:
            raise TestReceiptError("test receipt elapsed_ms must be a non-negative integer")
        stdout_sha256 = _sha256("test receipt stdout_sha256", value.get("stdout_sha256"))
        stderr_sha256 = _sha256("test receipt stderr_sha256", value.get("stderr_sha256"))
        receipt = cls(label, _argv(argv), state_before, state_after, exit_code, timed_out,
                      runner_error, stdout_sha256, stderr_sha256, elapsed_ms)
        claimed = value.get("passed")
        if claimed is not None and claimed is not receipt.passed:
            raise TestReceiptError("test receipt passed flag does not match its fields")
        return receipt

    @property
    def stable(self) -> bool:
        return self.state_before == self.state_after

    @property
    def passed(self) -> bool:
        return self.exit_code == 0 and not self.timed_out and not self.runner_error and self.stable

    def to_json(self) -> dict[str, object]:
        return {"label": self.label, "argv": list(self.argv), "state_before": self.state_before,
                "state_after": self.state_after, "exit_code": self.exit_code,
                "timed_out": self.timed_out, "runner_error": self.runner_error,
                "stdout_sha256": self.stdout_sha256, "stderr_sha256": self.stderr_sha256,
                "elapsed_ms": self.elapsed_ms, "passed": self.passed}

    @property
    def sha256(self) -> str:
        return _digest(self.to_json())

    def evidence(self) -> EvidenceRef:
        """The exact evidence reference required in a bound action intent."""
        return EvidenceRef("test_receipt", self.label, self.sha256)


def run(root: str | Path, label: str, argv: Sequence[str], *,
        timeout_seconds: float = 300.0) -> TestReceipt:
    """Run one command from ``root`` and return its state-bound receipt.

    The caller must retain the receipt and include ``receipt.evidence()`` in
    the subsequent action intent. The command is not retried: retries are a
    distinct effect and deserve a distinct receipt.
    """
    if not isinstance(label, str) or not label.strip():
        raise TestReceiptError("test label must be a non-empty string")
    if timeout_seconds <= 0:
        raise TestReceiptError("test timeout must be positive")
    command = _argv(argv)
    before = collect(root)
    started = time.monotonic_ns()
    code: int | None = None
    timed_out = False
    runner_error = ""
    stdout = stderr = b""
    try:
        proc = subprocess.run(command, cwd=before.root, capture_output=True, check=False,
                              timeout=timeout_seconds)
        code, stdout, stderr = proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        stdout = exc.stdout if isinstance(exc.stdout, bytes) else b""
        stderr = exc.stderr if isinstance(exc.stderr, bytes) else b""
    except OSError as exc:
        runner_error = str(exc)
    elapsed_ms = (time.monotonic_ns() - started) // 1_000_000
    after = collect(root)
    return TestReceipt(label, command, before.state_version, after.state_version, code, timed_out,
                       runner_error, _bytes_digest(stdout), _bytes_digest(stderr), elapsed_ms)
