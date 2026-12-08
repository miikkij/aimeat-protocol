/**
 * @file src/tool-dispatch/tool-call-defs-app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an organism's app, for the shell / local-call dispatch and the connector
 *   MCP: a thin proxy over routes/apps/organism.ts, which asks the service.
 *   test/unit/cli-tool-param-forwarding.test.ts invokes the handler.
 * @structure appOrganismCliTools[]
 * @usage import { appOrganismCliTools } from './tool-call-defs-app-organism.js';
 * @version-history
 *   v1.1.0 — 2026-12-08 — list without organism_id reads /v1/me/organism-apps (app space phase 4).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString } from './tool-call-helpers.js';

const enc = encodeURIComponent;

export const appOrganismCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET|POST|DELETE /v1/apps/:appId/organism, .../accept | .../decline | .../keep, DELETE .../request,
    //   PUT .../builders, GET /v1/organisms/:id/app-bindings
    name: 'aimeat_app_organism',
    handler: ({ client }, input) => {
      const action = requiredString(input, 'action');
      if (action === 'list') {
        const org = optionalString(input, 'organism_id');
        return client.get(org ? `/v1/organisms/${enc(org)}/app-bindings` : '/v1/me/organism-apps');
      }
      const at = `/v1/apps/${enc(requiredString(input, 'app_id'))}/organism`;
      if (action === 'status') return client.get(at);
      if (action === 'unbind') return client.delete(at);
      if (action === 'cancel') return client.delete(`${at}/request`);
      if (action === 'accept' || action === 'decline' || action === 'keep') return client.post(`${at}/${action}`, {});
      if (action === 'builders') {
        const level = optionalString(input, 'level');
        const group = input.group === null ? null : optionalString(input, 'group') ?? null;
        return client.put(`${at}/builders`, { group, ...(level ? { level } : {}) });
      }
      const note = optionalString(input, 'note');
      return client.post(at, { organism_id: requiredString(input, 'organism_id'), ...(note ? { note } : {}) });
    },
  },
];
