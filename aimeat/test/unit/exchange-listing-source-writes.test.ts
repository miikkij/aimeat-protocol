/**
 * @file test/unit/exchange-listing-source-writes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The extension behind an ext-action listing (security review portion 36): the migration that
 *   sets the `exchange` flag keeps what a redeploy stored meanwhile (F-a5ac0cb1f3), and the detail of a
 *   listing shows an extension's schemas only under the provider that installed it (F-ab634cce07).
 *   Bob sells; alice writes a listing that names bob's extension. Real SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/exchange-listing-source-writes.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Offering } from '../../src/services/exchange/market.js';
import { migrateLegacyOfferings } from '../../src/services/exchange/projection-migrate.js';
import { offeringDetail, offeringFor } from '../../src/services/exchange-read/offering-read.js';

const NODE = 'aimeat-local-001-dev';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const at = '2026-12-01T10:00:00.000Z';
let storage: Storage;
let config: AimeatConfig;

const action = (script: string, amount: number) => ({
    id: 'forecast', description: 'f', script, inputSchema: { type: 'object', properties: { town: { type: 'string' } } },
    outputSchema: { type: 'object' }, tollMorsels: 3, commercial: { payMoney: { amount, currency: 'EUR' } },
});
const weather = (): ExtensionRecord => ({
    name: 'bob/weather', version: '1.0.0', description: 'Weather', author: 'bob', requiredApis: [], config: {}, limits: {}, federation: {},
    installedBy: 'bob', installedAt: '2026-11-01T00:00:00.000Z', status: 'active', visibility: 'public',
    actions: [action('return {}', 5000), { ...action('return 1', 7000), id: 'history' }],
} as unknown as ExtensionRecord);

const listing = (who: string, over: Partial<Offering> = {}): Offering => ({
    offeringId: `off-${who.split('@')[0]}`, providerGhii: who, providerOwner: who.split('@')[0]!, kind: 'ext-action', ext: 'bob/weather', action: 'forecast',
    surface: null, title: 'Weather', description: 'x', unit: 'money', basePrice: 5000, currency: 'EUR', plans: [], provenance: null,
    usageTerms: { resale: false } as Offering['usageTerms'], tags: [], state: 'listed', createdAt: at, updatedAt: at, ...over,
});
const store = (o: Offering) => storage.setMemory({
    key: `exchange.offering.${o.offeringId}`, ownerGaii: o.providerGhii, value: o, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
});

beforeEach(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    config = { ...loadConfig().config, nodeId: NODE };
    await storage.createExtension(weather());
});

describe('the migration sets one flag', () => {
    /** Run `then` once, after the migration has read the extension and before it writes. */
    function afterFirstRead(then: () => Promise<unknown>): Storage {
        let done = false;
        return new Proxy(storage, {
            get(target, prop, receiver) {
                const v = Reflect.get(target, prop, receiver) as unknown;
                if (prop !== 'getExtension') return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
                return async (name: string) => {
                    const ext = await target.getExtension(name);
                    if (!done) { done = true; await then(); }
                    return ext;
                };
            },
        });
    }

    it('a script and a price published while it runs stay, and the flag is set on them', async () => {
        await store(listing(BOB));
        const report = await migrateLegacyOfferings(afterFirstRead(() => storage.updateExtension('bob/weather', {
            version: '1.0.1', actions: [action('return { fixed: true }', 9000), { ...action('return 1', 7000), id: 'history' }] as unknown as ExtensionRecord['actions'],
        })), BOB);
        expect(report.flagged).toEqual(['bob/weather/forecast']);
        const ext = (await storage.getExtension('bob/weather'))!;
        expect(ext.version).toBe('1.0.1');
        expect(ext.actions[0]).toMatchObject({
            script: 'return { fixed: true }', commercial: { payMoney: { amount: 9000 }, exchange: true, usageTerms: { resale: false } },
        });
    });

    it('an extension that went to another account meanwhile is reported and not written', async () => {
        await store(listing(BOB));
        const report = await migrateLegacyOfferings(afterFirstRead(() => storage.updateExtension('bob/weather', { installedBy: 'carol', version: '2.0.0' })), BOB);
        expect(report.orphans).toEqual(['off-bob (bob/weather/forecast)']);
        expect((await storage.getExtension('bob/weather'))!.actions[0]!.commercial?.exchange).toBeUndefined();
    });

    it('use kept: a listing is migrated with its other actions unchanged, a second run changes nothing, a dry run writes nothing', async () => {
        await store(listing(BOB));
        expect((await migrateLegacyOfferings(storage, BOB, { dryRun: true })).flagged).toEqual(['bob/weather/forecast']);
        expect((await storage.getExtension('bob/weather'))!.actions).toEqual(weather().actions);
        expect((await migrateLegacyOfferings(storage, BOB)).flagged).toEqual(['bob/weather/forecast']);
        const ext = (await storage.getExtension('bob/weather'))!;
        expect(ext.actions[0]).toMatchObject({ script: 'return {}', commercial: { exchange: true } });
        expect(ext.actions[1]).toEqual(weather().actions[1]);
        const again = await migrateLegacyOfferings(storage, BOB);
        expect([again.flagged, again.orphans]).toEqual([[], []]);
    });
});

describe('the detail of a listing shows an extension under its own provider only', () => {
    const detail = async (id: string) => {
        const found = await offeringFor(storage, id, null);
        return found && await offeringDetail({ storage, config }, found.offering) as { capability: unknown; pacing: { source: string; toll_morsels: number } };
    };

    it('a listing of alice that names bob\'s extension shows neither its schemas nor its pacing', async () => {
        await store(listing(ALICE));
        const shown = await detail('off-alice');
        expect(shown, 'the record is still an offering, so the answer below comes from the read of the action').not.toBeNull();
        expect(shown!.capability).toBeNull();
        expect(shown!.pacing.source).toBe('node');
    });

    it('use kept: bob\'s own listing, and one his agent made, show the schemas and the pacing', async () => {
        await store(listing(BOB));
        const agent = `seller#bob@${NODE}`;
        await store(listing(agent, { offeringId: 'off-agent', providerOwner: 'bob' }));
        for (const id of ['off-bob', 'off-agent']) {
            const shown = await detail(id);
            expect(shown!.capability, id).toMatchObject({ input_schema: { properties: { town: { type: 'string' } } }, toll_morsels: 3 });
            expect(shown!.pacing).toMatchObject({ source: 'capability', toll_morsels: 3 });
        }
    });
});
