/**
 * @file src/services/ecosystem/owner-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's view of the outside applications (ecosystem apps, GEAI) connected to the
 *   account, and their removal. GET /v1/ecosystem-apps and DELETE /v1/ecosystem-apps/:app run these
 *   functions, and so do the MCP tools aimeat_ecosystem_app_list and aimeat_ecosystem_app_revoke, so
 *   the person's own AI answers "which outside apps read my data" and removes one with the same
 *   result the Outside apps page gives. Moved out of routes/ecosystem-apps.ts unchanged.
 *
 *   WHAT A REMOVAL TAKES AND WHAT STAYS is one list in this file, REMOVAL_TAKES.
 * @structure ecosystemAppView(record, dataMap) · listOwnerEcosystemApps(storage, owner) · REMOVAL_TAKES ·
 *   endConnections(removal) · revokeOwnerEcosystemApp(deps, owner, app)
 * @usage
 *   const apps = await listOwnerEcosystemApps(storage, owner);
 *   const out = await revokeOwnerEcosystemApp({ storage, config, scheduler }, owner, 'zendesk');
 * @version-history
 *   2026-12-25 — The removal closes the app's posts that wait on a connected account (security review portion
 *     55, change-prover).
 *   2026-12-25 — The providers of the accounts the app connected are told after the removal and within a time
 *     limit, and `provider_access_left` names those that did not end the access (connections/end-at-provider.ts;
 *     security review, decisions of portions 53 and 54).
 *   2026-12-25 — REMOVAL_TAKES: the removal also ends the accounts the app connected, its app
 *     registrations, its event subscriptions, the grants made to it and its undelivered advisories, and
 *     says how much of what it stored stays (security review portion 54).
 *   2026-12-25 — The credentials end through endEcosystemAppCredentials, with the push targets the app
 *     registered for others and its live connection (security review portion 54, coherence C4).
 *   2026-12-24 — Each app is listed with the data map it stated (services/data-map/outside-app-map.ts), and
 *     removing an app removes that map.
 *   2026-12-13 — Removing an app clears its Agent v2 tasks, turns and push targets (clearAgentV2RowsOf).
 *   v1.0.0 — 2026-11-19 — Initial: moved out of routes/ecosystem-apps.ts for the MCP tools (feature
 *     audit 2026-11-19, 4.4 item 2).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, EcosystemAppRecord } from '../../storage/interface.js';
import type { Scheduler } from '../scheduler.js';
import { receiversMadeBy, noticeReceiversKept } from '../receivers/makers.js';
import { endEcosystemAppCredentials } from '../agent/credential-cut.js';
import { forgetRemovedDelegations } from '../connections/delegation-binding.js';
import { accountsToEnd, endAtProviders, noticeAccessLeft, type AccessLeft } from '../connections/end-at-provider.js';
import { announceConnectionChange } from '../connections/live.js';
import { endWaitsOfMaker } from '../connections/waiting-send.js';
import { emitEcosystemBindingRevoked, removeSubscriptions } from './events.js';
import { outboxPrefix, pendingPrefix } from './automation-advisories.js';
import { approvableDataAreas } from '../ecosystem-record/access.js';
import { noteRemoval, type KeptData } from './earlier-data.js';
import { forgetOutsideAppMap, readOutsideAppMap } from '../data-map/outside-app-map.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { logger } from '../../utils/logger.js';

/** One connected outside app as the owner reads it. */
export function ecosystemAppView(a: EcosystemAppRecord, dataMap: DataMap | null): Record<string, unknown> {
    return {
        geai: a.geai,
        app: a.app,
        owner: a.owner,
        display_name: a.displayName,
        description: a.description,
        scopes: a.scopes,
        // An app approved before 2026-11-15 can still hold a `memory` area; it is not shown (L045).
        data_areas: approvableDataAreas(a.dataAreas ?? []),
        status: a.status,
        public_key: a.publicKey,
        capabilities: a.capabilities ?? [],
        automation: a.automation ?? null,
        setup: a.setup ?? null,
        // What the app says about the data it handles, and what it sends elsewhere (`leaves`). Null: it said nothing.
        data_map: dataMap,
        // What the owner allowed other accounts' capabilities to have this app run, and what waits.
        capability_approvals: a.capabilityApprovals ?? [],
        created_at: a.createdAt,
        last_seen: a.lastSeen,
    };
}

