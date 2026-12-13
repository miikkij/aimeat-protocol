/**
 * @file src/services/app/tools-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which key an app's tool manifest lives under, decided once: `apps.{filename}.tools`,
 *   the app's published filename with its extension.
 *
 *   WHY. aimeat_app_tools_publish took any `app_id` and wrote `apps.{app_id}.tools`, while both app
 *   catalogues (/app-catalog.html and /v1/appcat), the WebMCP manifest (routes/webmcp.ts), the app's
 *   legal page (services/app/legal.ts) and the tool-name lookup (services/app/tool-names.ts) read
 *   `apps.{filename}.tools`. A seller who named the app "ai-slop-detector" for the app
 *   "ai-slop-detector.html" had a manifest the market could sell and no catalogue could show. On
 *   aimeat.io on 2026-09-27, 18 of the 20 public manifests used the filename; the reported one did not.
 *
 *   THE RULE. When the owner has an app whose filename is the given id, the id stands. When they have
 *   none, but have one named `{id}.html`, the manifest belongs to that app and takes its filename.
 *   Otherwise the id stands as given: a manifest may be written before its app is published, and a
 *   seller may list tools that no app carries (happydude500001/company-brief on aimeat.io).
 *
 *   WHERE IT RUNS. In the shared memory write (services/memory/write.ts), which every door that writes
 *   a manifest goes through: POST /v1/memory, the node MCP's aimeat_app_tools_publish, and the
 *   connector and CLI surfaces, which post to /v1/memory. And once per node on boot, for the manifests
 *   written before the rule (migrateAppToolsKeysOnce).
 * @structure canonicalAppToolsId · canonicalAppToolsKey · APP_TOOLS_KEY_MIGRATION_KEY · migrateAppToolsKeysOnce
 * @usage
 *   const key = await canonicalAppToolsKey(storage, ownerGhii, 'apps.nuotta.tools'); // 'apps.nuotta.html.tools'
 * @version-history
 *   2026-12-13 — The live-listing check reads an app id only on an app-tool or agent-work surface (a sold AI function has none).
 *   2026-11-20 — canonicalAppToolsId asks the shared app reference rule (services/app/app-ref.ts)
 *     instead of its own copy: one read without the payload, and a draft-only app counts.
 *   2026-11-04 — No plain setMemory for a storage without createMemoryIfAbsent: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   2026-11-01 — A datapackage listing's surface names no app, so it is not read for one (plan D5.1).
 *   v1.1.0 — 2026-10-18 — The record is claimed before the work (services/once-only-step.ts), and a
 *     manifest is created under the filename key only if that key is still empty (createMemoryIfAbsent),
 *     so a publish there while the step runs stays (check:atomic-writes).
 *   v1.0.0 — 2026-09-27 — Initial (wish-tools-for-sale-published-over-mcp-do-not-show-in-the-app-cat).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { appToolsKey, appIdFromToolsKey } from '../../models/app-tool-schemas.js';
import { parseGAII } from '../../utils/gaii.js';
import { listAllOfferings } from '../exchange/market.js';
import { reconcileAfterSourceWrite } from '../exchange/projection.js';
import { logger } from '../../utils/logger.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { findAppFilename } from './app-ref.js';

/**
 * The app id a tool manifest belongs under, for an owner GHII. See THE RULE in the header.
 * An agent's namespace is never an app owner, so an id there stands as given.
 */
export async function canonicalAppToolsId(storage: Storage, ownerGaii: string, appId: string): Promise<string> {
    if (parseGAII(ownerGaii)) return appId;
    // The one rule for naming an app (services/app/app-ref.ts): exact filename first, then `.html`.
    const found = await findAppFilename(storage, { ownerGaii }, appId);
    return found.filename ?? appId;
}

/** The key a write to `key` belongs under. Any key that is not a tool manifest comes back as it is. */
export async function canonicalAppToolsKey(storage: Storage, ownerGaii: string, key: string): Promise<string> {
    const appId = appIdFromToolsKey(key);
    if (!appId) return key;
    const canonical = await canonicalAppToolsId(storage, ownerGaii, appId);
    return canonical === appId ? key : appToolsKey(canonical);
}

