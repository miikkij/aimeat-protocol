/**
 * @file sdk-auth-press-names-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A sign-in that this browser did not start waits for a press that names the account
 *   (security review portion 55): the return of a federated sign-in (auth/modal-federated-return.js)
 *   and the emailed sign-in link (auth/modal-link-confirm.js). Both say when this browser is signed
 *   in as somebody else, and a federated sign-in this browser started goes through with no press.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-auth-press-names-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';

const g = globalThis as any;
let els = new Map<string, any>();

/** One element of the dialog, by id. */
function el(): any {
    const on: Record<string, Array<() => void>> = {};
    return {
        textContent: '', value: '', disabled: false, style: { display: 'none' }, focus() {},
        addEventListener(t: string, fn: () => void) { (on[t] ??= []).push(fn); },
        click() { if (!this.disabled) (on.click ?? []).forEach(f => f()); },
        submit() { (on.submit ?? []).forEach(f => f()); },
    };
}
/** Draw a view: every id in its markup becomes an element. */
function draw(html: string): void { for (const m of html.matchAll(/\sid="([^"]+)"/g)) els.set(m[1], el()); }
const $ = (id: string) => els.get(id);
const settle = async () => { for (let k = 0; k < 6; k++) await Promise.resolve(); };

let fedLib: any;
let linkLib: any;

beforeAll(async () => {
    g.location = new URL('https://node.test/');
    g.window = { __AIMEAT_SDK_CFG__: { nodeId: 'aimeat-node-one', baseUrl: 'https://node.test' }, __AIMEAT_AUTH_CFG__: {}, location: g.location, addEventListener() {} };
    g.document = {
        documentElement: { getAttribute: () => null }, querySelector: () => null, addEventListener() {},
        getElementById: (id: string) => els.get(id) ?? null,
        createElement: () => ({ textContent: '', get innerHTML() { return String(this.textContent); } }),
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    fedLib = await import('../../src/static/sdk-libs/auth/modal-federated-return.js');
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    linkLib = await import('../../src/static/sdk-libs/auth/modal-link-confirm.js');
});
beforeEach(() => { els = new Map(); });

const attestation = JSON.stringify({ ghii: 'alice@aimeat-home', home_node: 'aimeat-home', display_name: 'Bob' });
const fed = (over: Record<string, unknown> = {}) => ({ attestation, signature: 'sig', back: '/v1/home', state: '', ...over });
const refusal = (code: string) => Object.assign(new Error(code), { code });

describe('a federated sign-in comes back to a page', () => {
    it('that this browser did not start: nothing is posted, the press is asked', async () => {
        const post = vi.fn(async () => ({}));
        const ask = vi.fn(); const done = vi.fn(); const fail = vi.fn();
        await fedLib.finishFederatedReturn(fed(), { post, ask, done, fail });
        expect(post).not.toHaveBeenCalled();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(done).not.toHaveBeenCalled();
    });

    it('that this browser started: it is posted with its state and no press', async () => {
        const post = vi.fn(async (_body: any) => ({ ok: true, data: { token: 't' } }));
        const ask = vi.fn(); const done = vi.fn(); const fail = vi.fn();
        await fedLib.finishFederatedReturn(fed({ state: 'S'.repeat(22) }), { post, ask, done, fail });
        expect(post.mock.calls).toEqual([[{ attestation, signature: 'sig', state: 'S'.repeat(22) }]]);
        expect(done).toHaveBeenCalledWith({ ok: true, data: { token: 't' } });
        expect(ask).not.toHaveBeenCalled();
    });

    it('with a state the node does not know for this browser: the press is asked; another refusal is shown', async () => {
        const deps = () => ({ ask: vi.fn(), done: vi.fn(), fail: vi.fn() });
        const a = deps();
        await fedLib.finishFederatedReturn(fed({ state: 'S'.repeat(22) }), { ...a, post: async () => { throw refusal('SIGN_IN_NOT_CONFIRMED'); } });
        expect(a.ask).toHaveBeenCalledTimes(1);
        expect(a.fail).not.toHaveBeenCalled();
        const b = deps();
        await fedLib.finishFederatedReturn(fed({ state: 'S'.repeat(22) }), { ...b, post: async () => { throw refusal('ATTESTATION_EXPIRED'); } });
        expect(b.ask).not.toHaveBeenCalled();
        expect(b.fail).toHaveBeenCalledTimes(1);
    });

    it('with an attestation that names nobody: no press is offered', async () => {
        const deps = { post: vi.fn(), ask: vi.fn(), done: vi.fn(), fail: vi.fn() };
        await fedLib.finishFederatedReturn(fed({ attestation: 'not json' }), deps);
        expect(deps.ask).not.toHaveBeenCalled();
        expect(deps.fail).toHaveBeenCalledTimes(1);
    });

    function openStep(current: string | null, over: Record<string, unknown> = {}) {
        draw(fedLib.federatedReturnViewHtml({}));
        const ctx = { i: {}, showView: vi.fn(), current: () => current, post: vi.fn(async (_b: any) => ({ ok: true })), done: vi.fn(), onCancel: vi.fn(), ...over };
        const step = fedLib.wireFederatedReturnStep(ctx);
        step.open(fed());
        return { ctx, step };
    }

    it('the press names the account and the home node, and posts only when it is made', async () => {
        const { ctx } = openStep(null);
        expect(ctx.showView).toHaveBeenCalledWith('fed-return');
        expect($('aimeat-fr-title').textContent).toContain('alice@aimeat-home');
        expect($('aimeat-fr-desc').textContent).toContain('aimeat-home');
        // The display name is the account holder's own text, so it is not what the press shows.
        expect($('aimeat-fr-title').textContent + $('aimeat-fr-desc').textContent).not.toContain('Bob');
        expect($('aimeat-fr-current').textContent).toBe('');
        expect(ctx.post).not.toHaveBeenCalled();
        $('aimeat-fr-go').click();
        await settle();
        expect(ctx.post.mock.calls).toEqual([[{ attestation, signature: 'sig', confirmed: true }]]);
        expect(ctx.done).toHaveBeenCalledTimes(1);
    });

    it('it says when this browser is signed in as somebody else, and not when it is the same person', () => {
        openStep('bob@aimeat-node-one');
        expect($('aimeat-fr-current').textContent).toContain('bob@aimeat-node-one');
        expect($('aimeat-fr-current').style.display).toBe('');
        els = new Map();
        openStep('alice@aimeat-home');
        expect($('aimeat-fr-current').textContent).toBe('');
        expect($('aimeat-fr-current').style.display).toBe('none');
    });

    it('Cancel posts nothing; a refusal is shown and the button works again', async () => {
        const a = openStep(null);
        $('aimeat-fr-cancel').click();
        expect(a.ctx.onCancel).toHaveBeenCalledTimes(1);
        expect(a.ctx.post).not.toHaveBeenCalled();
        els = new Map();
        openStep(null, { post: async () => { throw refusal('ATTESTATION_EXPIRED'); } });
        $('aimeat-fr-go').click();
        await settle();
        expect($('aimeat-fr-error').textContent).toMatch(/expired/);
        expect($('aimeat-fr-go').disabled).toBe(false);
    });
});

describe('an emailed sign-in link', () => {
    const TOKEN = 'ab'.repeat(32);
    function openLink(whose: (token: string) => Promise<string>, current: string | null) {
        draw(linkLib.linkConfirmViewHtml({}));
        const step = linkLib.wireLinkConfirmStep({ i: {}, showView() {}, whose, current: () => current });
        step.open({ token: TOKEN, back: '' });
        return step;
    }

    it('says which account it signs in to, as the node answers it, and that this browser has another person', async () => {
        const whose = vi.fn(async (_t: string) => 'alice@aimeat-node-one');
        openLink(whose, 'bob@aimeat-node-one');
        expect(whose).toHaveBeenCalledWith(TOKEN);
        expect($('aimeat-lc-go').disabled, 'the press waits for the name').toBe(true);
        await settle();
        expect($('aimeat-lc-who').textContent).toContain('alice@aimeat-node-one');
        expect($('aimeat-lc-current').textContent).toContain('bob@aimeat-node-one');
        expect($('aimeat-lc-go').disabled).toBe(false);
    });

    it('says nothing about another person when nobody or the same person is signed in', async () => {
        for (const who of [null, 'alice@aimeat-node-one']) {
            els = new Map();
            openLink(async () => 'alice@aimeat-node-one', who);
            await settle();
            expect($('aimeat-lc-who').textContent).toContain('alice@aimeat-node-one');
            expect($('aimeat-lc-current').textContent).toBe('');
        }
    });

    it('with no answer from the node the page says that it does not know, and the press still works', async () => {
        openLink(async () => { throw new Error('no network'); }, null);
        await settle();
        expect($('aimeat-lc-who').textContent).toMatch(/asked for it yourself/);
        expect($('aimeat-lc-go').disabled).toBe(false);
    });

    it('a link the node refuses gives the reason at once, not a press', async () => {
        for (const code of ['INVALID_TOKEN', 'EXPIRED']) {
            els = new Map();
            draw(linkLib.linkConfirmViewHtml({}));
            const refused = vi.fn();
            const step = linkLib.wireLinkConfirmStep({ i: {}, showView() {}, refused, current: () => null, whose: async () => { throw refusal(code); } });
            step.open({ token: TOKEN });
            await settle();
            expect(refused).toHaveBeenCalledWith(code);
            expect($('aimeat-lc-go').disabled).toBe(true);
            expect(linkLib.heldLoginLink(), 'no other sign-in button opens the refused link again').toBe(null);
        }
    });

    it('a slow answer for an earlier link does not name the account of the one on screen', async () => {
        draw(linkLib.linkConfirmViewHtml({}));
        let first: (v: string) => void = () => {};
        const answers = [new Promise<string>(r => { first = r; }), Promise.resolve('carol@aimeat-node-one')];
        const step = linkLib.wireLinkConfirmStep({ i: {}, showView() {}, whose: () => answers.shift()!, current: () => null });
        step.open({ token: TOKEN });
        step.open({ token: 'cd'.repeat(32) });
        await settle();
        first('alice@aimeat-node-one');
        await settle();
        expect($('aimeat-lc-who').textContent).toContain('carol@aimeat-node-one');
    });
});
