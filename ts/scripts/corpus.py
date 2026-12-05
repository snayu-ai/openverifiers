"""Dump a differential-test corpus from the Python reference implementation.

    uv run --project .. python scripts/corpus.py            (from ts/)

For every example and benchmark .ov file (exam folders excluded), and every scenario
in it, write under ts/corpus/<name>/:

    program.json   the RawOV program, canonical JSON (as engine.run sends the checker)
    trace.jsonl    Python's trace
    verdicts.json  Python's verdicts on every atom of the model and its complement,
                   in the default and the empty context, plus find() per predicate
    state.json     an OVState of the unconditional atoms (Python's bytes and hash)

`bun test` replays all of it. Then `--check-ts` reads the traces the TypeScript
evaluator wrote (ts/corpus/<name>/trace.ts.jsonl) and runs Python's checker on them.
"""

from __future__ import annotations

import copy
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src"))

from openverifiers.checker import check_json, find, verdict  # noqa: E402
from openverifiers.checker.verdict import (  # noqa: E402
    Inconsistent,
    Proven,
    Refuted,
    Unknown,
)
from openverifiers.raw.canon import atom_to_json, program_to_json  # noqa: E402
from openverifiers.raw.program import Atom  # noqa: E402
from openverifiers.raw.terms import Var  # noqa: E402
from openverifiers.raw.trace import dumps  # noqa: E402
from openverifiers.runner import run_file  # noqa: E402
from openverifiers.state.hash import body, digest  # noqa: E402

OUT = ROOT / "ts" / "corpus"


def env_json(env: frozenset[tuple[str, bool]]) -> list[list[object]]:
    return [[n, s] for n, s in sorted(env)]


def verdict_json(v: object) -> dict[str, object]:
    if isinstance(v, Proven):
        return {"verdict": "PROVEN", "atom": atom_to_json(v.atom), "proof": list(v.proof),
                "assumptions": env_json(v.assumptions)}
    if isinstance(v, Refuted):
        return {"verdict": "REFUTED", "atom": atom_to_json(v.atom), "proof": list(v.proof),
                "assumptions": env_json(v.assumptions), "closed_world": v.closed_world}
    if isinstance(v, Unknown):
        return {"verdict": "UNKNOWN", "atom": atom_to_json(v.atom), "reason": v.reason,
                "missing": [[atom_to_json(a) for a in xs] for xs in v.missing]}
    assert isinstance(v, Inconsistent)
    return {"verdict": "INCONSISTENT", "atom": atom_to_json(v.atom),
            "conflict_set": list(v.conflict_set), "nogood": env_json(v.nogood)}


def files() -> list[Path]:
    out = []
    for base in ("examples", "benchmarks"):
        for p in sorted((ROOT / base).rglob("*.ov")):
            if "exams" not in p.relative_to(ROOT).parts:
                out.append(p)
    return out


def dump() -> None:
    n_runs = n_skipped = 0
    for path in files():
        try:
            res = run_file(path)
        except Exception as e:
            print(f"skip {path.relative_to(ROOT)}: {type(e).__name__}", file=sys.stderr)
            n_skipped += 1
            continue
        for scen, r in sorted(res.runs.items()):
            name = "__".join(path.relative_to(ROOT).with_suffix("").parts) + f"__{scen}"
            d = OUT / name
            d.mkdir(parents=True, exist_ok=True)
            m = r.model
            program_text = json.dumps(program_to_json(m.program), sort_keys=True)
            trace_text = dumps(r.trace)
            check_json(program_text, trace_text)  # Python accepts its own trace
            (d / "program.json").write_text(program_text)
            (d / "trace.jsonl").write_text(trace_text)
            atoms = list(m.atoms())
            queries: list[Atom] = []
            seen: set[Atom] = set()
            for a in atoms:
                for q in (a, a.complement()):
                    if q not in seen:
                        seen.add(q)
                        queries.append(q)
            rows: list[dict[str, object]] = []
            for ctx_name, ctx in (("default", None), ("empty", frozenset())):
                for q in queries:
                    rows.append({"q": atom_to_json(q), "ctx": ctx_name,
                                 "v": verdict_json(verdict(m, q, ctx))})
            keys = sorted({(a.pred, a.neg, len(a.args)) for a in atoms})
            finds = []
            for pred, neg, n in keys:
                pat = Atom(pred, tuple(Var(f"V{i}") for i in range(n)), neg)
                finds.append({"pattern": atom_to_json(pat), "results": [
                    {"subst": {k: json.loads(json.dumps(_tj(t))) for k, t in sorted(s.items())},
                     "v": verdict_json(v)} for s, v in find(m, pat)]})
            (d / "verdicts.json").write_text(json.dumps({"verdicts": rows, "finds": finds},
                                                        sort_keys=True))
            with (d / "mutants.jsonl").open("w") as fh:
                for t in mutants(trace_text, random.Random(name)):
                    try:
                        check_json(program_text, t)
                        accepted = True
                    except Exception:
                        accepted = False
                    fh.write(json.dumps({"trace": t, "accepted": accepted}) + "\n")
            uncond = [a for a in atoms if frozenset() in m.label(a)]
            b = body(uncond)
            (d / "state.json").write_text(json.dumps({"sha256": digest(b), "body": b},
                                                     sort_keys=True))
            n_runs += 1
    print(f"{n_runs} runs written to {OUT.relative_to(ROOT)}; {n_skipped} files skipped")


