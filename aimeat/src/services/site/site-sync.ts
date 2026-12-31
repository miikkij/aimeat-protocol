/**
 * @file src/services/site/site-sync.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pulls site content from the load-balancer origin into this node's local storage — the
 *   public site template, portal memory keys (with deletions), KV values, and system board posts — so
 *   mirror/edge nodes serve fresh site content. Tracks last-sync/last-error/syncing state and syncs deltas
 *   since the last successful run.
 *
 *   The request is signed when this node has a link with its origin (mirror-proof.ts), because the origin
 *   gives the layouts of the members' pages to a proven mirror only. Without the proof the round goes on
 *   with the public part, the member pages here stay as they are, and `memberPages` says why.
 *
 * @structure
 *   - MemberPagesSync: whether the last round brought the members' pages, and why not
 *   - getSiteSyncState(): snapshot of { lastSync, lastError, syncing, memberPages }
 *   - PeerLinks: this node's live links, without which a round goes unsigned
 *   - askOrigin(config, storage, peers, since): the origin's feed, asked with this mirror's proof when it has one
 *   - dropRemoved(config, storage, siteService, data, held): remove the copies of what the origin no longer has
 *   - lacksSomething(data, held, siteService): the origin names what neither this node nor the answer has, so
 *     the round asks again for everything
 *   - afterLayout(config, storage, key): a copied front page settles which passages here are public
 *   - doSync(config, storage, siteService, peers): fetch origin /v1/site/sync?since=... and apply template/memory/KV/posts
 *   - triggerSiteSync(...): one round, or null when site.lb_enabled is off: the switch is read at each round
 *     and again before each part it writes, because the pages may be edited here as soon as it is off
 *
 * @version-history
 *   v1.3.0 — 2026-12-31 — A layout, a text or the HTML page that the origin removed goes from the mirror too,
 *     when the mirror's one is a copy, and one the origin puts back comes again (Jouni, 2026-12-31).
 *   v1.2.0 — 2026-12-31 — The mirror signs its request, and says whether the origin gave it the layouts of
 *     the members' pages (Jouni, 2026-12-31).
 *   v1.1.1 — 2026-12-26 — A page layout is stored at visibility 'owner'; every other record stays public
 *     (security review U9).
 *   2026-12-26 — A round reads the switch, so one that comes after it was turned off writes nothing over
 *     a page edited here (security review portion U8, F-1effbe60ec).
 *   v1.1.0 — 2026-11-12 — The template's language versions are synced: changed ones stored, and one
 *     the origin no longer has dropped (SiteService.applySyncedVersions).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import type { SiteService } from './site.js';
import { mirrorRequest } from './mirror-proof.js';
import { isMemberLayoutKey, layoutKey, LAYOUT_KEY_PREFIX } from '../surface-layout/keys.js';
import { SurfaceLayoutService } from '../surface-layout/service.js';
import { MIRROR_COPY_TAG, SITE_OWNER_GAII } from '../site-record/site-owner.js';
import { logger } from '../../utils/logger.js';

/** Whether a round brought the layouts of the members' pages; `code` names what stopped them. */
export type MemberPagesSync = { synced: true } | { synced: false; code: string };

export interface SiteSyncState {
    lastSync: string | null;
    lastError: string | null;
    syncing: boolean;
    /** Null before the first round, and with an origin on an older version, which sends every layout to anyone. */
    memberPages: MemberPagesSync | null;
}

const state: SiteSyncState = {
    lastSync: null,
    lastError: null,
    syncing: false,
    memberPages: null,
};

export function getSiteSyncState(): SiteSyncState {
    return { ...state };
}

/** `memberPages` is absent with an origin on an older version (SiteSyncState.memberPages is null then). */
export interface SiteSyncResult { templateUpdated: boolean; memoryKeysSynced: number; memberPages?: MemberPagesSync }

/** The `since` that asks for everything. */
const FROM_THE_START = '1970-01-01T00:00:00.000Z';

/** The operator turned the mirror off: this node's pages are its own again. */
const mirrorOff = (config: AimeatConfig): boolean => config.siteLbEnabled === false;

/** What GET /v1/site/sync answers. */
interface OriginFeed {
    sync_timestamp: string;
    template: { html: string; updated_at: string } | null;
    template_versions?: Array<{ lang: string; html: string; updated_at: string }>;
    template_languages?: string[];
    /** Whether the origin has an HTML page of its own; `template` is null also when it did not change. */
    has_template?: boolean;
    memory_keys: Array<{ key: string; value: unknown; updated_at: string }>;
    /** Every key this mirror may have, changed or not. This and `has_template` are absent on an older origin. */
    memory_key_names?: string[];
    /** Absent on an origin on an older version. */
    member_pages?: { sent: boolean; code?: string; message?: string };
    deleted_memory_keys: string[];
    kv: Record<string, string>;
    system_board_posts: Array<{ id: string; board_id: string; title: string; body: string; created_at: string }>;
    deleted_post_ids: string[];
}

