/**
 * @file test/unit/sdk-auth-app-sign-in.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The library follows the node's auth.app_origin_sign_in_refuse (auth/app-sign-in.js): on an
 *   app's address of a node that refuses, loginWithPassword, register and signInWithPasskey refuse with
 *   APP_ORIGIN_SIGN_IN before any request and showLoginModal opens signIn(); on the node's own page, or on
 *   a node that does not refuse, every call goes through as it did.
 * @version-history
 *   2026-12-21 — The served library's import carries @ts-expect-error, as the other sdk tests do
 *     (check:test-types).
 *   2026-12-21 — Initial (wish-sdk-in-app-password-form-moves-to-the-signin-popup).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

let onAppOrigin = true;
vi.mock('../../src/static/sdk-libs/auth/app-origin.js', () => ({ isAppOrigin: () => onAppOrigin }));

function fakeAuth() {
    const calls: string[] = [];
    const auth: any = {
        loginWithPassword: async (u: string) => { calls.push(`login:${u}`); return { jwt: 'j' }; },
        register: async (u: string) => { calls.push(`register:${u}`); return { jwt: 'j' }; },
        signInWithPasskey: async () => { calls.push('passkey'); return { jwt: 'j' }; },
        showLoginModal: (o: any) => { calls.push(`modal:${o?.tab ?? ''}`); },
        signIn: async (o: any) => { calls.push(`signIn:${o?.tab ?? ''}`); return null; },
    };
    return { auth, calls };
}

async function load(refused: boolean) {
    vi.resetModules();
    (globalThis as any).window = { __AIMEAT_AUTH_CFG__: { providers: [], appSignInRefused: refused } };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    return import('../../src/static/sdk-libs/auth/app-sign-in.js');
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); onAppOrigin = true; });

describe('the library on a node that refuses sign-in from an app\'s address', () => {
    it('refuses the password, registration and passkey calls on an app\'s page, before any request', async () => {
        const { guardAppSignIn } = await load(true);
        const { auth, calls } = fakeAuth();
        guardAppSignIn(auth);
        for (const call of [() => auth.loginWithPassword('alice', 'pw'), () => auth.register('alice', 'Alice', { password: 'pw' }), () => auth.signInWithPasskey()]) {
            await expect(call()).rejects.toMatchObject({ code: 'APP_ORIGIN_SIGN_IN', status: 403 });
        }
        expect(calls).toEqual([]);
        expect(String((console.error as any).mock.calls[0][0])).toContain('AIMEAT.auth.signIn()');
    });

    it('opens the node\'s own window where the in-page dialog would open', async () => {
        const { guardAppSignIn } = await load(true);
        const { auth, calls } = fakeAuth();
        guardAppSignIn(auth);
        auth.showLoginModal({ tab: 'register' });
        expect(calls).toEqual(['signIn:register']);
    });

    it('changes nothing on the node\'s own page', async () => {
        onAppOrigin = false;
        const { guardAppSignIn } = await load(true);
        const { auth, calls } = fakeAuth();
        guardAppSignIn(auth);
        await auth.loginWithPassword('alice', 'pw');
        auth.showLoginModal({});
        expect(calls).toEqual(['login:alice', 'modal:']);
    });
});

describe('the library on a node that does not refuse', () => {
    it('lets an app\'s page sign in as before', async () => {
        const { guardAppSignIn, appSignInRefusal } = await load(false);
        const { auth, calls } = fakeAuth();
        guardAppSignIn(auth);
        expect(appSignInRefusal()).toBeNull();
        await auth.register('bob', 'Bob', { password: 'pw' });
        auth.showLoginModal({});
        expect(calls).toEqual(['register:bob', 'modal:']);
    });

    it('wraps an object once', async () => {
        const { guardAppSignIn } = await load(true);
        const { auth } = fakeAuth();
        guardAppSignIn(auth);
        const wrapped = auth.loginWithPassword;
        guardAppSignIn(auth);
        expect(auth.loginWithPassword).toBe(wrapped);
    });
});
