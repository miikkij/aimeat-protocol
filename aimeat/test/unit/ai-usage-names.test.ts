/**
 * @file test/unit/ai-usage-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names in the AI usage figures: an app id and a model name are text a caller wrote,
 *   and they are the keys the day's record and the reports sum by (security review portion 31). On a
 *   real SQLite store.
 *   - F-0856a54d03: a name such as `__proto__` or `constructor` is a name like any other. It is
 *     counted, shown and capped, and it changes no other object of the process;
 *   - F-f10a2f89f9: two node processes that record calls of one account at once lose neither's spend;
 *   - F-f3cebfaa19: a day keeps a bounded number of names. Spend past the bound is still counted, and
 *     an app with a cap of its own keeps its own row, so the cap holds;
 *   - F-c4fbaa162f: a cap saved for one author's app wins over a cap saved under the bare file name.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-usage-names.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-27 — Alice has an account: an event is recorded only for one that is there.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { standingAccount } from '../helpers/standing-account.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { emptyUsage, getTodayUsage, recordAiUsage, todayKey } from '../../src/services/ai/usage-record.js';
import { getUsageHistory } from '../../src/services/ai/usage-history.js';
import { getAdminAiUsage } from '../../src/services/usage/ai-usage-admin.js';
import { getAdminLedger } from '../../src/services/usage/ledger-admin.js';
import { recordUsageEvent } from '../../src/services/usage-metering/metering.js';
import { appQuotaFor, appSpentToday } from '../../src/services/ai/app-id.js';

const NODE = 'aimeat-usage-names-001';
const ALICE = `alice@${NODE}`;
/** Names every JavaScript object already answers to, and an app may have. */
const INHERITED = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];

let sqlite: SqliteStorage;
let storage: Storage;
const cleanPrototype = new Set(Object.getOwnPropertyNames(Object.prototype));

beforeEach(async () => {
    setThisNodeId(NODE);
    sqlite = new SqliteStorage(':memory:');
    storage = sqlite as unknown as Storage;
    await standingAccount(storage, ALICE);
});
afterEach(() => {
    sqlite.close();
    // A failed case must not leave its mark for the next one.
    for (const k of Object.getOwnPropertyNames(Object.prototype)) {
        if (!cleanPrototype.has(k)) delete (Object.prototype as unknown as Record<string, unknown>)[k];
    }
});

const record = (call: Partial<Parameters<typeof recordAiUsage>[3]>, over: Storage = storage) =>
    recordAiUsage(over, ALICE, emptyUsage(), { costUsd: 0.01, tokens: 10, source: 'ai-complete', ...call });
const added = (): string[] => Object.getOwnPropertyNames(Object.prototype).filter(k => !cleanPrototype.has(k));

