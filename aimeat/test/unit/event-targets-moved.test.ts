/**
 * @file test/unit/event-targets-moved.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An event target that is moved to another address (services/node-admin/event-targets/service.ts),
 *   on real storage and real receivers: the stored secret of an OTLP target is not sent to another
 *   receiver unless it is given again; the operator's trail holds the old and the new address
 *   without path or query; the usage watch hears of it; and the former receiver gets the act.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-ae54c9137a, F-156124664e).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const signals: Array<{ name: string; target?: string; code?: string }> = [];
vi.mock('../../src/services/usage-watch/watch.js', () => ({ watchSignal: (s: { name: string; target?: string; code?: string }) => { signals.push(s); } }));
const rows: Array<{ coordinate: string; actorGaii: string; meta?: Record<string, unknown> }> = [];
vi.mock('../../src/services/usage/usage-buffer.js', async original => ({
    ...(await original<typeof import('../../src/services/usage/usage-buffer.js')>()),
    recordUsageCall: (r: { coordinate: string; actorGaii: string; meta?: Record<string, unknown> }) => { rows.push(r); },
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { configureSiem, flushSiem, setListedTargets } = await import('../../src/services/node-admin/siem-export.js');
const { deleteEventTarget, setEventTarget, testEventTarget } = await import('../../src/services/node-admin/event-targets/service.js');
const { readTargets } = await import('../../src/services/node-admin/event-targets/store.js');

const NODE = 'aimeat-test-moved';
const config = { nodeId: NODE, encryptionKey: randomBytes(32).toString('hex'), siemSyslog: '', siemOtlpUrl: '', siemEvents: '', siemWebhookUrl: '' } as unknown as AimeatConfig;
const BY = { operatorGhii: `alice@${NODE}`, principal: `claude#alice@${NODE}` };

let ctx: { storage: Storage; config: AimeatConfig };
const closers: Array<() => void> = [];
beforeEach(async () => {
    ctx = { storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage, config };
    setListedTargets([]);
    configureSiem(config);
    signals.length = 0; rows.length = 0;
});
afterEach(() => { setListedTargets([]); for (const c of closers.splice(0)) c(); });

/** A receiver: the secret header and the acts of every request it got. */
async function receiver(): Promise<{ origin: string; got: Array<{ key?: string; path?: string; body: string }>; acts: () => string[] }> {
    const got: Array<{ key?: string; path?: string; body: string }> = [];
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', d => { body += d; });
        req.on('end', () => { got.push({ key: req.headers['x-api-key'] as string | undefined, path: req.url, body }); res.end('{}'); });
    });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
    closers.push(() => { server.closeAllConnections(); server.close(); });
    return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, got, acts: () => got.flatMap(g => [...g.body.matchAll(/event_target\.(set|delete|test|add)/g)].map(m => m[0])) };
}
const ok = <T>(r: { ok: true; data: T } | { ok: false; code: string; message: string }): T => {
    if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
    return r.data;
};
const lastRow = (coordinate: string) => rows.filter(r => r.coordinate === coordinate).pop();

