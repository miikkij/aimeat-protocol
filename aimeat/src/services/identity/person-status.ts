/**
 * @file src/services/identity/person-status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's AI or page reads about their persistent identifier (federation
 *   phase 4, 4.1): the identifier, the address and home the log names now, every earlier address,
 *   and whether the person holds a move key. One answer for GET /v1/identity and the MCP tool
 *   aimeat_account_move "status".
 *
 *   For a person whose home is this node the log is made the first time it is asked for. A member
 *   account (a person whose home is another node) answers its home and the identifier its home
 *   vouched for; its log is kept by the home. A visitor's identity lives at their home and is not
 *   answered here.
 * @structure IdentityStatus · identityStatus()
 * @usage const out = await identityStatus({ storage, config }, caller);
 * @version-history
 *   v1.1.0 — 2026-12-14 — `move`: the move the person asked here and the one that waits for them (4.2).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { FEDERATION_PROVIDER, PERSON_PROVIDER } from '../member-account/lookup.js';
import { verifyPersonLog } from '../identity-record/person-log.js';
import { homeLogOf } from '../identity-record/person-store.js';
import { moveStatus } from './move-new.js';

export interface IdentityStatus {
  person_id: string | null;
  address: string;
  home: { node_id: string; url: string | null };
  /** The person's home is another node; this account is their member account here. */
  member_account: boolean;
  move_key: boolean;
  addresses: string[];
  /** The move the person asked here, and the one that waits for them here (move-new.ts moveStatus). */
  move: Awaited<ReturnType<typeof moveStatus>>;
}

type Refusal = { ok: false; status: number; code: string; message: string };

export async function identityStatus(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'> },
  caller: Pick<CallerContext, 'visitor' | 'anonymous' | 'owner' | 'ownerGhii'>,
): Promise<{ ok: true; status: IdentityStatus } | Refusal> {
  if (caller.visitor || caller.anonymous) {
    return { ok: false, status: 403, code: 'NOT_YOUR_HOME', message: 'Your identifier is kept by your home node. Ask it there.' };
  }
  const owner = await deps.storage.getOwner(caller.owner);
  const record = await deps.storage.getGHII(caller.ownerGhii);
  if (!owner || !record) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No account was found for this caller.' };
  if (owner.managedBy?.startsWith('federation:')) {
    const ids = record.externalIdentities ?? {};
    const address = ids[FEDERATION_PROVIDER] ?? record.ghii;
    return {
      ok: true,
      status: {
        person_id: ids[PERSON_PROVIDER] ?? null, address, home: { node_id: owner.managedBy.slice('federation:'.length), url: null },
        member_account: true, move_key: false, addresses: (ids.federation_addresses ?? address).split(',').filter(Boolean),
        move: await moveStatus(deps, record.ghii),
      },
    };
  }
  const log = await homeLogOf(deps.storage, deps.config, record.ghii);
  const read = await verifyPersonLog(log);
  if (!read.ok) return { ok: false, status: 500, code: read.code, message: read.message };
  const s = read.state;
  return {
    ok: true,
    status: {
      person_id: s.id, address: s.ghii, home: { node_id: s.home.node_id, url: s.home.url },
      member_account: false, move_key: !!s.moveKey, addresses: s.addresses,
      move: await moveStatus(deps, record.ghii),
    },
  };
}
