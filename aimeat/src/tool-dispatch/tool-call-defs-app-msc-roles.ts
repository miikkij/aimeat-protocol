/**
 * @file src/tool-dispatch/tool-call-defs-app-msc-roles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool for an app's roles in Microservices Central services, for the shell /
 *   local-call dispatch and the connector MCP: a thin proxy over routes/apps/msc-roles.ts, which asks
 *   the service. test/unit/cli-tool-param-forwarding.test.ts invokes the handler.
 * @structure appMscRolesCliTools[]
 * @usage import { appMscRolesCliTools } from './tool-call-defs-app-msc-roles.js';
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString } from './tool-call-helpers.js';

const enc = encodeURIComponent;

export const appMscRolesCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET /v1/apps/:appId/msc-roles, PUT|DELETE .../services/:service, POST .../grants, POST .../grants/revoke
    name: 'aimeat_app_msc_roles',
    handler: ({ client }, input) => {
      const action = requiredString(input, 'action');
      const at = `/v1/apps/${enc(requiredString(input, 'app_id'))}/msc-roles`;
      if (action === 'status') {
        const service = optionalString(input, 'service');
        return client.get(service ? `${at}?service=${enc(service)}` : at);
      }
      const service = requiredString(input, 'service');
      if (action === 'link') {
        const address = optionalString(input, 'address');
        return client.put(`${at}/services/${enc(service)}`, { extension: requiredString(input, 'extension'), ...(address ? { address } : {}) });
      }
      if (action === 'unlink') return client.delete(`${at}/services/${enc(service)}`);
      const body: Record<string, string> = { service, role: requiredString(input, 'role') };
      for (const k of ['person', 'group', 'agent'] as const) {
        const v = optionalString(input, k);
        if (v) body[k] = v;
      }
      return client.post(action === 'revoke' ? `${at}/grants/revoke` : `${at}/grants`, body);
    },
  },
];
