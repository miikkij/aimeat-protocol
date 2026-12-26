/**
 * @file test/unit/atelier-row-values.test.ts
 * @description Values of a record another account wrote, in the Atelier kit's flow and calendar parts: which
 *   address becomes a link in notices() and in a stop (ask), and a day or an id that is a word every object
 *   inherits.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-row-values.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: () => void;
let notices: any, facets: any, calendar: any, ask: any;

/** The stub of the browser that installGlobals() sets up: this project has no DOM types for tests. */
const g = globalThis as any;
const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const tags = (root: any, tag: string) => all(root).filter((n) => n.tagName === tag);
const host = () => { const h = g.document.createElement('div'); g.document.body.appendChild(h); return h as any; };
const click = (n: any) => n.dispatchEvent({ type: 'click', bubbles: true });
const LINKS = ['https://example.org/a', '/path', '#part', 'mailto:alice@example.org', 'tel:+358401234567', 'sms:+358401234567'];
const REFUSED = ['java\tscript:void(0)', 'JavaScript:void(0)', 'data:text/html,x', 'vbscript:x'];

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  g.window.AIMEAT = {};
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ notices, facets } = await import('../../src/static/sdk-libs/atelier/flow-parts.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ calendar } = await import('../../src/static/sdk-libs/atelier/anime-parts.js'));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ ask } = await import('../../src/static/sdk-libs/atelier/moments.js'));
});
afterAll(() => restore());

describe('notices', () => {
  const draw = (href: string, onOpen?: any) => { const h = host(); notices({ target: h, onOpen, data: [{ id: '1', title: 'x', at: '2026-12-20T10:00:00Z', read: true, href }] }); return h; };
  it('an address of another scheme makes no link, and the item still opens through the app', () => {
    for (const href of REFUSED) {
      const onOpen = vi.fn();
      const h = draw(href, onOpen);
      expect(tags(h, 'A')).toEqual([]);
      const item = h.querySelector('.ak-notices__item');
      expect(item.tagName).toBe('BUTTON');
      expect(item.attrs.type).toBe('button');
      expect(item.attrs.href).toBeUndefined();
      click(item);
      expect(onOpen).toHaveBeenCalledTimes(1);
    }
  });
  it('a web, mail, relative or fragment address stays the link it was', () => {
    for (const href of LINKS) expect(tags(draw(href), 'A').map((n) => n.attrs.href)).toEqual([href]);
  });
});

describe('ask', () => {
  const draw = (spec: any) => { const h = host(); ask({ target: h, ...spec }); return h; };
  it('an address of another scheme makes no link, and a way that also runs stays a button', () => {
    for (const href of REFUSED) {
      expect(tags(draw({ kind: 'settings', url: href }), 'A')).toEqual([]);
      const run = vi.fn();
      const h = draw({ kind: 'limit', ways: [{ label: 'Go', href }, { label: 'Do', href, run }] });
      expect(tags(h, 'A')).toEqual([]);
      expect(tags(h, 'BUTTON').map((n) => n.textContent)).toEqual(['Do']);
    }
  });
  it('a web, mail, relative or fragment address stays the link it was', () => {
    for (const href of LINKS) {
      expect(tags(draw({ kind: 'settings', url: href }), 'A').map((n) => n.attrs.href)).toEqual([href]);
      expect(tags(draw({ kind: 'limit', ways: [{ label: 'Go', href }] }), 'A').map((n) => n.attrs.href)).toEqual([href]);
    }
    expect(tags(draw({ kind: 'settings', url: '/x', sample: true }), 'A')[0].attrs.href).toBeUndefined();
  });
});

describe('a word every object inherits', () => {
  it('as the date of an event leaves the month and the other events drawn', () => {
    const onPick = vi.fn();
    const h = host();
    calendar({ target: h, onPick, data: { month: '2026-12', events: [{ date: 'toString', title: 'x' }, { date: '__proto__', title: 'z' }, { date: '2026-12-05', title: 'y' }] } });
    const day = tags(h, 'BUTTON').find((n) => n.attrs['aria-label'] === '2026-12-05 · 1');
    expect(day.attrs.title).toBe('y');
    click(day);
    expect(onPick.mock.calls[0][1]).toEqual([{ date: '2026-12-05', title: 'y' }]);
  });
  it('as the id of a facet is an id like any other', () => {
    const h = host();
    const onChange = vi.fn();
    facets({ target: h, onChange, data: { facets: [{ id: 'constructor', label: 'C', options: [{ id: 'a', label: 'A' }] }, { id: 'kind', label: 'K', options: [{ id: 'b', label: 'B' }] }] } });
    tags(h, 'BUTTON').filter((n) => n.attrs.class === 'ak-facets__chip').forEach(click);
    expect(onChange.mock.calls[1][0]).toEqual({ constructor: ['a'], kind: ['b'] });
  });
});