def mutants(trace_text: str, rnd: random.Random, n: int = 40) -> list[str]:
    """Tampered copies of a trace: one small edit each, mostly ones that must be refused."""
    lines = trace_text.splitlines()
    header, steps = json.loads(lines[0]), [json.loads(x) for x in lines[1:]]
    out: list[str] = []

    def emit(h: dict[str, object], ss: list[dict[str, object]]) -> None:
        out.append("\n".join(json.dumps(x, sort_keys=True) for x in [h, *ss]) + "\n")

    for _ in range(n):
        h, ss = copy.deepcopy(header), copy.deepcopy(steps)
        if not ss:
            break
        i = rnd.randrange(len(ss))
        st = ss[i]
        kind = rnd.choice(["label_drop", "label_add", "label_dup", "assume", "premise", "prev",
                           "subst", "drop_step", "swap", "stratum", "complete", "naf", "rule",
                           "conclusion", "truncate", "blocked", "extra_premise", "id"])
        if kind == "label_drop" and st["label"]:
            st["label"].pop(rnd.randrange(len(st["label"])))
        elif kind == "label_add":
            st["label"].append(["zz_injected"])
        elif kind == "label_dup" and st["label"]:
            st["label"].append([*st["label"][0], "~zz"])
        elif kind == "assume":
            st["label"] = [[]]
        elif kind == "premise" and st["premises"]:
            j = rnd.randrange(len(st["premises"]))
            st["premises"][j] = rnd.randrange(max(1, i + 1))
        elif kind == "prev":
            st["prev"] = None if st["prev"] is not None else (i - 1 if i else 0)
        elif kind == "subst" and st["subst"]:
            k = rnd.choice(sorted(st["subst"]))
            st["subst"][k] = ["num", str(rnd.randrange(-3, 50)), []]
        elif kind == "drop_step":
            ss.pop(i)
        elif kind == "swap" and i + 1 < len(ss):
            ss[i], ss[i + 1] = ss[i + 1], ss[i]
        elif kind == "stratum":
            st["stratum"] = st["stratum"] + 1
        elif kind == "complete":
            h["complete"] = [not x for x in h["complete"]]
        elif kind == "naf" and st["naf"]:
            st["naf"][0]["step"] = None if st["naf"][0]["step"] is not None else 0
        elif kind == "rule":
            other = ss[rnd.randrange(len(ss))]
            st["rule_id"] = other["rule_id"]
        elif kind == "conclusion":
            other = ss[rnd.randrange(len(ss))]
            st["conclusion"] = other["conclusion"]
        elif kind == "truncate":
            h["truncated"] = [st["conclusion"]]
        elif kind == "blocked":
            st["kind"] = "blocked"
        elif kind == "extra_premise":
            st["premises"].append(0)
        elif kind == "id":
            st["id"] = st["id"] + 1
        emit(h, ss)
    return out


def _tj(t: object) -> object:
    from openverifiers.raw.canon import term_to_json
    return term_to_json(t)  # type: ignore[arg-type]


def check_ts() -> int:
    ok = bad = 0
    for d in sorted(OUT.iterdir()):
        t = d / "trace.ts.jsonl"
        if not t.exists():
            continue
        try:
            check_json((d / "program.json").read_text(), t.read_text())
            ok += 1
        except Exception as e:
            bad += 1
            print(f"{d.name}: Python rejects the TypeScript trace: {e}", file=sys.stderr)
    print(f"Python's checker accepted {ok} TypeScript traces, rejected {bad}")
    return 1 if bad or not ok else 0


if __name__ == "__main__":
    if "--check-ts" in sys.argv:
        raise SystemExit(check_ts())
    dump()
