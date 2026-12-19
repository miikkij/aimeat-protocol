/**
 * @file src/tool-dispatch/tool-call-defs-event-targets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch definitions of the operator's tools for the node's event targets
 *   and the operator alerts: each is a thin call of the REST route the node's own MCP tool shares
 *   its service with (routes/admin/event-targets.ts). The route decides everything.
 * @structure eventTargetCliTools
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import type { ConnectCliToolDefinition, JsonObject } from './tool-call-helpers.js';
import { requiredString, optionalString, optionalBoolean, optionalArray, optionalRecord } from './tool-call-helpers.js';

const enc = encodeURIComponent;
const TARGET_STRINGS = ['name', 'type', 'address', 'format', 'header', 'ca'] as const;

/** The fields of a target that were given. An empty `secret`, `header` or `ca` is passed on: it removes the value. */
function targetBody(input: JsonObject): JsonObject {
  const body: JsonObject = {};
  for (const f of TARGET_STRINGS) { const v = optionalString(input, f); if (v !== undefined) body[f] = v; }
  if (typeof input.secret === 'string') body.secret = input.secret;
  for (const f of ['header', 'ca'] as const) if (input[f] === '') body[f] = '';
  const kinds = optionalArray(input, 'kinds');
  if (kinds) body.kinds = kinds;
  const enabled = optionalBoolean(input, 'enabled');
  if (enabled !== undefined) body.enabled = enabled;
  return body;
}

export const eventTargetCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET /v1/admin/event-targets
    name: 'aimeat_admin_event_targets',
    handler: ({ client }) => client.get('/v1/admin/event-targets'),
  },
  {
    // → POST /v1/admin/event-targets (no id) or PUT /v1/admin/event-targets/:id
    name: 'aimeat_admin_event_target_set',
    handler: ({ client }, input) => {
      const id = optionalString(input, 'id');
      return id ? client.put(`/v1/admin/event-targets/${enc(id)}`, targetBody(input)) : client.post('/v1/admin/event-targets', targetBody(input));
    },
  },
  {
    // → DELETE /v1/admin/event-targets/:id
    name: 'aimeat_admin_event_target_delete',
    handler: ({ client }, input) => client.delete(`/v1/admin/event-targets/${enc(requiredString(input, 'id'))}`),
  },
  {
    // → POST /v1/admin/event-targets/:id/test
    name: 'aimeat_admin_event_target_test',
    handler: ({ client }, input) => client.post(`/v1/admin/event-targets/${enc(requiredString(input, 'id'))}/test`, {}),
  },
  {
    // → GET /v1/admin/operator-alerts; PUT when `alerts` or `emails` is given; POST …/test when `test` is.
    name: 'aimeat_admin_operator_alerts',
    handler: async ({ client }, input) => {
      const alerts = optionalRecord(input, 'alerts');
      const emails = optionalArray(input, 'emails');
      const test = optionalString(input, 'test');
      if (alerts || emails) {
        const last = await client.put('/v1/admin/operator-alerts', { ...(alerts ? { alerts } : {}), ...(emails ? { emails } : {}) });
        if (!test) return last;
      }
      if (test) return client.post('/v1/admin/operator-alerts/test', { channel: test });
      return client.get('/v1/admin/operator-alerts');
    },
  },
];
