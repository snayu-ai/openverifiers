"""Bounded assessment of a declared OV ``target`` against one scenario.

This is deliberately an assessor, not a general prover. It asks the existing
checked kernel whether each declared ``must`` and ``prefer`` conjunction holds
in the selected scenario, and reports the closest current satisfaction count.
It never invents facts, changes, actions, or a proof outside the program.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .checker import Inconsistent, Proven, Refuted, Unknown, Verdict
from .engine import ask, run
from .kernel.evaluate import Budget
from .lang import ast as A
from .lang.check import DRAFTS, Env, load
from .lower.lower import _Ctx, body, lower
from .objects.engine import Settings
from .raw.program import Atom, Literal, Program, Rule


class TargetError(ValueError):
    """A target or scenario cannot be resolved unambiguously."""


@dataclass(frozen=True)
class TargetClause:
    """One ``must`` or ``prefer`` conjunction, checked by the existing kernel."""

    kind: str
    index: int
    verdict: str
    reason: str = ""
    missing: tuple[str, ...] = ()

    @property
    def satisfied(self) -> bool:
        return self.verdict == "PROVEN"

    def to_json(self) -> dict[str, object]:
        return {"kind": self.kind, "index": self.index, "verdict": self.verdict,
                "reason": self.reason, "missing": list(self.missing)}


@dataclass(frozen=True)
class TargetAssessment:
    """Checked present-state satisfaction of one declared target.

    ``status == 'satisfied'`` means every ``must`` clause was proven. A
    preference never turns a satisfied target into an unsatisfied one; its
    separately reported count is the bounded nearest-satisfaction signal.
    """

    target: str
    scenario: str
    status: str
    must_satisfied: int
    must_total: int
    prefer_satisfied: int
    prefer_total: int
    clauses: tuple[TargetClause, ...]

    def to_json(self) -> dict[str, object]:
        return {"target": self.target, "scenario": self.scenario, "status": self.status,
                "must_satisfied": self.must_satisfied, "must_total": self.must_total,
                "prefer_satisfied": self.prefer_satisfied, "prefer_total": self.prefer_total,
                "clauses": [clause.to_json() for clause in self.clauses]}


def _name(verdict: Verdict) -> str:
    return {Proven: "PROVEN", Refuted: "REFUTED", Unknown: "UNKNOWN",
            Inconsistent: "INCONSISTENT"}[type(verdict)]


def _target(env: Env, name: str) -> A.Target:
    targets = [item for item in env.main.items if isinstance(item, A.Target) and item.name == name]
    if not targets:
        raise TargetError(f"no target named {name!r} in {env.main.file}")
    if len(targets) > 1:
        raise TargetError(f"target name is not unique: {name}")
    return targets[0]


def assess(path: str | Path, target: str, scenario: str, *, budget: Budget | None = None,
           settings: Settings | None = None) -> TargetAssessment:
    """Assess one declared target in one named scenario.

    Target clauses are lowered into temporary query rules and evaluated by the
    normal evaluator plus independent checker. This is present-state
    satisfaction only: it does not search for new premises or tool calls.
    """
    source = Path(path)
    strict = settings is not None and settings.strict
    drafts = settings is not None and settings.drafts and not strict
    env = load(source, search=(DRAFTS,) if drafts else ())
    declaration = _target(env, target)
    info = env.scenarios.get(scenario)
    if info is None:
        raise TargetError(f"no scenario named {scenario!r}")
    lowered = {item.scenario: item for item in lower(env, {str(source)})}
    try:
        base = lowered[scenario]
    except KeyError as exc:
        raise TargetError(f"scenario {scenario!r} is not defined in {source}") from exc

    clauses: list[TargetClause] = []
    for kind, groups in (("must", declaration.must), ("prefer", declaration.prefer)):
        for index, group in enumerate(groups, start=1):
            context = _Ctx(env, info)
            premises: list[Literal] = []
            body(group, context, premises)
            predicate = f"ov.target.{scenario}.{target}.{kind}.{index}"
            query = Atom(predicate)
            program = Program(base.program.worlds, base.program.facts,
                              (*base.program.rules,
                               Rule(predicate, query, tuple([*context.pre, *premises]),
                                    declaration.span)),
                              base.program.domains)
            verdict = ask(run(program, budget), query)
            missing = tuple(str(atom) for row in getattr(verdict, "missing", ()) for atom in row)
            clauses.append(TargetClause(kind, index, _name(verdict),
                                        getattr(verdict, "reason", ""), missing))
    must = [clause for clause in clauses if clause.kind == "must"]
    prefer = [clause for clause in clauses if clause.kind == "prefer"]
    status = "satisfied" if all(clause.satisfied for clause in must) else "incomplete"
    return TargetAssessment(target, scenario, status,
                            sum(clause.satisfied for clause in must), len(must),
                            sum(clause.satisfied for clause in prefer), len(prefer), tuple(clauses))