type PeerLinks = Map<string, PeerInfo> | undefined;

/** The origin's feed, asked with this mirror's proof when it has one, and why it went without. */
async function askOrigin(config: AimeatConfig, storage: Storage, peers: PeerLinks, since: string): Promise<{ data: OriginFeed; unsigned: { code: string; message: string } | null }> {
    const url = `${config.siteLbOriginUrl}/v1/site/sync?since=${encodeURIComponent(since)}`;
    const proof = await mirrorRequest(config, storage, peers, url, since);
    let unsigned = proof.signed ? null : { code: proof.code, message: proof.message };
    // A redirect is not followed with the proof: whoever answered there could spend it at the origin.
    let res = await fetch(url, { ...(proof.signed ? { headers: proof.headers, redirect: 'manual' } : {}), signal: AbortSignal.timeout(30_000) });
    if (proof.signed && res.status >= 300 && res.status < 400) {
        unsigned = { code: 'ORIGIN_REDIRECTS', message: 'The address in site.lb_origin_url redirects, so the request went on without the proof. Set the address the origin answers at.' };
        res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    }
    if (!res.ok) throw new Error(`Origin returned ${res.status}`);
    return { data: (await res.json() as { data: OriginFeed }).data, unsigned };
}

/**
 * Whether this round brought the members' pages, logged when it differs from the round before. What this
 * node knows of its own unsigned request says more than the origin's "not signed".
 */
function memberPagesOf(data: OriginFeed, unsigned: { code: string; message: string } | null): MemberPagesSync | null {
    if (!data.member_pages) return null;
    const why = unsigned ?? data.member_pages;
    // The code is the origin's text and is shown on GET /v1/site, so only a code's own form is kept.
    const now: MemberPagesSync = data.member_pages.sent
        ? { synced: true }
        : { synced: false, code: typeof why.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(why.code) ? why.code : 'NOT_SENT' };
    if (JSON.stringify(now) !== JSON.stringify(state.memberPages)) {
        if (now.synced) logger.info('Portal sync: the origin sends the layouts of the members\' pages to this mirror');
        else logger.warn('Portal sync: the origin does not send the layouts of the members\' pages, so they stay here as they are', { code: now.code, reason: String(why.message ?? '').slice(0, 300) });
    }
    return now;
}

/**
 * Whether a record is a copy a round stored, and not a page or a text saved on this node before it became
 * a mirror. A layout copied before the tag existed is known by the 'layout' tag every layout saved here
 * has (services/surface-layout/service.ts) and a copy has not.
 */
const isCopy = (r: MemoryRecord): boolean =>
    r.tags.includes(MIRROR_COPY_TAG) || (r.key.startsWith(LAYOUT_KEY_PREFIX) && !r.tags.includes('layout'));

/**
 * Remove the copies of what the origin no longer has: page layouts, texts and its own HTML page. `held` is
 * what this node had before the round. The members' layouts are judged only when the origin sent them,
 * because otherwise it does not name them. False when the mirror was turned off on the way.
 */
async function dropRemoved(config: AimeatConfig, storage: Storage, siteService: SiteService, data: OriginFeed, held: Map<string, MemoryRecord>): Promise<boolean> {
    const removed: string[] = [];
    if (Array.isArray(data.memory_key_names)) {
        const names = new Set(data.memory_key_names);
        for (const record of held.values()) {
            if (names.has(record.key) || !isCopy(record)) continue;
            if (isMemberLayoutKey(record.key) && data.member_pages?.sent !== true) continue;
            if (mirrorOff(config)) return false;
            if (!await storage.deleteMemoryIfVersion(SITE_OWNER_GAII, record.key, record.version)) continue;
            removed.push(record.key);
            await afterLayout(config, storage, record.key);
        }
    }
    if (data.has_template === false) {
        if (mirrorOff(config)) return false;
        if (await siteService.dropSyncedTemplate()) removed.push('the HTML page');
    }
    if (removed.length > 0) logger.info('Portal sync: removed the copies of what the origin no longer has', { keys: removed.slice(0, 50), count: removed.length });
    return true;
}

/**
 * A passage kept on this node is public only while the front page shows it, so a front page stored or
 * removed here by a round settles that, as each save of it does (services/surface-layout/service.ts).
 */
