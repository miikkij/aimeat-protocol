/**
 * @file services/packages/peer/package-upstream-refresh.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The customer node's side of a package repository: bring every installed copy whose
 *   package came from another node up to what that node now serves.
 *
 *   WHAT IT DOES, PER INSTALL. An install whose package was pulled from another node (the package
 *   record carries `upstream`) and that was not forked:
 *     1. the package is refreshed from its source under the pinned key (pullPackage, fromUpstream):
 *        a newer version becomes a new local version of the package, an older or equal one nothing;
 *     2. when the install is behind the newest local version, and its `autoUpdate` is on, it is
 *        updated as its owner (updateInstanceToLatest, the same act as the Update button), and a
 *        part the owner edited is left alone and reported, as an update always does;
 *     3. and when `autoUpdate` is off, the owner is told once per new version, with an Update
 *        button.
 *   A source that answers UPDATES_ENDED (the repository's monthly fee has run out) is recorded and
 *   the install is left as it is: Jouni's decision 10 of 2026-09-28, the install stays and receives
 *   no updates.
 *
 *   WHO RUNS IT. The daily core job `package-upstream-check` for every owner, and
 *   POST /v1/instances/check-updates (aimeat_package_check_updates) for the caller's own installs, which
 *   does the same without the notification: the person asking is already looking at the answer.
 * @structure RefreshOutcome · hasPackageSource(storage, config) · refreshInstalledPackages(deps, filter, opts)
 * @usage
 *   const outcomes = await refreshInstalledPackages({ storage, config, peers }, { owner }, { notify: false });
 * @version-history
 *   2026-12-26 — A withdrawn row's `round` is read: a version withdrawn again after it was put back is acted
 *     on again (security review portion 63, decision U4-3).
 *   2026-12-26 — While the operator has packages turned off the check brings and offers nothing. A version
 *     its repository withdrew is still acted on (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — hasPackageSource: whether this node has a source to check, asked by the route and the MCP tool.
 *   2026-12-21 — The check reads every install the filter names, a page at a time
 *     (package-withdrawals.ts installedPages), not the first 1000 of the node (security review
 *     portion 29, F-1f2fccef5f).
 *   2026-12-05 — The update passes the peers on, so a package the new version names in expects.packages
 *     can be fetched (package-dependencies.ts).
 *   2026-12-04 — The end of updates of a package distributed to this AIMEAT (not bought) is told without
 *     a renewal (package_distribution_updates_ended).
 *   2026-11-10 — The update notices open the package they are about (packageLink); a renewal sold elsewhere still opens the seller (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   v1.5.0 — 2026-10-05 — The renewal notice links to the seller at the address this node's peer record
 *     holds, never the repository's `sold_by_url` (secaudit 2026-10, PKG-12).
 *   v1.4.0 — 2026-10-02 — A copy of a version the repository withdrew has its extensions switched off and
 *     its owner told once (package-withdrawals.ts), on every check; firstNoticeFor moved to
 *     package-notices.ts unchanged (package sale design, phase 5: T6).
 *   v1.3.0 — 2026-10-02 — The daily check tells the owner once, fourteen days before an install's
 *     updates end, where to renew (package_renewal_due), from the repository's listing.
 *   v1.2.0 — 2026-10-02 — An install with auto-update on is not updated to a version that can do more
 *     than the owner approved: the owner is told once (package_update_needs_approval) and the outcome is
 *     needs_owner (package sale design, T7).
 *   v1.1.0 — 2026-09-30 — The end of updates is said for the owner (UPDATES_ENDED_SENTENCE) and, from
 *     the daily check, notified once (package_updates_ended); the owner read the repository's words.
 *   v1.0.0 — 2026-09-28 — Initial (install packages, phase 3).
 */
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type { Storage, PackageInstanceRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { pullPackage, listRepositoryPackages } from './package-pull.js';
import { updateInstanceToLatest } from '../install/internal/package-migrate.js';
import { packageCapabilities, widenedItems } from '../install/package-capabilities.js';
import { approvedItems } from '../install/package-approvals.js';
import { notify } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { packageLink } from '../../notifications/links.js';
import { resolveGhii } from '../../../utils/ghii-resolver.js';
import { logger } from '../../../utils/logger.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { firstNoticeFor } from '../compose/internal/package-notices.js';
import { actOnWithdrawn, installedPages } from '../compose/package-withdrawals.js';
import { nodeContext } from '../../node/context.js';
import { defaultRepository, distributionOf } from '../catalogue/default-repository.js';
import { installSetRepositories } from '../../install-set/set-trust.js';


/** What a caller is told on a node that has nowhere to get a newer version from. */
export const NO_PACKAGE_SOURCE = 'This node does not exchange packages with other nodes, so there is no source to check.';

/** Whether an install here can have a source: package federation, the default repository, or the
 *  repository an install set named, which stay sources with federation off (install-set/set-trust.ts). */
export async function hasPackageSource(storage: Storage, config: AimeatConfig): Promise<boolean> {
  return config.packageFederationEnabled || !!defaultRepository(config) || (await installSetRepositories(storage)).size > 0;
}

/** What the owner reads when the update service has ended. */
export const UPDATES_ENDED_SENTENCE = 'The update service for this package has ended. The app keeps working as it is. Renew the update service to get new versions.';
/** The notice slot for the end of updates, so the owner is told once, not every night. */
const UPDATES_ENDED_NOTICE = 'updates-ended';

export interface RefreshOutcome {
    instance_id: string;
    owner: string;
    package: string;
    /** A newer version arrived from the source in this run. */
    pulled: boolean;
    /** The version the install is on after this run. */
    version: string;
    /** The newest version this node holds of the package. */
    latest: string;
    /** 'updated' | 'needs_owner' (parts the owner edited) | 'notified' | 'current' | 'updates_ended' | 'error' */
    result: 'updated' | 'needs_owner' | 'notified' | 'current' | 'updates_ended' | 'error';
    detail?: string;
}

export interface RefreshDeps { storage: Storage; config: AimeatConfig; peers: Map<string, PeerInfo> }

/** Run the refresh over the installs `filter` names: one owner's, or every owner's. */
export async function refreshInstalledPackages(
    deps: RefreshDeps, filter: { owner?: string }, opts: { notify: boolean },
): Promise<RefreshOutcome[]> {
    const { storage, config } = deps;
    // Every install the filter names, a page at a time: the daily check read the first 1000 of the
    // node, so the installs past them got no update and no withdrawal (F-1f2fccef5f).
    const instances: PackageInstanceRecord[] = [];
    for await (const inst of installedPages(storage, filter.owner ? { owner: filter.owner } : {})) instances.push(inst);
    const outcomes: RefreshOutcome[] = [];
    // Packages turned off: nothing is brought or offered. The withdrawals below stay, because an
    // extension of a withdrawn version runs whether or not packages are on.
    const off = featureOff(config, 'packages') !== null;
    for (const inst of off ? [] : instances) {
        if (inst.forkedAt) continue;
        const current = await storage.getPackage(inst.packageRecordId);
        const up = current?.upstream ?? (await storage.getLatestPublished(inst.packageGroupId))?.upstream;
        if (!up) continue;
        try {
            outcomes.push(await refreshOne(deps, inst, up.groupId, opts));
        } catch (err) {
            logger.warn('package-upstream-refresh: one install failed, continuing', { instance: inst.id, error: String(err) });
            outcomes.push({ instance_id: inst.id, owner: inst.owner, package: inst.packageGroupId, pulled: false,
                version: inst.packageVersion, latest: inst.packageVersion, result: 'error', detail: String(err) });
        }
    }
    if (outcomes.some(o => o.pulled || o.result === 'updated')) emitChange('instances');
    // A withdrawn version is acted on whoever runs the check: its extensions are what runs by itself.
    await repositoryNotices(deps, instances, { notify: opts.notify && !off });
    return outcomes;
}

/** How long before the end of updates the owner is told where to renew. */
export const RENEWAL_NOTICE_DAYS = 14;

/**
 * What the repository's listing says about each install, read once per repository node. A version
 * of the install the repository withdrew: its extensions off and the owner told (package-withdrawals.ts),
 * every run. Fourteen days before an install's updates end, with `notify`: the owner is told once where
 * to renew, the seller the listing names with its address when the repository knows it (package sale
 * design, section 3). A repository that does not answer is skipped; the next night asks again.
 */
async function repositoryNotices(deps: RefreshDeps, instances: PackageInstanceRecord[], opts: { notify: boolean }): Promise<void> {
    const { storage, config } = deps;
    const now = Date.now();
    const byNode = new Map<string, Array<{ inst: PackageInstanceRecord; groupId: string; version: string }>>();
    for (const inst of instances) {
        if (inst.forkedAt) continue;
        const up = (await storage.getPackage(inst.packageRecordId))?.upstream;
        if (!up) continue;
        byNode.set(up.node, [...(byNode.get(up.node) ?? []), { inst, groupId: up.groupId, version: up.version }]);
    }
    for (const [node, installs] of byNode) {
        const listing = await listRepositoryPackages(deps, node);
        if (!listing.ok) continue;
        for (const row of listing.packages as Array<{ group_id?: string; updates_until?: string | null; sold_by?: string; sold_by_url?: string; withdrawn?: Array<{ version?: string; reason?: string; round?: number }> }>) {
            for (const w of Array.isArray(row.withdrawn) ? row.withdrawn : []) {
                if (typeof w.version !== 'string' || typeof w.reason !== 'string') continue;
                for (const { inst } of installs.filter(i => i.groupId === row.group_id && i.version === w.version)) {
                    await actOnWithdrawn({ storage, config, scheduler: nodeContext().scheduler }, inst, {
                        version: w.version, reason: w.reason.slice(0, 1000), ...(Number.isInteger(w.round) ? { round: w.round } : {}),
                    });
                }
            }
            if (!opts.notify) continue;
            const until = row.updates_until ? Date.parse(row.updates_until) : NaN;
            if (!Number.isFinite(until) || until <= now || until - now > RENEWAL_NOTICE_DAYS * 86_400_000) continue;
            for (const { inst } of installs.filter(i => i.groupId === row.group_id)) {
                if (!await firstNoticeFor(storage, `${inst.id}:renew`, row.updates_until!)) continue;
                const ownerGhii = await resolveGhii(storage, inst.owner, config);
                // The seller's address from this node's own peer record, never the repository's word:
                // a repository named any address as `sold_by_url`, and it became a link in the
                // owner's notifications (secaudit 2026-10, PKG-12).
                const sellerUrl = row.sold_by ? deps.peers.get(row.sold_by)?.url : undefined;
                const where = sellerUrl ? `${stripTrailingSlashes(sellerUrl)}/v1/profile?tab=packages` : packageLink(inst.packageGroupId);
                await notify(storage, ownerGhii, {
                    type: 'package_renewal_due',
                    title: `The updates of ${inst.label} end on ${row.updates_until!.slice(0, 10)}`,
                    body: `${inst.label} keeps working after that, but gets no new versions. ${row.sold_by ? `Renew with ${row.sold_by}.` : 'Renew with the seller you bought it from.'}`,
                    link: where,
                    i18n: { key: 'package_renewal_due', vars: { label: inst.label, date: row.updates_until!.slice(0, 10), seller: row.sold_by ?? '' } },
                });
                emitChange('notifications', ownerGhii);
            }
        }
    }
}

async function refreshOne(
    deps: RefreshDeps, inst: PackageInstanceRecord, upstreamGroupId: string, opts: { notify: boolean },
): Promise<RefreshOutcome> {
    const { storage, config } = deps;
    const base = { instance_id: inst.id, owner: inst.owner, package: inst.packageGroupId };

    const pulled = await pullPackage(deps, { owner: inst.owner, isOperator: false }, { groupId: upstreamGroupId, fromUpstream: true });
    if (!pulled.ok && pulled.code === 'UPDATES_ENDED') {
        // Said for the owner, not in the repository's words: the moment the update service ends is
        // the moment they decide whether to renew it, and "answered 403" told them nothing.
        if (opts.notify && await firstNoticeFor(storage, inst.id, UPDATES_ENDED_NOTICE)) {
            const ownerGhii = await resolveGhii(storage, inst.owner, config);
            // A package distributed to this AIMEAT (not bought) has no update service to renew.
            const distributed = (await distributionOf({ storage, config }, upstreamGroupId))?.source === 'distributed';
            await notify(storage, ownerGhii, distributed ? {
                type: 'package_updates_ended',
                title: `Updates for ${inst.label} have ended`,
                body: `${inst.label} keeps working as it is. This AIMEAT gets no new versions of it.`,
                link: packageLink(inst.packageGroupId),
                i18n: { key: 'package_distribution_updates_ended', vars: { label: inst.label } },
            } : {
                type: 'package_updates_ended',
                title: `The update service for ${inst.label} has ended`,
                body: `${inst.label} keeps working as it is. New versions come again when you renew the update service.`,
                link: packageLink(inst.packageGroupId),
                i18n: { key: 'package_updates_ended', vars: { label: inst.label } },
            });
            emitChange('notifications', ownerGhii);
        }
        return { ...base, pulled: false, version: inst.packageVersion, latest: inst.packageVersion, result: 'updates_ended', detail: UPDATES_ENDED_SENTENCE };
    }
    if (!pulled.ok) {
        return { ...base, pulled: false, version: inst.packageVersion, latest: inst.packageVersion, result: 'error', detail: `${pulled.code}: ${pulled.message}` };
    }
    const didPull = pulled.applied === true;

    const latest = await storage.getLatestPublished(inst.packageGroupId);
    if (!latest || latest.version === inst.packageVersion) {
        return { ...base, pulled: didPull, version: inst.packageVersion, latest: latest?.version ?? inst.packageVersion, result: 'current' };
    }

    if (inst.autoUpdate) {
        const ownerGhii = await resolveGhii(storage, inst.owner, config);
        // A version that can do more than the owner approved is not applied by a job nobody watches
        // (package sale design, T7). The owner is told once, and applies it with the Update button,
        // which is them approving it.
        const widened = widenedItems(await approvedItems(storage, config, inst), packageCapabilities(latest.components, config, inst.owner).items);
        if (widened.length > 0) {
            if (opts.notify && await firstNoticeFor(storage, inst.id, `approval:${latest.version}`)) {
                await notify(storage, ownerGhii, {
                    type: 'package_update_needs_approval',
                    title: `The update of ${inst.label} waits for you`,
                    body: `Version ${latest.version} of ${latest.name} can do more than you approved before. It is not installed until you update it yourself.`,
                    link: packageLink(inst.packageGroupId),
                    i18n: { key: 'package_update_needs_approval', vars: { label: inst.label, version: latest.version, name: latest.name } },
                    actions: [{ id: 'update', label: 'Update', kind: 'api', method: 'POST', endpoint: `/v1/instances/${inst.id}/update`, body: {}, style: 'primary' }],
                });
                emitChange('notifications', ownerGhii);
            }
            return {
                ...base, pulled: didPull, version: inst.packageVersion, latest: latest.version, result: 'needs_owner',
                detail: `The new version can do more than the owner approved (${widened.slice(0, 6).join(', ')}${widened.length > 6 ? ', …' : ''}), so it waits for them.`,
            };
        }
        const out = await updateInstanceToLatest({ storage, config, peers: deps.peers },
            { owner: inst.owner, ownerGhii, sub: ownerGhii, roles: ['owner'], scopes: [] }, { instanceId: inst.id });
        if (!out.ok) return { ...base, pulled: didPull, version: inst.packageVersion, latest: latest.version, result: 'error', detail: `${out.code}: ${out.message}` };
        const after = await storage.getInstance(inst.id);
        const needsOwner = out.answer.needsYou.length > 0;
        return {
            ...base, pulled: didPull, version: after?.packageVersion ?? inst.packageVersion, latest: latest.version,
            result: needsOwner ? 'needs_owner' : 'updated',
            ...(needsOwner ? { detail: `Left for the owner, because they edited them: ${out.answer.needsYou.map(n => n.componentId).join(', ')}` } : {}),
        };
    }

    if (opts.notify && await firstNoticeFor(storage, inst.id, latest.version)) {
        const ownerGhii = await resolveGhii(storage, inst.owner, config);
        await notify(storage, ownerGhii, {
            type: 'package_update_available',
            title: `An update is ready for ${inst.label}`,
            body: `Version ${latest.version} of ${latest.name} is here. Your install is on ${inst.packageVersion}. Updating keeps every part you edited as it is.`,
            link: packageLink(inst.packageGroupId),
            i18n: { key: 'package_update_available', vars: { label: inst.label, version: latest.version, name: latest.name, current: inst.packageVersion } },
            actions: [{ id: 'update', label: 'Update', kind: 'api', method: 'POST', endpoint: `/v1/instances/${inst.id}/update`, body: {}, style: 'primary' }],
        });
        emitChange('notifications', ownerGhii);
        return { ...base, pulled: didPull, version: inst.packageVersion, latest: latest.version, result: 'notified' };
    }
    return { ...base, pulled: didPull, version: inst.packageVersion, latest: latest.version, result: 'current', detail: 'An update is ready; auto-update is off.' };
}

