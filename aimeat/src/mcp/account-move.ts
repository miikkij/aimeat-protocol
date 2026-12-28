/**
 * @file src/mcp/account-move.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_account_move on the node MCP: the person's persistent identifier, their home,
 *   and moving it (federation phase 4). "status" calls services/identity/person-status.ts, the
 *   function GET /v1/identity calls. The other actions change where the account is and who may move
 *   it, so the person does them signed in themselves, as the REST routes ask (one question,
 *   services/identity/in-person.ts): a call in person runs the same service function as the route,
 *   and the call of an agent or an access token is answered with the page where the person presses it.
 * @structure registerAccountMoveTools(mcp, storage, config, peers, caller)
 * @usage registerAccountMoveTools(mcp, storage, config, peers, caller);
 * @version-history
 *   2026-12-28 — An owner-level access token is answered with the page too (Core FED-43).
 *   v1.1.0 — 2026-12-14 — The home move actions (federation phase 4, 4.2).
 *   v1.0.0 — 2026-12-14 — Initial: action "status" (federation phase 4, 4.1).
 */
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import type { PeerInfo } from '../services/federation.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { identityStatus } from '../services/identity/person-status.js';
import { cancelMoveOut, confirmMoveOut } from '../services/identity/move-home.js';
import { confirmArrived, startMoveIn } from '../services/identity/move-new.js';
import { createMoveKey, PersonStoreError } from '../services/identity-record/person-store.js';
import { moveWithKey, type KeyMoveInput } from '../services/identity/move-key.js';
import { movePersonRefusal } from '../services/identity/in-person.js';

type Out = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string };

export function registerAccountMoveTools(
  mcp: McpServer, storage: Storage, config: AimeatConfig, peers: Map<string, PeerInfo> | undefined, caller: () => CallerContext,
): void {
  const deps = { storage, config, peers: peers ?? new Map<string, PeerInfo>() };
  const ok = (data: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const asData = (out: { ok: true } & Record<string, unknown> | { ok: false; code: string; message: string }): Out => {
    if (!out.ok) return { ok: false, code: out.code, message: out.message };
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    return { ok: true, data };
  };
  const run = async (a: Record<string, unknown>): Promise<Out> => {
    const c = caller();
    if (a.action === 'status') {
      const out = await identityStatus(deps, c);
      return out.ok ? { ok: true, data: { ...out.status } } : { ok: false, code: out.code, message: out.message };
    }
    if (!['start', 'confirm', 'cancel', 'arrived', 'move_key', 'with_key'].includes(String(a.action))) {
      return { ok: false, code: 'INVALID_INPUT', message: 'action is status, start, confirm, cancel, arrived, move_key or with_key.' };
    }
    const no = movePersonRefusal(config, c);
    if (no) return { ok: false, code: no.code, message: no.message };
    if (a.action === 'start') return asData(await startMoveIn(deps, c.ownerGhii));
    if (a.action === 'confirm') return asData(await confirmMoveOut(deps, c.ownerGhii, { request_id: a.request_id as string | undefined, move_key: a.move_key as string | undefined }));
    if (a.action === 'cancel') return asData(await cancelMoveOut(deps, c.ownerGhii));
    if (a.action === 'arrived') return asData(await confirmArrived(deps, c.ownerGhii));
    if (a.action === 'with_key') {
      if (typeof a.move_key !== 'string' || !a.move_key) return { ok: false, code: 'INVALID_INPUT', message: 'with_key takes move_key.' };
      return asData(await moveWithKey(deps, c.ownerGhii, { move_key: a.move_key, log: a.log, agents: a.agents as KeyMoveInput['agents'] }));
    }
    try {
      const made = await createMoveKey(storage, config, c.ownerGhii);
      return { ok: true, data: { move_key: made.privateKey, public_key: made.publicKey, person_id: made.state.id } };
    } catch (err) {
      if (err instanceof PersonStoreError) return { ok: false, code: err.code, message: err.message };
      throw err;
    }
  };
  mcp.registerTool('aimeat_account_move', {
    description: descriptionFor('aimeat_account_move'), inputSchema: zodShapeFor('aimeat_account_move'), annotations: annotationsFor('aimeat_account_move'),
  }, async (args) => {
    const out = await run(args as Record<string, unknown>);
    if (!out.ok) return toolError(out.code, out.message);
    return ok(out.data);
  });
}
