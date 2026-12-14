/**
 * @file src/tool-catalog/definitions/account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog entry of a person's persistent identifier and home move:
 *   aimeat_account_move (federation phase 4, plan doc-mxmp8be9l8tj). REST: routes/identity/; the
 *   rules: services/identity/.
 * @structure accountMoveTools — the one definition
 * @version-history
 *   v1.1.0 — 2026-12-14 — The home move: status answers the move too; start, confirm, cancel, arrived and
 *     move_key, which the person does in person, so an agent's call answers the page to do it on (4.2).
 *   v1.0.0 — 2026-12-14 — Initial: action "status" (federation phase 4, 4.1).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const ACCOUNT_MOVE_ACTIONS = ['status', 'start', 'confirm', 'cancel', 'arrived', 'move_key'] as const;

export const accountMoveTools = [
  {
    name: 'aimeat_account_move',
    description: 'The person\'s persistent identifier and their home, and moving their home to another AIMEAT server. '
      + 'action "status" answers the identifier (it never changes, so the person\'s member accounts on other servers follow them when their address or home changes), the address and home it names now, every earlier address, whether this is their home or a member account of a home elsewhere, whether they made a move key, and the move they asked here or that waits for them here. '
      + 'Moving a home: the person signs in on the new server through their home once, so they have a member account there; on the NEW server "start" asks the old home; on the OLD home "confirm" moves them (with `move_key` when they made one) or "cancel" refuses; then their account, agents (with their keys), morsels and memory move, their teams on every server stay, and their member accounts elsewhere follow them; on the new server "arrived" tells the old home that everything is there, and it removes its copies (otherwise after 30 days). "move_key" makes a key only they hold, shown once: from then on a move needs it as well as their sign-in. '
      + 'start, confirm, cancel, arrived and move_key change where the account is, so the person does them in person: for your call the answer is the page where they press it. The same as GET /v1/identity and /v1/identity/move, and POST /v1/identity/move, /move/confirm, /move/cancel, /move/arrived and /v1/identity/move-key.',
    caller: 'agent',
    visibility: agentEverywhere,
    annotations: { title: 'Home and identifier', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...ACCOUNT_MOVE_ACTIONS], required: true, description: 'status (the default use), start, confirm, cancel, arrived or move_key.', zod: z.enum(ACCOUNT_MOVE_ACTIONS) },
      request_id: { type: 'string', description: 'For confirm (optional): the move\'s request id, as status shows it under move_out.', zod: z.string().max(80) },
      move_key: { type: 'string', description: 'For confirm: the person\'s move key, when they made one. It signs the move and is not kept.', zod: z.string().max(200) },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
