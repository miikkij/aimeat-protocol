/**
 * @file src/tool-dispatch/tool-call-defs-organism-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism group tools for the shell / local-call dispatch and the connector MCP,
 *   over GET, PUT and DELETE /v1/organisms/:id/groups[/:groupId] (routes/organisms/groups.ts). The
 *   route decides who may read and save; this file only forwards.
 * @structure organismGroupCliTools[]
 * @usage import { organismGroupCliTools } from './tool-call-defs-organism-groups.js';
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial: aimeat_organism_groups, aimeat_organism_group_save and aimeat_organism_group_delete.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, requiredArray, coerceObject } from './tool-call-helpers.js';

export const organismGroupCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/organisms/:id/groups
        name: 'aimeat_organism_groups',
        handler: ({ client }, input) => client.get(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/groups`),
    },
    {
        // → PUT /v1/organisms/:id/groups/:groupId
        name: 'aimeat_organism_group_save',
        handler: ({ client }, input) => {
            // A shell passes a list as JSON text; coerceObject reads both forms.
            const members = coerceObject(input.members);
            const body: JsonObject = { name: requiredString(input, 'name'), members: Array.isArray(members) ? members : requiredArray(input, 'members') };
            const description = optionalString(input, 'description'); if (description !== undefined) body.description = description;
            return client.put(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/groups/${encodeURIComponent(requiredString(input, 'group_id'))}`, body);
        },
    },
    {
        // → DELETE /v1/organisms/:id/groups/:groupId
        name: 'aimeat_organism_group_delete',
        handler: ({ client }, input) => client.delete(`/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/groups/${encodeURIComponent(requiredString(input, 'group_id'))}`),
    },
];
