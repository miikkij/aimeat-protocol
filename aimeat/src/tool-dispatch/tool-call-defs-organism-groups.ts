/**
 * @file src/tool-dispatch/tool-call-defs-organism-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism group tools for the shell / local-call dispatch and the connector MCP,
 *   over GET, PATCH, PUT and DELETE /v1/organisms/:id/groups[/:groupId] (routes/organisms/groups.ts).
 *   The route decides who may read and save; this file only forwards.
 * @structure organismGroupCliTools[]
 * @usage import { organismGroupCliTools } from './tool-call-defs-organism-groups.js';
 * @version-history
 *   v1.2.0 -- 2026-12-15 -- aimeat_organism_groups_settings forwards detach_connection (F-dd4309bf83).
 *   v1.1.0 -- 2026-12-05 -- aimeat_organism_groups_settings over PATCH; the save forwards directory_group, and
 *     members only when it is given.
 *   v1.0.0 -- 2026-12-05 -- Initial: aimeat_organism_groups, aimeat_organism_group_save and aimeat_organism_group_delete.
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, coerceObject } from './tool-call-helpers.js';

const groupsPath = (input: JsonObject): string => `/v1/organisms/${encodeURIComponent(requiredString(input, 'organism_id'))}/groups`;

export const organismGroupCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/organisms/:id/groups
        name: 'aimeat_organism_groups',
        handler: ({ client }, input) => client.get(groupsPath(input)),
    },
    {
        // → PATCH /v1/organisms/:id/groups
        name: 'aimeat_organism_groups_settings',
        handler: ({ client }, input) => {
            const body: JsonObject = {};
            for (const key of ['directory_mode', 'dismiss_suggestion', 'restore_suggestion', 'detach_connection'] as const) {
                const v = optionalString(input, key); if (v !== undefined) body[key] = v;
            }
            return client.patch(groupsPath(input), body);
        },
    },
    {
        // → PUT /v1/organisms/:id/groups/:groupId
        name: 'aimeat_organism_group_save',
        handler: ({ client }, input) => {
            const body: JsonObject = { name: requiredString(input, 'name') };
            // A shell passes a list as JSON text; coerceObject reads both forms.
            if (input.members !== undefined) {
                const members = coerceObject(input.members);
                body.members = Array.isArray(members) ? members : input.members;
            }
            // "" is forwarded as it is: it unlinks a group that follows a directory group.
            if (typeof input.directory_group === 'string') body.directory_group = input.directory_group;
            const description = optionalString(input, 'description'); if (description !== undefined) body.description = description;
            return client.put(`${groupsPath(input)}/${encodeURIComponent(requiredString(input, 'group_id'))}`, body);
        },
    },
    {
        // → DELETE /v1/organisms/:id/groups/:groupId
        name: 'aimeat_organism_group_delete',
        handler: ({ client }, input) => client.delete(`${groupsPath(input)}/${encodeURIComponent(requiredString(input, 'group_id'))}`),
    },
];
