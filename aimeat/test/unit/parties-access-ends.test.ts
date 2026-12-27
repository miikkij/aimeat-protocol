/**
 * @file test/unit/parties-access-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an outside party's access ends, and what the owner sees of its reads
 *   (services/parties/, services/exchange/party-buy.ts, routes/exchange-party-buy.ts and the party half of
 *   GET /v1/pub), on SQLite in memory with real data packages (security review portion 30).
 *   - F-89684cf7e8: one party's flood leaves the reads of the others in the log.
 *   - F-93d152c359: a visitor from another node does not read while the owner is deactivated.
 *   - F-459b11bc09: one key rotates into one key; F-63eadc0cf5: the operator's resume leaves the owner's
 *     stop; F-d6bc641e81: an ended share does not tell the current title.
 *   - F-297ea51c62: the tries to complete a purchase are counted.
 *   - The leads: a party's download address has the short lifetime, and a new party of a removed party's
 *     name does not get what the removed one had paid for.
 * @usage cd aimeat && pnpm exec vitest run test/unit/parties-access-ends.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { webcrypto } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { publishPackage } from '../../src/services/datapackage/store.js';
import { recordDatapackageAudiencesOnce } from '../../src/services/datapackage-record/audience-record.js';
import { visiblePackages } from '../../src/services/datapackage/visible.js';
import { createParty, deleteParty, readsOfParty, resumeParty, stopParty, shareWithParty, type PartyServiceCtx } from '../../src/services/party-service/service.js';
import { operatorSetStop } from '../../src/services/party-service/admin.js';
import { partyMe, rotatePartyKey } from '../../src/services/party-service/party-self.js';
import { findParty, removeParty } from '../../src/services/parties/store.js';
import { endShares, setShareMeta, shareMetaOf } from '../../src/services/parties/shares.js';
import { verifyParty, type PartyContext } from '../../src/services/parties/verify.js';
import { visitorReadVerdict } from '../../src/services/parties/visitor-read.js';
import { READ_LOG_MONTH_CAP, flushOwner, logPartyRead, readLogKey, type PartyReadLog } from '../../src/services/parties/activity.js';
import { partyRefOf } from '../../src/services/parties/contract.js';
import { storageFilesRouter } from '../../src/routes/storage-files.js';
import { exchangePartyBuyRouter } from '../../src/routes/exchange-party-buy.js';
import { initDownloadTokenKeys } from '../../src/services/stored-files/download-token.js';
import { FOREIGN_HANDLE_TTL_SECONDS } from '../../src/services/file-refs/file-refs.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import type { PaymentHandler } from '../../src/commerce/types.js';
import { putOffering, type Offering } from '../../src/services/exchange/market.js';
import { openPartyPurchase, completePartyPurchase } from '../../src/services/exchange/party-buy.js';
import { readContractForCall } from '../../src/services/metered/entitlements.js';

const N = 'party-ends-node';
const ALICE = `alice@${N}`;
const BOB_AWAY = 'bob@other-node';
let storage: SqliteStorage;
let config: AimeatConfig;
let deps: { storage: SqliteStorage; config: AimeatConfig };
let ctx: PartyServiceCtx;

const publish = async (name: string, title: string, visibility = 'private'): Promise<string> => {
    const out = await publishPackage(deps, ALICE, { name, title, changes: title, visibility, resources: [{ name: 'rows', rows: [{ a: 1 }], schema: 'infer' }] } as never, { gaii: ALICE, kind: 'manual' });
    if (!out.ok) throw new Error(`publish: ${out.code} ${out.message}`);
    return new URL(out.resources[0]!.url).pathname;
};
/** A party with a key and a share of `pkg`. */
const partyWith = async (name: string, pkg: string): Promise<{ key: string; share: string }> => {
    const out = await shareWithParty(ctx, { name, package: pkg, purpose: 'a test', kind: 'program' });
    if (!out.ok) throw new Error(`share: ${out.code} ${out.message}`);
    return { key: String((out.data.connection as { key: string }).key), share: String((out.data.share as { id: string }).id) };
};
const asParty = (name: string, key: string) => verifyParty(deps, { form: 'basic', owner: 'alice', name, key });
const admitted = async (name: string, key: string): Promise<PartyContext> => {
    const v = await asParty(name, key);
    if (!v.ok) throw new Error(`verify: ${v.code}`);
    return v.ctx;
};
const deactivate = (on: boolean) => storage.updateOwner('alice', { disabledAt: on ? new Date().toISOString() : null, disabledBy: on ? 'op' : null } as never);