async function setting(value: Record<string, unknown>): Promise<void> {
    const now = new Date().toISOString();
    await storage.setMemory({
        key: 'openrouter.settings', ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
}

describe('F-0856a54d03: a name every object already answers to is a name like any other', () => {
    it.each(INHERITED)('DENIAL: a ledger row with app id and model "%s" is shown in the reports and changes no other object', async (name) => {
        await recordUsageEvent(storage, {
            agentGaii: ALICE, ownerGhii: ALICE, model: name, provider: 'openrouter', promptTokens: 5, completionTokens: 5,
            providerCostUsd: 0.25, source: 'ai-complete', apiKeyScope: 'own', appId: name, surface: 'app',
        });
        const apps = await getAdminAiUsage(storage);
        const models = await getAdminLedger(storage, {});
        expect(added()).toEqual([]);
        expect(Object.keys(apps.per_app)).toEqual([name]);
        expect(apps.apps).toEqual([name]);
        const sent = JSON.parse(JSON.stringify({ apps, models })) as { apps: typeof apps; models: typeof models };
        expect(Object.getOwnPropertyDescriptor(sent.apps.per_app, name)?.value).toEqual({ cost_usd: 0.25, tokens: 10, calls: 1 });
        expect(Object.getOwnPropertyDescriptor(sent.apps.days[0].per_app, name)?.value).toEqual({ cost_usd: 0.25, tokens: 10, calls: 1 });
        expect(Object.getOwnPropertyDescriptor(sent.models.days[0].per_model, name)?.value).toMatchObject({ cost_usd: 0.25, calls: 1 });
    });

    it.each(INHERITED)('DENIAL: a call of an app named "%s" is counted in the day, the history and its cap', async (name) => {
        await record({ appId: name, costUsd: 0.3, agent: 'scout' });
        await record({ appId: name, costUsd: 0.3, agent: 'scout' });
        await record({ appId: 'notes.html', costUsd: 0.1 });
        const day = await getTodayUsage(storage, ALICE);
        expect(added()).toEqual([]);
        expect(Object.keys(day.per_app).sort()).toEqual([name, 'notes'].sort());
        expect(appSpentToday(day.per_app, name, ALICE)).toBeCloseTo(0.6);
        expect(Object.keys(day.per_agent!.scout.per_app!)).toEqual([name]);
        const history = await getUsageHistory(storage, ALICE, 30);
        expect(added()).toEqual([]);
        expect(history.apps.sort()).toEqual([name, 'notes'].sort());
        expect(appSpentToday(history.windows.d7.per_app, name, ALICE)).toBeCloseTo(0.6);
    });
});

describe('F-f10a2f89f9: two node processes on one database', () => {
    /** A second process: its own storage object on the same rows, so it shares no queue in memory. */
    const process2 = (): Storage => new Proxy(sqlite, {
        get(target, prop) {
            const v = Reflect.get(target, prop, target) as unknown;
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
    }) as unknown as Storage;

    it('DENIAL: calls recorded by both at once are all in the day', async () => {
        const other = process2();
        await Promise.all(Array.from({ length: 20 }, (_, i) => record({ appId: 'notes.html', costUsd: 0.5 }, i % 2 ? other : storage)));
        const day = await getTodayUsage(storage, ALICE);
        expect(day.total_calls).toBe(20);
        expect(day.total_cost_usd).toBeCloseTo(10);
        expect(day.per_app.notes.calls).toBe(20);
    });

    it('KEPT: the record stays private, tagged and without an end date, and the first call of a day reports the day before once', async () => {
        const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        const now = new Date().toISOString();
        await storage.setMemory({
            key: `ai-usage.${ALICE}.${yesterday}`, ownerGaii: ALICE, visibility: 'private', tags: ['ai', 'usage'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
            value: { date: yesterday, total_cost_usd: 2, total_calls: 3, total_tokens: 4, per_app: {}, updated_at: now },
        });
        await Promise.all([record({ appId: 'notes.html' }), record({ appId: 'notes.html' }, process2())]);
        const rec = await storage.getMemory(ALICE, `ai-usage.${ALICE}.${todayKey()}`);
        expect(rec).toMatchObject({ visibility: 'private', tags: ['ai', 'usage'], ttlHours: null, version: 2 });
        const told = async () => (await storage.listAccountEvents({ ownerGhii: ALICE })).filter(e => e.kind === 'ai_spend_daily').length;
        await expect.poll(told).toBe(1);
        await new Promise(r => setTimeout(r, 100));
        expect(await told()).toBe(1);
    });
});

describe('F-f3cebfaa19: a day keeps a bounded number of names', () => {
    const NAMES = 200;
    const many = async (count: number, agent?: string): Promise<void> => {
        for (let i = 0; i < count; i++) await record({ appId: `app-${i}.html`, costUsd: 0.01, ...(agent ? { agent } : {}) });
    };

    it('DENIAL: 260 names leave at most 201, and every cent is in the day', async () => {
        await many(260, 'scout');
        const day = await getTodayUsage(storage, ALICE);
        expect(Object.keys(day.per_app).length).toBeLessThanOrEqual(NAMES + 1);
        expect(Object.keys(day.per_agent!.scout.per_app!).length).toBeLessThanOrEqual(NAMES + 1);
        expect(day.total_cost_usd).toBeCloseTo(2.6);
        expect(day.per_app._other).toMatchObject({ calls: 60 });
        expect(Object.values(day.per_app).reduce((n, a) => n + a.cost_usd, 0)).toBeCloseTo(2.6);
        expect(day.per_agent!.scout.cost_usd).toBeCloseTo(2.6);
    }, 60_000);

    it('DENIAL: an id longer than 300 characters does not enter the record', async () => {
        const long = `${'x'.repeat(5000)}.html`;
        await record({ appId: long, costUsd: 0.2 });
        const day = await getTodayUsage(storage, ALICE);
        expect(Object.keys(day.per_app).map(k => k.length)).toEqual(['_other'.length]);
        expect(day.per_app._other.cost_usd).toBeCloseTo(0.2);
        expect(day.total_cost_usd).toBeCloseTo(0.2);
    });

    it('KEPT: past the bound, an app with a cap of its own, an app the node identified and a name of the day keep their rows', async () => {
        await setting({ app_quotas: { 'bob/capped.html': { daily_usd: 1 } } });
        await many(NAMES);
        await record({ appId: 'bob/capped.html', costUsd: 0.4 });
        await record({ appId: 'bob/capped.html', costUsd: 0.4 });
        await record({ appId: 'carol/granted.html', verifiedApp: 'carol/granted.html', costUsd: 0.3 });
        await record({ appId: 'app-7.html', costUsd: 0.5 });
        await record({ appId: 'new.html', costUsd: 0.1 });
        await record({ source: 'ai-embed', costUsd: 0.1 });
        const day = await getTodayUsage(storage, ALICE);
        expect(appSpentToday(day.per_app, 'bob/capped.html', ALICE)).toBeCloseTo(0.8);
        expect(appSpentToday(day.per_app, 'carol/granted.html', ALICE)).toBeCloseTo(0.3);
        expect(appSpentToday(day.per_app, 'app-7.html', ALICE)).toBeCloseTo(0.51);
        expect(day.per_app['ai-embed'].cost_usd).toBeCloseTo(0.1);
        expect(day.per_app._other).toMatchObject({ calls: 1 });
    }, 60_000);
});

describe('F-c4fbaa162f: the cap saved for one author\'s app is that app\'s cap', () => {
    it('DENIAL: it wins over the cap of the bare file name, whichever was saved first', () => {
        const bareFirst = { notes: { daily_usd: 5 }, 'bob/notes': { daily_usd: 0.1 } };
        const exactFirst = { 'bob/notes.html': { daily_usd: 0.1 }, notes: { daily_usd: 5 } };
        expect(appQuotaFor(bareFirst, 'bob/notes.html', ALICE, 50)).toBe(0.1);
        expect(appQuotaFor(exactFirst, 'bob/notes.html', ALICE, 50)).toBe(0.1);
        expect(appQuotaFor(bareFirst, 'notes.html', ALICE, 50)).toBe(5);
    });
    it('KEPT: with no cap of its own, the app has the cap of its bare file name', () => {
        expect(appQuotaFor({ notes: { daily_usd: 5 } }, 'bob/notes.html', ALICE, 50)).toBe(5);
        expect(appQuotaFor({ notes: { daily_usd: 5 }, 'bob/notes': {} }, 'bob/notes.html', ALICE, 50)).toBe(5);
        expect(appQuotaFor({ other: { daily_usd: 5 } }, 'bob/notes.html', ALICE, 50)).toBe(50);
    });
});
