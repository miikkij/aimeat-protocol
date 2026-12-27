/**
 * @file services/packages/sale/package-grant-key-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A once-per-node start step: every package grant written before grants recorded the
 *   node's key (package-grant-keys.ts) is bound to a key on positive evidence, and the rest stay bound
 *   to no key, are not served, and are named to the operator on the Security page (secaudit2026nov26;
 *   developer decision 2026-11-28; .claude/rules/backend.md, a migration acts only on positive
 *   evidence).
 *
 *   HOW THIS CODE BASE MIGRATES RECORDS, AND WHY THIS ONE IS A START STEP. Two patterns exist: a
 *   read-time upgrade (package-grant-shards.ts reads an older single record as it is and converts it on
 *   its group's next write) and a once-per-node start step (server-bootstrap/once-only-keep-steps.ts,
 *   claimed with services/once-only-step.ts). A read-time bind would bind each grant to whatever key
 *   the peer table holds on the day of the read, which is the defect itself: a node id registered again
 *   under another key would be bound to that key. So the evidence is read once, at the first start of
 *   this version, before the node serves, and the result is written into each grant.
 *
 *   THE EVIDENCE. A grant bound to no key is bound to:
 *   - the key of the ACTIVE peer under its node id, when nothing shows that the id was registered by
 *     somebody the grant's author does not stand behind after the grant was made. That is: the peer
 *     has no recorded origin (an operator added it, or it is older than origins), or its origin is the
 *     operator's own link (sale-repository, install-set-repository), or the grant itself or another
 *     package of the same author registered it, or the author or one of the author's seller nodes asked
 *     for it, or the peer was registered under that key before the grant was made;
 *   - the key of the PENDING registration of its node id, when that registration was written by this
 *     grant (same package group) and has not expired.
 *   Anything else stays unbound: no active peer of that id, a peer switched off, or a peer another
 *   author's grant or sale registered after this grant was made. Such a grant is not served until its
 *   author or an operator binds it (rebindNodeGrants).
 *
 *   WHEN. Once, recorded under `system@<nodeId>` (PACKAGE_GRANT_KEYS_KEY), before the node serves. A
 *   failed write releases the claim, so the next start runs it again; a grant bound on the first try
 *   has its key and is skipped.
 * @structure PACKAGE_GRANT_KEYS_KEY · PACKAGE_GRANT_KEYS_INCIDENT_TYPE · GrantKeyEvidence · migrationKeyFor() ·
 *   bindPackageGrantKeysOnce()
 * @usage await bindPackageGrantKeysOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-26 — The step does not finish when its incident could not be written (security review portion 59).
 *   v1.0.1 — 2026-11-28 — The peers are read by the node ids the grants name (getFederationPeer), not
 *     as the whole peer table (secaudit2026nov26).
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, FederationPeerRecord } from '../../../storage/interface.js';
import type { PackageEntitlement } from './package-entitlements.js';
import { listAllGrants, writeGrant } from '../../package-grants/package-grant-shards.js';
import { listPeerOrigins, listPendingPeers, pendingExpired, type PeerOrigin, type PendingPeer } from '../../peer/origin.js';
import { listSellers } from './package-sellers.js';
import { ed25519PublicKeyProblem } from '../../../auth/keypair.js';
import { claimOnceOnlyStep } from '../../once-only-step.js';
import { recordRequiredIncident } from '../../security-incident.js';
import { logger } from '../../../utils/logger.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const PACKAGE_GRANT_KEYS_KEY = 'migrations.2026-11-28.package-grant-keys';

/** The Security page incident's type. */
export const PACKAGE_GRANT_KEYS_INCIDENT_TYPE = 'package_grants_unbound';

/** How many unbound grants the incident's detail names before it says how many more. */
const NAMED = 25;

/** What the start step knows about one node id. */
export interface GrantKeyEvidence {
  peer?: { status: string; publicKey: string };
  origin?: PeerOrigin;
  pending?: PendingPeer;
  /** The author column of the package group the origin names, when it names one. */
  originGroupAuthor?: string;
  /** Whether the origin's asker is a seller node of the grant's author. */
  originIsAuthorsSeller: boolean;
}

const lower = (s: string | undefined): string => (s ?? '').toLowerCase();

/** The key a grant from before is bound to, or why it stays unbound. Pure: the step reads, this decides. */
export function migrationKeyFor(
  grant: Pick<PackageEntitlement, 'nodeId' | 'grantedAt'>, groupId: string, author: string | undefined, ev: GrantKeyEvidence, now = Date.now(),
): { key: string } | { reason: string } {
  const { peer, origin, pending } = ev;
  if (peer) {
    if (peer.status !== 'active') return { reason: `the peer ${grant.nodeId} is ${peer.status}` };
    if (!peer.publicKey || ed25519PublicKeyProblem(peer.publicKey)) return { reason: `the peer ${grant.nodeId} has no usable key` };
    const trusted = !origin
      || origin.source === 'sale-repository' || origin.source === 'install-set-repository'
      || origin.groupId === groupId
      || (!!author && lower(origin.by) === lower(author))
      || (!!author && !!ev.originGroupAuthor && lower(ev.originGroupAuthor) === lower(author))
      || ev.originIsAuthorsSeller
      || Date.parse(origin.provenAt) <= Date.parse(grant.grantedAt);
    return trusted
      ? { key: peer.publicKey }
      : { reason: `${grant.nodeId} was registered under its current key by ${origin!.by} (${origin!.source}) after this grant was made` };
  }
  if (pending && !pendingExpired(pending, now) && pending.groupId === groupId && !ed25519PublicKeyProblem(pending.publicKey)) {
    return { key: pending.publicKey };
  }
  return { reason: `no active peer of ${grant.nodeId} is registered here` };
}

