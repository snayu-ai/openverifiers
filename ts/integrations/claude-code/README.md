# Snayu Guard for Claude Code

Two hooks and an MCP server that make Claude Code ask Guard before it stops or acts.
Guard itself runs separately (`ovb guard serve --config guard.config.json`); see `ts/GUARD.md`.


> **Add `.snayu/` to your project's `.gitignore`.** The task file and hook state live there; if git sees them as uncommitted files, Guard's `git` adapter reports the checkout as dirty and blocks the "done" claim (`dirty_checkout`).

## What they do

| Door | Event | Effect |
|---|---|---|
| `ovb doors hook stop` | Stop | The session cannot end while Guard does not allow the claim `done(task)` on the repo's current HEAD commit. Claude is told, in plain words, what is missing. |
| `ovb doors hook task-completed` | TaskCompleted | Same claim-done question as Stop, when a task is being marked completed. Block or hold: reason on stderr, exit 2 (Claude keeps working). Allow: exit 0. Task id from the hook input (`task_id`) if present, else `.snayu/task.json`. Fails closed. |
| `ovb doors hook pretool` | PreToolUse | For listed tools, asks Guard first. Block becomes `deny`, hold becomes `ask` (a person decides), allow passes silently. |
| `ovb doors mcp` | MCP (stdio) | Tools `check_action` and `check_done` for any MCP client. |

Both hooks fail closed: if Guard cannot be reached the Stop hook blocks with
"Guard unreachable: cannot confirm the task is done" and the PreToolUse hook denies the listed tool.

**Shadow mode.** If Guard's config puts a route in shadow mode (`"routes": { "done": "shadow" }` or
`"tool_bash": "shadow"`; see `ts/GUARD.md` section 9), Guard answers `allow` for it and only
records what it would have decided, so these hooks let Claude stop or run the tool as if Guard were
not there. Use it for a pilot's first week: the local console and `ovb guard report` show the
would-be blocks and holds, and a person can mark any of them wrong ("Mark wrong") to count false
blocks before you switch the route to `enforce`. Guard being unreachable still fails closed.

## Install

1. Start Guard and export its token where Claude Code runs: `export SNAYU_GUARD_TOKEN=...`.
   The token is read from the environment only, never from the command line.
2. Copy the `hooks` block from `settings.example.json` into your own `.claude/settings.json`
   (project) or `~/.claude/settings.json` (user), and replace `/ABSOLUTE/PATH/TO/ts` with this checkout.
   Nothing here edits your settings for you.
3. For the Stop hook, tell Guard which task this session is working on, in the project root:

   ```json
   { "task": "task_7", "repo": "." }
   ```

   saved as `.snayu/task.json`. Without that file the Stop hook allows stopping (and does not call
   Guard). `repo` is relative to the session's working directory. The claim sent is
   `kind: "claim", type: "done", target: <task>, args.commit: <git rev-parse HEAD>`, actor `claude-code`.
4. Guard's config needs a `done` adapter set (for example the `tests` adapter with
   `"rev": "${args.commit}"`) and a policy that defines `allowed(A)` for it.

## Options

- `--url URL` Guard base URL (default `http://127.0.0.1:7341`).
- `--timeout-ms N` per-call timeout (default 5000). The Stop hook makes Guard run the project's
  tests, so raise this (and the hook `timeout` in settings) if the test run is slow.
- Stop: `--task-file PATH` (default `.snayu/task.json`); `--exit2` uses exit code 2 with the reason
  on stderr instead of the JSON `{"decision":"block","reason":...}` on stdout.
- PreToolUse: `--tools Bash,Write` which tools to gate (case-insensitive; others pass untouched).
  The request is `kind: "action"`, `type: "tool_<name lowercased>"`, `target` = `command`, else
  `file_path`, else `path`/`url`/tool name, `args` = the tool input flattened to strings, each
  capped at 500 characters.

## Loop guard

When Claude Code reports `stop_hook_active: true` and Guard gives the same reason three times in a
row, the Stop hook lets the session stop and prints a warning on stderr, so a stuck task cannot
loop forever. The counter lives in `.snayu/stop-hook-state.json` and resets on any allow.

## MCP server

```json
{ "mcpServers": { "snayu-guard": {
    "command": "bun",
    "args": ["/ABSOLUTE/PATH/TO/ts/src/cli.ts", "doors", "mcp", "--url", "http://127.0.0.1:7341"],
    "env": { "SNAYU_GUARD_TOKEN": "..." } } } }
```

Tools: `check_action` (type, target, args, actor) and `check_done` (task, commit, actor). Each
returns the decision, reasons, missing items and receipt id as text plus `structuredContent`. If
Guard cannot be reached the result has `isError: true` and says to treat it as not allowed.

## Limits

Hooks guard what Claude Code runs through its own tools; an agent with other routes to the same
system is not stopped. The Stop hook proves only what Guard's policy asks for; see section 8 of
`GUARD.md`.
