/**
 * @file src/tool-catalog/definitions/extension-permissions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one tool about extensions' use of a person's data: read what they may use and what
 *   they used. Allowing and withdrawing stay with the person, signed in (Jouni, 2026-12-25), so no tool
 *   does either.
 * @structure extensionPermissionCatalogTools — aimeat_extension_permissions
 * @usage imported by tool-catalog/definitions.ts into CLI_FALLBACK_TOOL_DEFINITIONS
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const extensionPermissionCatalogTools = [
    {
        name: 'aimeat_extension_permissions',
        description: "What server extensions may use of your owner's data, and what they used. An extension may keep a few records about your owner in their own memory, and may read memory keys and files it names beforehand, each only after your owner allowed it. Without `extension`: every extension that asked, was allowed or keeps something, with what is allowed and what is not (areas), how many reads it made and when the last one was, and how many records it keeps. With `extension`: that one, with its latest reads (which key, which action, when) and the names of the records it keeps. When an extension call failed with PERSON_PERMISSION, this shows what it asks for. You cannot allow or withdraw it: give your owner the address in allow_url, where they do both. Needs consent:read-as-owner, which no wildcard includes.",
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'What Extensions May Use of the Owner\'s Data', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'consent:read-as-owner',
        surfaces: ['agent', 'admin'],
        input: {
            extension: { type: 'string', description: 'One extension, by its name as the list gives it, for example alice/weather. Leave it out for all of them.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
