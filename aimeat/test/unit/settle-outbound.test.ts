/**
 * @file test/unit/settle-outbound.test.ts
 * @description The payer of an outbound settlement pays exactly what the peer credited (federation
 *   phase 5, M2). Each case drives sendOutboundSettlement against real storage (SQLite, and PostgreSQL
 *   with DATABASE_URL) and a peer stub that credits a (recipient, tracking code) once and answers a copy
 *   409, as POST /v1/federation/settle does. The first three cases are the change-prover's: on the first
 *   version, two refused copies returned the morsels twice (+5), a copy's 409 gave back morsels the
 *   peer had credited (+4), and a reused code to another recipient debited nothing (+50).
 * @version-history
 *   v1.2.0 — 2026-12-15 — The prover's second run: a 429 of the peer's rate limiter after a credited
 *     copy gave the morsels back (+4, two ways). Only NOT_FOUND and QUOTA_EXCEEDED return them now.
 *   v1.1.0 — 2026-12-14 — The prover's cases held to the fixed rules (a reused code is refused here),
 *     plus another account's code, a different amount, and the code the peer sees.
 *   v1.0.0 — 2026-12-14 — Initial (change-prover, test/unit/settle-outbound-prover.test.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

type PeerAnswer = { ok: true; status: number; json: unknown };
/** The peer's general rate limiter answers before it looks at the settlement (server.ts, AIMEAT_RL_GLOBAL). */
const RATE_LIMITED: PeerAnswer = { ok: true, status: 429, json: { ok: false, error: { code: 'RATE_LIMITED' } } };
let peerHandler: (body: Record<string, unknown>) => Promise<PeerAnswer> = async () => ({ ok: true, status: 200, json: {} });
vi.mock('../../src/utils/peer-fetch.js', () => ({
    peerFetch: vi.fn(async (_url: string, init: { body: string }) => peerHandler(JSON.parse(init.body))),
}));
vi.mock('../../src/utils/url-validator.js', () => ({ validateOutboundUrl: vi.fn(async () => ({ valid: true })) }));

import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { sendOutboundSettlement } from '../../src/services/federation/settle-outbound.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('settle-outbound.test.ts');

type TestStorage = Storage & { close(): void | Promise<void> };
const providers: Array<{ name: string; storage: TestStorage }> = [];
let keys: { privateKey: string; publicKey: string };
const NODE = 'aimeat-prover-a';
const PEER_NODE = 'aimeat-prover-b';

beforeAll(async () => {
    keys = await generateKeyPair() as never;
    providers.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage });
    if (process.env.DATABASE_URL) {
        providers.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: process.env.DATABASE_URL }) as TestStorage });
    }
}, 60_000);
afterAll(async () => { for (const p of providers) await p.storage.close(); });

const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];