/** Every outside app connected to `owner`'s account. */
export async function listOwnerEcosystemApps(storage: Storage, owner: string): Promise<Record<string, unknown>[]> {
    const apps = await storage.getEcosystemAppsByOwner(owner);
    return Promise.all(apps.map(async a => ecosystemAppView(a, await readOutsideAppMap(storage, a.geai))));
}

export type RevokeOutcome =
    | {
        ok: true;
        data: {
            deleted: true; app: string; geai: string;
            /** What ended with the app, counted: REMOVAL_TAKES. */
            removed: { connections: number; provider_clients: number; subscriptions: number };
            /** How much of what the app stored stays with the owner. */
            data_kept: KeptData;
            receivers_kept: Awaited<ReturnType<typeof receiversMadeBy>>;
            /** The accounts it had connected whose access the node could not end at the provider. */
            provider_access_left: AccessLeft[];
        };
    }
    | { ok: false; status: 404; code: 'NOT_FOUND'; message: string };

interface Removal {
    storage: Storage;
    config: AimeatConfig;
    scheduler?: Scheduler | null;
    owner: string;
    ownerGhii: string;
    app: string;
    record: EcosystemAppRecord;
}

/**
 * WHAT THE REMOVAL OF AN ECOSYSTEM APP TAKES, in the order it runs. The app's identity is built from its
 * name, so whatever is left under it passes to the next app of that name: a thing an app can hold, use
 * or be sent belongs in this list. A step answers how many it took, where the answer counts it.
 *
 * `bestEffort`: a failure is logged and the removal goes on. Without it a failure stops the removal; the
 * steps before `record` leave the app on the owner's list then, so the owner can remove it again.
 *
 * WHAT STAYS, on purpose: what the app stored under its own identity, which is the owner's data (the
 * note `ecosystem.removed` tells the next approval of the name about it, earlier-data.ts), and the
 * incoming webhooks it made, which are the owner's and keep working (the answer and a notice name them).
 */
