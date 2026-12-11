# MCP tool surface measurements

Two measurements of the MCP tool surface, for a change that adds, merges or removes tools: run them
before and after the change and compare.

## 1. Surface weight: deterministic

```bash
pnpm eval:mcp-surface           # human-readable
pnpm eval:mcp-surface -- --json # machine-readable
```

`surface-weight.ts` reports the context cost of the tool surface: the approximate tokens every
client pays to load `tools/list` (name, title, description and input schema), per tool and per
domain, read from the tool catalog (`src/tool-catalog/`). Run it for the current number; a number
written here would be out of date with the next tool.

## 2. Task success: live model, run by a developer

`tasks.ts` holds realistic multi-step tasks as data. Running them needs a model, so it costs money,
the result varies between runs, and it is not part of CI. To run:

1. Set the model provider's API key in the shell.
2. Start a node and connect an agent with broad scopes, so no tool is filtered out by scope
   (`test/e2e-mcp.ts` shows the OAuth flow), or point the loop at `aimeat connect serve`.
3. For each task in `EVAL_TASKS`, run an agentic loop (a model call, then MCP `tools/call`, in turn)
   and record the number of tool calls, the total tokens, the tool errors, and whether `verify` is
   satisfied (a string match, or a model judging against the rubric).
4. Compare the totals before and after the change. A change that merges tools holds only when the
   tool calls and tokens fall and task success and errors do not get worse.

History: both were written for the MCP audit of 2026-05-30, when the surface had 99 tools. That
audit's consolidation plan is in git history, not here.
