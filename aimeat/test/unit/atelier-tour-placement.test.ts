/**
 * @file test/unit/atelier-tour-placement.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the tour's card stands when its place is too tall for it (atelier/tour.js,
 *   place()): on a wide screen beside the place, on the side with room, and on a phone a sheet never
 *   held below 140 px. Both were seen on the node's own pages: a side menu as tall as the screen had
 *   the card drawn over it, and a section taller than a phone held the sheet to 52 px.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-tour-placement.test.ts
 * @version-history
 *   v1.0.1 - 2026-12-16 - Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 - 2026-12-13 - Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

let restore: any;
let doc: any;
let kit: any;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  kit = await import('../../src/static/sdk-libs/atelier/tour.js');
});
afterEach(() => {
  doc.body.innerHTML = '';
  (window as any).localStorage.clear();
  (window as any).innerWidth = 1280;
});
afterAll(() => restore());

/** A place with a box on the screen. */
function placeAt(box: { left: number; top: number; width: number; height: number }): any {
  const b = doc.createElement('div');
  b.id = 'place';
  b.getBoundingClientRect = () => ({ x: box.left, y: box.top, ...box, right: box.left + box.width, bottom: box.top + box.height });
  doc.body.appendChild(b);
  return b;
}
const card = () => doc.body.querySelector('.ak-tour__note');

/** The card as the stylesheet would size it, then placed again. */
function sizeCard(width: number, height: number, box?: (c: any) => any): any {
  const c = card();
  c.width = width;
  c.height = height;
  if (box) c.getBoundingClientRect = () => box(c);
  window.dispatchEvent({ type: 'resize' } as any);
  return c;
}

describe('the card of a place too tall for it', () => {
  it('stands beside a side menu as tall as the screen, not over it', () => {
    (window as any).innerWidth = 1440;
    (window as any).innerHeight = 900;
    placeAt({ left: 0, top: 50, width: 256, height: 850 });
    const tr = kit.tour({ steps: [{ target: '#place', title: 'The pages', text: 'In groups.' }] });
    tr.start();
    const c = sizeCard(352, 180);
    expect(c.style.left).toBe(String(256 + 12) + 'px');
    expect(c.style.top).toBe('50px');
    tr.end();
  });

  it('takes the left side when the place stands at the right edge', () => {
    (window as any).innerWidth = 1440;
    (window as any).innerHeight = 900;
    placeAt({ left: 1180, top: 60, width: 260, height: 840 });
    const tr = kit.tour({ steps: [{ target: '#place', title: 'A rail', text: 'At the right.' }] });
    tr.start();
    const c = sizeCard(352, 180);
    expect(c.style.left).toBe(String(1180 - 12 - 352) + 'px');
    tr.end();
  });

  it('keeps the card below a place that leaves room under it', () => {
    (window as any).innerWidth = 1440;
    (window as any).innerHeight = 900;
    placeAt({ left: 300, top: 100, width: 400, height: 60 });
    const tr = kit.tour({ steps: [{ target: '#place', title: 'A field', text: 'Type here.' }] });
    tr.start();
    const c = sizeCard(352, 180);
    expect(c.style.top).toBe(String(100 + 60 + 12) + 'px');
    expect(c.style.left).toBe('300px');
    tr.end();
  });

  it('on a phone, leaves the sheet whole at the bottom instead of holding it below 140 px', () => {
    (window as any).innerWidth = 390;
    (window as any).innerHeight = 844;
    placeAt({ left: 6, top: 66, width: 372, height: 710 });
    const tr = kit.tour({ steps: [{ target: '#place', title: 'Server health', text: 'Four figures.' }] });
    tr.start();
    const c = sizeCard(374, 200, (n) => (n.className.includes('--sheet-top')
      ? { top: 8, bottom: 208, height: 200, left: 8, right: 382, width: 374 }
      : { top: 636, bottom: 836, height: 200, left: 8, right: 382, width: 374 }));
    expect(c.className).toContain('ak-tour__note--sheet');
    expect(c.className).not.toContain('ak-tour__note--sheet-top');
    expect(c.style.maxHeight).toBe('');
    tr.end();
  });
});
