/**
 * @file src/tool-catalog/definitions/account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalog entry of a person's persistent identifier and home move:
 *   aimeat_account_move (federation phase 4, plan doc-mxmp8be9l8tj). REST: routes/identity/; the
 *   rules: services/identity/.
 * @structure accountMoveTools — the one definition
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — What the move leaves at the old server (`left`; security review, decisions of portions 53 and 54).
 *   2026-12-24 — What does not move, and when confirm needs the request id (security review portion 53).
 *   v1.1.0 — 2026-12-14 — The home move: status answers the move too; start, confirm, cancel, arrived and
 *     move_key, which the person does in person, so an agent's call answers the page to do it on (4.2).
 *   v1.0.0 — 2026-12-14 — Initial: action "status" (federation phase 4, 4.1).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { KeyMoveAgentsSchema, PersonLogSchema } from '../../models/person-move.js';

export const ACCOUNT_MOVE_ACTIONS = ['status', 'start', 'confirm', 'cancel', 'arrived', 'move_key', 'with_key'] as const;

export const accountMoveTools = [
  {
    name: 'aimeat_account_move',
    description: 'The person\'s persistent identifier and their home, and moving their home to another AIMEAT server. '
      + 'action "status" answers the identifier (it never changes, so the person\'s member accounts on other servers follow them when their address or home changes), the address and home it names now, every earlier address, whether this is their home or a member account of a home elsewhere, whether they made a move key, and the move they asked here or that waits for them here. '
      + 'Moving a home: the person signs in on the new server through their home once, so they have a member account there; on the NEW server "start" asks the old home; on the OLD home "confirm" moves them (with `move_key` when they made one) or "cancel" refuses; then their account, agents (with their keys), morsels and memory move, their teams on every server stay, and their member accounts elsewhere follow them; on the new server "arrived" tells the old home that everything is there, and it removes its copies (otherwise after 30 days). Credentials such as an AI key, and the records and files of shared places, do not move: status names the credentials under move_out.leaving.secrets and, on the new server, what did not move under move_in.not_moved, so the person stores those again. A workflow that starts by a schedule or an event arrives without its start, so it does not run at both homes: move_in.workflows_waiting names them, and saving one on the new server (aimeat_workflow_save) starts it there. Connected accounts and scheduled posts do not move: `left` (in the answer of confirm and arrived, and under move_out and move_in) counts them, they still work on the old server and the person can remove them there; it also names the home computers whose permission to act in the account the move ends, which the person can give again. "move_key" makes a key only they hold, shown once: from then on a move needs it as well as their sign-in. '
      + 'Without the old home (it is gone, or refuses): on the new server, signed in to an account there (their member account, or a new account), "with_key" moves them with `move_key`, `log` (person_log.home of the account export they took at the old home; a member account\'s own copy is used when left out) and `agents` (the export\'s agents, so they move with their keys); their records and files come back from the same export: POST /v1/memory/import takes the export\'s memory lines as they are, and aimeat_storage_upload takes each file. '
      + 'start, confirm, cancel, arrived, move_key and with_key change where the account is, so the person does them in person: for your call the answer is the page where they press it. The same as GET /v1/identity and /v1/identity/move, and POST /v1/identity/move, /move/confirm, /move/cancel, /move/arrived, /move/with-key and /v1/identity/move-key.',
    caller: 'agent', othersText: 'none',
    visibility: agentEverywhere,
    annotations: { title: 'Home and identifier', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    scope: 'memory:read',
    surfaces: ['agent'],
    input: {
      action: { type: 'string', enum: [...ACCOUNT_MOVE_ACTIONS], required: true, description: 'status (the default use), start, confirm, cancel, arrived, move_key or with_key.', zod: z.enum(ACCOUNT_MOVE_ACTIONS) },
      request_id: { type: 'string', description: 'For confirm: the request id of the move the person saw, as status shows it under move_out. Optional while one move asked; needed when status shows move_out.replaced, because the move took the place of another server\'s request.', zod: z.string().max(80) },
      move_key: { type: 'string', description: 'For confirm: the person\'s move key, when they made one; for with_key, required. It signs the move and is not kept.', zod: z.string().max(200) },
      log: { type: 'object', description: 'For with_key: the person\'s log, person_log.home of the account export from the old home.', zod: PersonLogSchema },
      agents: { type: 'array', description: 'For with_key: the agents of the account export, each { gaii, public_key, default_scopes }.', zod: KeyMoveAgentsSchema },
    },
  },
] as const satisfies readonly AimeatToolDefinition[];