describe('an OTLP target moved to another receiver', () => {
    it('does not take the stored secret with it: the change is refused, and the other receiver gets nothing', async () => {
        const first = await receiver(); const other = await receiver();
        const { target } = ok(await setEventTarget(ctx, BY, { name: 'logs', type: 'otlp', address: `${first.origin}/v1/logs`, secret: 'key-1', header: 'x-api-key' }));
        const moved = await setEventTarget(ctx, BY, { id: target.id, address: `${other.origin}/v1/logs` });
        expect(moved).toMatchObject({ ok: false, status: 400, code: 'INVALID_INPUT' });
        expect((moved as { message: string }).message).toContain('`secret`');
        // The stored target is unchanged, and a test send still goes to the first receiver with its secret.
        expect((await readTargets(ctx))[0].address).toBe(`${first.origin}/v1/logs`);
        ok(await testEventTarget(ctx, BY, target.id));
        await flushSiem();
        expect(first.got.length).toBeGreaterThan(0);
        expect(first.got.every(g => g.key === 'key-1')).toBe(true);
        expect(other.got).toEqual([]);
    });

    it('is moved with the secret given again, or with an empty one, and every other change keeps the stored secret', async () => {
        const first = await receiver(); const other = await receiver();
        const { target } = ok(await setEventTarget(ctx, BY, { name: 'logs', type: 'otlp', address: `${first.origin}/v1/logs`, secret: 'key-1', header: 'x-api-key', kinds: ['incident'] }));
        // The same receiver: another path, name, shape or state needs no secret.
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${first.origin}/tenant/v1/logs` }));
        ok(await setEventTarget(ctx, BY, { id: target.id, name: 'logs 2', format: 'ocsf', enabled: false }));
        ok(await setEventTarget(ctx, BY, { id: target.id, enabled: true }));
        ok(await testEventTarget(ctx, BY, target.id));
        expect(first.got.pop()).toMatchObject({ key: 'key-1', path: '/tenant/v1/logs' });
        // Another receiver, with its own secret.
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${other.origin}/v1/logs`, secret: 'key-2' }));
        ok(await testEventTarget(ctx, BY, target.id));
        expect(other.got.pop()?.key).toBe('key-2');
        // Back again without one.
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${first.origin}/v1/logs`, secret: '' }));
        ok(await testEventTarget(ctx, BY, target.id));
        expect(first.got.pop()?.key).toBeUndefined();
    });

    it('a webhook moves without its secret given again: the secret signs and is never sent', async () => {
        const first = await receiver(); const other = await receiver();
        const { target } = ok(await setEventTarget(ctx, BY, { name: 'hook', type: 'webhook', address: `${first.origin}/in`, secret: 'signing-secret', kinds: ['incident'] }));
        const moved = ok(await setEventTarget(ctx, BY, { id: target.id, address: `${other.origin}/in` }));
        expect(moved.target).toMatchObject({ has_secret: true, address: `${other.origin}/in` });
    });
});

describe('a change that ends what a receiver gets', () => {
    it('a new address is in the trail without its path, is told to the usage watch, and reaches the former receiver', async () => {
        const first = await receiver(); const other = await receiver();
        const { target } = ok(await setEventTarget(ctx, BY, { name: 'hook', type: 'webhook', address: `${first.origin}/in?key=in-the-query` }));
        await flushSiem();
        first.got.length = 0;
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${other.origin}/in?key=in-the-query` }));
        const row = lastRow('event_target.set')!;
        expect(row.actorGaii).toBe(BY.principal);
        expect(row.meta).toMatchObject({ target: 'hook', address: other.origin, previous_address: first.origin });
        expect(JSON.stringify(rows)).not.toContain('in-the-query');
        expect(signals).toEqual([expect.objectContaining({ name: 'watch_config', code: 'export_off', target: 'event-target:hook' })]);
        await vi.waitFor(() => expect(first.acts()).toContain('event_target.set'));
        expect(first.got[0].body).toContain(other.origin);
    });

    it('a deleted and a switched-off target\'s receiver gets that act, and nothing after it', async () => {
        const first = await receiver(); const second = await receiver();
        const a = ok(await setEventTarget(ctx, BY, { name: 'a', type: 'webhook', address: `${first.origin}/in` }));
        const b = ok(await setEventTarget(ctx, BY, { name: 'b', type: 'webhook', address: `${second.origin}/in`, kinds: ['operator'] }));
        await flushSiem();
        first.got.length = 0; second.got.length = 0;
        ok(await deleteEventTarget(ctx, BY, a.target.id));
        await vi.waitFor(() => expect(first.acts()).toContain('event_target.delete'));
        expect(lastRow('event_target.delete')?.meta).toMatchObject({ target: 'a', address: first.origin });
        await flushSiem();
        ok(await setEventTarget(ctx, BY, { id: b.target.id, enabled: false }));
        await vi.waitFor(() => expect(second.acts()).toContain('event_target.set'));
        await flushSiem();
        expect(first.got).toHaveLength(1);
    });

    it('a change that moves nothing signals nothing, and a receiver that took no operator acts is not told', async () => {
        const first = await receiver(); const other = await receiver();
        const { target } = ok(await setEventTarget(ctx, BY, { name: 'hook', type: 'webhook', address: `${first.origin}/in`, kinds: ['incident'] }));
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${first.origin}/other` }));
        expect(lastRow('event_target.set')?.meta).toMatchObject({ address: first.origin, address_path: 'changed' });
        expect(signals).toEqual([]);
        ok(await setEventTarget(ctx, BY, { id: target.id, address: `${other.origin}/in` }));
        await flushSiem();
        await new Promise(r => setTimeout(r, 200));
        expect(first.got).toEqual([]);
    });
});
