/**
 * @file src/tool-dispatch/tool-call-defs-account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch of aimeat_account_move (federation phase 4): a thin proxy over the
 *   REST routes in routes/identity/person-identity.ts.
 * @structure accountMoveCliTools[]
 * @usage import { accountMoveCliTools } from './tool-call-defs-account-move.js';
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial: action status -> GET /v1/identity.
 */
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';
import { optionalString } from './tool-call-helpers.js';

export const accountMoveCliTools: ConnectCliToolDefinition[] = [
  {
    name: 'aimeat_account_move',
    handler: async ({ client }, input) => {
      const action = optionalString(input, 'action');
      if (action === 'status') return client.get('/v1/identity');
      throw new Error('INVALID_INPUT: action is status.');
    },
  },
];
