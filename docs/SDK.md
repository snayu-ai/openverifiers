# The OpenVerifiers Python SDK (v1)

`openverifiers.sdk` is the library side of the `ov` runtime: check OV files or
source text, read every verdict and what it rests on, export an OVState, gate an
agent's tool calls and files, and get OV-Paper blueprints.

```python
from openverifiers import sdk

report = sdk.check("examples/chem/q11.ov")
for q in report.queries:
    print(q.verdict, q.query, q.values, q.trust)
```

A runnable tour is `examples/sdk/quickstart.py` (`python examples/sdk/quickstart.py`
from the repository root). It is run by `tests/v1/test_sdk.py`.

## Install

```bash
pip install -e .
```

The SDK needs Python 3.11 or later and nothing beyond the package's own
dependencies.

## Stability

Everything in `sdk.__all__` is the public API, version `sdk.SDK_VERSION == "1.0"`.
Within v1:
- public names, parameters and result fields only grow;
- nothing is renamed or removed;
- `tests/v1/test_sdk.py::test_the_public_surface_is_stable` pins the surface.

Anything outside `sdk` (`runner`, `objects`, `raw`, ...) is internal and may change.

## Trust

The SDK is untrusted glue, and makes no verdict of its own:
- **Rule-query verdicts** come from a trace that the independent checker
  (`openverifiers.checker`, trusted) accepted.
- **Object-query verdicts** come from the trusted evaluator, certificate checker
  and record checker.

Each result says what it rests on, in `trust`:
- `("kernel",)`: the trusted checker alone;
- anything else, such as `"z3_unsat"`: the verdict also rests on a solver result
  that the kernel did not check. `strict=True` turns such verdicts into UNKNOWN.

Results that loaded unapproved draft packages list them in `provisional`.

## API

### `check(path, *, strict=False, drafts=False) -> Report`

Checks an OV file, as `ov check` does: every query, every `expect`, and every
class check (consistency and theorems).
- **`strict`:** only kernel-checked verdicts count, and draft packages never
  load.
- **`drafts`:** also loads unapproved packages from `drafts/packages/`. Results
  are then provisional.
- **Errors:** raises `OVError` (with `.diagnostics`, each with a code, a span and
  a hint) if the file does not load.

### `check_source(source, *, name="inline.ov", directory=".", strict=False, drafts=False) -> Report`

The same, for OV source text. `directory` is where imports of local files
resolve. Nothing is written to disk.

### `assess_target(path, target, scenario, *, strict=False, drafts=False) -> TargetAssessment`

Checks every `must` and `prefer` conjunction in a declared `target` against
one named scenario. It reports which clauses are currently proven and, when
available, the kernel's missing-premise frontier. This is a bounded
present-state assessor: it does not invent premises, select tool calls, or
claim a general solution path.

### `synthesize_plan(path, scenario, *, strict=False, drafts=False) -> PlanSynthesis`

Finds every policy-permitted path to a declared `agent.workflow` goal within
its explicit horizon. If none reaches the goal, it returns the bounded reachable
frontier. The transitions are declared facts; it neither invents a transition
nor runs a tool call.

### `Report`

| field | meaning |
|---|---|
| `file` | the file checked |
| `queries` | a tuple of `QueryResult`, in file order |
| `classes` | a tuple of `ClassCheck`: class consistency and theorems |
| `provisional` | the draft packages loaded (empty if none) |
| `failed_expectations` | how many `expect` lines failed |
| `ok` | no failed expectation, no refuted theorem, no empty class (property) |
| `to_json()` | the report as plain JSON data, for agents |

### `QueryResult`

| field | meaning |
|---|---|
| `query` | the query text |
| `line` | its line in the file |
| `verdict` | `PROVEN`, `REFUTED`, `UNKNOWN` or `INCONSISTENT` |
| `trust` | what the verdict rests on: `("kernel",)`, or with solver results |
| `values` | the answers of a FIND, or the count of a COUNT |
| `assumptions` | the named assumptions a verdict depends on |
| `reason` | why the verdict is UNKNOWN: open world, missing facts, budget ... |
| `missing` | the facts whose absence blocks a PROVEN (for UNKNOWN) |
| `proven`, `kernel_checked` | convenience properties |

### `ClassCheck`

| field | meaning |
|---|---|
| `check` | the check's title |
| `verdict` | the verdict of that check |
| `trust` | what the verdict rests on |
| `reason` | why, when it is not PROVEN |

### `export_state(path, scenario=None) -> dict`

The OVState of a scenario, as `ov state` writes it: canonical JSON of its
unconditionally derived atoms, with their SHA-256. OV imports it with
`import state "file.json" as name`. Imported atoms are stated facts of the
importing scenario; trust never rises on import.

### `gate_tool_call(policy, tool, target, *, drafts=False) -> dict`

The agent tool-call gate. It returns `{"decision": ..., ...}` for one requested
call under an OV policy file (`agent.workflow`).

