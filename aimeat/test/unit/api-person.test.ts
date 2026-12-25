/**
 * @file test/unit/api-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page's own request wrapper (public/js/api.js) sends a request only as the person it
 *   was made for (security review portion 55): not after its token turned into another person's, and
 *   not a second time once somebody else is signed in.
 * @version-history
 *   v1.0.0 -- 2026-12-25 -- Initial. The first two cases failed on api.js v1.11.0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const held = vi.hoisted(() => ({ session: null as any }));
vi.mock('/js/services/auth.js', () => ({ getSession: () => held.session }));
// @ts-expect-error a browser module the node serves as it is, with no declaration file
import { api } from '../../public/js/api.js';

const reply = (status: number) => new Response(JSON.stringify(status < 400
    ? { ok: true, data: 'saved' } : { ok: false, error: { code: 'AUTH_REQUIRED', message: 'Sign in again' } }),
{ status, headers: { 'Content-Type': 'application/json' } });
const token = (who: string, secondsLeft = 3600) =>
    `h.${Buffer.from(JSON.stringify({ owner: who, exp: Math.floor(Date.now() / 1000) + secondsLeft })).toString('base64')}.s`;
const person = (who: string, secondsLeft = 3600) => ({ owner: who, ghii: `${who}@n1`, jwt: token(who, secondsLeft), refresh: vi.fn() as any });
const bearers = (send: any) => send.mock.calls.map(([, o]: any) => new Headers(o.headers).get('Authorization'));

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('whose request it is', () => {
    it('is not sent when the renewal finds another person signed in', async () => {
        const alice = held.session = person('alice', 10);
        alice.refresh.mockImplementation(async () => {
            held.session = person('carol');
            throw Object.assign(new Error('Another person is signed in now'), { code: 'ACCOUNT_CHANGED' });
        });
        const send = vi.fn().mockImplementation(async () => reply(200));
        vi.stubGlobal('fetch', send);
        await expect(api('/v1/memory', { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
        expect(send).not.toHaveBeenCalled();
    });

    it('is not sent again as a person who signed in while it was under way', async () => {
        const alice = held.session = person('alice');
        const carol = person('carol');
        const send = vi.fn().mockImplementation(async () => { held.session = carol; return reply(401); });
        vi.stubGlobal('fetch', send);
        await expect(api('/v1/memory', { method: 'POST', body: '{}' })).rejects.toMatchObject({ status: 401 });
        expect(bearers(send)).toEqual([`Bearer ${alice.jwt}`]);
        expect(carol.refresh).not.toHaveBeenCalled();
    });

    it('USE: a refused token of the same person is renewed, and the request goes out once more', async () => {
        const alice = held.session = person('alice');
        alice.refresh.mockImplementation(async () => { alice.jwt = 'fresh'; });
        const send = vi.fn().mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200));
        vi.stubGlobal('fetch', send);
        await expect(api('/v1/memory', { method: 'POST', body: '{}' })).resolves.toMatchObject({ ok: true });
        expect(bearers(send)[1]).toBe('Bearer fresh');
    });

    it('is not sent at all once the page is about to be read again as another person', async () => {
        vi.resetModules();
        // @ts-expect-error a browser module the node serves as it is, with no declaration file
        const page = await import('../../public/js/api.js');
        held.session = person('carol');
        const send = vi.fn().mockImplementation(async () => reply(200));
        vi.stubGlobal('fetch', send);
        page.stopRequests();
        await expect(page.api('/v1/messages', { method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
        expect(send).not.toHaveBeenCalled();
    });
});
