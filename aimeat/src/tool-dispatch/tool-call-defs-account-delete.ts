/**
 * @file src/tool-dispatch/tool-call-defs-account-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch of aimeat_account_delete: a thin proxy over GET /v1/owners/:name/erasure
 *   (routes/owners/erasure.ts).
 * @structure accountDeleteCliTools[]
 * @usage import { accountDeleteCliTools } from './tool-call-defs-account-delete.js';
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';

export const accountDeleteCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_account_delete',
    handler: async ({ client, config }) => client.get(`/v1/owners/${encodeURIComponent(config.owner)}/erasure`),
  },
];
