/**
 * @file src/services/site/site-sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pulls site content from the load-balancer origin into this node's local storage — the
 *   public site template, portal memory keys (with deletions), KV values, and system board posts — so
 *   mirror/edge nodes serve fresh site content. Tracks last-sync/last-error/syncing state and syncs deltas
 *   since the last successful run.
 *
 * @structure
 *   - getSiteSyncState(): snapshot of { lastSync, lastError, syncing }
 *   - doSync(config, storage, siteService): fetch origin /v1/site/sync?since=... and apply template/memory/KV/posts
 *   - triggerSiteSync(...): one round, or null when site.lb_enabled is off: the switch is read at each round
 *     and again before each part it writes, because the pages may be edited here as soon as it is off
 *
 * @version-history
 *   v1.1.1 — 2026-12-26 — A page layout is stored at visibility 'owner'; every other record stays public
 *     (security review U9).
 *   2026-12-26 — A round reads the switch, so one that comes after it was turned off writes nothing over
 *     a page edited here (security review portion U8, F-1effbe60ec).
 *   v1.1.0 — 2026-11-12 — The template's language versions are synced: changed ones stored, and one
 *     the origin no longer has dropped (SiteService.applySyncedVersions).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { SiteService } from '../site.js';
import { LAYOUT_KEY_PREFIX } from '../surface-layout/keys.js';
import { logger } from '../../utils/logger.js';

export interface SiteSyncState {
    lastSync: string | null;
    lastError: string | null;
    syncing: boolean;
}

const state: SiteSyncState = {
    lastSync: null,
    lastError: null,
    syncing: false,
};

export function getSiteSyncState(): SiteSyncState {
    return { ...state };
}

export interface SiteSyncResult { templateUpdated: boolean; memoryKeysSynced: number }

/** The operator turned the mirror off: this node's pages are its own again. */
const mirrorOff = (config: AimeatConfig): boolean => config.siteLbEnabled === false;

/** One round, or null when the mirror was turned off before it had written everything. */
async function doSync(config: AimeatConfig, storage: Storage, siteService: SiteService): Promise<SiteSyncResult | null> {
    const since = state.lastSync ?? '1970-01-01T00:00:00.000Z';
    const url = `${config.siteLbOriginUrl}/v1/site/sync?since=${encodeURIComponent(since)}`;

    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Origin returned ${res.status}`);

    const body = await res.json() as {
        data: {
            sync_timestamp: string;
            template: { html: string; updated_at: string } | null;
            template_versions?: Array<{ lang: string; html: string; updated_at: string }>;
            template_languages?: string[];
            memory_keys: Array<{ key: string; value: unknown; updated_at: string }>;
            deleted_memory_keys: string[];
            kv: Record<string, string>;
            system_board_posts: Array<{ id: string; board_id: string; title: string; body: string; created_at: string }>;
            deleted_post_ids: string[];
        }
    };
    const data = body.data;

    let templateUpdated = false;
    let memoryKeysSynced = 0;

    // The origin's answer took a while: the switch is read again before each part that is written. A round
    // that stops here keeps `lastSync`, so a later one asks for the same changes again.
    if (mirrorOff(config)) return null;

    // Sync template
    if (data.template?.html) {
        const buf = Buffer.from(data.template.html, 'utf-8');
        await storage.createStorageFile({
            key: '__site_template__',
            ownerGaii: '__site__',
            visibility: 'public',
            mimeType: 'text/html',
            size: buf.length,
            data: buf,
            createdAt: data.template.updated_at,
        });
        templateUpdated = true;
        siteService.invalidateCache();
    }
    if (mirrorOff(config)) return null;
    // The template's language versions: the changed ones are stored, and one the origin no longer
    // lists is dropped.
    const versionsStored = await siteService.applySyncedVersions(
        Array.isArray(data.template_versions) ? data.template_versions : [],
        Array.isArray(data.template_languages) ? data.template_languages : undefined,
    );
    if (versionsStored > 0) templateUpdated = true;

    // Sync portal memory keys
    for (const mem of data.memory_keys) {
        if (mirrorOff(config)) return null;
        await storage.setMemory({
            key: mem.key,
            ownerGaii: '__site__',
            value: mem.value,
            // A page layout is stored as this node's own layouts are (services/surface-layout/service.ts).
            visibility: mem.key.startsWith(LAYOUT_KEY_PREFIX) ? 'owner' : 'public',
            tags: ['site'],
            ttlHours: null,
            version: 1,
            createdAt: mem.updated_at,
            updatedAt: mem.updated_at,
        });
        memoryKeysSynced++;
    }
    for (const key of data.deleted_memory_keys) {
        if (mirrorOff(config)) return null;
        await storage.deleteMemory('__site__', key);
    }
    if (mirrorOff(config)) return null;

    // Sync KV values
    if (data.kv) {
        Object.assign(config.siteKv, data.kv);
    }

    // Invalidate cache so next request resolves fresh template
    siteService.invalidateCache();

    state.lastSync = data.sync_timestamp;
    state.lastError = null;

    return { templateUpdated, memoryKeysSynced };
}

/** One round now. Null when the mirror is off, or was turned off while the round ran. */
export async function triggerSiteSync(config: AimeatConfig, storage: Storage, siteService: SiteService): Promise<SiteSyncResult | null> {
    if (mirrorOff(config)) return null;
    if (state.syncing) throw new Error('Sync already in progress');
    state.syncing = true;
    try {
        const result = await doSync(config, storage, siteService);
        if (result) logger.info(`Portal sync completed from ${config.siteLbOriginUrl}`, { ...result });
        else logger.info('Portal sync stopped: site.lb_enabled was turned off');
        return result;
    } catch (err) {
        state.lastError = err instanceof Error ? err.message : String(err);
        logger.error('Portal sync failed', { error: state.lastError, origin: config.siteLbOriginUrl });
        throw err;
    } finally {
        state.syncing = false;
    }
}

export function startSiteSyncJob(config: AimeatConfig, storage: Storage, siteService: SiteService): void {
    if (!config.siteLbEnabled || !config.siteLbOriginUrl) return;

    const intervalMs = config.siteLbSyncIntervalMin * 60 * 1000;

    const runSync = () => {
        // eslint-disable-next-line aimeat/no-silent-catch -- triggerSiteSync already logs the failure; logging again would double-report one event
        triggerSiteSync(config, storage, siteService).catch(() => {
            // Error already logged in triggerSiteSync
        });
    };

    if (config.siteLbSyncOnStartup) {
        runSync();
    }

    setInterval(runSync, intervalMs);
    logger.info('Site LB sync job started', {
        origin: config.siteLbOriginUrl,
        intervalMin: config.siteLbSyncIntervalMin,
        syncOnStartup: config.siteLbSyncOnStartup,
    });
}
