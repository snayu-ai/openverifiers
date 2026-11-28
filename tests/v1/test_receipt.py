"""A receipt binds one answer to its source snapshot, roots and checked proof."""

from __future__ import annotations

import json
from pathlib import Path

from openverifiers import sdk
from openverifiers.cli import main

ROOT = Path(__file__).resolve().parents[2]


def test_receipt_is_deterministic_and_names_checked_roots() -> None:
    path = ROOT / "tests/v1/why.ov"
    first, second = sdk.receipts(path), sdk.receipts(path)
    assert first == second
    [proven] = [r for r in first if r["query"]["text"] == "WHY allowed(r1)"]  # type: ignore[index]
    assert proven["query"]["text"] == "WHY allowed(r1)"  # type: ignore[index]
    assert proven["answer"]["trust"] == ["kernel"]  # type: ignore[index]
    assert proven["proof"]["roots"]  # type: ignore[index]
    assert [r["id"] for r in proven["proof"]["rules"]] == ["probe.why.small"]  # type: ignore[index]


def test_unknown_receipt_keeps_missing_facts_without_a_proof() -> None:
    [unknown] = [r for r in sdk.receipts(ROOT / "tests/v1/why.ov")
                 if r["answer"]["verdict"] == "UNKNOWN"]  # type: ignore[index]
    assert unknown["proof"]["steps"] == []  # type: ignore[index]
    assert unknown["answer"]["reason"] == "missing_facts"  # type: ignore[index]
    assert unknown["answer"]["missing"]  # type: ignore[index]


def test_receipt_cli_writes_json(tmp_path: Path, capsys) -> None:  # type: ignore[no-untyped-def]
    out = tmp_path / "receipt.json"
    assert main(["receipt", str(ROOT / "tests/v1/why.ov"), "--out", str(out)]) == 0
    assert capsys.readouterr().out == ""
    rows = json.loads(out.read_text())
    assert len(rows) == 3 and rows[0]["version"] == 1
