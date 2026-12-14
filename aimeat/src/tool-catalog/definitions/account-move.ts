/**
 * @file src/tool-catalog/definitions/account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog entry of a person's persistent identifier and home move:
 *   aimeat_account_move (federation phase 4, plan doc-mxmp8be9l8tj). REST: routes/identity/person-identity.ts;
 *   the rules: services/identity/.
 * @structure accountMoveTools — the one definition
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial: action "status" (federation phase 4, 4.1).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const accountMoveTools = [
  {
    name: 'aimeat_account_move',
    description: 'The person\'s persistent identifier and their home. action "status" answers the identifier (it never changes, so the person\'s member accounts on other AIMEAT servers follow them when their address or home changes), the address and home it names now, every earlier address, whether this is their home or a member account of a home elsewhere, and whether they made a move key (with it they can move their home without the old one). The same as GET /v1/identity.',
    caller: 'agent',
    visibility: agentEverywhere,
    annotations: { title: 'Home and identifier', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: ['status'], required: true, description: 'status: the identifier, the address and home, the earlier addresses and whether a move key exists.', zod: z.enum(['status']) },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
