/**
 * @file src/services/identity/in-person.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who takes a step of a home move or makes a move key: the person, signed in themselves
 *   (Core FED-43: never an agent or a token). An agent is refused whatever its owner granted it, and so
 *   is a personal access token, an owner-level one included: the step changes which node opens the
 *   account. The REST routes (routes/identity/person-move.ts) and aimeat_account_move ask this one
 *   function, and the answer names the page where the person takes the step.
 * @structure MovePersonRefusal · movePage(config) · movePersonRefusal(config, caller)
 * @usage const no = movePersonRefusal(config, caller); if (no) return no;
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial: one question for the routes and the MCP tool, which had two.
 */
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';

export interface MovePersonRefusal { ok: false; status: 403; code: 'OWNER_IN_PERSON'; message: string }

/** Where the person takes the steps of a move and makes a move key. */
export const movePage = (config: Pick<AimeatConfig, 'baseUrl'>): string => `${config.baseUrl.replace(/\/+$/, '')}/v1/profile?tab=access#ac-signin`;

/** The refusal of a caller who is not the person signed in themselves, or null. */
export function movePersonRefusal(config: Pick<AimeatConfig, 'baseUrl'>, caller: Pick<CallerContext, 'isPerson' | 'via'>): MovePersonRefusal | null {
  if (caller.isPerson && caller.via === 'session') return null;
  return {
    ok: false, status: 403, code: 'OWNER_IN_PERSON',
    message: `The person does this in person, signed in themselves: give them ${movePage(config)}, where they press it. "status" shows how it stands.`,
  };
}
