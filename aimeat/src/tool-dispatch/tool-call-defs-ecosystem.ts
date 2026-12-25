/**
 * @file src/tool-dispatch/tool-call-defs-ecosystem.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The outside application (ecosystem app) tools for the shell / local-call dispatch and
 *   the connector MCP, over GET /v1/ecosystem-apps and DELETE /v1/ecosystem-apps/:app
 *   (routes/ecosystem-apps.ts). The route decides who may ask; this file only forwards.
 * @structure ecosystemCliTools[]
 * @usage import { ecosystemCliTools } from './tool-call-defs-ecosystem.js';
 * @version-history
 *   v1.1.0 -- 2026-12-25 -- aimeat_ecosystem_app_revoke forwards `capability` and `answer` to the
 *     capability question's routes (security review, item E2.3).
 *   v1.0.0 -- 2026-11-19 -- Initial: aimeat_ecosystem_app_list and aimeat_ecosystem_app_revoke.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString, requiredString } from './tool-call-helpers.js';

export const ecosystemCliTools: ConnectCliToolDefinition[] = [
    {
        // → GET /v1/ecosystem-apps
        name: 'aimeat_ecosystem_app_list',
        handler: ({ client }) => client.get('/v1/ecosystem-apps'),
    },
    {
        // → DELETE /v1/ecosystem-apps/:app, or with `capability` and `answer` the question's own routes:
        // read → GET .../capability-approval, allow → POST .../capability-approvals, decline → POST
        // .../capability-approvals/decline, withdraw → DELETE .../capability-approvals.
        name: 'aimeat_ecosystem_app_revoke',
        handler: ({ client }, input) => {
            const app = encodeURIComponent(requiredString(input, 'app'));
            const capability = optionalString(input, 'capability');
            const answer = optionalString(input, 'answer');
            const invalid = (message: string) => Promise.resolve({ ok: false as const, error: { code: 'INVALID_INPUT', message } });
            if (!!capability !== !!answer) return invalid('Give both capability and answer to answer a question, or neither to remove the app.');
            if (!capability) return client.delete(`/v1/ecosystem-apps/${app}`);
            const q = new URLSearchParams({ capability }).toString();
            const action = optionalString(input, 'action');
            const registrant = optionalString(input, 'registrant');
            const question = { capability, ...(action ? { action } : {}), ...(registrant ? { registrant } : {}) };
            if (answer === 'read') return client.get(`/v1/ecosystem-apps/${app}/capability-approval?${q}`);
            if (answer === 'allow') return client.post(`/v1/ecosystem-apps/${app}/capability-approvals`, question);
            if (answer === 'decline') return client.post(`/v1/ecosystem-apps/${app}/capability-approvals/decline`, question);
            if (answer === 'withdraw') return client.delete(`/v1/ecosystem-apps/${app}/capability-approvals?${q}`);
            return invalid('answer is read, allow, decline or withdraw.');
        },
    },
];