const REMOVAL_TAKES: ReadonlyArray<{ what: string; bestEffort?: true; take(r: Removal): Promise<number | void> }> = [
    // First, while the record exists: the emitter asks it. The app drops its own side on this event.
    { what: 'the app is told', bestEffort: true, take: r => emitEcosystemBindingRevoked(r.storage, r.config, r.ownerGhii, r.record.geai, 'owner_revoked') },
    // Every session, because each approval makes another, and before the record: a token made between
    // the two would outlive an app that is no longer on the owner's list.
    { what: 'its credentials', take: async r => { await endEcosystemAppCredentials(r.storage, r.owner, r.record.geai, { tunnel: 'deleted' }); } },
    // While its connections are stored: the owner of the account a post waits on is told by them.
    { what: 'its posts that wait', take: r => endWaitsOfMaker(r, r.record.geai) },
    { what: 'connections', take: endConnections },
    {
        what: 'provider_clients',
        take: async ({ storage, record }) => {
            let n = 0;
            for (const c of await storage.listPrincipalProviderClients(record.geai)) if (await storage.deletePrincipalProviderClient(c.provider, record.geai)) n++;
            return n;
        },
    },
    { what: 'subscriptions', take: r => removeSubscriptions(r.storage, r.config.nodeId, r.ownerGhii, r.record.geai) },
    // The grants others made to it, its place in organisms, boards and sharing groups: as an agent's end.
    { what: 'the grants made to it', take: async r => { await r.storage.clearGrantsToIdentity(r.record.geai); } },
    { what: 'record', take: async r => { await r.storage.deleteEcosystemApp(r.record.geai); } },
    { what: 'its Agent v2 tasks, turns and push targets', take: async r => { await r.storage.clearAgentV2RowsOf(r.record.geai, new Date().toISOString()); } },
    // The app's statement about itself; an app of this name approved later states its own.
    { what: 'its data map', take: async r => { await forgetOutsideAppMap(r.storage, r.record.geai); } },
    { what: 'its automation recipe', bestEffort: true, take: async r => { await r.storage.deleteAutomationRecipe(r.owner, r.app); } },
    {
        what: 'the schedules that run its capabilities', bestEffort: true,
        take: async ({ storage, scheduler, ownerGhii, app }) => {
            for (const job of await storage.listScheduledJobs({ type: 'eco-capability', ownerScope: ownerGhii })) {
                if ((job.input as { app?: string } | undefined)?.app !== app) continue;
                scheduler?.removeJob(job.id);
                await storage.deleteScheduledJob(job.id);
            }
        },
    },
    {
        what: 'its advisories that wait, for approval or for delivery', bestEffort: true,
        take: async ({ storage, ownerGhii, app }) => {
            for (const prefix of [pendingPrefix(app), outboxPrefix(app)]) {
                for (const item of await storage.listMemory(ownerGhii, { prefix })) await storage.deleteMemory(ownerGhii, item.key);
            }
        },
    },
];

/**
 * Delete the accounts the app connected, with the app's delegations. Their providers are told after the
 * removal (end-at-provider.ts), from what was read before this step.
 */
async function endConnections({ storage, config, record }: Removal): Promise<number> {
    const n = await storage.deleteConnectionsByPrincipal(record.geai);
    if (!n) return 0;
    await forgetRemovedDelegations(storage, config.nodeId);
    announceConnectionChange(record.geai);
    return n;
}

/**
 * Remove the outside app `app` from `owner`'s account: everything REMOVAL_TAKES names goes and what the
 * app stored stays. NOT_FOUND when the owner has no such app.
 */
export async function revokeOwnerEcosystemApp(
    deps: { storage: Storage; config: AimeatConfig; scheduler?: Scheduler | null },
    owner: string,
    app: string,
): Promise<RevokeOutcome> {
    const { storage, config } = deps;
    const record = await storage.getEcosystemAppByOwnerAndApp(owner, app);
    if (!record) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Ecosystem app "${app}" not found under owner "${owner}"` };
    }
    const ownerGhii = `${owner}@${config.nodeId}`;
    // Read while the credentials and the app registrations are stored; the first steps delete them.
    const accounts = await accountsToEnd({ storage, config }, [record.geai]);
    const removal: Removal = { ...deps, owner, ownerGhii, app, record };
    const took: Record<string, number> = {};
    for (const step of REMOVAL_TAKES) {
        const run = step.take(removal);
        const n = await (step.bestEffort ? run.catch(err => { logger.warn(`ecosystem app removal: a step failed and the removal goes on: ${step.what}`, { app, error: String(err) }); }) : run);
        if (typeof n === 'number') took[step.what] = n;
    }
    const dataKept = await noteRemoval(storage, record);
    const receiversKept = await receiversMadeBy(storage, ownerGhii, record.geai);
    await noticeReceiversKept(storage, ownerGhii, app, receiversKept);
    const accessLeft = await endAtProviders(accounts);
    await noticeAccessLeft(storage, ownerGhii, app, accessLeft);

    return {
        ok: true,
        data: {
            deleted: true, app, geai: record.geai,
            removed: { connections: took.connections ?? 0, provider_clients: took.provider_clients ?? 0, subscriptions: took.subscriptions ?? 0 },
            data_kept: dataKept,
            receivers_kept: receiversKept,
            provider_access_left: accessLeft,
        },
    };
}
