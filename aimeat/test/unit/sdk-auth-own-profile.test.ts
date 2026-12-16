/**
 * @file sdk-auth-own-profile.test.ts
 * @description src/static/sdk-libs/auth/own-profile.js: the popup's account email (ai-state.js) and
 *   the display settings (display-prefs.js) share one GET /v1/ghii/me per session token. Before it,
 *   a signed-in page that showed both asked the same profile twice.
 *
 *   What it proves: two readers of one session make one request, both get the answer; a refused or
 *   failed read is not kept, so the next reader asks again; forgetOwnProfile() and a new token each
 *   make a new read; a session without a token shares nothing; and the two real readers together
 *   ask once.
 * @usage pnpm test -- sdk-auth-own-profile
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
let own: typeof import('../../src/static/sdk-libs/auth/own-profile.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
let aiState: typeof import('../../src/static/sdk-libs/auth/ai-state.js');
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
let prefs: typeof import('../../src/static/sdk-libs/auth/display-prefs.js');

const asked: string[] = [];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const PROFILE = { ok: true, data: { ghii: 'alice@node-1', region: 'fi-FI', timezone: 'Europe/Helsinki', notification_email: 'alice@example.test', email_verified_at: '2026-12-01T00:00:00Z' } };

beforeAll(async () => {
    const g = globalThis as any;
    g.window = g;
    g.document = { querySelector: () => null, getElementById: () => null, addEventListener() {}, cookie: '' };
    g.location = { origin: 'https://node.test', href: 'https://node.test/v1/home', protocol: 'https:', pathname: '/v1/home', search: '', hash: '' };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.addEventListener = () => undefined;
    g.removeEventListener = () => undefined;
    g.dispatchEvent = () => true;
    g.CustomEvent = class { constructor(public type: string, public init?: unknown) {} };
    g.fetch = async (url: string) => {
        asked.push(String(url));
        const body = String(url).includes('/v1/ghii/me') ? PROFILE : { ok: true, data: { main: { connected: true }, power: { state: 'ok' }, needs: [], capabilities: {} } };
        return { ok: true, status: 200, json: async () => body };
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    own = await import('../../src/static/sdk-libs/auth/own-profile.js');
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    aiState = await import('../../src/static/sdk-libs/auth/ai-state.js');
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    prefs = await import('../../src/static/sdk-libs/auth/display-prefs.js');
});

beforeEach(() => {
    asked.length = 0;
    own.forgetOwnProfile();
    aiState.forgetAiState();
});

const meAsks = () => asked.filter((u) => u.includes('/v1/ghii/me')).length;

describe('one profile read per session token', () => {
    it('two readers of one session make one request and both get the answer', async () => {
        let reads = 0;
        const read = async () => { reads++; return PROFILE; };
        const s = { jwt: 'jwt-1', ghii: 'alice@node-1' };
        const [a, b] = await Promise.all([own.ownProfile(s, read), own.ownProfile(s, read)]);
        expect(reads).toBe(1);
        expect(a).toEqual(PROFILE);
        expect(b).toEqual(PROFILE);
        expect(await own.ownProfile(s, read)).toEqual(PROFILE);
        expect(reads).toBe(1);
    });

    it('a refused read is not kept: the next reader asks again', async () => {
        let reads = 0;
        const s = { jwt: 'jwt-2', ghii: 'alice@node-1' };
        const refused = await own.ownProfile(s, async () => { reads++; return { ok: false, error: { code: 'FORBIDDEN', message: 'no' } }; });
        expect(refused.ok).toBe(false);
        await settle();
        expect(await own.ownProfile(s, async () => { reads++; return PROFILE; })).toEqual(PROFILE);
        expect(reads).toBe(2);
    });

    it('a read that throws answers as a refusal and is asked again', async () => {
        const s = { jwt: 'jwt-3', ghii: 'alice@node-1' };
        const failed = await own.ownProfile(s, () => { throw Object.assign(new Error('offline'), { code: 'NETWORK' }); });
        expect(failed).toEqual({ ok: false, error: { code: 'NETWORK', message: 'offline' } });
        await settle();
        expect(await own.ownProfile(s, async () => PROFILE)).toEqual(PROFILE);
    });

    it('a new token, and forgetOwnProfile(), each make a new read', async () => {
        let reads = 0;
        const read = async () => { reads++; return PROFILE; };
        await own.ownProfile({ jwt: 'jwt-4' }, read);
        await own.ownProfile({ jwt: 'jwt-5' }, read);
        own.forgetOwnProfile();
        await own.ownProfile({ jwt: 'jwt-5' }, read);
        expect(reads).toBe(3);
    });

    it('a session without a token shares nothing', async () => {
        let reads = 0;
        const read = async () => { reads++; return PROFILE; };
        await own.ownProfile({ ghii: 'alice@node-1' }, read);
        await own.ownProfile({ ghii: 'alice@node-1' }, read);
        expect(reads).toBe(2);
    });
});

describe('the two readers of aimeat-auth', () => {
    it('the popup\'s email and the display settings ask GET /v1/ghii/me once together', async () => {
        const session = {
            jwt: 'jwt-page', ghii: 'alice@node-1', owner: 'alice',
            fetch: async (p: string) => (await (globalThis as any).fetch(`https://node.test${p}`)).json(),
        };
        const display = prefs.makeDisplayPrefs(() => session, { save() {}, load: () => null, remove() {} });
        aiState.readAiState(session, () => undefined);
        display.current();
        await settle(); await settle(); await settle();
        expect(meAsks()).toBe(1);
        expect(display.current()).toEqual({ region: 'fi-FI', timezone: 'Europe/Helsinki' });
        expect(aiState.aiStatusHtml(aiState.readAiState(session, () => undefined), { whoEmail: 'Email: {email}', whoUnconfirmed: 'not confirmed', whoNoEmail: 'Email: none yet' }, 'bolt'))
            .toContain('Email: alice@example.test');
    });
});
