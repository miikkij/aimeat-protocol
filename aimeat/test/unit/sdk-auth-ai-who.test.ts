/**
 * @file sdk-auth-ai-who.test.ts
 * @description The AI popup's first lines (src/static/sdk-libs/auth/ai-state.js): who is signed in.
 *   On the node's own pages the popup names the GHII and the account's email from GET /v1/ghii/me,
 *   with "not confirmed" when it is not; the email is read again when the account record changes
 *   (live domain `ghii`). On an app's page the email is never asked for and never drawn, because the
 *   app's own script could read it from the popup. A node the store sold shows no GHII.
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
let aiState: typeof import('../../src/static/sdk-libs/auth/ai-state.js');

const listeners: Record<string, Array<(ev?: any) => void>> = {};
const world = { asked: [] as string[], email: 'alice@example.test' as string | null, confirmed: true };
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const words = { whoEmail: 'Email: {email}', whoUnconfirmed: 'not confirmed', whoNoEmail: 'Email: none yet' };

beforeAll(async () => {
    const g = globalThis as any;
    g.window = g;
    g.document = { querySelector: () => null, getElementById: () => null, addEventListener() {}, cookie: '' };
    g.location = { origin: 'https://node.test', href: 'https://node.test/v1/home', protocol: 'https:', pathname: '/v1/home', search: '', hash: '' };
    g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    g.addEventListener = (name: string, fn: () => void) => { (listeners[name] = listeners[name] || []).push(fn); };
    g.removeEventListener = (name: string, fn: () => void) => { listeners[name] = (listeners[name] || []).filter((f) => f !== fn); };
    g.fetch = async (url: string) => {
        world.asked.push(String(url));
        if (String(url).includes('/v1/ai/capabilities')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, data: { main: { connected: true }, power: { state: 'ok' }, needs: [], capabilities: {} } }) };
        }
        if (String(url).includes('/v1/ghii/me')) {
            return { ok: true, status: 200, json: async () => ({ ok: true, data: { notification_email: world.email, email_verified_at: world.confirmed ? '2026-12-01T00:00:00Z' : null } }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, data: {} }) };
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    aiState = await import('../../src/static/sdk-libs/auth/ai-state.js');
});

beforeEach(() => {
    world.asked.length = 0; world.email = 'alice@example.test'; world.confirmed = true;
    (globalThis as any).__AIMEAT_AUTH_CFG__ = undefined;
    aiState.forgetAiState();
});

const meAsks = () => world.asked.filter((u) => u.includes('/v1/ghii/me')).length;
/** The popup as the pill draws it, after both answers have arrived. */
async function popup(session: Record<string, unknown>): Promise<string> {
    aiState.readAiState(session, () => undefined);
    await settle(); await settle(); await settle();
    return aiState.aiStatusHtml(aiState.readAiState(session, () => undefined), words, 'bolt');
}

describe('who is signed in, at the top of the AI popup', () => {
    it('on the node\'s own pages: the GHII and the confirmed email', async () => {
        const html = await popup({ jwt: 'jwt-node', ghii: 'alice@node-1' });
        expect(meAsks()).toBe(1);
        expect(html).toContain('alice@node-1');
        expect(html).toContain('Email: alice@example.test');
        expect(html).not.toContain('not confirmed');
    });

    it('an address not confirmed says so, and none says none', async () => {
        world.confirmed = false;
        expect(await popup({ jwt: 'jwt-unconfirmed', ghii: 'alice@node-1' })).toContain('Email: alice@example.test · not confirmed');
        aiState.forgetAiState();
        world.email = null;
        expect(await popup({ jwt: 'jwt-none', ghii: 'alice@node-1' })).toContain('Email: none yet');
    });

    it('on an app\'s page the email is never asked for and never drawn; the GHII is', async () => {
        const html = await popup({ jwt: 'jwt-app', ghii: 'alice@node-1', _app: 'bob/app.html' });
        expect(meAsks()).toBe(0);
        expect(html).toContain('alice@node-1');
        expect(html).not.toContain('alice@example.test');
        expect(html).not.toContain('Email:');
    });

    it('the email is read again when the account record changes, and only then', async () => {
        await popup({ jwt: 'jwt-live', ghii: 'alice@node-1' });
        expect(meAsks()).toBe(1);
        const live = (domains: unknown) => (listeners['aimeat-live-update'] || []).forEach((fn) => fn({ detail: { domains } }));
        live(['memory', 'ai-usage']);
        await settle(); await settle();
        expect(meAsks()).toBe(1);
        world.email = 'alice@new.test';
        live(new Set(['ghii']));
        await settle(); await settle();
        expect(meAsks()).toBe(2);
        expect(aiState.aiStatusHtml(aiState.readAiState({ jwt: 'jwt-live', ghii: 'alice@node-1' }, () => undefined), words, 'bolt')).toContain('alice@new.test');
    });

    it('a node the store sold shows no GHII, and still the email', async () => {
        (globalThis as any).__AIMEAT_AUTH_CFG__ = { linkFirst: true };
        const html = await popup({ jwt: 'jwt-customer', ghii: 'alice@node-1' });
        expect(html).not.toContain('alice@node-1');
        expect(html).toContain('Email: alice@example.test');
    });
});
