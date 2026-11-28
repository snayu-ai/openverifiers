"""Checked bounded plan synthesis over the ``agent.workflow`` state model."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .checker import Proven
from .engine import find_all
from .objects.engine import Settings
from .raw.program import Atom
from .raw.terms import Var
from .runner import run_file


class PlanningError(ValueError):
    """A scenario does not expose the finite ``agent.workflow`` planning model."""


@dataclass(frozen=True)
class PlanSynthesis:
    """Checked paths to a declared goal, or the bounded reachable frontier."""

    scenario: str
    status: str
    plans: tuple[str, ...]
    frontier: tuple[str, ...]

    def to_json(self) -> dict[str, object]:
        return {"scenario": self.scenario, "status": self.status,
                "plans": list(self.plans), "frontier": list(self.frontier)}


def synthesize(path: str | Path, scenario: str, *,
               settings: Settings | None = None) -> PlanSynthesis:
    """Find declared, policy-permitted paths to ``goal`` within ``horizon``.

    This is finite-state planning only. Transitions, start, goal, horizon and
    policy facts must already be declared in OV; the function never proposes a
    transition, bypasses a policy, or executes a tool call.
    """
    source = Path(path)
    strict = settings is not None and settings.strict
    drafts = settings is not None and settings.drafts and not strict
    result = run_file(source, files={str(source)}, settings=Settings(strict=strict, drafts=drafts))
    if scenario not in result.runs:
        raise PlanningError(f"no scenario named {scenario!r} in {source}")
    run = result.runs[scenario]
    plans = [str(bindings["P"]) for bindings, verdict in find_all(
        run, Atom("solution", (Var("P"),))) if isinstance(verdict, Proven)]
    frontier_rows = find_all(run, Atom("reach", (Var("S"), Var("P"), Var("N"))))
    frontier = [f"state={bindings['S']}; path={bindings['P']}; steps={bindings['N']}"
                for bindings, verdict in frontier_rows if isinstance(verdict, Proven)]
    if not plans and not frontier_rows:
        raise PlanningError("scenario does not declare agent.workflow reachability facts")
    return PlanSynthesis(scenario, "solved" if plans else "unreachable",
                         tuple(sorted(set(plans))), tuple(sorted(set(frontier))))
