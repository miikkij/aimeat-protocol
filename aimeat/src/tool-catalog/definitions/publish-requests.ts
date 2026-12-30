/**
 * @file src/tool-catalog/definitions/publish-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_publish_requests: list, read, approve or decline the requests to make something
 *   public that an agent or an app could not make alone (plan doc-mvcn6c7e4e5q, V4.3). On all three
 *   surfaces: the node's MCP endpoint (src/mcp/publish-requests.ts), the connector MCP and the CLI
 *   dispatch (src/tool-dispatch/tool-call-defs-publish.ts), the last two over /v1/publish-requests.
 * @structure publishRequestTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-30 — `revision`: an approval names what was read (security review portion 98, F1).
 *   2026-12-30 — The description says where the whole input of a person's decision is (security review portion 98).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.1.2 — 2026-10-30 — A declined cortex-holder request can be approved later (secaudit2026oct26 round 8c).
 *   v1.1.1 — 2026-10-29 — `account` also lets the one who asked read its own request in the account it
 *     asked (secaudit2026oct26 round 8c).
 *   v1.1.0 — 2026-10-25 — The requests that make nothing public, `awaiting_operator` and `account` (secaudit2026oct22, the approval standard).
 *   v1.0.0 — 2026-10-18 — Initial (plan doc-mvcn6c7e4e5q, V4.3).
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const publishRequestTools = [
    {
        name: 'aimeat_publish_requests',
        description: 'The requests on your owner\'s account that wait for a one-press answer. Most ask to make something public to anyone (a record, a file, an app, a page) because the one asking lacked the publish:public permission. Others make nothing public and have `asks` and `why` in plain words: an extension\'s permission to email any address (answered by this node\'s operators), a crew model with its own address set by an app, switching off the question before a secret goes to a new address. With no arguments: the list, newest first, each with its state (awaiting_owner, awaiting_operator, approved, declined, expired, outdated). With request_id: one request. For an extension action that is the person\'s own decision, `target.input` is the whole input it runs with, and `asks` quotes only the start of a long one: when you tell the person about it, say what is in the whole input. With request_id and decision "approve" or "decline": decide it. You may approve only a request you did not file, and only when you hold the permission it needs (publish:public for publishing); you may decline any request you did not file. A declined request that holds apps back from a library\'s new holder (kind cortex-holder) can be approved later, which releases them. A request waiting for the operators is answered only by an operator caller, who names another account with `account`. Otherwise your owner decides on their Notifications page. When a write of yours answered 202 with a request, tell your owner in one sentence what you asked and give them the approve_url from that answer when it has one; the answer comes back to you as a message with the request id.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        // Lists and reads, and decides: approving makes the target public, declining closes the request.
        // Idempotent: a second decision on a settled request is refused and changes nothing.
        annotations: { title: 'Publish Requests', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The word /v1/publish-requests asks on all three routes.
        scope: 'memory:write',
        surfaces: ['agent', 'appdev', 'service'],
        input: {
            request_id: { type: 'string', description: 'One request. Omit to list them all.' },
            decision: { type: 'string', enum: ['approve', 'decline'], description: 'Decide the request named by request_id.' },
            revision: { type: 'string', description: 'With decision "approve": pass the `revision` you read on the request, when it has one. The approval then counts only for what you read. When the request changed since, the answer is REQUEST_CHANGED, nothing is applied and the request still waits: read it again and decide on what it says now.' },
            account: { type: 'string', description: 'The account (name or GHII) where the request is stored: an operator reads or answers a request waiting for the operators there, and the one who asked reads its own request there. Omit for your own account.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
