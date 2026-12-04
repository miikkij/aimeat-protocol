/**
 * @file src/tool-dispatch/tool-call-defs-cultivar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch definitions of the Cultivar tools: each one calls the REST route
 *   the node MCP tool's service function is also behind (routes/cultivar/cultivar.ts). A handler
 *   decides nothing; the reach, the ownership and the input rules are the route's.
 * @structure cultivarCliTools
 * @usage import { cultivarCliTools } from './tool-call-defs-cultivar.js';
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial: search, get, take, copies, offer, try, status.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalBoolean, optionalNumber, optionalString, query, requiredString } from './tool-call-helpers.js';

const partPath = (input: Record<string, unknown>): string => `/v1/cultivar/parts/${encodeURIComponent(requiredString(input, 'part'))}`;

export const cultivarCliTools: ConnectCliToolDefinition[] = [
  {
    // → GET /v1/cultivar/parts; view "queue" → GET /v1/cultivar/queue; view "health" → GET /v1/admin/cultivar
    name: 'aimeat_cultivar_search',
    handler: ({ client }, input) => {
      const view = optionalString(input, 'view');
      if (view === 'queue') return client.get(`/v1/cultivar/queue${query({ node: optionalBoolean(input, 'node') })}`);
      if (view === 'health') return client.get('/v1/admin/cultivar');
      return client.get(`/v1/cultivar/parts${query({
        situation: optionalString(input, 'situation'), use: optionalString(input, 'use'),
        status: optionalString(input, 'status'), limit: optionalNumber(input, 'limit'),
      })}`);
    },
  },
  {
    // → GET /v1/cultivar/parts/:name
    name: 'aimeat_cultivar_get',
    handler: ({ client }, input) => client.get(partPath(input)),
  },
  {
    // → GET /v1/cultivar/parts/:name/take
    name: 'aimeat_cultivar_take',
    handler: ({ client }, input) => client.get(`${partPath(input)}/take${query({ version: optionalString(input, 'version'), from: optionalString(input, 'from') })}`),
  },
  {
    // → GET /v1/cultivar/apps/:owner/:name; the owner "-" stands for the caller's own account
    name: 'aimeat_cultivar_copies',
    handler: ({ client }, input) => client.get(
      `/v1/cultivar/apps/${encodeURIComponent(optionalString(input, 'owner') ?? '-')}/${encodeURIComponent(requiredString(input, 'app'))}`),
  },
  {
    // → POST /v1/cultivar/parts
    name: 'aimeat_cultivar_offer',
    handler: ({ client }, input) => client.post('/v1/cultivar/parts', Object.fromEntries(
      (['part', 'text', 'what', 'urgent', 'promises', 'run'] as const).filter((k) => input[k] !== undefined).map((k) => [k, input[k]]))),
  },
  {
    // → POST /v1/cultivar/parts/:name/try
    name: 'aimeat_cultivar_try',
    handler: ({ client }, input) => client.post(`${partPath(input)}/try`, { text: input.text, ...(input.taken !== undefined ? { taken: input.taken } : {}) }),
  },
  {
    // → POST /v1/cultivar/parts/:name/status; remove: true → DELETE /v1/cultivar/parts/:name
    name: 'aimeat_cultivar_status',
    handler: ({ client }, input) => (input.remove === true
      ? client.delete(partPath(input))
      : client.post(`${partPath(input)}/status`, Object.fromEntries(
        (['status', 'urgent'] as const).filter((k) => input[k] !== undefined).map((k) => [k, input[k]])))),
  },
];