async function afterLayout(config: AimeatConfig, storage: Storage, key: string): Promise<void> {
    if (key === layoutKey('portal')) await new SurfaceLayoutService(config, storage).followPortalBlocks();
}

/**
 * Whether the origin names something this mirror has no copy of and this answer does not bring. A record
 * the origin put back from its bin has its old time, so a feed asked with `since` leaves it out for good.
 */
async function lacksSomething(data: OriginFeed, held: Map<string, MemoryRecord>, siteService: SiteService): Promise<boolean> {
    const have = new Set([...[...held.values()].filter(isCopy).map(r => r.key), ...data.memory_keys.map(m => m.key)]);
    if (Array.isArray(data.memory_key_names) && data.memory_key_names.some(key => !have.has(key))) return true;
    if (data.has_template !== true) return false;
    const copies = (await siteService.listTemplates()).filter(p => p.copied).map(p => p.lang);
    const pages = new Set([...copies, ...(data.template_versions ?? []).map(v => v.lang)]);
    return (!data.template && !pages.has(null)) || (data.template_languages ?? []).some(lang => !pages.has(lang));
}

/** One round, or null when the mirror was turned off before it had written everything. */
async function doSync(config: AimeatConfig, storage: Storage, siteService: SiteService, peers: PeerLinks): Promise<SiteSyncResult | null> {
    const since = state.lastSync ?? FROM_THE_START;
    let { data, unsigned } = await askOrigin(config, storage, peers, since);
    const held = new Map((await storage.listMemory(SITE_OWNER_GAII, { prefix: 'portal/' })).map(r => [r.key, r]));
    if (since !== FROM_THE_START && await lacksSomething(data, held, siteService)) {
        ({ data, unsigned } = await askOrigin(config, storage, peers, FROM_THE_START));
    }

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
            tags: [MIRROR_COPY_TAG],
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
        data.has_template,
    );
    if (versionsStored > 0) templateUpdated = true;

    // Sync portal memory keys. The member layouts come in every round, so one this node has is left alone.
    for (const mem of data.memory_keys) {
        if (mirrorOff(config)) return null;
        if (isMemberLayoutKey(mem.key) && held.get(mem.key)?.updatedAt === mem.updated_at
            && JSON.stringify(held.get(mem.key)?.value) === JSON.stringify(mem.value)) continue;
        await storage.setMemory({
            key: mem.key,
            ownerGaii: '__site__',
            value: mem.value,
            // A page layout is stored as this node's own layouts are (services/surface-layout/service.ts).
            visibility: mem.key.startsWith(LAYOUT_KEY_PREFIX) ? 'owner' : 'public',
            tags: ['site', MIRROR_COPY_TAG],
            ttlHours: null,
            version: 1,
            createdAt: mem.updated_at,
            updatedAt: mem.updated_at,
        });
        await afterLayout(config, storage, mem.key);
        memoryKeysSynced++;
    }
    for (const key of data.deleted_memory_keys) {
        if (mirrorOff(config)) return null;
        await storage.deleteMemory('__site__', key);
    }
    if (!await dropRemoved(config, storage, siteService, data, held)) return null;
    if (mirrorOff(config)) return null;

    // Sync KV values
    if (data.kv) {
        Object.assign(config.siteKv, data.kv);
    }

    // Invalidate cache so next request resolves fresh template
    siteService.invalidateCache();

    state.lastSync = data.sync_timestamp;
    state.lastError = null;
    state.memberPages = memberPagesOf(data, unsigned);

    return { templateUpdated, memoryKeysSynced, ...(state.memberPages ? { memberPages: state.memberPages } : {}) };
}

/** One round now. Null when the mirror is off, or was turned off while the round ran. */
export async function triggerSiteSync(config: AimeatConfig, storage: Storage, siteService: SiteService, peers?: PeerLinks): Promise<SiteSyncResult | null> {
    if (mirrorOff(config)) return null;
    if (state.syncing) throw new Error('Sync already in progress');
    state.syncing = true;
    try {
        const result = await doSync(config, storage, siteService, peers);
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

export function startSiteSyncJob(config: AimeatConfig, storage: Storage, siteService: SiteService, peers?: PeerLinks): void {
    if (!config.siteLbEnabled || !config.siteLbOriginUrl) return;

    const intervalMs = config.siteLbSyncIntervalMin * 60 * 1000;

    const runSync = () => {
        // eslint-disable-next-line aimeat/no-silent-catch -- triggerSiteSync already logs the failure; logging again would double-report one event
        triggerSiteSync(config, storage, siteService, peers).catch(() => {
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
