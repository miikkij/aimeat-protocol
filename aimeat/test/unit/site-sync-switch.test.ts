/**
 * @file test/unit/site-sync-switch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The portal sync of a mirror node (src/services/site/site-sync.ts) reads `site.lb_enabled` at each
 *   round (security review portion U8, F-1effbe60ec). Turned off between two rounds, the second one asks the
 *   origin nothing and writes nothing, so a page the operator saves here from then on stays. A round that is
 *   waiting for the origin's answer reads the switch again before it writes. Before the change the job went
 *   on after the switch was off, and its next round wrote the origin's page over the edit the node accepted.
 *
 *   USE KEPT: with the switch on every round writes the origin's pages and keys, a page is not edited on the
 *   mirror, and the rounds go on when the switch is turned on again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/site-sync-switch.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion U8, F-1effbe60ec).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { SiteService } from '../../src/services/site/site.js';
import { storeTemplateOp } from '../../src/services/site/template-ops.js';
import { getSiteSyncState, startSiteSyncJob, triggerSiteSync } from '../../src/services/site/site-sync.js';

const ROUND_MS = 30 * 60_000;
const page = (text: string): string => `<!DOCTYPE html><html><head><title>${text}</title></head><body>${text}</body></html>`;

let sqlite: SqliteStorage;
let storage: Storage;
let config: AimeatConfig;
let site: SiteService;
/** What the origin serves now, how often it was asked, and what its answer waits for. */
let origin: { text: string; asked: number; hold: Promise<void> };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    sqlite = new SqliteStorage(':memory:');
    storage = sqlite as unknown as Storage;
    config = {
        ...loadConfig().config, nodeId: 'mirror-node', siteKv: {}, siteLbEnabled: true,
        siteLbOriginUrl: 'https://origin.example', siteLbSyncIntervalMin: 30, siteLbSyncOnStartup: true,
    } as AimeatConfig;
    site = new SiteService(config, storage);
    origin = { text: 'origin one', asked: 0, hold: Promise.resolve() };
    vi.stubGlobal('fetch', async () => {
        origin.asked++;
        await origin.hold;
        const at = new Date().toISOString();
        return new Response(JSON.stringify({ data: {
            sync_timestamp: at, template: { html: page(origin.text), updated_at: at }, template_versions: [], template_languages: [],
            memory_keys: [{ key: 'portal/title', value: origin.text, updated_at: at }], deleted_memory_keys: [],
            kv: { headline: origin.text }, system_board_posts: [], deleted_post_ids: [],
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
});
afterEach(async () => {
    await settled();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    sqlite.close();
});

const settled = async (): Promise<void> => { while (getSiteSyncState().syncing) await new Promise((r) => { setImmediate(r); }); };
const nextRound = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(ROUND_MS); await settled(); };
/** Everything a round writes here, as a reader sees it. */
const portal = async () => ({
    page: (await site.getTemplate())?.template ?? null,
    key: (await storage.getMemory('__site__', 'portal/title'))?.value ?? null,
    kv: config.siteKv.headline ?? null,
});
const mirrored = (text: string) => ({ page: page(text), key: text, kv: text });
const edit = (text: string) => storeTemplateOp(site, config, { template: page(text), lang: undefined, changedBy: 'alice' });

describe('the portal sync of a mirror node', () => {
    it('turned off between two rounds: the second writes nothing, and a page saved after it stays', async () => {
        startSiteSyncJob(config, storage, site);
        await settled();
        expect(await portal()).toEqual(mirrored('origin one'));
        expect(await edit('mine'), 'on: the page is edited on the origin').toMatchObject({ ok: false, code: 'LB_MODE' });

        config.siteLbEnabled = false;
        expect(await edit('mine')).toMatchObject({ ok: true });
        origin.text = 'origin two';
        await nextRound();
        await nextRound();
        expect(origin.asked, 'the origin is not asked either').toBe(1);
        expect(await portal()).toEqual({ ...mirrored('origin one'), page: page('mine') });
    });

    it('turned off while a round waits for the origin: the answer is not written', async () => {
        startSiteSyncJob(config, storage, site);
        await settled();
        origin.text = 'origin two';
        let answer = (): void => { /* set below */ };
        origin.hold = new Promise<void>((resolve) => { answer = resolve; });
        await vi.advanceTimersByTimeAsync(ROUND_MS);
        expect(origin.asked, 'the round is under way').toBe(2);
        const before = getSiteSyncState().lastSync;

        config.siteLbEnabled = false;
        expect(await edit('mine')).toMatchObject({ ok: true });
        answer();
        await settled();
        expect(await portal()).toEqual({ ...mirrored('origin one'), page: page('mine') });
        expect(getSiteSyncState(), 'a later round asks for the same changes again').toMatchObject({ lastSync: before, lastError: null });
    });

    it('a round asked for by hand answers null while it is off', async () => {
        config.siteLbEnabled = false;
        expect(await triggerSiteSync(config, storage, site)).toBeNull();
        expect(origin.asked).toBe(0);
        config.siteLbEnabled = true;
        expect(await triggerSiteSync(config, storage, site)).toEqual({ templateUpdated: true, memoryKeysSynced: 1 });
    });

    it('KEPT: with it on every round writes, and the rounds go on when it is turned on again', async () => {
        startSiteSyncJob(config, storage, site);
        await settled();
        origin.text = 'origin two';
        await nextRound();
        expect(await portal()).toEqual(mirrored('origin two'));

        config.siteLbEnabled = false;
        origin.text = 'origin three';
        await nextRound();
        expect(await portal()).toEqual(mirrored('origin two'));
        config.siteLbEnabled = true;
        await nextRound();
        expect(await portal()).toEqual(mirrored('origin three'));
    });

    it('KEPT: a node that started with it off or with no origin runs no sync', async () => {
        config.siteLbEnabled = false;
        startSiteSyncJob(config, storage, site);
        config.siteLbEnabled = true;
        await nextRound();
        expect(origin.asked).toBe(0);
        expect(await edit('mine'), 'turned on, it is a mirror from the next request').toMatchObject({ ok: false, code: 'LB_MODE' });
    });
});
