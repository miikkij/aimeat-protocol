/**
 * @file test/unit/atelier-dialog-neighbours.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the kit's small parts do beside an open modal dialog and with the keyboard's place: a toast
 *   stands in the dialog while it is open and on the page after it, a toast with a key takes the place of the one
 *   before it, a control that worked gets the focus back only when nothing else took it, and a change of view
 *   inside a dialog does not move the whole window.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;

let restore: () => void;
let toast: any, busy: any, viewSwap: any;

const texts = () => document.querySelectorAll('.ak-toasts').flatMap((h: any) => h.children.map((c: any) => c.textContent));
const seat = () => document.querySelector('.ak-toasts').parentNode;
/** An open modal dialog; the stub has no top layer, so the test says that it is one. */
function dialog() {
  const d = document.createElement('dialog');
  d.setAttribute('open', '');
  const matches = d.matches.bind(d);
  d.matches = (sel: string) => (sel === ':modal' ? d.hasAttribute('open') : matches(sel));
  document.body.appendChild(d);
  return d;
}
function shut(d: any) { d.removeAttribute('open'); d.dispatchEvent({ type: 'close', bubbles: false }); }

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ toast } = await import('../../src/static/sdk-libs/atelier/parts-ui.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ busy } = await import('../../src/static/sdk-libs/atelier/dom.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ viewSwap } = await import('../../src/static/sdk-libs/atelier/arrive.js'));
});
afterAll(() => restore());
afterEach(() => { document.body.replaceChildren(); document.activeElement = document.body; document.documentElement.setAttribute('data-ak-motion', 'less'); });

describe('a toast and an open dialog', () => {
  it('stands in the open dialog, and on the page when the dialog closes', () => {
    toast({ title: 'Before', ttl: 0 });
    expect(seat() === document.body).toBe(true);
    const d = dialog();
    toast({ title: 'Copied', ttl: 0 });
    expect(seat() === d).toBe(true);
    expect(texts().length).toBe(2);
    shut(d);
    expect(seat() === document.body).toBe(true);
    expect(texts().length).toBe(2);
  });

  it('stands in the dialog on top when one is opened from another', () => {
    dialog();
    const top = dialog();
    toast({ title: 'Copied', ttl: 0 });
    expect(seat() === top).toBe(true);
  });

  it('a new toast takes the place of the one with its key, and of no other', () => {
    toast({ title: 'Turn: Alice', key: 'turn', ttl: 0 });
    toast({ title: 'Saved', ttl: 0 });
    const last = toast({ title: 'Turn: Bob', key: 'turn', ttl: 0 });
    expect(texts().some((t: string) => t.includes('Alice'))).toBe(false);
    expect(texts().length).toBe(2);
    last.close();
    toast({ title: 'Turn: Carol', key: 'turn', ttl: 0 });
    expect(texts().length).toBe(2);
  });
});

describe('the focus after a control has worked', () => {
  const pressed = () => { const b = document.createElement('button'); document.body.appendChild(b); b.focus(); const done = busy(b); document.activeElement = document.body; return { b, done }; };

  it('comes back to the control', () => {
    const { b, done } = pressed();
    expect(b.disabled).toBe(true);
    done();
    expect(document.activeElement === b).toBe(true);
  });

  it('stays where the person or the page put it meanwhile', () => {
    const { done } = pressed();
    const other = document.createElement('input');
    document.body.appendChild(other);
    other.focus();
    done();
    expect(document.activeElement === other).toBe(true);
  });

  it('is not given to a control that never had it', () => {
    const b = document.createElement('button');
    document.body.appendChild(b);
    busy(b)();
    expect(document.activeElement === b).toBe(false);
  });
});

describe('a change of view inside a dialog', () => {
  it('is a plain swap, while the same change on the page moves the window', async () => {
    document.documentElement.removeAttribute('data-ak-motion');
    let moves = 0;
    document.startViewTransition = (run: () => unknown) => { moves += 1; const all = Promise.resolve(run()); return { ready: all, finished: all, updateCallbackDone: all, skipTransition() {} }; };
    try {
      const inside = document.createElement('div'), page = document.createElement('div');
      dialog().appendChild(inside);
      document.body.appendChild(page);
      let swapped = 0;
      await viewSwap(() => { swapped += 1; }, { node: inside });
      expect([swapped, moves]).toEqual([1, 0]);
      await viewSwap(() => { swapped += 1; }, { node: page });
      expect([swapped, moves]).toEqual([2, 1]);
    } finally { delete document.startViewTransition; }
  });
});
