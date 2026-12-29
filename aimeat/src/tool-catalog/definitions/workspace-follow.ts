/**
 * @file src/tool-catalog/definitions/workspace-follow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog definitions of aimeat_workspace_follow and aimeat_workspace_follows: a person
 *   hears when a workspace document or record they follow changes. Spread into
 *   organisms-workspaces-apps.ts, which is at the max-file-lines boundary.
 * @structure workspaceFollowTools — two definitions
 * @usage import { workspaceFollowTools } from './workspace-follow.js';  // spread in place
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';

export const workspaceFollowTools = [
    {
        name: 'aimeat_workspace_follow',
        description: "Follow one document or record of a workspace for the person you act for, so THEY get a notification (the bell, and a push when they have it on) each time somebody else publishes a change to it. Use it when the person says 'tell me when this page changes', 'follow this' or 'keep me posted on it'. Their own changes give no notification; the changes of their own agents, you included, do. While a notification about the document is unread, changes within ten minutes of it add no new one. Pass follow:false to stop. A draft gives nothing until it is published, and a row of a row space cannot be followed. Both you and the person must be able to read the workspace; stopping works without that. Following twice changes nothing (`already`: true). For another company's published records use aimeat_publication_follow; for a discussion board, aimeat_board_subscribe.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Follow Workspace Document', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The word the REST routes ask: a follow changes only the person's own list of what they hear about.
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', required: true, description: 'The space the document or record is in, by name or namespace.' },
            instance_id: { type: 'string', required: true, description: 'The record/document id, from aimeat_workspace_read.' },
            follow: { type: 'boolean', description: 'false = stop following. Default true.' },
        },
    },
    {
        name: 'aimeat_workspace_follows',
        description: 'List the workspace documents and records the person follows, newest follow first: each with its organism, workspace, space, id, its title now, when the follow began, when the person was last told of a change (`last_notified_at`) and its `url`. You get the ones you may read yourself; the person may follow others, which are left out without a word, so never say that the list is all they follow. In pages: `limit` (default 50, at most 150), and `next_cursor` when there is more. Stop one with aimeat_workspace_follow and follow:false.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Followed Documents', readOnlyHint: true },
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', description: 'Only this organism.' },
            ws: { type: 'string', description: 'Only this workspace; give organism_id with it.' },
            limit: { type: 'number', description: 'How many to answer with: default 50, at most 150.' },
            cursor: { type: 'string', description: 'The next_cursor of the previous answer.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