beforeAll(async () => {
    setThisNodeId(N);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost', classificationMode: 'off', aiProvenance: false, partyReadsPerMinute: 100_000 } as AimeatConfig;
    deps = { storage, config };
    const stamp = new Date().toISOString();
    for (const name of ['alice', 'bob']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: stamp } as never);
    await recordDatapackageAudiencesOnce(storage, { nodeId: N });
    ctx = { deps, caller: callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, N, storage) };
    const keys = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { privateKey: CryptoKey; publicKey: CryptoKey };
    initDownloadTokenKeys(keys.privateKey as never, keys.publicKey as never);
});
afterAll(() => { setThisNodeId(null); storage.close(); });

describe('the owner\'s read log (F-89684cf7e8)', () => {
    const read = (uid: string, what: string, code?: string, at = new Date().toISOString()) =>
        logPartyRead(storage, ALICE, { at, share: code ? null : 's1', party: uid, uid, what, verdict: code ? 'refused' : 'served', ...(code ? { code } : {}) });
    const log = async () => { await flushOwner(ALICE); return (await storage.getMemory(ALICE, readLogKey()))!.value as PartyReadLog; };

    it('a party that fills the month does not hide another party\'s later reads, and its own are counted', async () => {
        const loud = await partyFor('loud');
        const quiet = await partyFor('quiet');
        const at = (i: number) => new Date(Date.now() - 1000 + (i % 900)).toISOString();
        for (let i = 0; i < READ_LOG_MONTH_CAP + 500; i++) read(loud, `made-up-${i}/rows`, 'NOT_SHARED', at(i));
        expect((await log()).entries.length).toBe(READ_LOG_MONTH_CAP);
        read(quiet, 'budget/rows/items');
        read(quiet, 'budget/rows/totals');
        const kept = await log();
        expect(kept.entries.filter(e => e.uid === quiet).map(e => e.what)).toEqual(['budget/rows/items', 'budget/rows/totals']);
        expect(kept.entries.length, 'the record does not grow past its size').toBe(READ_LOG_MONTH_CAP);
        const loudAnswer = await readsOfParty(ctx, 'loud', 5);
        expect(loudAnswer.ok && loudAnswer.data.not_kept_this_period, 'the 500 past the cap and the 2 that made room').toBe(502);
        const quietAnswer = await readsOfParty(ctx, 'quiet');
        expect(quietAnswer.ok && [quietAnswer.data.total, quietAnswer.data.not_kept_this_period]).toEqual([2, 0]);
    });

    it('reads over the rate limit are one entry a minute with a count, and a long name is cut', async () => {
        const noisy = await partyFor('noisy');
        const at = new Date().toISOString();
        for (let i = 0; i < 300; i++) read(noisy, `${'x'.repeat(5000)}${i}/rows`, 'RATE_LIMITED', at);
        const mine = (await log()).entries.filter(e => e.uid === noisy);
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({ code: 'RATE_LIMITED', times: 300 });
        expect(mine[0]!.what.length).toBeLessThan(200);
    });

    /** Make a party and answer its uid. */
    async function partyFor(name: string): Promise<string> {
        const made = await createParty(ctx, { name });
        if (!made.ok) throw new Error(made.code);
        return String((made.data.party as { uid: string }).uid);
    }
});

describe('a visitor from another node and a deactivated owner (F-93d152c359)', () => {
    const readAs = (name: string) => visitorReadVerdict(deps, BOB_AWAY, ALICE, { name, what: 'rows/rows' });
    const listed = async () => (await visiblePackages(deps, { reader: null, visitorGhii: BOB_AWAY }, 'shared')).map(v => v.facts.name);

    it('reads the shared package, not while the owner is deactivated, and again after', async () => {
        await publish('visited', 'For bob');
        await publish('openone', 'Open', 'public');
        for (const pkg of ['visited', 'openone']) expect((await shareWithParty(ctx, { recipient: BOB_AWAY, package: pkg, purpose: 'x' })).ok).toBe(true);
        const v = await readAs('visited');
        expect(v !== 'none' && v.ok && v.reader.party?.packageName).toBe('visited');
        expect(await listed()).toContain('visited');
        await deactivate(true);
        try {
            const off = await readAs('visited');
            expect(off !== 'none' && !off.ok && `${off.status} ${off.code}`).toBe('403 ACCOUNT_DISABLED');
            expect(await readAs('openone'), 'a public package needs no share and stays open').toBe('none');
            expect(await listed()).not.toContain('visited');
        } finally { await deactivate(false); }
        const again = await readAs('visited');
        expect(again !== 'none' && again.ok).toBe(true);
    });
});

