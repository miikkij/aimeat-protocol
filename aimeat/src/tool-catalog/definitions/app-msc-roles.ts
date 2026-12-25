/**
 * @file src/tool-catalog/definitions/app-msc-roles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an app's roles in Microservices Central services (services/app/msc-roles/).
 *   On all three surfaces: the node's MCP endpoint (src/mcp/app-msc-roles.ts), the connector MCP and
 *   the CLI dispatch (src/tool-dispatch/tool-call-defs-app-msc-roles.ts), the last two over
 *   routes/apps/msc-roles.ts.
 * @structure appMscRolesTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const appMscRolesTools = [
    {
        name: 'aimeat_app_msc_roles',
        description: 'Give the people of an app roles in the Microservices Central services the app calls, so that each service lets each person do what their role allows. The node puts the person\'s roles into the signed caller claim its extension sends with ctx.fetch(url, { attest: true }), and Central checks them before a call reaches the service. Who: the app\'s owner, and the owners and admins of the organism the app belongs to. To whom: a person who is a member of the app\'s organism (for a personal app, only its owner), one of the organism\'s groups, or an agent of such a person; an agent acting for its person carries only the roles both hold. A person who leaves the organism or a group loses its roles at once; one who comes back holds none of them until they are given again. The roles there are come from the service itself, read from Central with the app\'s own consumer key. Actions: `status` (the services the app calls, each with the roles and permissions Central declares, and who holds which role; `service` narrows it to one), `link` (the app calls `service` through `extension`, the app\'s extension whose settings hold MSC_HOST and the consumer key MSC_KEY and whose setting app names this app; `address` is the origin the service is also served at under a public name), `unlink` (with its grants), `grant` and `revoke` (`service`, `role`, and exactly one of `person`, `group`, `agent`). Every change is in the app\'s audit log. Refused: FORBIDDEN, APP_NOT_FOUND, INVALID_SERVICE, INVALID_ROLE, INVALID_SUBJECT, EXTENSION_NOT_FOUND, EXTENSION_NOT_FOR_APP, NO_CENTRAL, CATALOGUE_NOT_READABLE (the key may not read the service), CATALOGUE_UNREACHABLE, NOT_LINKED, UNKNOWN_ROLE, NOT_A_MEMBER, NOT_THE_OWNER, GROUP_NOT_FOUND, AGENT_NOT_FOUND, NOT_GRANTED. Same as /v1/apps/{appId}/msc-roles.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'App Roles in Central Services', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
        scope: 'app:write',
        surfaces: ['agent', 'appdev'],
        input: {
            action: { type: 'string', required: true, enum: ['status', 'link', 'unlink', 'grant', 'revoke'], description: 'What to do.' },
            app_id: { type: 'string', required: true, description: 'The app\'s stable id (stable_id of aimeat_app_get).' },
            service: { type: 'string', description: 'The service\'s name on Central. Needed by link, unlink, grant and revoke; narrows status.', zod: z.string().max(40) },
            extension: { type: 'string', description: 'With link: the name of the app\'s extension that calls the service.', zod: z.string().max(100) },
            address: { type: 'string', description: 'With link: the origin the service is also served at under a public name, such as https://prices.example; leave it out when the extension calls Central\'s own /s/<service>/.', zod: z.string().max(300) },
            role: { type: 'string', description: 'With grant and revoke: the role, as the service declares it (status lists them).', zod: z.string().max(64) },
            person: { type: 'string', description: 'With grant and revoke: the person, by account name.', zod: z.string().max(200) },
            group: { type: 'string', description: 'With grant and revoke: the id of one of the organism\'s groups (aimeat_organism_groups).', zod: z.string().max(128) },
            agent: { type: 'string', description: 'With grant and revoke: the agent, by its id name#owner@node.', zod: z.string().max(300) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
