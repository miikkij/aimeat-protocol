/**
 * @file src/tool-dispatch/tool-call-defs-app-transfer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tools for moving an app to another owner and the erasure plan, for the shell /
 *   local-call dispatch and the connector MCP: thin proxies over routes/apps/transfer.ts, which asks
 *   the services. test/unit/cli-tool-param-forwarding.test.ts invokes every
 *   handler.
 * @structure appTransferCliTools[]
 * @usage import { appTransferCliTools } from './tool-call-defs-app-transfer.js';
 * @version-history
 *   2026-12-17 — The accept forwards offered_at (security review portion 25, F-fdcc8dfd91).
 *   v1.1.0 — 2026-12-08 — The offer forwards keep_organism (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalRecord, optionalBoolean, query } from './tool-call-helpers.js';

const enc = encodeURIComponent;
const base = (appId: string) => `/v1/apps/${enc(appId)}/transfer`;

export const appTransferCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET|POST|DELETE /v1/apps/:appId/transfer, POST .../accept | .../decline, GET /v1/me/app-offers
    name: 'aimeat_app_transfer',
    handler: ({ client }, input) => {
      const action = requiredString(input, 'action');
      if (action === 'list') return client.get('/v1/me/app-offers');
      const at = base(requiredString(input, 'app_id'));
      if (action === 'preview') return client.get(at);
      if (action === 'cancel') return client.delete(at);
      if (action === 'accept') {
        const offeredAt = optionalString(input, 'offered_at');
        return client.post(`${at}/accept`, offeredAt ? { offered_at: offeredAt } : {});
      }
      if (action === 'decline') return client.post(`${at}/decline`, {});
      const choices = optionalRecord(input, 'choices');
      const note = optionalString(input, 'note');
      const keep = optionalBoolean(input, 'keep_organism');
      return client.post(at, {
        to: requiredString(input, 'to'), ...(choices ? { choices } : {}), ...(note ? { note } : {}), ...(keep !== undefined ? { keep_organism: keep } : {}),
      });
    },
  },
  {
    // → GET /v1/me/erasure-plan
    name: 'aimeat_owner_erasure_plan',
    handler: ({ client }, input) => {
      const apps = optionalRecord(input, 'apps');
      return client.get(`/v1/me/erasure-plan${query({ apps: apps ? JSON.stringify(apps) : undefined })}`);
    },
  },
];
