/**
 * @file test/unit/app-parties-sign-in-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mailed sign-in link of an app's own users, what the endpoints tell a stranger, and
 *   who writes what the app shares to them (services/app-parties/, routes/app-parties.ts), on SQLite in
 *   memory with a spy mail service (security review portion 30).
 *   - F-818fd414cd: the node's hourly count per address holds, a repeated request does not end the link
 *     a person has just received, and requests sent together mail one link.
 *   - F-3db9a36fee: the answer does not wait for the mail; F-4f3e6f1525: sign-in and verify are counted
 *     per network address; F-941d1b66ac: a full app answers a registered address and a new one alike.
 *   - F-b11eeb15a8: a hidden app answers as a missing one and a deactivated owner's app takes nobody.
 *   - F-96604a6eff: a visitor's app token does not write a shared collection.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-parties-sign-in-limits.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — The preview of a link: whose it is, nothing spent, its own count (security review portion 56).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { initPartyTokenKeys } from '../../src/services/parties/token.js';
import { signUp, signIn, previewLink, verifyLink, appPartyFromRequest } from '../../src/services/app-parties/service.js';
import { getRegistration } from '../../src/services/app-parties/owner.js';
import { putSharedData } from '../../src/services/app-parties/data.js';
import { changeAppParties, findParty } from '../../src/services/app-parties/store.js';
import { emailHashOf } from '../../src/services/app-parties/contract.js';
import { appPartiesRouter } from '../../src/routes/app-parties.js';
import { APP_DEV_LEVELS, putDevGrant } from '../../src/services/app-rights/dev-grant.js';
import { APP_PARTY_SHARED } from '../../src/storage/interface.js';

const NODE = 'party-limits-node';
const GHII = `alice@${NODE}`;
const APP = 'club.html';
const REF = { owner: 'alice', filename: APP };
const APP_ID = `alice/${APP}`;

let storage: Storage;
let config: AimeatConfig;
/** What the spy mail service sent, and what it waits for before it sends. */
const mails: Array<{ to: string; token: string }> = [];
let mailWaits: Promise<void> | null = null;
let round = 0;
/** An address nobody asked for before: the count per address is the process's. */
const fresh = (name: string) => `${name}-${round}@example.test`;
const deps = () => ({ storage, config });
const linkOf = (text: string): string => decodeURIComponent(/aimeat_party_link=([A-Za-z0-9_%-]+)/.exec(text)?.[1] ?? '');

beforeAll(async () => {
    setThisNodeId(null);
    const keys = await webcrypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']) as unknown as { privateKey: CryptoKey; publicKey: CryptoKey };
    initPartyTokenKeys(keys.privateKey, keys.publicKey);
    setActiveEmailService({
        enabled: true,
        sendRaw: async (to: string, _subject: string, html: string, text?: string) => {
            if (mailWaits) await mailWaits;
            mails.push({ to, token: linkOf(`${html} ${text ?? ''}`) });
            return true;
        },
    } as unknown as EmailService);
});

beforeEach(async () => {
    round++;
    mails.length = 0;
    mailWaits = null;
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', partySelfRegistration: 'on', contentAccess: 'open' } as AimeatConfig;
    const now = new Date().toISOString();
    for (const name of ['alice', 'bob', 'carol']) {
        await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
        await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
    }
    await storage.createApp({
        ownerGaii: GHII, ownerName: 'alice', filename: APP, versionNumber: 1, manifest: { name: 'club' } as never,
        mimeType: 'text/html', size: 1, data: Buffer.from('x'), createdAt: now,
    } as never);
    await changeAppParties(storage, GHII, APP_ID, cur => ({ ...cur, registration: { state: 'open', role: 'member', updatedAt: now } }));
});
afterEach(() => { vi.useRealTimers(); });

/** Register an address and open its link, so it is an active person of the app. */
async function registered(email: string): Promise<string> {
    expect((await signUp(deps(), REF, { email })).ok).toBe(true);
    const v = await verifyLink(deps(), REF, { token: mails.at(-1)!.token });
    expect(v.ok).toBe(true);
    mails.length = 0;
    return v.ok ? String(v.data.token) : '';
}
const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60_000);
const answer = async (p: Promise<{ ok: boolean; status?: number; code?: string }>) => { const r = await p; return `${r.ok} ${r.status ?? 200} ${r.code ?? ''}`.trim(); };

