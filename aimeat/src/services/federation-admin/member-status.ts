/**
 * @file src/services/federation-admin/member-status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How the hub sees its members (federation phase 3, decision V8 of 2026-12-13): which
 *   rules and withdrawals each member holds, when it last synced, and its version and health. Which
 *   members are behind is answered in one call (aimeat_federation_network status, GET
 *   /v1/federation/networks) and shown in the Federation page's network section.
 *
 *   WHERE EACH FACT COMES FROM. The rules and withdrawal versions a member holds come with its signed
 *   sync request (GET /v1/federation/networks/:id/documents), which already named them; the hub now
 *   keeps them. The version and the health come from the member's signed heartbeat, which this node
 *   already reads for every peer (PeerInfo.softwareVersion and status). Nothing of a member's people
 *   or data is sent or kept.
 *
 *   COST. One record per network (`network.status.<id>`), written only when a member's versions change
 *   or its last stored sync is more than an hour old, so a member syncing every five minutes writes
 *   about once an hour.
 * @structure noteMemberSync() · readMemberStatus() · memberStatusRows()
 * @usage await noteMemberSync(storage, network.id, member.nodeId, { rules: 3, revocations: 1 });
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { versionsBehind } from './overview.js';
import { compareVersions } from '../node/compare-versions.js';
import { NETWORK_GAII, type HubNetwork } from '../federation/network/store.js';

const STATUS_PREFIX = 'network.status.';
/** A sync whose versions did not change is written again after this long, so `last_sync_at` stays near. */
const RESTAMP_MS = 60 * 60 * 1000;

interface MemberSync { synced_at: string; rules_version: number; revocations_version: number }
interface StatusRecord { members: Record<string, MemberSync> }

const parse = (v: unknown): StatusRecord => {
  const members = (v && typeof v === 'object' && (v as StatusRecord).members) || {};
  return { members: typeof members === 'object' && !Array.isArray(members) ? members as Record<string, MemberSync> : {} };
};

/** Keep what a member said it holds when it synced. */
export async function noteMemberSync(
  storage: Storage, networkId: string, nodeId: string, held: { rules: number; revocations: number }, now = Date.now(),
): Promise<void> {
  const rules = Number.isFinite(held.rules) ? Math.max(0, Math.floor(held.rules)) : 0;
  const revocations = Number.isFinite(held.revocations) ? Math.max(0, Math.floor(held.revocations)) : 0;
  await updateRecord(storage, NETWORK_GAII, STATUS_PREFIX + networkId, parse, cur => {
    const before = cur.members[nodeId];
    if (before && before.rules_version === rules && before.revocations_version === revocations
      && now - Date.parse(before.synced_at) < RESTAMP_MS) return UNCHANGED;
    return { members: { ...cur.members, [nodeId]: { synced_at: new Date(now).toISOString(), rules_version: rules, revocations_version: revocations } } };
  }, { tag: 'federation-network' });
}

export async function readMemberStatus(storage: Storage, networkId: string): Promise<StatusRecord> {
  return parse((await storage.getMemory(NETWORK_GAII, STATUS_PREFIX + networkId))?.value);
}

/** One row per live member: what it holds, its version and health, and whether it is behind. */
export async function memberStatusRows(
  storage: Storage, network: HubNetwork, peers: ReadonlyMap<string, PeerInfo>, ownVersion: string,
): Promise<Array<{
  node_id: string; software_version: string | null; health: string | null; last_sync_at: string | null;
  rules_version: number | null; revocations_version: number | null; rules_behind: boolean; versions_behind: number | null;
}>> {
  const status = await readMemberStatus(storage, network.id);
  const live = network.members.filter(m => !m.revokedAt && !m.supersededAt);
  const versions = [ownVersion, ...live.map(m => peers.get(m.nodeId)?.softwareVersion).filter((v): v is string => !!v)];
  const newest = versions.reduce<string | null>((a, v) => (!a || compareVersions(v, a) > 0 ? v : a), null);
  return live.map(m => {
    const peer = peers.get(m.nodeId);
    const s = status.members[m.nodeId];
    return {
      node_id: m.nodeId,
      software_version: peer?.softwareVersion ?? null,
      health: peer?.status ?? null,
      last_sync_at: s?.synced_at ?? null,
      rules_version: s?.rules_version ?? null,
      revocations_version: s?.revocations_version ?? null,
      // A member that never synced is behind too: it holds no rules of this hub's yet.
      rules_behind: !s || s.rules_version < network.rulesVersion || s.revocations_version < network.revocationsVersion,
      versions_behind: versionsBehind(peer?.softwareVersion ?? null, newest),
    };
  });
}