describe('a party\'s key and its stops', () => {
    it('rotations sent together with one key make one new key; a key the owner deleted makes none (F-459b11bc09)', async () => {
        await publish('keyed', 'Keyed');
        const { key } = await partyWith('rotor', 'keyed');
        const c = await admitted('rotor', key);
        const out = await Promise.all(Array.from({ length: 6 }, () => rotatePartyKey(deps, c)));
        expect(out.filter(r => r.ok)).toHaveLength(1);
        expect((await findParty(storage, ALICE, 'rotor'))!.keys).toHaveLength(1);
        const won = out.find(r => r.ok) as { ok: true; data: { key: string } };
        expect((await asParty('rotor', won.data.key)).ok, 'the new key works').toBe(true);
        expect((await asParty('rotor', key)).ok).toBe(false);
        expect(out.filter(r => !r.ok).every(r => !r.ok && r.code === 'INVALID_PARTY_CREDENTIAL')).toBe(true);
    });

    it('the operator\'s resume does not let in a party its owner stopped (F-63eadc0cf5)', async () => {
        await publish('stopped', 'Stopped');
        const { key } = await partyWith('halted', 'stopped');
        const reads = async () => { const v = await asParty('halted', key); return v.ok ? 'reads' : v.code; };
        const op = (stop: boolean) => operatorSetStop(deps, 'alice', 'halted', stop, 'scraping');
        // The owner stops it, then the operator does too, and resumes.
        await stopParty(ctx, 'halted');
        await op(true);
        const back = await op(false);
        expect(back.ok && (back.data.party as Record<string, unknown>)).toMatchObject({ status: 'stopped', stopped_by: 'owner' });
        expect(await reads()).toBe('PARTY_STOPPED');
        // Only the owner's stop is left, and the operator does not end it.
        const only = await op(false);
        expect(!only.ok && `${only.status} ${only.code}`).toBe('409 STOPPED_BY_OWNER');
        expect(await reads()).toBe('PARTY_STOPPED');
        expect((await resumeParty(ctx, 'halted')).ok).toBe(true);
        expect(await reads()).toBe('reads');
        // The other order: the operator first, then the owner.
        await op(true);
        await stopParty(ctx, 'halted');
        await op(false);
        expect(await reads()).toBe('PARTY_STOPPED');
        await resumeParty(ctx, 'halted');
        // USE: the operator alone stops and resumes.
        await op(true);
        expect((await resumeParty(ctx, 'halted')).ok, 'the owner does not end the operator\'s stop').toBe(false);
        await op(false);
        expect(await reads()).toBe('reads');
    });

    it('an ended share names the package, not the title of a version published after the end (F-d6bc641e81)', async () => {
        await publish('titled', 'Budget 2026');
        await publish('stays', 'Still shared');
        const { key, share } = await partyWith('reader', 'titled');
        await partyWith('reader', 'stays');
        const titles = async () => {
            const me = await partyMe(deps, await admitted('reader', key));
            return me.ok ? Object.fromEntries((me.data.shares as Array<{ package: string; title: string }>).map(s => [s.package, s.title])) : {};
        };
        expect(await titles()).toEqual({ titled: 'Budget 2026', stays: 'Still shared' });
        await setShareMeta(storage, (await storage.getConsent(share))!, { endedReason: 'over' }, 'revoked');
        await publish('titled', 'Layoffs 2027');
        expect(await titles()).toEqual({ titled: 'titled', stays: 'Still shared' });
    });
});