describe('how many links one address gets (F-818fd414cd)', () => {
    it('the node\'s hourly count per address holds over the apps; the answer stays the same and the last link still opens', async () => {
        const email = fresh('dave');
        await registered(email); // one link of the hour
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        for (let i = 0; i < 14; i++) {
            minutes(2);
            const r = await signIn(deps(), REF, { email });
            expect(r.ok && r.status).toBe(202);
        }
        expect(mails.length, 'ten links an hour to one address, the first signup counted').toBe(9);
        const v = await verifyLink(deps(), REF, { token: mails.at(-1)!.token });
        expect(v.ok, 'the last link mailed still signs the person in').toBe(true);
    });

    it('a new request does not end the link the person has just received', async () => {
        const email = fresh('erin');
        await registered(email);
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        minutes(2);
        await signIn(deps(), REF, { email });
        const mine = mails.at(-1)!.token;
        for (let i = 0; i < 3; i++) { minutes(2); await signIn(deps(), REF, { email }); }
        expect(mails).toHaveLength(4);
        expect((await verifyLink(deps(), REF, { token: mine })).ok, 'the first link of the four opens').toBe(true);
        expect((await verifyLink(deps(), REF, { token: mine })).ok, 'and it opens once').toBe(false);
        minutes(2);
        await signIn(deps(), REF, { email });
        expect(mails.at(-1)!.token, 'after it was opened the next request makes a new link').not.toBe(mine);
    });

    it('USE: requests sent together mail one link, and it opens within 30 minutes and not after', async () => {
        const email = fresh('frank');
        await registered(email);
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        minutes(2);
        await Promise.all(Array.from({ length: 6 }, () => signIn(deps(), REF, { email })));
        expect(mails).toHaveLength(1);
        minutes(31);
        const late = await verifyLink(deps(), REF, { token: mails[0]!.token });
        expect(!late.ok && late.code).toBe('LINK_INVALID');
    });
});

describe('what the endpoints tell a stranger', () => {
    it('a full app answers a registered address and a new one alike (F-941d1b66ac), and the registered person signs in', async () => {
        const email = fresh('grace');
        await registered(email);
        config = { ...config, appPartyMax: 1 };
        const known = await answer(signUp(deps(), REF, { email }));
        const unknown = await answer(signUp(deps(), REF, { email: fresh('nobody') }));
        expect(known).toBe('false 429 TOO_MANY_PARTIES');
        expect(unknown).toBe(known);
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        minutes(2);
        expect(await answer(signIn(deps(), REF, { email }))).toBe('true 202');
        expect(mails.at(-1)?.to).toBe(email);
    });

    it('an app the operator hid answers every call as a missing app, and works again when it is shown (F-b11eeb15a8)', async () => {
        const email = fresh('heidi');
        const token = await registered(email);
        const me = () => appPartyFromRequest(deps(), REF, { headers: { authorization: `Bearer ${token}` } });
        expect((await me()).ok).toBe(true);
        const missing = { owner: 'alice', filename: 'none.html' };
        const every = async (ref: typeof REF) => [
            await answer(signUp(deps(), ref, { email: fresh('ivan') })), await answer(signIn(deps(), ref, { email })),
            await answer(verifyLink(deps(), ref, { token: 'x' })), JSON.stringify(await getRegistration(deps(), ref)),
        ];
        await storage.setAppOperatorHidden(GHII, APP, true, { by: 'op' });
        expect(await every(REF)).toEqual(await every(missing));
        expect(await answer(me())).toBe('false 404 NOT_FOUND');
        expect(await findParty(storage, APP_ID, { emailHash: emailHashOf(fresh('ivan')) })).toBeNull();
        await storage.setAppOperatorHidden(GHII, APP, false);
        expect((await me()).ok, 'the person and the sign-in stayed').toBe(true);
    });

    it('an app of a deactivated owner takes no signup, link or verify, and does again after reactivation', async () => {
        const email = fresh('judy');
        await registered(email);
        await storage.updateOwner('alice', { disabledAt: new Date().toISOString(), disabledBy: 'operator' } as never);
        for (const p of [signUp(deps(), REF, { email: fresh('kim') }), signIn(deps(), REF, { email }), verifyLink(deps(), REF, { token: 'x' })]) {
            expect(await answer(p)).toBe('false 403 ACCOUNT_DISABLED');
        }
        expect(mails).toHaveLength(0);
        await storage.updateOwner('alice', { disabledAt: null, disabledBy: null } as never);
        expect(await answer(signUp(deps(), REF, { email: fresh('kim') }))).toBe('true 202');
    });
});

