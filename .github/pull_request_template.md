## What this change does

<!-- Say what the change does for a person. -->

## How I tested it

<!-- Name the suites you ran and what you looked at on your sandbox node. -->

## Checklist

- [ ] `pnpm gate` is green (with `--postgres` when the change touches storage or the identity layer).
- [ ] A new feature has an E2E suite: the happy path and one failure.
- [ ] A route change updates `openapi.yaml` in the same commit.
- [ ] A new tool parameter is on all three surfaces: the node's MCP server, the connector's MCP server and the CLI dispatch.
- [ ] Every user-visible string goes through `t()`, and each new key is in `aimeat/locales/en.json`.

Closes #
