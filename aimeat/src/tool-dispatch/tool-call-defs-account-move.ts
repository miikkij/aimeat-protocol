/**
 * @file src/tool-dispatch/tool-call-defs-account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CLI dispatch of aimeat_account_move (federation phase 4): a thin proxy over the
 *   REST routes in routes/identity/person-identity.ts.
 * @structure accountMoveCliTools[]
 * @usage import { accountMoveCliTools } from './tool-call-defs-account-move.js';
 * @version-history
 *   v1.1.0 -- 2026-12-14 -- The home move: start, confirm, cancel, arrived and move_key, each its route.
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
      if (action === 'start') return client.post('/v1/identity/move', {});
      if (action === 'confirm') {
        return client.post('/v1/identity/move/confirm', {
          ...(optionalString(input, 'request_id') ? { request_id: optionalString(input, 'request_id') } : {}),
          ...(optionalString(input, 'move_key') ? { move_key: optionalString(input, 'move_key') } : {}),
        });
      }
      if (action === 'cancel') return client.post('/v1/identity/move/cancel', {});
      if (action === 'arrived') return client.post('/v1/identity/move/arrived', {});
      if (action === 'move_key') return client.post('/v1/identity/move-key', {});
      if (action === 'with_key') {
        return client.post('/v1/identity/move/with-key', {
          move_key: optionalString(input, 'move_key') ?? '',
          ...(input.log !== undefined ? { log: input.log } : {}),
          ...(input.agents !== undefined ? { agents: input.agents } : {}),
        });
      }
      throw new Error('INVALID_INPUT: action is status, start, confirm, cancel, arrived, move_key or with_key.');
    },
  },
];
