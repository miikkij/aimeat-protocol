/**
 * @file tool-dispatch/tool-call-defs-build-with-you.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The "build it with you" tools on the CLI dispatch (`/local/call/<tool>`) and the
 *   connector MCP: a thin REST proxy over /v1/build-with-you/*, so the node decides everything
 *   (services/builder/with-you.ts, services/activity/place-trail.ts).
 * @version-history
 *   v1.3.0 — 2026-12-05 — aimeat_trail_list with `export` reaches the approvals export routes, with
 *     reach, organism_id and lang (routes/owners/approvals-export.ts).
 *   v1.2.0 — 2026-11-26 — aimeat_trail_list forwards actor, app and summary.
 *   v1.1.0 — 2026-11-01 — aimeat_build_request_submit forwards `spec`, the four fields as one object.
 *   v1.0.0 — 2026-11-01 — Initial ("Rakennamme kanssasi").
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { inputError, optionalString, query } from './tool-call-helpers.js';

const BASE = '/v1/build-with-you';

export const buildWithYouCliTools: ConnectCliToolDefinition[] = [
  {
    // → POST /v1/build-with-you/request (routes/build-with-you.ts)
    name: 'aimeat_build_request_submit',
    handler: ({ client }, input) => {
      const body: Record<string, unknown> = {};
      for (const k of ['what', 'forWhom', 'use', 'readyWhen', 'lang', 'email'] as const) {
        const v = optionalString(input, k);
        if (v !== undefined) body[k] = v;
      }
      if (input.spec && typeof input.spec === 'object' && !Array.isArray(input.spec)) body.spec = input.spec;
      return client.post(`${BASE}/request`, body);
    },
  },
  {
    // → GET /v1/build-with-you/request
    name: 'aimeat_build_request_status',
    handler: ({ client }) => client.get(`${BASE}/request`),
  },
  {
    // → GET /v1/build-with-you/trail
    // With `export`: the approvals export (routes/owners/approvals-export.ts). start → POST, status → GET
    // …/current, cancel → DELETE …/current, under /v1/owners/:name/approvals-export for reach own and
    // /v1/organisms/:id/approvals-export for reach organism; since, before and limit are the body's
    // from, to and max_rows.
    name: 'aimeat_trail_list',
    handler: ({ client, config }, input) => {
      const exp = optionalString(input, 'export');
      if (exp !== undefined) {
        const organism = optionalString(input, 'organism_id');
        if (optionalString(input, 'reach') === 'organism' && !organism) throw inputError('With reach "organism", organism_id names the organism.');
        const base = optionalString(input, 'reach') === 'organism'
          ? `/v1/organisms/${encodeURIComponent(organism as string)}/approvals-export`
          : `/v1/owners/${encodeURIComponent(config.owner)}/approvals-export`;
        if (exp === 'start') {
          const body: Record<string, unknown> = {};
          const since = optionalString(input, 'since');
          const before = optionalString(input, 'before');
          const lang = optionalString(input, 'lang');
          if (since !== undefined) body.from = since;
          if (before !== undefined) body.to = before;
          if (typeof input.limit === 'number') body.max_rows = input.limit;
          if (lang !== undefined) body.lang = lang;
          return client.post(base, body);
        }
        if (exp === 'cancel') return client.delete(`${base}/current`);
        if (exp === 'status') return client.get(`${base}/current`);
        throw inputError('export is start, status or cancel.');
      }
      const limit = typeof input.limit === 'number' ? String(input.limit) : undefined;
      return client.get(`${BASE}/trail${query({
        since: optionalString(input, 'since'), before: optionalString(input, 'before'), limit,
        actor: optionalString(input, 'actor'), app: optionalString(input, 'app'), summary: input.summary === true ? 'true' : undefined,
      })}`);
    },
  },
];