describe('whose link it is, before it opens (F-3c5988a471)', () => {
    it('the preview names the app and the masked address and spends nothing', async () => {
        const email = fresh('mallory');
        await signUp(deps(), REF, { email });
        const token = mails.at(-1)!.token;
        const before = await findParty(storage, APP_ID, { emailHash: emailHashOf(email) });
        for (const [asked, mine] of [[undefined, false], [emailHashOf(fresh('alice')), false], [emailHashOf(email), true]] as const) {
            const r = await previewLink(deps(), REF, { token, asked });
            expect(r.ok && r.data).toEqual({
                app: 'club', party: { uid: before!.uid, email: 'm***@example.test' }, first_sign_in: true,
                expires_at: before!.link!.expiresAt, asked: mine,
            });
        }
        expect(await findParty(storage, APP_ID, { emailHash: emailHashOf(email) }), 'nothing was written').toEqual(before);
        expect((await verifyLink(deps(), REF, { token })).ok, 'the link still opens').toBe(true);
        expect(await answer(previewLink(deps(), REF, { token }))).toBe('false 401 LINK_INVALID');
    });

    it('it refuses what verify refuses, with the same answer', async () => {
        const email = fresh('peggy');
        await signUp(deps(), REF, { email });
        const token = mails.at(-1)!.token;
        const both = async (ref: typeof REF, t: string) => {
            const [a, b] = [await previewLink(deps(), ref, { token: t }), await verifyLink(deps(), ref, { token: t })];
            expect(a).toEqual(b);
            return !a.ok && `${a.status} ${a.code}`;
        };
        expect(await both(REF, '')).toBe('400 INVALID_INPUT');
        expect(await both(REF, 'x'.repeat(43))).toBe('401 LINK_INVALID');
        expect(await both({ owner: 'alice', filename: 'none.html' }, token)).toBe('404 NOT_FOUND');
        config = { ...config, partySelfRegistration: 'off' } as AimeatConfig;
        expect(await both(REF, token)).toBe('403 PARTY_REGISTRATION_OFF');
        config = { ...config, partySelfRegistration: 'on' } as AimeatConfig;
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        minutes(31);
        expect(await both(REF, token)).toBe('401 LINK_INVALID');
    });
});

