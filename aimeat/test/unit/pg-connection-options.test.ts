/**
 * @file test/unit/pg-connection-options.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node's PostgreSQL connections are opened with (postgres-kysely/pool-limits.ts
 *   KEEPALIVE, utc-timestamps.ts utcSession). F-1fbf738918.
 *
 *   - The pool, the event bus's listening connection and a backup's connection have TCP keepalive, so a
 *     database host that disappears without closing them is noticed. No client-side query limit is set.
 *   - An address with `options` of its own keeps them, and the session zone is UTC still. On a real
 *     PostgreSQL (DATABASE_URL) the server says so.
 *   - A read whose connection the operating system gave up on is asked again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pg-connection-options.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, expect, it, vi } from 'vitest';
import type pgTypes from 'pg';
import { requirePostgresWhenAsked } from './postgres-arm.js';

type Config = pgTypes.PoolConfig & { options?: string };
const opened = vi.hoisted(() => ({ clients: [] as unknown[], pools: [] as unknown[] }));
vi.mock('pg', async (original) => {
    const real = (await original<{ default: typeof pgTypes }>()).default;
    class Client extends real.Client { constructor(c?: Config) { super(c); opened.clients.push(c); } }
    class Pool extends real.Pool { constructor(c?: Config) { super(c); opened.pools.push(c); } }
    return { default: { ...real, types: real.types, defaults: real.defaults, Client, Pool } };
});

const { default: pg } = await import('pg');
const { PostgresKyselyStorage } = await import('../../src/storage/providers/postgres-kysely/index.js');
const { createPgBusWire } = await import('../../src/storage/providers/postgres-kysely/bus-wire.js');
const { connectForBackup } = await import('../../src/storage/backup/pg-backup.js');
const { retryableRead } = await import('../../src/storage/providers/postgres-kysely/read-retry.js');

requirePostgresWhenAsked('pg-connection-options');

/** Nothing listens on port 1, so a connection is refused at once and only its settings are looked at. */
const NOWHERE = 'postgresql://alice:secret%2Fword@127.0.0.1:1/nothing';
const keepalive = { keepAlive: true, keepAliveInitialDelayMillis: 10_000 };

async function poolOf(url: string): Promise<Config> {
    const st = new PostgresKyselyStorage(url);
    await st.ready.catch(() => undefined);
    await st.close().catch(() => undefined);
    return opened.pools.at(-1) as Config;
}
async function listenerOf(url: string): Promise<Config> {
    const wire = createPgBusWire(new pg.Pool({ connectionString: url }), url);
    await expect(wire.listen({ message: () => {}, reconnected: () => {} })).rejects.toThrow();
    await wire.close();
    return opened.clients.at(-1) as Config;
}
/** The options the driver sends to the server, after it merged the address and the settings. */
const sent = (c: Config) => (new pg.Client({ connectionString: c.connectionString, options: c.options } as never) as unknown as { connectionParameters: { options: string; password: string; database: string } }).connectionParameters;

describe('a connection the node holds open', () => {
    it('has TCP keepalive, and no limit of its own on a query', async () => {
        await expect(connectForBackup(NOWHERE)).rejects.toThrow();
        const backup = opened.clients.at(-1) as Config;
        for (const c of [await poolOf(NOWHERE), await listenerOf(NOWHERE), backup]) {
            expect(c).toMatchObject(keepalive);
            expect(c.query_timeout).toBeUndefined();
        }
    });

    it('works in UTC, also when the address has server options of its own', async () => {
        const own = `${NOWHERE}?application_name=x&options=${encodeURIComponent('-c geqo=off -c TimeZone=Europe/Helsinki')}`;
        for (const c of [await poolOf(own), await listenerOf(own)]) {
            const p = sent(c);
            expect(p.options).toMatch(/geqo=off/);
            // The server takes the last of two settings of one name.
            expect(p.options.lastIndexOf('TimeZone=UTC')).toBeGreaterThan(p.options.lastIndexOf('TimeZone=Europe'));
            expect(p).toMatchObject({ password: 'secret/word', database: 'nothing' });
        }
        expect(sent(await poolOf(NOWHERE)).options).toBe('-c TimeZone=UTC');
    });

    it('that the operating system gave up on is a lost one, so a read is asked again', () => {
        expect(retryableRead(Object.assign(new Error('read ETIMEDOUT'), { code: 'ETIMEDOUT' }))).toBe('connection');
        expect(retryableRead(Object.assign(new Error('duplicate'), { code: '23505' }))).toBeNull();
    });

    it.skipIf(!process.env.DATABASE_URL)('says UTC on a real server', async () => {
        const url = new URL(process.env.DATABASE_URL!);
        url.searchParams.set('options', '-c TimeZone=Europe/Helsinki -c geqo=off');
        const st = new PostgresKyselyStorage(url.toString());
        try {
            await st.ready;
            expect((await st.pool.query<{ TimeZone: string }>('SHOW TimeZone')).rows[0].TimeZone).toBe('UTC');
            expect((await st.pool.query<{ geqo: string }>('SHOW geqo')).rows[0].geqo).toBe('off');
        } finally { await st.close(); }
    });
});
