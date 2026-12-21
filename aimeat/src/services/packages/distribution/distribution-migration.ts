/**
 * @file services/packages/distribution/distribution-migration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The start step that moves every package grant written before AIMEAT groups into a
 *   one-member group, with no change in what any node is served (design doc-mx8wp3bjj2mt, B; approved
 *   4.12.2026). Runs at every start before the node serves, and does nothing for a grant that is
 *   already written from groups (`fromGroups`), so a node that ran older code in between is moved too.
 *
 *   ONE GROUP PER (OWNER, NODE). The owner is the seller node for a sold grant (`sellerOf`), else the
 *   account that made the grant (`grantedBy`). One group holds every package that owner gave that node.
 *   Its name is the node id.
 *
 *   PROOF BEFORE THE SWITCH (.claude/rules/backend.md, a migration acts only on positive evidence). For
 *   each grant the step computes the grant the groups now give (distribution-grants.ts computeGrant)
 *   and compares it with the stored grant: end of updates, channel, key, seller, terms, note. Equal:
 *   the grant is marked `fromGroups` and nothing else changes. Different: the group row is taken back,
 *   the grant stays exactly as it was, and the Security page gets one incident that names each case.
 *   A grant bound to no key becomes a member with no key; it is not served, as before.
 *
 *   Then every grant is written again from the groups (reconcileAllGrants), which sets right what a
 *   stop between a grant write and a group write left behind.
 * @structure DISTRIBUTION_MIGRATION_INCIDENT_TYPE · migrateGrantsToGroups() · startDistribution()
 * @usage await startDistribution(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   2026-12-17 — The start's reconcile runs after the node serves; startDistribution answers its
 *     promise as `reconciled` (security review portion 28, F-90d5892001).
 *   v1.0.0 — 2026-12-04 — Initial (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { sellerOf, type PackageEntitlement } from '../sale/package-entitlements.js';
import { listAllGrants, writeGrant } from '../sale/package-grant-shards.js';
import { recordSecurityIncident } from '../../security-incident.js';
import { logger } from '../../../utils/logger.js';
import { computeGrant, reconcileAllGrants } from './distribution-grants.js';
import { singleNodeGroup } from './distribution-groups.js';

export const DISTRIBUTION_MIGRATION_INCIDENT_TYPE = 'package_grant_not_in_group';

/** How many cases an incident names before it says how many more. */
const NAMED = 20;

const sameTerms = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Move the grants that are not written from groups yet. */
export async function migrateGrantsToGroups(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ moved: number; left: Array<{ groupId: string; nodeId: string; reason: string }> }> {
  const left: Array<{ groupId: string; nodeId: string; reason: string }> = [];
  let moved = 0;
  for (const { groupId, grants } of await listAllGrants<PackageEntitlement>(storage)) {
    for (const grant of grants) {
      if (grant.fromGroups) continue;
      const seller = sellerOf(grant);
      const owner = seller ? { kind: 'seller' as const, ref: seller } : { kind: 'account' as const, ref: grant.grantedBy || 'operator' };
      const now = new Date().toISOString();
      const group = await singleNodeGroup(storage, owner, grant.nodeId, { nodeKey: grant.nodeKey ?? null, nodeUrl: null, actor: 'migration', now });
      const had = (await storage.listDistributionPackages([group.id])).find(d => d.packageGroupId === groupId);
      await storage.putDistributionPackage({
        groupId: group.id, packageGroupId: groupId, updatesUntil: grant.updatesUntil, channel: grant.channel === 'beta' ? 'beta' : 'stable',
        terms: (grant.terms ?? null) as Record<string, unknown> | null, since: had?.since ?? grant.grantedAt ?? now, updatedAt: now,
      });
      const { next } = await computeGrant(storage, groupId, grant.nodeId, { mode: 'end', actor: 'migration', now });
      const differs = !next ? 'the groups give no grant'
        : next.updatesUntil !== grant.updatesUntil ? `the end of updates would be ${next.updatesUntil ?? 'none'} instead of ${grant.updatesUntil ?? 'none'}`
          : (next.channel ?? 'stable') !== (grant.channel ?? 'stable') ? `the channel would be ${next.channel} instead of ${grant.channel ?? 'stable'}`
            : next.nodeKey !== grant.nodeKey ? 'the node key would change'
              : next.soldBy !== seller ? `the seller would be ${next.soldBy ?? 'none'} instead of ${seller ?? 'none'}`
                : !sameTerms(next.terms, grant.terms) ? 'the sale terms would change'
                  : next.note !== grant.note ? 'the note would change' : null;
      if (differs) {
        // Taken back: the grant stays exactly as it is, outside the groups.
        if (had) await storage.putDistributionPackage(had);
        else await storage.deleteDistributionPackage(group.id, groupId);
        if (!(await storage.listDistributionPackages([group.id])).length) await storage.deleteDistributionGroup(group.id);
        left.push({ groupId, nodeId: grant.nodeId, reason: differs });
        continue;
      }
      await writeGrant<PackageEntitlement>(storage, groupId, grant.nodeId, { ...grant, fromGroups: true });
      moved++;
    }
  }
  if (left.length) {
    const lines = left.slice(0, NAMED).map((u, i) => `${i + 1}. ${u.nodeId} for ${u.groupId}: ${u.reason}`);
    const more = left.length > NAMED ? `; and ${left.length - NAMED} more` : '';
    await recordSecurityIncident(storage, config as AimeatConfig, {
      type: DISTRIBUTION_MIGRATION_INCIDENT_TYPE,
      code: 'PACKAGE_GRANT_NOT_IN_GROUP',
      actorGhii: `system@${config.nodeId}`,
      actorName: 'node',
      source: 'boot',
      detail: `${left.length} package grant(s) could not be moved into an AIMEAT group without changing what the node is served: ${lines.join('; ')}${more}. `
        + 'They stay exactly as they were and are served as before. A change to such a node through an AIMEAT group (aimeat_package_distribution) '
        + 'or the grant API decides it from then on. Nothing else was changed.',
      params: { count: String(left.length) },
    });
    logger.warn(`${left.length} package grant(s) stayed outside the AIMEAT groups; see the Security page`);
  }
  if (moved) logger.info('Package grants moved into AIMEAT groups', { moved });
  return { moved, left };
}

/**
 * At start: move what is not in a group yet (awaited, before the node serves), then write every grant
 * again from the groups. The second step's work grows with packages times members, so it runs after
 * the node serves: the order of writes (distribution-grants.ts) leaves a grant that gives less than its
 * groups after a stop, never more, so nothing is served early meanwhile (F-90d5892001).
 */
export async function startDistribution(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<{ reconciled: Promise<void> }> {
  await migrateGrantsToGroups(storage, config);
  const reconciled = reconcileAllGrants(storage).then(() => undefined)
    .catch((err: unknown) => { logger.error('AIMEAT groups: writing the grants again from the groups failed; the daily job tries again', { error: String(err) }); });
  return { reconciled };
}
