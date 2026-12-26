/**
 * @file src/tool-dispatch/tool-call-defs-organism-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_organism_delete and aimeat_workspace_delete for the shell / local-call dispatch
 *   and the connector MCP, over DELETE /v1/organisms/:id and DELETE /v1/organisms/:id/workspace?ws=
 *   (operations/delete-op.ts of services/organism and services/workspace behind them). The route decides who may delete; this file only
 *   forwards.
 * @structure organismDeleteCliTools[]
 * @usage import { organismDeleteCliTools } from './tool-call-defs-organism-delete.js';
 * @version-history
 *   v1.0.0 -- 2026-12-15 -- Initial.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString } from './tool-call-helpers.js';

const organismPath = (input: JsonObject): string => `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}`;

export const organismDeleteCliTools: ConnectCliToolDefinition[] = [
    {
        // → DELETE /v1/organisms/:id
        name: 'aimeat_organism_delete',
        handler: ({ client }, input) => client.delete(organismPath(input)),
    },
    {
        // → DELETE /v1/organisms/:id/workspace?ws=  (ws is required here: without it the route wipes
        // every workspace of the organism, which this tool does not offer)
        name: 'aimeat_workspace_delete',
        handler: ({ client }, input) => client.delete(`${organismPath(input)}/workspace?ws=${encodeURIComponent(requiredString(input, 'ws'))}`),
    },
];