/**
 * Bind the grants from before to their node's key, on the evidence above, and name the rest in one
 * Security page incident. Throws when a write fails, and then leaves no record, so the next start runs
 * again. Returns the counts, or null on a node that ran the step before.
 */
export async function bindPackageGrantKeysOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ bound: number; unbound: Array<{ nodeId: string; groupId: string; reason: string }> } | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, PACKAGE_GRANT_KEYS_KEY);
  if (!claim) return null;
  try {
    const all = await listAllGrants<PackageEntitlement>(storage);
    const todo = all.flatMap(({ groupId, grants }) => grants.filter(g => !g.nodeKey).map(grant => ({ groupId, grant })));
    const unbound: Array<{ nodeId: string; groupId: string; reason: string }> = [];
    let bound = 0;
    if (todo.length) {
      // Only the peers the grants name, one read per distinct node id, never the whole peer table.
      const peers = new Map<string, FederationPeerRecord>();
      for (const nodeId of new Set(todo.map(t => t.grant.nodeId))) {
        const peer = await storage.getFederationPeer(nodeId);
        if (peer) peers.set(nodeId, peer);
      }
      const origins = await listPeerOrigins(storage);
      const pending = new Map((await listPendingPeers(storage)).map(p => [p.nodeId, p]));
      const authors = new Map<string, string | undefined>();
      const authorOf = async (groupId: string): Promise<string | undefined> => {
        if (!authors.has(groupId)) authors.set(groupId, (await storage.listVersions(groupId, 1, 0)).versions[0]?.author);
        return authors.get(groupId);
      };
      const sellers = new Map<string, Set<string>>();
      const sellersOf = async (author: string): Promise<Set<string>> => {
        if (!sellers.has(author)) sellers.set(author, new Set((await listSellers(storage, author)).map(s => s.nodeId)));
        return sellers.get(author)!;
      };
      const now = new Date().toISOString();
      for (const { groupId, grant } of todo) {
        const author = await authorOf(groupId);
        const origin = origins.get(grant.nodeId);
        const peer = peers.get(grant.nodeId);
        const decided = migrationKeyFor(grant, groupId, author, {
          ...(peer ? { peer: { status: peer.status, publicKey: peer.publicKey } } : {}),
          ...(origin ? { origin } : {}),
          ...(pending.get(grant.nodeId) ? { pending: pending.get(grant.nodeId)! } : {}),
          ...(origin?.groupId ? { originGroupAuthor: await authorOf(origin.groupId) } : {}),
          originIsAuthorsSeller: !!origin && !!author && (await sellersOf(author)).has(origin.by),
        });
        if ('key' in decided) {
          await writeGrant<PackageEntitlement>(storage, groupId, grant.nodeId, { ...grant, nodeKey: decided.key, keyBoundAt: now, keyBoundVia: 'migration' });
          bound++;
        } else {
          unbound.push({ nodeId: grant.nodeId, groupId, reason: decided.reason });
        }
      }
    }
    if (unbound.length) {
      const lines = unbound.slice(0, NAMED).map((u, i) => `${i + 1}. ${u.nodeId} for ${u.groupId}: ${u.reason}`);
      const more = unbound.length > NAMED ? `; and ${unbound.length - NAMED} more` : '';
      await recordRequiredIncident(storage, config, {
        type: PACKAGE_GRANT_KEYS_INCIDENT_TYPE,
        code: 'PACKAGE_GRANT_UNBOUND',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        detail: `${unbound.length} package grant(s) name a node by its id only, and nothing on this node shows which node key they were meant for: `
          + `${lines.join('; ')}${more}. From this version a grant serves a pull only when the request is signed with the node key the grant holds, `
          + 'so these grants are not served until they are bound to a key. Check the node\'s key (its /.well-known/aimeat publishes it), then bind its grants with '
          + 'POST /v1/package-entitlements/{nodeId}/rebind { "public_key": "<key>" } or the MCP tool aimeat_package_entitlements { action: "rebind", node_id, public_key }. '
          + 'An operator binds every grant of the node in one call; a package author binds their own. Revoke a grant that should not stand. Nothing else was changed.',
        params: { count: String(unbound.length) },
      });
    }
    await claim.finish({ at: new Date().toISOString(), bound, unbound: unbound.length });
    if (unbound.length) logger.warn(`${unbound.length} package grant(s) are bound to no node key and are not served; see the Security page`);
    return { bound, unbound };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
