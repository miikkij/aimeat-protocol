/**
 * @file test/helpers/closed-account.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One proof for every kind of public content: it is seen before its owner's account is
 *   closed, it is gone while the account is closed, and it is back when the account opens. "Gone" at an
 *   address means the answer of an address that never existed, so nothing says that something was there.
 *
 *   A look is one way a stranger reaches the content: a list, a search or an address. An address names a
 *   made-up sibling (`missing`), whose answer it must equal while the account is closed.
 * @structure Look · hideClosed · closeAccount · openAccount · proveClosing · proveDecided
 * @usage
 *   await hideClosed(w, true);
 *   await proveClosing(w, [{ name: 'a public record', ask: () => w.get(real), missing: () => w.get(madeUp) }]);
 * @version-history
 *   2026-12-27 -- Initial (consumer accounts phase 5).
 */
import { assert, test, type JsonResponse } from './harness.js';
import type { World } from './stranger/world.js';

export interface Look {
    name: string;
    /** Ask as the stranger: signed out (no token), or as bob or carol. */
    ask: () => Promise<Pick<JsonResponse, 'status' | 'text'>>;
    /** The text that proves the content is shown. Left out: the world's word. */
    shows?: string;
    /** The same question about a thing that never existed, for a look at one address. Left out: a list, which must only lack the text. */
    missing?: () => Promise<Pick<JsonResponse, 'status' | 'text'>>;
    /** Texts of the two answers that differ because the two names differ: [real, made up]. */
    names?: Array<[string, string]>;
}

const setting = (w: World, path: string, value: unknown) => w.post('/v1/admin/config', w.operator.token, { changes: [{ path, value }] }, 'PUT');

/** Turn moderation.hide_closed_content on or off. A running node reads it within five seconds; a closing reads it at once. */
export const hideClosed = (w: World, value: boolean): Promise<unknown> => setting(w, 'moderation.hide_closed_content', value);

export const closeAccount = (w: World, name: string): Promise<unknown> => w.post(`/v1/admin/owners/${name}/disable`, w.operator.token, {});
export const openAccount = (w: World, name: string): Promise<unknown> => w.post(`/v1/admin/owners/${name}/enable`, w.operator.token, {});

/** An answer without what differs between any two requests, and with the made-up name in place of the real one. */
function plain(text: string, names: Array<[string, string]> = []): string {
    let out = text;
    for (const [real, madeUp] of names) out = out.split(real).join(madeUp);
    return out.replace(/"(request_id|requestId|timestamp|generated_at)":\s*("[^"]*"|\d+)/g, '"$1":0');
}

const short = (r: { status: number; text: string }) => `${r.status} ${r.text.slice(0, 220)}`;

async function seen(w: World, looks: Look[], when: string): Promise<void> {
    for (const l of looks) {
        await test(`${when}: ${l.name} is shown`, async () => {
            const r = await l.ask();
            assert(r.status < 400 && r.text.includes(l.shows ?? w.word), `not shown: ${short(r)}`);
        });
    }
}

async function gone(w: World, looks: Look[], when: string): Promise<void> {
    for (const l of looks) {
        await test(`${when}: ${l.name} is gone`, async () => {
            const r = await l.ask();
            assert(r.status < 500, `an error: ${short(r)}`);
            assert(!r.text.includes(l.shows ?? w.word), `still shown: ${short(r)}`);
            if (!l.missing) { assert(r.status < 400, `a list must still answer: ${short(r)}`); return; }
            const m = await l.missing();
            assert(r.status === m.status && plain(r.text, l.names) === plain(m.text, l.names), `not the answer of a missing one: ${short(r)} / ${short(m)}`);
        });
    }
}

/** Shown, gone while `owner` (alice by default) is closed, and back when the account opens. */
export async function proveClosing(w: World, looks: Look[], owner: string = w.alice.name): Promise<void> {
    await seen(w, looks, 'open');
    await test(`the operator closes ${owner}`, async () => { await closeAccount(w, owner); });
    await gone(w, looks, 'closed');
    await test(`the operator opens ${owner}`, async () => { await openAccount(w, owner); });
    await seen(w, looks, 'open again');
}

/** The same for one target a moderator decides against: a report by bob, the operator's decision, and its reversal. */
export async function proveDecided(w: World, targetType: string, targetId: string, looks: Look[]): Promise<void> {
    await seen(w, looks, 'before the decision');
    let id = '';
    await test(`bob reports the ${targetType}, and the report alone hides nothing`, async () => {
        id = (await w.post('/v1/flags', w.bob.token, { targetType, targetId, reason: 'inappropriate' })).id;
        const r = await looks[0].ask();
        assert(r.text.includes(looks[0].shows ?? w.word), `one report hid it: ${short(r)}`);
    });
    await test('the operator upholds the report', async () => { await w.post(`/v1/flags/${id}`, w.operator.token, { status: 'actioned' }, 'PUT'); });
    await gone(w, looks, 'upheld');
    await test('the operator turns the decision over', async () => { await w.post(`/v1/flags/${id}`, w.operator.token, { status: 'dismissed' }, 'PUT'); });
    await seen(w, looks, 'turned over');
}
