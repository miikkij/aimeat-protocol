/**
 * @file test/unit/atelier-ids-list-title.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three things an app built beside the Atelier kit to get, each found by the proof
 *   run builders of 2026-12-19: (1) a fixed id on a form's control and on its submit button, (2) a
 *   list drawn as a real <ul> of <li> rows that keeps the keyed rows and the pick, (3) an app
 *   shell whose title and footer follow the language switch.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-ids-list-title.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-19 - Initial (atelier 0.75.0).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

// The kit is plain JavaScript with no declaration files, so its modules are loaded by a path the
// compiler does not resolve.
const KIT = '../../src/static/sdk-libs/atelier/';

let restore: any;
let doc: any;
let form: (spec: any) => any;
let list: (spec: any) => any;
let app: (spec: any) => any;
let i18n: any;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  ({ form } = await import(KIT + 'form.js'));
  ({ list } = await import(KIT + 'list.js'));
  ({ app } = await import(KIT + 'shell.js'));
  ({ i18n } = await import(KIT + 'i18n.js'));
});
afterAll(() => restore());
beforeEach(() => {
  vi.useFakeTimers();
  window.AIMEAT = { auth: { getSession: () => null, mountLoginButton: () => {} } };
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function host(): any {
  const node = doc.createElement('div');
  doc.body.appendChild(node);
  return node;
}

describe('a fixed id on a form', () => {
  it('a field\'s id is its control\'s id, and its label points at it', () => {
    const h = host();
    form({ target: h, fields: [{ name: 'notice', label: 'Notice', id: 'notice-input' }] });
    const input = h.querySelector('[data-ak-field="notice"] [data-ak-part="input"]');
    expect(input.getAttribute('id')).toBe('notice-input');
    expect(h.querySelector('[data-ak-field="notice"] label').getAttribute('for')).toBe('notice-input');
  });

  it('submitId is the submit button\'s id, and no id is set when it is left out', () => {
    const named = host();
    form({ target: named, submitId: 'add-note', fields: [{ name: 'text', label: 'Text' }] });
    expect(named.querySelector('[data-ak-part="submit"]').getAttribute('id')).toBe('add-note');
    const plain = host();
    form({ target: plain, fields: [{ name: 'text', label: 'Text' }] });
    expect(plain.querySelector('[data-ak-part="submit"]').getAttribute('id')).toBeNull();
  });
});

describe('list({ as })', () => {
  const ITEMS = [{ id: 'a', title: 'Alpha' }, { id: 'b', title: 'Beta' }];

  it('draws a <ul> of <li> rows, keyed as before', () => {
    const h = host();
    const l = list({ target: h, items: ITEMS, as: 'ul' });
    expect(l.el.tagName).toBe('UL');
    const rows = h.querySelectorAll('li');
    expect(rows.length).toBe(2);
    expect(rows[1].getAttribute('data-ak-id')).toBe('b');
    l.set({ items: [ITEMS[1], { id: 'c', title: 'Gamma' }] });
    expect(Array.from(h.querySelectorAll('li')).map((r: any) => r.getAttribute('data-ak-id'))).toEqual(['b', 'c']);
  });

  it('a pickable <li> row is a tab stop that a click, Enter and Space pick', () => {
    const h = host();
    const picked: string[] = [];
    list({ target: h, items: ITEMS, as: 'ol', onPick: (item: any) => picked.push(item.id) });
    const row = h.querySelector('li[data-ak-id="b"]');
    expect(h.querySelector('ol')).not.toBeNull();
    expect(row.getAttribute('role')).toBe('button');
    expect(row.getAttribute('tabindex')).toBe('0');
    row.dispatchEvent({ type: 'click', bubbles: true });
    row.dispatchEvent({ type: 'keydown', key: 'Enter', target: row, bubbles: true, preventDefault() {} });
    row.dispatchEvent({ type: 'keydown', key: ' ', target: row, bubbles: true, preventDefault() {} });
    row.dispatchEvent({ type: 'keydown', key: 'a', target: row, bubbles: true, preventDefault() {} });
    expect(picked).toEqual(['b', 'b', 'b']);
  });

  it('without `as` the rows are what they were: <div>s, or <button>s with an onPick', () => {
    const plain = host();
    expect(list({ target: plain, items: ITEMS }).el.tagName).toBe('DIV');
    expect(plain.querySelector('[data-ak-id="a"]').tagName).toBe('DIV');
    const pick = host();
    list({ target: pick, items: ITEMS, onPick: () => {} });
    const row = pick.querySelector('[data-ak-id="a"]');
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('role')).toBe('listitem');
    expect(row.getAttribute('tabindex')).toBeNull();
  });
});

describe('the app shell\'s words follow the language', () => {
  it('a title and a footer given as functions are read again on a language change', () => {
    i18n.setLang('en');
    const words: Record<string, Record<string, string>> = {
      en: { title: 'Open invoices', foot: 'Updated daily' },
      fi: { title: 'Avoimet laskut', foot: 'Päivitetään päivittäin' },
    };
    const a = app({
      title: () => words[i18n.lang()].title, footer: () => words[i18n.lang()].foot,
      ambient: false, motion: false,
    });
    expect(a.el.querySelector('.ak-app__title').textContent).toBe('Open invoices');
    expect(a.el.querySelector('.ak-app__foot').textContent).toBe('Updated daily');
    i18n.setLang('fi');
    expect(a.el.querySelector('.ak-app__title').textContent).toBe('Avoimet laskut');
    expect(a.el.querySelector('.ak-app__foot').textContent).toBe('Päivitetään päivittäin');
    i18n.setLang('en');
    a.destroy();
  });

  it('plain words stay as they were given, and set({ title }) takes a function too', () => {
    i18n.setLang('en');
    const a = app({ title: 'Errands', ambient: false, motion: false });
    i18n.setLang('fi');
    expect(a.el.querySelector('.ak-app__title').textContent).toBe('Errands');
    a.set({ title: () => (i18n.lang() === 'fi' ? 'Asiat' : 'Errands') });
    expect(a.el.querySelector('.ak-app__title').textContent).toBe('Asiat');
    i18n.setLang('en');
    expect(a.el.querySelector('.ak-app__title').textContent).toBe('Errands');
    a.destroy();
  });
});
