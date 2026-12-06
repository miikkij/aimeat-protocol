/**
 * @file src/tool-dispatch/tool-call-defs-privacy-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_privacy_proof for the shell / local-call dispatch and the connector MCP: a thin
 *   proxy over /v1/privacy-proof (routes/owners/privacy-proof.ts), which decides who may read the facts and
 *   who may make a proof. Every declared parameter is forwarded;
 *   test/unit/cli-tool-param-forwarding.test.ts invokes this handler.
 * @structure privacyProofCliTools[]
 * @usage import { privacyProofCliTools } from './tool-call-defs-privacy-proof.js';
 * @version-history
 *   v1.0.1 — 2026-12-06 — The REST route's file is named at its new path (routes/owners/privacy-proof.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import { optionalString, query, requiredString, type ConnectCliToolDefinition } from './tool-call-helpers.js';

export const privacyProofCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_privacy_proof',
    handler: ({ client }, input) => {
      const action = requiredString(input, 'action');
      const lang = optionalString(input, 'lang');
      const from = optionalString(input, 'from');
      const to = optionalString(input, 'to');
      const name = optionalString(input, 'in_name_of');
      // → POST /v1/privacy-proof
      if (action === 'make') {
        return client.post('/v1/privacy-proof', {
          ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}),
          ...(name !== undefined ? { in_name_of: name } : {}),
          ...(lang !== undefined ? { lang } : {}),
        });
      }
      // → GET /v1/privacy-proof/:id. The id is forwarded whenever it is given: the route branches on it.
      const id = optionalString(input, 'id');
      if (action === 'read' || (id !== undefined && action !== 'list' && action !== 'preview')) {
        return client.get(`/v1/privacy-proof/${encodeURIComponent(id ?? '')}${query({ lang })}`);
      }
      // → GET /v1/privacy-proof
      if (action === 'list') return client.get('/v1/privacy-proof');
      // → GET /v1/privacy-proof/facts
      return client.get(`/v1/privacy-proof/facts${query({ from, to, lang, in_name_of: name })}`);
    },
  },
];
