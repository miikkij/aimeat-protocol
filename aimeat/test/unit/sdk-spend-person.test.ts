/**
 * @file sdk-spend-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The spend guard's memory belongs to the account that is signed in (security review
 *   portion 55): the "don't ask again" answers, the kept results, the running calls, the open confirm
 *   dialog and the budget. The next account starts empty; the same person's sign-in again keeps all.
 *   Runs src/static/sdk-libs/_core/spend.js as the browser ESM it is.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-spend-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const g = globalThis as any;
const heard: Record<string, Array<() => void>> = {};
let session: any = null;
let dialogs: any[] = [];

const alice = { ghii: 'alice@n1', owner: 'alice' };
const bob = { ghii: 'bob@n1', owner: 'bob' };
const emit = (name: string) => { for (const fn of [...(heard[name] ?? [])]) fn(); };
const signIn = (who: any) => { session = who; emit('login'); };
const signOut = () => { session = null; emit('logout'); };

/** One element, with the parts of the dialog the library asks for by class. */
function el(): any {
  const parts: Record<string, any> = {};
  const on: Record<string, Array<(e: any) => void>> = {};
  return {
    style: {}, innerHTML: '', className: '', checked: false, disabled: false, parts,
    setAttribute() {}, focus() {}, close() {}, showModal() {}, appendChild() {},
    addEventListener(t: string, fn: any) { (on[t] ??= []).push(fn); },
    click() { for (const fn of on.click ?? []) fn({ target: this }); },
    querySelector(sel: string) { return (parts[sel] ??= el()); },
    remove() { dialogs = dialogs.filter((d) => d !== this); },
  };
}

async function spendLib(): Promise<any> {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const mod = await import('../../src/static/sdk-libs/_core/spend.js');
  mod.attachSpend();
  return { ...mod, ...g.window.AIMEAT.spend };
}
/** Press Continue in the open dialog, with "don't ask again" ticked. */
function agree() {
  const d = dialogs[0];
  d.querySelector('.aim-spend-rem').checked = true;
  d.querySelector('.aim-spend-ok').click();
}

beforeEach(() => {
  vi.resetModules();
  for (const k of Object.keys(heard)) delete heard[k];
  dialogs = [];
  session = alice;
  g.document = {
    readyState: 'complete', documentElement: { ...el(), lang: 'en' }, head: el(),
    body: { ...el(), appendChild(d: any) { dialogs.push(d); } },
    getElementById: () => null, createElement: el, addEventListener() {},
  };
  g.window = { AIMEAT: { auth: {
    getSession: () => session, on: (n: string, fn: () => void) => { (heard[n] ??= []).push(fn); },
  } } };
});

describe('the spend guard belongs to one account', () => {
  it('an answer "do not ask again" is not the next person\'s answer', async () => {
    const s = await spendLib();
    const first = s.confirm({ what: 'Summarise', remember: 'sum' });
    agree();
    expect(await first).toBe(true);
    expect(await s.confirm({ what: 'Summarise', remember: 'sum' }), 'the same person is not asked again').toBe(true);

    signOut();
    signIn(bob);
    const asked = s.confirm({ what: 'Summarise', remember: 'sum' });
    expect(dialogs.length, 'the next person is asked').toBe(1);
    dialogs[0].querySelector('.aim-spend-cancel').click();
    expect(await asked).toBe(false);
  });

  it('a kept result and a running call are not handed to the next person', async () => {
    const s = await spendLib();
    expect(await s.once('k', async () => 'of alice', { ttlMs: 60_000 })).toBe('of alice');
    let end: (v: string) => void = () => {};
    const running = s.once('slow', () => new Promise<string>((r) => { end = r; }), { ttlMs: 60_000 });

    signIn(bob);
    expect(await s.once('k', async () => 'of bob', { ttlMs: 60_000 })).toBe('of bob');
    expect(s.isBusy('slow')).toBe(false);
    const own = s.once('slow', async () => 'slow of bob', { ttlMs: 60_000 });
    expect(await own).toBe('slow of bob');

    // The first person's call ends now: its caller gets it, and the kept result of the next one stays.
    end('slow of alice');
    expect(await running).toBe('slow of alice');
    expect(await s.once('slow', async () => 'a third call', { ttlMs: 60_000 })).toBe('slow of bob');
  });

  it('the budget is the signed-in account\'s, and a late one of the person before is dropped', async () => {
    const s = await spendLib();
    s.noteBudget({ remaining_usd: 0.5, daily_budget_usd: 1 }, alice);
    expect(s.budget()).toMatchObject({ remaining_usd: 0.5 });
    signIn(bob);
    expect(s.budget()).toBe(null);
    s.noteBudget({ remaining_usd: 0.4, daily_budget_usd: 1 }, alice);
    expect(s.budget(), 'the answer of a call the person before made').toBe(null);
    s.noteBudget({ remaining_usd: 3, daily_budget_usd: 5 }, bob);
    expect(s.budget()).toMatchObject({ remaining_usd: 3 });
  });

  it('a dialog that is open when the person changes closes as a cancel', async () => {
    const s = await spendLib();
    let answer: any = 'open';
    void s.confirm({ what: 'Order the work', remember: 'order' }).then((a: boolean) => { answer = a; });
    expect(dialogs.length).toBe(1);
    signOut();
    await new Promise((r) => setTimeout(r, 0));
    expect(answer).toBe(false);
    expect(dialogs.length).toBe(0);
  });

  it('the same person signed in again keeps the answers, the results and the budget', async () => {
    const s = await spendLib();
    const first = s.confirm({ what: 'Summarise', remember: 'sum' });
    agree();
    await first;
    s.noteBudget({ remaining_usd: 0.5 }, alice);
    await s.once('k', async () => 'first', { ttlMs: 60_000 });
    signIn({ ...alice });   // A renewed session is a new object of the same account.
    expect(await s.confirm({ what: 'Summarise', remember: 'sum' })).toBe(true);
    expect(dialogs.length).toBe(0);
    expect(await s.once('k', async () => 'second', { ttlMs: 60_000 })).toBe('first');
    expect(s.budget()).toMatchObject({ remaining_usd: 0.5 });
  });

  it('a call that opened the sign-in itself stays one call', async () => {
    session = null;
    const s = await spendLib();
    let runs = 0;
    let end: () => void = () => {};
    const run = () => { runs += 1; return new Promise<string>((r) => { end = () => r('done'); }); };
    const a = s.once('k', run);
    await new Promise((r) => setTimeout(r, 0));
    signIn(alice);
    const b = s.once('k', run);
    end();
    expect(await a).toBe('done');
    expect(await b).toBe('done');
    expect(runs).toBe(1);
  });
});