/** The record that says this node has carried its manifests over, under `system@<nodeId>`. */
export const APP_TOOLS_KEY_MIGRATION_KEY = 'migrations.app-tools-keys';

/** What one call did. */
export interface AppToolsKeyMigration {
    /** False when this node had already run it: nothing was read or written. */
    ran: boolean;
    /** Each manifest carried over, as `owner: from -> to`. */
    moved: string[];
    /** Each manifest left where it was, and why, for the operator to decide. */
    left: string[];
}

/**
 * Once per node: carry every tool manifest written under an app id that is not its app's filename
 * over to the filename key, so the catalogues show it. The value, visibility, tags, version and
 * creation time go with it; the EXCHANGE projection is reconciled for the new key and then for the
 * old one, so a listing follows its manifest.
 *
 * Two cases stay where they are, named in `left` and in the log: a filename key that already holds a
 * manifest (two records, and which one is right is the owner's call), and a manifest with a live
 * EXCHANGE listing, because a contract names its listing and would lose it.
 *
 * Throws when a write fails and then leaves no record, so the next boot tries again; a manifest
 * already carried over is not found a second time. The record is claimed before the work, so of two
 * node processes starting together one runs it.
 */
export async function migrateAppToolsKeysOnce(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<AppToolsKeyMigration> {
    const system = `system@${config.nodeId}`;
    // Claimed before the work (services/once-only-step.ts), so of two node processes starting
    // together one runs it; a run that fails removes the claim, so the next boot runs it again.
    const claim = await claimOnceOnlyStep(storage, system, APP_TOOLS_KEY_MIGRATION_KEY);
    if (!claim) return { ran: false, moved: [], left: [] };

    const moved: string[] = [];
    const left: string[] = [];
    try {
        await carryManifests(storage, config, system, moved, left);
        await claim.finish({ at: new Date().toISOString(), moved, left });
    } catch (err) {
        await claim.release();
        throw err;
    }
    if (moved.length || left.length) {
        logger.info('app tool manifests: carried over to the app filename key', { moved, left });
    }
    return { ran: true, moved, left };
}

/** The work of migrateAppToolsKeysOnce: each manifest carried to its filename key, or named in `left`. */
async function carryManifests(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, system: string, moved: string[], left: string[],
): Promise<void> {
    let listed: Awaited<ReturnType<typeof listAllOfferings>> | null = null;
    const taken = (label: string) => left.push(`${label} (the filename key already holds a manifest)`);

    for (const owner of await storage.listOwners()) {
        const ownerGhii = `${owner.name}@${config.nodeId}`;
        const records = (await storage.listMemory(ownerGhii, { prefix: 'apps.' }))
            .filter(r => appIdFromToolsKey(r.key) !== null);
        for (const summary of records) {
            const appId = appIdFromToolsKey(summary.key)!;
            const canonical = await canonicalAppToolsId(storage, ownerGhii, appId);
            if (canonical === appId) continue;
            const label = `${owner.name}: ${appId} -> ${canonical}`;
            const toKey = appToolsKey(canonical);
            if (await storage.getMemory(ownerGhii, toKey)) { taken(label); continue; }
            listed ??= (await listAllOfferings(storage)).filter(o => o.state === 'listed');
            if (listed.some(o => o.providerOwner === owner.name && (o.surface?.kind === 'app-tool' || o.surface?.kind === 'agent-work') && o.surface.appId === appId)) {
                left.push(`${label} (it has a live EXCHANGE listing)`);
                continue;
            }
            const rec = await storage.getMemory(ownerGhii, summary.key);
            if (!rec) continue;
            // Created only if the filename key is still empty: a manifest published there after the
            // check above stays, and this one is left for the owner like any other taken key.
            const carried = { ...rec, key: toKey, updatedAt: new Date().toISOString() };
            const created = !!await storage.createMemoryIfAbsent(carried);
            if (!created) { taken(label); continue; }
            await reconcileAfterSourceWrite(storage, ownerGhii, toKey);
            await storage.deleteMemory(ownerGhii, summary.key, system);
            await reconcileAfterSourceWrite(storage, ownerGhii, summary.key);
            moved.push(label);
        }
    }
}