async function account(real: TestStorage) {
    const user = `op${randomUUID().slice(0, 8)}`;
    const payer = `${user}@${NODE}`;
    const now = new Date().toISOString();
    await real.createOwner({ name: user, displayName: user, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await real.createGHII({
        username: user, nodeId: NODE, ghii: payer, displayName: user, verificationLevel: 0,
        ownerName: user, totpEnabled: false, morselBalance: 100, loginCount: 0, createdAt: now, updatedAt: now,
    } as never);
    return { payer, balance: async () => (await real.getGHII(payer))!.morselBalance };
}

async function setup(name: string) {
    const real = providers.find(p => p.name === name)!.storage;
    const storage = new Proxy(real, {
        get(t, p) {
            if (p === 'getNodeKey') return async () => keys;
            const v = Reflect.get(t, p, t);
            return typeof v === 'function' ? v.bind(t) : v;
        },
    }) as Storage;
    const peers = new Map([['b', { nodeId: PEER_NODE, url: 'https://peer.example', status: 'active' }]]) as never;
    const ctx = { config: { nodeId: NODE } as never, storage, peers };
    return { ctx, real, ...(await account(real)) };
}

/** A peer that credits each (gaii, tracking code) once and answers a copy 409, as /v1/federation/settle does. */
function realisticPeer() {
    const credited = new Map<string, number>();
    const codes: string[] = [];
    const handle = async (b: Record<string, unknown>): Promise<PeerAnswer> => {
        codes.push(String(b.tracking_code));
        const k = `${String(b.gaii)}\n${String(b.tracking_code)}`;
        if (credited.has(k)) return { ok: true, status: 409, json: { error: { code: 'CONFLICT' } } };
        credited.set(k, Number(b.amount));
        return { ok: true, status: 200, json: { settled: true } };
    };
    const total = () => [...credited.values()].reduce((a, n) => a + n, 0);
    return { handle, total, codes };
}

describe('outbound settlement: the payer pays what the peer credited', () => {
    it.each(names)('%s: two copies of one code the peer refuses with NOT_FOUND return the morsels once', async name => {
        const { ctx, payer, balance } = await setup(name);
        peerHandler = async () => ({ ok: true, status: 404, json: { error: { code: 'NOT_FOUND' } } });
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 5, trackingCode: `tc-${randomUUID()}` };
        await Promise.all([sendOutboundSettlement(ctx, s), sendOutboundSettlement(ctx, s)]);
        // Nothing reached the peer, so the payer ends where it started.
        expect(await balance()).toBe(100);
    });

    it.each(names)('%s: a refusal given before the peer\'s duplicate check (403) keeps the one debit', async name => {
        const { ctx, payer, balance } = await setup(name);
        peerHandler = async () => ({ ok: true, status: 403, json: { error: { code: 'FORBIDDEN' } } });
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 5, trackingCode: `tc-${randomUUID()}` };
        const results = await Promise.all([sendOutboundSettlement(ctx, s), sendOutboundSettlement(ctx, s)]);
        expect(results.every(r => !r.ok && r.status === 502)).toBe(true);
        expect(await balance()).toBe(95);
    });

    it.each(names)('%s: two copies at once, the peer credits one and its limiter answers the other 429: the payer pays once', async name => {
        const { ctx, payer, balance } = await setup(name);
        let credited = 0;
        let calls = 0;
        peerHandler = async b => {
            calls += 1;
            if (calls === 1) { credited += Number(b.amount); return { ok: true, status: 200, json: { settled: true } }; }
            return RATE_LIMITED;
        };
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 4, trackingCode: `tc-${randomUUID()}` };
        await Promise.all([sendOutboundSettlement(ctx, s), sendOutboundSettlement(ctx, s)]);
        expect(credited).toBe(4);
        expect(await balance()).toBe(96);
    });

    it.each(names)('%s: the peer credited but the answer was lost; the resend meets the limiter: the payer pays once', async name => {
        const { ctx, payer, balance } = await setup(name);
        let credited = 0;
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 4, trackingCode: `tc-${randomUUID()}` };
        peerHandler = async b => { credited += Number(b.amount); return { ok: false, message: 'timeout after 30000 ms' } as never; };
        expect(await sendOutboundSettlement(ctx, s)).toMatchObject({ ok: false, status: 502 });
        peerHandler = async () => RATE_LIMITED;
        expect(await sendOutboundSettlement(ctx, s)).toMatchObject({ ok: false, status: 502 });
        expect(credited).toBe(4);
        expect(await balance()).toBe(96);
    });

    it.each(names)('%s: the peer\'s daily ceiling (QUOTA_EXCEEDED) proves no credit: the morsels come back once', async name => {
        const { ctx, payer, balance } = await setup(name);
        peerHandler = async () => ({ ok: true, status: 429, json: { error: { code: 'QUOTA_EXCEEDED' } } });
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 7, trackingCode: `tc-${randomUUID()}` };
        expect(await sendOutboundSettlement(ctx, s)).toMatchObject({ ok: false, status: 429, returned: true });
        expect(await balance()).toBe(100);
    });

    it.each(names)('%s: one code reused for another recipient is refused here, and the peer credits only the first', async name => {
        const { ctx, payer, balance } = await setup(name);
        const peer = realisticPeer();
        peerHandler = peer.handle;
        const tc = `tc-${randomUUID()}`;
        await sendOutboundSettlement(ctx, { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 1, trackingCode: tc });
        const second = await sendOutboundSettlement(ctx, { payer, targetNode: PEER_NODE, gaii: `carol@${PEER_NODE}`, amount: 50, trackingCode: tc });
        expect(second).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' });
        expect(peer.total()).toBe(1);
        expect(await balance()).toBe(99);
    });

    it.each(names)('%s: two copies at once, the peer takes the later-sent copy first: the payer pays once', async name => {
        const { ctx, payer, balance } = await setup(name);
        const peer = realisticPeer();
        // Hold both sends until both have left, then let the peer process them in reverse order.
        const waiting: Array<{ body: Record<string, unknown>; resolve: (a: PeerAnswer) => void }> = [];
        peerHandler = body => new Promise(resolve => {
            waiting.push({ body, resolve });
            if (waiting.length === 2) {
                void (async () => {
                    for (const w of [...waiting].reverse()) w.resolve(await peer.handle(w.body));
                })();
            }
        });
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 4, trackingCode: `tc-${randomUUID()}` };
        const results = await Promise.all([sendOutboundSettlement(ctx, s), sendOutboundSettlement(ctx, s)]);
        expect(peer.total()).toBe(4);
        expect(results.every(r => r.ok)).toBe(true);
        expect(await balance()).toBe(96);
    });

    it.each(names)('%s: the same code with another amount is refused; another account\'s code is refused and costs it nothing', async name => {
        const { ctx, real, payer, balance } = await setup(name);
        const peer = realisticPeer();
        peerHandler = peer.handle;
        const tc = `tc-${randomUUID()}`;
        await sendOutboundSettlement(ctx, { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 3, trackingCode: tc });
        const more = await sendOutboundSettlement(ctx, { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 30, trackingCode: tc });
        expect(more).toMatchObject({ ok: false, status: 409 });
        const second = await account(real);
        const theirs = await sendOutboundSettlement(ctx, { payer: second.payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 3, trackingCode: tc });
        expect(theirs).toMatchObject({ ok: false, status: 409, code: 'CONFLICT' });
        expect(await second.balance()).toBe(100);
        expect(await balance()).toBe(97);
        expect(peer.total()).toBe(3);
    });

    it.each(names)('%s: the code the peer sees is this node\'s, and a resend after an unknown result debits nothing more', async name => {
        const { ctx, payer, balance } = await setup(name);
        const peer = realisticPeer();
        let first = true;
        // The first send reaches the peer, which credits, but the answer is lost (5xx on the way back).
        peerHandler = async b => { const a = await peer.handle(b); if (first) { first = false; return { ok: true, status: 502, json: {} }; } return a; };
        const s = { payer, targetNode: PEER_NODE, gaii: `bob@${PEER_NODE}`, amount: 6, trackingCode: `tc-${randomUUID()}` };
        expect(await sendOutboundSettlement(ctx, s)).toMatchObject({ ok: false, status: 502 });
        expect(await sendOutboundSettlement(ctx, s)).toMatchObject({ ok: true, status: 'already_settled', debited: false });
        expect(await balance()).toBe(94);
        expect(peer.codes.every(c => c === `${NODE}/${s.trackingCode}`)).toBe(true);
    });
});