| decision | when |
|---|---|
| `refused` | the call is forbidden |
| `needs_human` | it needs approval, or the policy does not name the tool or target (deny by default) |
| `permitted` | neither |
| `unknown` | the policy decides nothing |

### `run_repository_test(root, label, argv, *, timeout_seconds=300) -> TestReceipt`

Run one argv-list test command and record its command, exit code, output hashes
and before/after Git state. Its `evidence()` must be included in the action
intent; it passes only when the command succeeds without changing the action-
relevant Git state. This adapter is not a sandbox.

### `check_repository_change(root, intent, requirements, test_receipts=()) -> dict`

Re-collect the Git state at `root` and check that an immutable, content-addressed
action `intent` still names that exact state and satisfies a small repository
contract. `requirements` accepts `allowed_paths`, `forbidden_paths`,
`required_changed_paths`, `required_evidence_kinds`, `required_test_labels`,
`required_test_commands`, `required_adapter_test_labels`, and
`allowed_argument_keys`, `required_arguments`, and `require_changes`.
`allowed_argument_keys` rejects every action argument key not named by the
policy (an explicit empty list allows none); `required_arguments` requires
exact JSON values for named keys.
`allowed_branches` restricts the checked-out branch; its name is hashed into
the repository state alongside the revision and diff evidence.
`allowed_actors` restricts the bound actor name, but does not authenticate who
submitted that name; identity authentication belongs to an executor.
`forbid_secret_like_content` enables a narrow changed-file scan for private-key
headers, AWS access keys, and GitHub tokens; unreadable or oversized changed
files fail closed. It is not a general secret detector.
`required_test_commands` maps a receipt label to its exact permitted argv list;
the receipt must pass and match it byte-for-byte as arguments.
`required_adapter_test_labels` maps a known changed-file adapter
(`python`, `javascript`, `cuda`, `markdown`, or `openverifiers`) to the receipt
labels it requires. The result records the adapters detected from hashed changed
paths; an unrecognized extension never pretends to have test coverage. A
required test label must have a supplied passing state-bound `TestReceipt`. Its
SHA-256 must also be present as
`intent.requirements_sha256`, so weakening or replacing the contract requires
a new bound policy decision.
The returned receipt contains both the intent and requirement hashes. It does
not run a test command, verify the meaning of a supplied test report, or
execute any external action. Before an executor uses this result, it must also
obtain `check_bound_tool_call`: that gate now rejects an intent whose
`policy_version` does not equal the content hash of the actual policy and its
imports.

The result's `checklist` is a machine-readable todo list. Each named item is
`satisfied` or `unsatisfied` and carries the exact violation strings that
caused a failure. It groups only checks this adapter performed; it is not a
claim that a test receipt's external content or origin is authentic.

The MCP `check_repository_change` tool accepts serialized test receipts from
an approved runner. In MCP, the normal contract comes from the policy-owned
`POLICY.requirements.json` sidecar rather than the agent request. A supplied
`requirements` object is accepted only when it exactly matches that sidecar.
The helper below is the direct SDK version of that safer path.

### `check_policy_repository_change(policy, root, intent, test_receipts=()) -> dict`

Resolve the contract from the checked-in `POLICY.requirements.json` profile by
the intent's `tool` and `target`, then re-collect and check repository state.
The policy version includes the sidecar bytes, so changing its checklist
invalidates old intent decisions. A missing or unmatched profile fails closed.

### `authorize_policy_repository_change(policy, root, intent, test_receipts=()) -> dict`

The execution-boundary helper. It runs the bound policy decision and its
policy-owned live repository contract together, setting `authorized` only when
the decision is `permitted` and the contract is `satisfied`. It returns a
receipt; it does not execute the action or authenticate an external provider.

The MCP tool validates serialized test-receipt content binding, but a raw JSON
receipt does not authenticate its runner; production use still needs the
planned credential-owning executor.

### `gate_files(paths, *, drafts=False) -> list[tuple[str, bool, str]]`

`ov gate` on these OV files. Each file must load, and its expectations and
theorems must hold.

### `blueprints(path, *, drafts=False) -> list[dict]`

OV-Paper blueprints (plain JSON) for every class theorem in the file. Each one
has:
- the statement;
- who proposed it;
- its closure by role;
- its steps;
- its lemma boundaries.

## Example output

From `python examples/sdk/quickstart.py` (q11, then the gate):

```
PROVEN    FIND ?A, ?C, ?D
          values=['2-methylbut-1-ene, butanone, methanal'] trust=['kernel'] assumptions=[]
PROVEN    FIND ?p WHERE major(add(B, HBr, peroxide)) = ?p
          values=['1-bromopentane'] trust=['kernel'] assumptions=['single_major']
REFUTED   PROVE optically_active(add(C, HCN))
UNKNOWN   WHAT IF RETRACT not tautomerizes(D) THEN FIND ?A
...
run_tests feature: permitted
push main: refused
deploy prod: needs_human
format disk: needs_human
```
