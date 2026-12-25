/**
 * @file src/tool-dispatch/tool-call-defs-extension-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI and connector side of aimeat_extension_permissions: a thin GET on
 *   /v1/extension-permissions (routes/extensions/person-permissions.ts), so the node decides who reads it.
 * @structure extensionPermissionTools[] — registered by tool-dispatch/index.ts
 * @usage import { extensionPermissionTools } from './tool-call-defs-extension-permissions.js';
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString } from './tool-call-helpers.js';

export const extensionPermissionTools: ConnectCliToolDefinition[] = [
    {
        name: 'aimeat_extension_permissions',
        handler: ({ client }, input) => {
            const extension = optionalString(input, 'extension');
            return extension === undefined
                ? client.get('/v1/extension-permissions')
                : client.get(`/v1/extension-permissions/${encodeURIComponent(extension)}`);
        },
    },
];
