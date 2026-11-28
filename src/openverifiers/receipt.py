"""Replayable per-query obligation receipts.

``ov receipt FILE.ov`` records the source snapshot, declared root inputs,
checked trace, and query behind an answer. It is untrusted presentation glue:
the independent checker still decides the verdict.
"""

from __future__ import annotations

import hashlib
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from .checker import Inconsistent, Proven, Refuted, Unknown, Verdict
from .checker.verdict import leaves
from .raw.canon import atom_to_json, program_to_json, span_to_json
from .raw.trace import dumps
from .runner import Answer, FileResult, run_file

VERSION = 1


def canonical(data: object) -> bytes:
    """Deterministic JSON encoding for receipt identifiers."""
    return json.dumps(data, sort_keys=True, separators=(",", ":")).encode()


def digest(data: object) -> str:
    return hashlib.sha256(canonical(data)).hexdigest()


def _detail(answer: Answer) -> Verdict:
    detail = answer.bindings[0][1] if answer.bindings else answer.detail
    assert detail is not None
    return detail


def _proof(detail: Verdict) -> tuple[int, ...]:
    return detail.proof if isinstance(detail, (Proven, Refuted)) else ()


def _roots(result: FileResult, answer: Answer, proof: tuple[int, ...]) -> list[dict[str, object]]:
    model = result.runs[answer.scenario].model
    facts = {fact.id: fact for fact in model.program.all_facts()}
    out: list[dict[str, object]] = []
    for fid in leaves(model, proof):
        fact = facts[fid]
        out.append({"id": fid, "atom": atom_to_json(fact.atom), "origin": fact.origin,
                    "source_span": span_to_json(fact.span)})
    return out


def _rules(result: FileResult, answer: Answer, proof: tuple[int, ...]) -> list[dict[str, object]]:
    run = result.runs[answer.scenario]
    facts = {fact.id for fact in run.model.program.all_facts()}
    steps = {step.id: step for step in run.trace.steps}
    rules: dict[str, dict[str, object]] = {}
    for sid in proof:
        step = steps[sid]
        if step.rule_id not in facts:
            rules.setdefault(step.rule_id, {"id": step.rule_id,
                                             "source_span": span_to_json(step.span)})
    return [rules[name] for name in sorted(rules)]


def build_receipt(result: FileResult, answer: Answer) -> dict[str, object]:
    """Build one receipt without inventing a proof for UNKNOWN or INCONSISTENT."""
    run = result.runs[answer.scenario]
    detail = _detail(answer)
    proof = _proof(detail)
    answer_data: dict[str, object] = {"verdict": answer.verdict,
                                       "trust": sorted(answer.trust_base), "assumptions": []}
    if isinstance(detail, (Proven, Refuted)):
        answer_data["assumptions"] = [{"name": name, "active": active}
                                       for name, active in sorted(detail.assumptions)]
    elif isinstance(detail, Unknown):
        answer_data.update(reason=detail.reason,
                           missing=[[atom_to_json(atom) for atom in alternative]
                                    for alternative in detail.missing])
    elif isinstance(detail, Inconsistent):
        answer_data.update(conflict_set=list(detail.conflict_set),
                           nogood=[{"name": name, "active": active}
                                   for name, active in sorted(detail.nogood)])
    sources = result.env.sources()
    steps = {step.id: step for step in run.trace.steps}
    return {
        "version": VERSION,
        "source": {"main": result.env.main.file,
                   "files": [{"path": name, "sha256": hashlib.sha256(text.encode()).hexdigest()}
                             for name, text in sorted(sources.items())]},
        "scenario": answer.scenario,
        "query": {"text": answer.plan.query.text,
                  "source_span": span_to_json(answer.plan.query.span)},
        "snapshot": {"program_sha256": digest(program_to_json(run.model.program)),
                     "trace_sha256": hashlib.sha256(dumps(run.trace).encode()).hexdigest(),
                     "complete": list(run.model.complete)},
        "answer": answer_data,
        "proof": {"steps": list(proof), "roots": _roots(result, answer, proof),
                  "rules": _rules(result, answer, proof),
                  "edges": [{"step": sid, "premises": list(steps[sid].premises)}
                            for sid in proof]},
    }


def receipts(result: FileResult, scenario: str | None = None) -> list[dict[str, object]]:
    """Return all receipts, optionally restricted to one known scenario."""
    answers = (result.answers if scenario is None
               else [answer for answer in result.answers if answer.scenario == scenario])
    if scenario is not None and scenario not in result.runs:
        raise ValueError(f"unknown scenario {scenario!r}")
    return [build_receipt(result, answer) for answer in answers]


def main(argv: Sequence[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    opts: dict[str, str] = {}
    paths: list[str] = []
    it = iter(args)
    for arg in it:
        if arg in ("--scenario", "--out"):
            opts[arg] = next(it, "")
        elif arg in ("--strict", "--drafts"):
            opts[arg] = "true"
        else:
            paths.append(arg)
    if len(paths) != 1:
        print("usage: ov receipt FILE.ov [--scenario NAME] [--out PATH] [--strict] [--drafts]",
              file=sys.stderr)
        return 2
    if "--strict" in opts and "--drafts" in opts:
        print("ov receipt: --drafts cannot be combined with --strict", file=sys.stderr)
        return 2
    from .objects.engine import Settings
    try:
        result = run_file(paths[0], files={paths[0]}, settings=Settings(
            strict="--strict" in opts, drafts="--drafts" in opts))
        data = receipts(result, opts.get("--scenario"))
    except ValueError as exc:
        print(f"ov receipt: {exc}", file=sys.stderr)
        return 2
    text = json.dumps(data, sort_keys=True, indent=2) + "\n"
    if "--out" in opts:
        Path(opts["--out"]).write_text(text)
    else:
        print(text, end="")
    return 0
