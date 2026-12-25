/**
 * @file sdk-auth-foreign-address.test.ts
 * @description The sign-in dialog and a full AIMEAT address of another node (`name@node-id`).
 *
 *   THE CASE. On a store node a password manager filled in the person's address from their own
 *   node on the parent domain. The emailed-link step took it as an email (the browser's
 *   type="email" needs no dot) and answered "we sent a link", so nothing ever came; the password
 *   step showed the node's own "Cannot reach home node …". The dialog now refuses a non-email in
 *   the link step, and the password step sends such an address to its home node's sign-in.
 *
 *   FIRST FAIL: against http.js v1.1.0 the thrown error carries no status.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-foreign-address.test.ts
 * @version-history
 *   2026-12-25 — The sentence of the password step is gone with the step (foreignAddressText).
 *   2026-11-10 — Initial.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';

beforeAll(() => {
    // The SDK's config module reads the page on import: the node address from a meta tag or the location.
    (globalThis as any).window = (globalThis as any).window || {};
    (globalThis as any).document = { querySelector: () => null, cookie: '' };
    (globalThis as any).location = new URL('https://node.test/');
});

afterEach(() => { vi.unstubAllGlobals(); });

const ADDRESS = 'alice@aimeat-other-node';

describe('another node\'s full address in the sign-in dialog', () => {
    it('is not an email address', async () => {
        const { EMAIL_RE } = await import('../../src/static/sdk-libs/auth/modal-constants.js');
        expect(EMAIL_RE.test(ADDRESS)).toBe(false);
        expect(EMAIL_RE.test('alice@example.com')).toBe(true);
    });

    it('a refused request carries its HTTP status', async () => {
        vi.stubGlobal('fetch', async () => ({
            status: 400,
            json: async () => ({ ok: false, error: { code: 'FEDERATION_UNREACHABLE', message: 'Cannot reach home node x.' } }),
        }));
        const { api } = await import('../../src/static/sdk-libs/auth/http.js');
        const err: any = await api('/v1/ghii/login', { method: 'POST', body: '{}' }).catch(e => e);
        expect(err.code).toBe('FEDERATION_UNREACHABLE');
        expect(err.status).toBe(400);
    });
});