describe('over HTTP', () => {
    let server: Server;
    let base = '';
    const post = async (path: string, body: unknown): Promise<{ status: number; text: string }> => {
        const res =await fetch(`${base}/v1/apps/alice/${APP}/parties/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        return { status: res.status, text: await res.text() };
    };
    const serve = async (): Promise<void> => {
        const app = express();
        app.use(express.json());
        app.use(appPartiesRouter(config, storage));
        server = app.listen(0, '127.0.0.1');
        await new Promise(r => server.once('listening', r));
        base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    afterEach(async () => { await new Promise(r => server.close(r)); });

    it('the answer does not wait for the mail, so its time tells no address apart; the mail goes out (F-3db9a36fee)', async () => {
        const email = fresh('laura');
        await registered(email);
        await serve();
        const row = (await findParty(storage, APP_ID, { emailHash: emailHashOf(email) }))!;
        expect(row.link, 'no link is open, so a request mails one').toBeNull();
        // The mail transport answers only when the test lets it. A request that waits for the mail gets no
        // answer before that, and this test runs out of time.
        let letGo = (): void => {};
        mailWaits = new Promise(r => { letGo = r; });
        const known = await post('signin', { email });
        const unknown = await post('signin', { email: fresh('mallory') });
        expect([known.status, unknown.status]).toEqual([202, 202]);
        expect(known.text.replace(/"(timestamp|request_id|id)":"[^"]*"/g, '')).toBe(unknown.text.replace(/"(timestamp|request_id|id)":"[^"]*"/g, ''));
        expect(mails, 'both answers came while the mail was still on its way').toEqual([]);
        letGo();
        await vi.waitFor(() => expect(mails.map(m => m.to)).toEqual([email]), { timeout: 5000 });
    });

    it('checks of a link have a count of their own per network address (F-3c5988a471)', async () => {
        config = { ...config, appPartySignupsPerHour: 2 };
        await serve();
        const seen: number[] = [];
        for (let i = 0; i < 3; i++) seen.push((await post('verify/preview', { token: 'x'.repeat(43) })).status);
        expect(seen).toEqual([401, 401, 429]);
        expect((await post('verify', { token: 'x'.repeat(43) })).status, 'the opening is not counted with them').toBe(401);
    });

    it('sign-in requests and opened links are counted per network address, each on its own count; 0 is no limit (F-4f3e6f1525)', async () => {
        config = { ...config, appPartySignupsPerHour: 3 };
        await serve();
        for (const [path, body, before] of [['signin', { email: fresh('nina') }, 202], ['verify', { token: 'x'.repeat(43) }, 401]] as const) {
            const seen: number[] = [];
            for (let i = 0; i < 4; i++) seen.push((await post(path, body)).status);
            expect(seen, path).toEqual([before, before, before, 429]);
        }
        const refused = await post('signin', { email: fresh('nina') });
        expect(refused.text).toContain('RATE_LIMITED');
        expect(refused.text).toContain('consent.app_party_signups_per_hour');
        expect((await post('signup', { email: fresh('oscar') })).status, 'the signup has a count of its own').toBe(202);
        (config as { appPartySignupsPerHour?: number }).appPartySignupsPerHour = 0;
    });
});

describe('who writes a collection the app shares to all its people (F-96604a6eff)', () => {
    const appToken = (who: string) => ({ sub: who, owner: who, roles: ['app'], scopes: [], app: APP_ID }) as never;
    const stored = async () => (await storage.getAppPartyData(APP_ID, APP_PARTY_SHARED, 'prices'))?.value ?? null;

    it('a visitor signed in to the app writes and deletes nothing; the owner does, in person, through an agent and in the app', async () => {
        const owner = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never;
        const agent = { sub: `claude#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['app:write'] } as never;
        for (const [n, caller] of [owner, agent, appToken('alice')].entries()) {
            expect((await putSharedData(deps(), caller, REF, 'prices', { n })).ok).toBe(true);
            expect(await stored()).toEqual({ n });
        }
        for (const value of [{ n: 'forged' }, null]) {
            const r = await putSharedData(deps(), appToken('bob'), REF, 'prices', value);
            expect(!r.ok && `${r.status} ${r.code}`).toBe('403 FORBIDDEN');
            expect(await stored(), 'what the owner shared stands').toEqual({ n: 2 });
        }
    });

    it('USE: a person the owner lets publish the app writes it, and one who writes drafts only does not', async () => {
        await putDevGrant(storage, { appId: APP_ID, account: 'bob', level: APP_DEV_LEVELS.publisher, grantedBy: 'alice' });
        await putDevGrant(storage, { appId: APP_ID, account: 'carol', level: APP_DEV_LEVELS.drafter, grantedBy: 'alice' });
        expect((await putSharedData(deps(), appToken('bob'), REF, 'prices', { by: 'bob' })).ok).toBe(true);
        const carol = await putSharedData(deps(), appToken('carol'), REF, 'prices', { by: 'carol' });
        expect(!carol.ok && carol.code).toBe('FORBIDDEN');
        expect(await stored()).toEqual({ by: 'bob' });
    });
});
