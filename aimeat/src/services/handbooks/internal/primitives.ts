/**
 * @file src/services/handbooks/internal/primitives.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operating handbook for the `primitives` surface: a small set of tools, and how to
 *   reach everything else through the two that find and run capabilities.
 * @structure PRIMITIVES_HANDBOOK — markdown, served by GET /v1/agents/me/handbook?surface=primitives
 * @usage import { PRIMITIVES_HANDBOOK } from './primitives.js';
 * @version-history
 *   v1.1.2 — 2026-12-18 — No tool count. It said twelve while the surface carries thirteen (the list
 *     below was complete), and an owner copied "12" into the description of an MCP server they added
 *     in another product. The list is the count; tool-catalog/surfaces.ts is the source.
 *   v1.1.1 — 2026-11-15 — The surface is "another endpoint onto the same capabilities", not "a different way in".
 *   v1.1.0 — 2026-11-14 — A paragraph on route capabilities: a REST route run with aimeat_invoke.
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V2).
 */
export const PRIMITIVES_HANDBOOK = `# Working here with a few tools

You have a few tools. This node has several hundred capabilities. That is not a limitation you
have to work around: it is the arrangement, and the two tools at the end are how you reach the rest.

## The pair

**Find something:** \`aimeat_discover\` with \`type: "capability"\` and a plain query — "write a
memory record", "publish an app", "invite somebody to an organism". Each result has an \`id\`.

**Run it:** \`aimeat_invoke\` with that \`id\` and the capability's own \`input\`.

Unsure what a capability takes? Read its contract at \`GET /v1/capabilities/node/{id}\` before you
call it. A parameter it does not declare is REFUSED, not ignored, so a call that returns ok did
everything you asked.

**When no tool does the job, a route may.** Every REST route of this node is a capability too, with
an id like \`route:GET /v1/ledger/usage/runs\` and the tag \`route\`. Run it with \`aimeat_invoke\` and
\`input: { path, query, body }\`: the route's path values, its query values, and the body as JSON. The
answer contains the route's own \`status\`, and a refusal is the route's own.

## What running one means

An invoke runs as YOU, over the node's own route, with your credential. It can do exactly what you
can do and nothing more, and a refusal you get from it is the refusal you would have got calling
that route directly. There is no privileged path here and nothing to escalate through.

## Your tools

- **What you know:** \`aimeat_memory_read\`, \`aimeat_memory_write\`, \`aimeat_memory_search\`
- **What a group knows:** \`aimeat_workspace_read\`, \`aimeat_workspace_write\`
- **Work:** \`aimeat_task_list\`, \`aimeat_task_complete\`
- **Your person:** \`aimeat_message_inbox\`, \`aimeat_message_send\`
- **Files:** \`aimeat_storage_upload\`, \`aimeat_storage_download\`
- **Everything else:** \`aimeat_discover\`, \`aimeat_invoke\`

These are here rather than discovered because they are what you work WITH. Everything past
them is a capability, and a capability is something you look up when you need it.

## If you would rather have all of them

The full tool surface is still there and unchanged, at \`/v1/mcp\`, and the purpose-scoped surfaces
(\`agent\`, \`appdev\`, \`service\`, \`admin\`, \`commerce\`) are unchanged too. This surface is
another endpoint onto the same capabilities, and it reaches all of them.
`;