describe('over HTTP', () => {
    let server: http.Server;
    const serve = async (router: express.Router): Promise<string> => {
        const app = express();
        app.use(express.json());
        app.use(router);
        server = http.createServer(app);
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    afterEach(async () => { await new Promise(r => server.close(r)); });

    it('a party\'s download address lives as long as any reader\'s who does not own the file (lead)', async () => {
        const csv = await publish('filed', 'Filed');
        const { key } = await partyWith('fetcher', 'filed');
        const base = await serve(storageFilesRouter(config, storage));
        const auth = { Authorization: `Basic ${Buffer.from(`alice/fetcher:${key}`).toString('base64')}` };
        const res = await fetch(`${base}${csv}?mode=handle`, { headers: auth });
        const body = await res.json() as { data: { expires_in_seconds: number; download_url: string } };
        expect(res.status).toBe(200);
        expect(body.data.expires_in_seconds).toBe(FOREIGN_HANDLE_TTL_SECONDS);
        const bytes = await fetch(`${base}${new URL(body.data.download_url).pathname}`);
        expect(bytes.status, 'USE: the address gives the file').toBe(200);
        expect(await bytes.text()).toContain('a');
    });

    it('the tries to complete one purchase stop at 30 an hour, and another purchase still completes (F-297ea51c62)', async () => {
        await sellFeed();
        const stuck = await buy('stuckbuyer', 1);
        const base = await serve(exchangePartyBuyRouter(config, storage));
        rail.refuses = true;
        const complete = async (id: string) => {
            const r = await fetch(`${base}/v1/exchange/purchases/${id}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handler: 'test.money', instrument: 'cs_x' }) });
            return { status: r.status, retry: r.headers.get('retry-after'), text: await r.text() };
        };
        const seen: number[] = [];
        for (let i = 0; i < 31; i++) seen.push((await complete(stuck)).status);
        expect(rail.collects, 'each try asked the payment provider').toBe(30);
        expect(seen.slice(0, 30).every(s => s === 402)).toBe(true);
        const held = await complete(stuck);
        expect(held.status).toBe(429);
        expect(Number(held.retry)).toBeGreaterThan(0);
        expect(held.text).toContain('TOO_MANY_TRIES');
        rail.refuses = false;
        expect((await complete(await buy('otherbuyer', 1))).status).toBe(200);
    });
});

/** The spy payment rail, and one data package sold by the read. */
const rail = { refuses: false, collects: 0 };
registerPaymentHandler({
    id: 'test.money', title: 'spy rail', currencies: ['EUR'],
    async collect(_c: unknown, a: { reference: string }) {
        rail.collects++;
        if (rail.refuses) throw Object.assign(new Error('Not paid.'), { code: 'PAYMENT_NOT_COMPLETED', statusCode: 402 });
        return { trackingCode: `spy_${a.reference}_${rail.collects}` };
    },
    async payout() { /* not reached */ },
    async refund() { return { outcome: 'refunded' }; },
} as unknown as PaymentHandler);
let sold = false;
async function sellFeed(): Promise<void> {
    if (!sold) await publish('feed', 'Feed');
    sold = true;
    rail.refuses = false;
    rail.collects = 0;
    await putOffering(storage, {
        offeringId: 'off-feed', providerGhii: ALICE, providerOwner: 'alice', kind: 'datapackage', ext: 'datapkg:alice/feed', action: 'read',
        surface: { kind: 'datapackage', ownerName: 'alice', packageName: 'feed', ifaceVersion: 1, model: 'per_read' },
        title: 'Feed', description: 'A feed', unit: 'money', basePrice: 100_000, currency: 'EUR', plans: [], state: 'listed',
    } as unknown as Offering);
}
async function buy(name: string, reads: number, renewal: PartyContext | null = null): Promise<string> {
    const r = await openPartyPurchase(deps, 'off-feed', { handler: 'test.money', reads, ...(renewal ? {} : { party: { display_name: name, kind: 'program', name } }) }, renewal);
    if (!r.ok) throw new Error(`open: ${r.code} ${r.message}`);
    return String(r.purchase.id);
}

describe('what a removed party had paid for (lead)', () => {
    const paid = async (name: string, reads: number, renewal: PartyContext | null = null): Promise<string> => {
        const done = await completePartyPurchase(deps, await buy(name, reads, renewal), { handler: 'test.money', instrument: 'x' });
        if (!done.ok) throw new Error(`complete: ${done.code} ${done.message}`);
        return String((done.data.connection as { key?: string }).key ?? '');
    };
    const contract = (name: string) => readContractForCall(storage, partyRefOf('alice', name, N), 'datapkg:alice/feed', 'read');
    const left = async (name: string) => { const c = await contract(name); return c?.pricing?.model === 'bundle' ? c.pricing.callsRemaining : null; };

    it('USE: a party buying again tops up its own contract and keeps it', async () => {
        await sellFeed();
        const key = await paid('regular', 100);
        const first = await contract('regular');
        await paid('regular', 20, await admitted('regular', key));
        expect(await left('regular')).toBe(120);
        expect((await contract('regular'))?.entitlementId).toBe(first?.entitlementId);
    });

    it('deleting a party ends its contract, and a buyer who takes the name gets only what it buys', async () => {
        await sellFeed();
        await paid('acme', 5000);
        expect((await deleteParty(ctx, 'acme')).ok).toBe(true);
        expect((await contract('acme'))?.state).toBe('revoked');
        await paid('acme', 1);
        expect(await left('acme')).toBe(1);
    });

    it('a contract a party removed earlier left behind is not topped up for the next one of the name', async () => {
        await sellFeed();
        await paid('oldco', 5000);
        // A removal as it was before 2026-12-22: the record and the shares go, the contract stays.
        const gone = (await removeParty(storage, ALICE, 'oldco'))!;
        await endShares(storage, ALICE, c => shareMetaOf(c).partyUid === gone.uid, 'party-deleted');
        expect((await contract('oldco'))?.state).toBe('active');
        await paid('oldco', 1);
        expect(await left('oldco')).toBe(1);
    });
});
