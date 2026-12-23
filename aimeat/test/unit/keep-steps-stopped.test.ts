/**
 * @file test/unit/keep-steps-stopped.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only steps that keep published apps and older schedules working, when a start stops
 *   in the middle, when two processes start together, and for an app published after them.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change prover, security review portion 33).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { ScheduledJobRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { keepAiDataForAppsOnce } from '../../src/services/app/ai-data-keep-migration.js';
import { keepAiScheduleWordsOnce } from '../../src/services/schedule/ai-read.js';

const NODE = 'aimeat-keep-steps';
const ALICE = `alice@${NODE}`;
const past = new Date(Date.now() - 3_600_000).toISOString();
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: past } as never);
});
async function app(name: string, createdAt = past): Promise<void> {
    const data = Buffer.from(`<html><head><meta name="aimeat-scopes" content="ai:use"><script src="/v1/libs/aimeat-auth.js"></script></head><body><script>AIMEAT.ai.complete({ prompt: 'Read.', files: [{ storage_key: k }] })</script></body></html>`);
    await storage.createApp({
        ownerGaii: ALICE, ownerName: 'alice', filename: `${name}.html`, versionNumber: 1,
        manifest: { name, description: 'd', version: '1.0.0', author: 'alice', category: 'tool', tags: [] } as never, mimeType: 'text/html', size: data.length, data, createdAt,
    });
    await storage.createAppGrant({
        grantId: `g-${name}`, app: `alice/${name}.html`, appName: name, appOrigin: 'https://x.node.test', owner: 'alice', gaii: ALICE,
        scopes: ['ai:use'], refreshTokenHash: null, createdAt: past, lastUsedAt: null, revoked: false,
    } as never);
}
const scopesOf = async (name: string) => (await storage.getAppGrant(`g-${name}`))!.scopes;
/** The store, that stops answering at the `at`th call of `method`, as a process that ends there. */
const stopsAt = (method: string, at: number): Storage => {
    let seen = 0;
    return new Proxy(storage, {
        get(target, name) {
            const value = Reflect.get(target, name, target) as unknown;
            if (typeof value !== 'function') return value;
            if (name !== method) return value.bind(target);
            return async (...args: unknown[]) => {
                if (++seen === at) throw new Error('the process ended here');
                return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
        },
    });
};

describe('the step that keeps the data permissions of published apps', () => {
    it('gives them to a signed-in person at the next start when the first stopped at the grant', async () => {
        await app('reader');
        const until = new Date().toISOString();
        const first = await keepAiDataForAppsOnce(stopsAt('setAppGrantScopesIf', 1), config, { existedBefore: until }).then(() => 'ran', () => 'stopped');
        expect(first).toBe('stopped');
        const second = await keepAiDataForAppsOnce(storage, config, { existedBefore: until });
        expect({ first, ran: second.ran, scopes: await scopesOf('reader') }).toEqual({ first: 'stopped', ran: true, scopes: ['ai:use', 'storage:read'] });
    });

    it('runs in one of two processes that start together, and gives nothing to an app published later', async () => {
        await app('reader');
        const both = await Promise.all([0, 1].map(() => keepAiDataForAppsOnce(storage, config, { existedBefore: new Date().toISOString() })));
        expect(both.map(r => r.ran).sort()).toEqual([false, true]);
        await app('later', new Date().toISOString());
        await keepAiDataForAppsOnce(storage, config);
        expect([await scopesOf('reader'), await scopesOf('later')]).toEqual([['ai:use', 'storage:read'], ['ai:use']]);
    });
});

describe('the step that keeps the older schedules', () => {
    it('leaves out one made after a first start that stopped, and lists the older one', async () => {
        await storage.createAgent({ name: 'helper', owner: 'alice', gaii: `helper#${ALICE}`, publicKey: 'pk-h', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['ai:use'], createdAt: past, lastSeen: past } as never);
        const job = (id: string, createdAt: string) => ({ id, name: id, type: 'ai', cron: '0 5 * * *', enabled: true, input: { prompt: 'x', outputKey: 'o' }, createdAt, updatedAt: createdAt, ownerScope: ALICE, createdBy: `helper#${ALICE}`, createdByAgent: true } as unknown as ScheduledJobRecord);
        await storage.createScheduledJob(job('old', past));
        await expect(keepAiScheduleWordsOnce(stopsAt('listScheduledJobs', 2), config)).rejects.toThrow('ended here');
        await new Promise(r => setTimeout(r, 5));
        await storage.createScheduledJob(job('new', new Date().toISOString()));
        expect(await keepAiScheduleWordsOnce(storage, config)).toEqual({ ran: true, ids: ['old'] });
    });
});
