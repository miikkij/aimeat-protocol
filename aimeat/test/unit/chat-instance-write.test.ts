/**
 * @file test/unit/chat-instance-write.test.ts
 * @description The list of chat sessions of one account: how long a name may be, how many rows one
 *   account keeps, and that a change is told to that account alone (security review portion 42,
 *   F-9b1c5fd172 and F-dd36ce8ad1).
 * @usage cd aimeat && pnpm vitest run test/unit/chat-instance-write.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { registerChatInstance, touchChatInstance } from '../../src/services/chat/instance-write.js';
import { offChangeEvent, onChangeEvent, type ChangeEvent } from '../../src/services/event-bus.js';

const NODE = 'node-test';
const config = { nodeId: NODE } as unknown as AimeatConfig;
let storage: Storage;
let events: ChangeEvent[];
const listen = (e: ChangeEvent): void => { if (e.domain === 'chat') events.push(e); };

const register = (ownerName: string, platform: string, appName?: string) =>
    registerChatInstance({ storage, config }, { ownerName }, { platform, ...(appName ? { appName } : {}) });
const rowsOf = (ownerName: string) => storage.listChatInstances({ ownerName });

/** A row as an earlier version of the node stored it. */
const stored = (ownerName: string, appName: string, lastSeen: string) => storage.createChatInstance({
    id: `claude-${appName}#${ownerName}@${NODE}`, platform: 'claude', appName, ownerName,
    ghii: `${ownerName}@${NODE}`, nodeId: NODE, isAnonymous: false, createdAt: lastSeen, lastSeen,
});

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob']) {
        await storage.createGHII({
            username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name,
            verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
        });
    }
    events = [];
    onChangeEvent(listen);
});
afterEach(() => { offChangeEvent(listen); (storage as unknown as SqliteStorage).close(); });

describe('registering a chat session', () => {
    it('names the account in the change event, on a register and on a heartbeat', async () => {
        const out = await register('alice', 'claude', 'notes');
        expect(out.ok).toBe(true);
        await touchChatInstance({ storage }, `claude-notes#alice@${NODE}`);
        expect(events.map(e => e.ownerGaii)).toEqual([`alice@${NODE}`, `alice@${NODE}`]);
    });

    it('refuses a name longer than 200 characters, says the limit, and stores nothing', async () => {
        for (const [platform, app, field] of [['p'.repeat(201), 'notes', 'platform'], ['claude', 'a'.repeat(5000), 'app_name']] as const) {
            const out = await register('alice', platform, app);
            expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
            if (!out.ok) expect(out.message).toMatch(new RegExp(`^${field} can have at most 200 characters`));
        }
        expect(await rowsOf('alice')).toHaveLength(0);
        expect(await register('alice', 'claude', 'a'.repeat(200))).toMatchObject({ ok: true, value: { created: true } });
    });

    it('still opens a session that was stored with a longer name', async () => {
        const long = 'a'.repeat(900);
        await stored('alice', long, '2026-01-01T00:00:00.000Z');
        const out = await register('alice', 'claude', long);
        expect(out).toMatchObject({ ok: true, value: { created: false } });
        expect((await rowsOf('alice'))[0].lastSeen > '2026-01-01T00:00:00.000Z').toBe(true);
    });

    it('keeps 500 rows: a new session takes the place of the one seen longest ago', async () => {
        for (let i = 0; i < 500; i++) await stored('alice', `s${i}`, new Date(Date.UTC(2026, 0, 1, 0, i === 7 ? 0 : i + 10)).toISOString());
        await stored('bob', 'his', '2020-01-01T00:00:00.000Z');
        expect(await register('alice', 'claude', 'new')).toMatchObject({ ok: true, value: { created: true } });
        const names = (await rowsOf('alice')).map(r => r.appName);
        expect(names).toHaveLength(500);
        expect(names).toContain('new');
        expect(names).not.toContain('s7');
        expect(await rowsOf('bob')).toHaveLength(1);
    });

    it('takes one row from an account that has more than 500, never the rest', async () => {
        for (let i = 0; i < 520; i++) await stored('alice', `s${i}`, new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString());
        await register('alice', 'claude', 'new');
        expect(await rowsOf('alice')).toHaveLength(520);
    });

    it('answers two registrations of one name at the same moment with the same row', async () => {
        const both = await Promise.all([register('alice', 'claude', 'notes'), register('alice', 'claude', 'notes')]);
        expect(both.map(o => o.ok && o.value.created).sort()).toEqual([false, true]);
        expect(await rowsOf('alice')).toHaveLength(1);
    });
});
