/**
 * @file src/tool-catalog/definitions/ai-permission.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entry of aimeat_ai_permission: which AI may be given an organism's material, as the
 *   one whose material it is said. Over /v1/organisms/:id/ai-permission (routes/organisms/ai-permission.ts).
 *
 *   WHY IT IS A TOOL. The node enforces the permission on every read, so it is a record of the node and
 *   not one that a member's AI writes as ordinary memory; and the log of use is read from the audit.
 * @structure AI_PERMISSION_ACTIONS · AI_PERMISSION_ACTION_SCOPES · aiPermissionTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const AI_PERMISSION_ACTIONS = ['read', 'set', 'clear'] as const;
/** The word each action needs, as the routes ask it; tool-catalog/action-scopes.ts reads it. */
export const AI_PERMISSION_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    AI_PERMISSION_ACTIONS.map(a => [a, a === 'read' ? 'organism:read' : 'organism:write']));

export const aiPermissionTools = [
    {
        name: 'aimeat_ai_permission',
        description: 'Which AI may be given the material of a team or another organism, as the customer or whoever owns the material said: who gave the permission, for which AI, and until when. The server holds every AI to it, so a permission in an email becomes one that is followed. '
            + 'Use it when an answer said that material was left out because of a permission, when your owner tells what a customer allowed, or before you bring a customer\'s material in. '
            + 'Anybody in the organism: "read" (what holds for the organism and for each workspace, what it lets you read in `your_ai`, and whom to ask for a change; a manager also gets which AI programs the members use, what each did with the material in 90 days, and which AI-written work a person approved). '
            + 'Whoever manages the organism: "set" { allow, given_by, programs?, until?, note?, ws? } and "clear" { ws? }. `allow`: "none" no AI · "local" only a model on this server\'s own machine · "named" the `programs` you list · "approved" every AI this server takes in. With `ws` the rule is for that workspace and holds there in place of the organism\'s; clear takes a rule away. '
            + 'Set only what the owner of the material has said, as your owner told it to you: never guess `given_by`, and never widen a permission to get at something you were refused. Say to your owner what you will write down before you do. The other managers are told of every change. '
            + 'Limits to say out loud: an AI program states its own name, and the server does not know in which country a program handles the material.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Permission to Use AI on Material', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', enum: [...AI_PERMISSION_ACTIONS], description: 'What to do. Default "read".' },
            organism_id: { type: 'string', required: true, description: 'The team or other organism whose material it is.' },
            ws: { type: 'string', description: 'For set and clear: a workspace id, when the permission is for that workspace only.', zod: z.string().max(200) },
            allow: { type: 'string', enum: ['none', 'local', 'named', 'approved'], description: 'For set: which AI may have the material.' },
            programs: { type: 'array', description: 'For allow "named": the AI programs, for example ["claude", "copilot"]; "claude" covers its own apps such as claude-code too. 1 to 20.', zod: z.array(z.string().max(200)).max(20) },
            given_by: { type: 'string', description: 'For set: who gave the permission, the person and their organisation. Needed unless allow is "none".', zod: z.string().max(200) },
            until: { type: 'string', description: 'For set: the last day it holds, YYYY-MM-DD. After it no AI may have the material until a new permission is written down. Leave out when it has no end.', zod: z.string().max(10) },
            note: { type: 'string', description: 'For set: the terms in short, or where the permission is written (a contract, a message).', zod: z.string().max(500) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
