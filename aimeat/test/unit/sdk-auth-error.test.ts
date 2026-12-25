/**
 * @file sdk-auth-error.test.ts
 * @description A refused sign-in comes back to the front page as `?auth_error=<CODE>` (the emailed
 *   sign-in link, Google, Entra, SAML). Until 2026-09-29 nothing read it. auth/auth-error.js takes the
 *   code off the address, so a reload does not repeat it, and gives the sentence the sign-in dialog
 *   shows; a value that is not a code in our shape is shown as the general message, never echoed.
 * @version-history
 *   2026-12-25 — localPath() refuses a path that starts with two slashes once its dot parts are removed
 *     (security review portion 55).
 *   2026-12-16 — A federated sign-in's return address stays on this node (CodeQL 1881, 1882).
 *   2026-11-02 — readAuthStep() knows two_step_setup, and readTwoStepToken() reads its fragment.
 *   2026-10-24 — SECOND_FACTOR_EXPIRED says to sign in again, for every way the code step starts (secaudit2026oct22).
 *   v1.1.0 — 2026-10-09 — readAuthStep() and SECOND_FACTOR_EXPIRED (secaudit 2026-10-09, S1).
 *   v1.0.0 — 2026-09-29 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';

let replaced: string | null = null;

beforeEach(() => {
    replaced = null;
    (globalThis as any).history = { state: null, replaceState: (_s: unknown, _t: string, url: string) => { replaced = url; } };
});

function at(href: string) {
    (globalThis as any).location = new URL(href);
}

async function lib() {
    return import('../../src/static/sdk-libs/auth/auth-error.js');
}

describe('the refused sign-in on the front page', () => {
    it('reads the code and takes it off the address', async () => {
        const { readAuthError } = await lib();
        at('https://node.test/?lang=fi&auth_error=INVALID_TOKEN#top');
        expect(readAuthError()).toBe('INVALID_TOKEN');
        expect(replaced).toBe('/?lang=fi#top');
    });

    it('answers null when there is nothing to say', async () => {
        const { readAuthError } = await lib();
        at('https://node.test/?lang=fi');
        expect(readAuthError()).toBeNull();
        expect(replaced).toBeNull();
    });

    it('never passes on a value that is not one of our codes', async () => {
        const { readAuthError, authErrorText } = await lib();
        at('https://node.test/?auth_error=%3Cscript%3E');
        const code = readAuthError();
        expect(code).toBe('UNKNOWN');
        expect(authErrorText({}, code!)).toMatch(/Sign-in did not go through/);
    });

    it('says what happened to the link, in the dialog\'s language when it has the string', async () => {
        const { authErrorText } = await lib();
        expect(authErrorText({}, 'INVALID_TOKEN')).toMatch(/already been used/);
        expect(authErrorText({}, 'EXPIRED')).toMatch(/expired/);
        expect(authErrorText({}, 'ACCOUNT_DISABLED')).toMatch(/deactivated/);
        expect(authErrorText({ authErrorExpired: 'Linkki on vanhentunut.' }, 'EXPIRED')).toBe('Linkki on vanhentunut.');
        expect(authErrorText({}, 'ENTRA_CALLBACK_FAILED')).toMatch(/Sign-in did not go through/);
    });

    // Secaudit 2026-10-09, S1: an emailed link on an account with two-step sign-in comes back as
    // `?auth_step=second_factor`, and the dialog opens on its code view.
    it('reads the second-factor step and takes it off the address', async () => {
        const { readAuthStep } = await lib();
        at('https://node.test/?auth_step=second_factor&lang=fi');
        expect(readAuthStep()).toBe('second_factor');
        expect(replaced).toBe('/?lang=fi');
    });

    // Required two-step sign-in (2026-11-02): an emailed link on an account the operator's policy
    // covers comes back as `?auth_step=two_step_setup#two_step=<token>`.
    it('reads the two-step setup step and its token, and takes both off the address', async () => {
        const { readAuthStep, readTwoStepToken } = await lib();
        const token = 'a'.repeat(21) + '_' + 'B'.repeat(21);
        at(`https://node.test/?auth_step=two_step_setup&lang=fi#two_step=${token}`);
        expect(readAuthStep()).toBe('two_step_setup');
        at(`https://node.test/?lang=fi#two_step=${token}`);
        expect(readTwoStepToken()).toBe(token);
        expect(replaced).toBe('/?lang=fi');
        at('https://node.test/#two_step=%3Cscript%3E');
        expect(readTwoStepToken()).toBeNull();
    });

    it('answers null for no step and for a step it does not know', async () => {
        const { readAuthStep } = await lib();
        at('https://node.test/');
        expect(readAuthStep()).toBeNull();
        at('https://node.test/?auth_step=%3Cscript%3E');
        expect(readAuthStep()).toBeNull();
    });

    // The code step also starts from a first Google, Entra, Casdoor or SAML sign-in
    // (secaudit2026oct22), so the sentence names no sign-in link: signing in again fits every way in.
    it('tells the person to sign in again when the code step has run out', async () => {
        const { authErrorText } = await lib();
        const text = authErrorText({}, 'SECOND_FACTOR_EXPIRED');
        expect(text).toMatch(/Sign in again/);
        expect(text).not.toMatch(/sign-in link/);
    });
});

// CodeQL 1881 and 1882 (2026-12-16): after a federated sign-in the page goes to `back`. The old check
// read two characters, so `/\other.example` passed, and a browser reads it as `//other.example`.
describe('the return address of a federated sign-in', () => {
    const fed = Buffer.from('{"attestation":"from the home node"}').toString('base64url');

    it('keeps a path on this node, with its query and fragment', async () => {
        const { readFederatedFragment, readFederatedStart } = await lib();
        at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent('/apps/shop?tab=2#top')}`);
        expect(readFederatedFragment()?.back).toBe('/apps/shop?tab=2#top');
        at(`https://node.test/?auth_step=federated_start&audience=other-node&back=${encodeURIComponent('/profile?x=1')}`);
        expect(readFederatedStart()).toEqual({ audience: 'other-node', back: '/profile?x=1' });
    });

    it('never keeps an address a browser reads as another site', async () => {
        const { readFederatedFragment, readFederatedStart, localPath } = await lib();
        for (const back of ['/\\other.example', '/\t/other.example', '//other.example', 'https://other.example/', 'javascript:alert(1)']) {
            at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent(back)}`);
            expect(readFederatedFragment()?.back, back).toBe('/');
            at(`https://node.test/?audience=other-node&back=${encodeURIComponent(back)}`);
            expect(readFederatedStart()?.back, back).toBe('');
            at('https://node.test/');
            expect(localPath(back, '/'), back).toBe('/');
        }
    });

    // Security review portion 55: the dot part is gone after the parse, and two slashes were left in front.
    it('never answers a path that starts with two slashes once its dot parts are removed', async () => {
        const { readFederatedFragment, readFederatedStart, localPath } = await lib();
        for (const back of ['/.//other.example', '/x/..//other.example', '/%2e//other.example']) {
            at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent(back)}`);
            expect(readFederatedFragment()?.back, back).toBe('/');
            at(`https://node.test/?audience=other-node&back=${encodeURIComponent(back)}`);
            expect(readFederatedStart()?.back, back).toBe('');
            at('https://node.test/');
            expect(localPath(back, '/'), back).toBe('/');
        }
        expect(localPath('/a/../b?x=1#c', '/')).toBe('/b?x=1#c');
    });

    it('takes the sign-in\'s one-time state off the return path, and leaves the rest of the path', async () => {
        const { readFederatedFragment } = await lib();
        const state = 'A'.repeat(22);
        at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent(`/apps/shop?tab=2&fed_state=${state}#top`)}`);
        expect(readFederatedFragment()).toMatchObject({ back: '/apps/shop?tab=2#top', state });
        at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent(`/apps/shop?fed_state=${state}`)}`);
        expect(readFederatedFragment()).toMatchObject({ back: '/apps/shop', state });
        at(`https://node.test/?auth_step=federated_signin#fed=${fed}&sig=s1&back=${encodeURIComponent('/apps/shop?fed_state=<b>')}`);
        expect(readFederatedFragment()).toMatchObject({ back: '/apps/shop', state: '' });
    });
});
