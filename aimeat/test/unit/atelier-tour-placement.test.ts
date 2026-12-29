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
 *   v1.2.0 - 2026-12-29 - start(which, { at }) starts at that step, and aimeat-tour.js is the kit's own
 *     tour (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 *   v1.1.0 - 2026-12-20 - A whole view in the middle of the window: the card narrowed beside it, and
 *     cardSpot's decision read without a browser.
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

  it('narrows the card beside a whole view in the middle, rather than over it', () => {
    // 1280 x 800, the place 55% wide and centred: 268 px on each side, less than the card's 352.
    (window as any).innerWidth = 1280;
    (window as any).innerHeight = 800;
    placeAt({ left: 288, top: 0, width: 704, height: 800 });
    const tr = kit.tour({ steps: [{ target: '#place', title: 'The view', text: 'All of it.' }] });
    tr.start();
    const c = sizeCard(352, 180);
    expect(c.style.left).toBe(String(288 + 704 + 12) + 'px');
    expect(c.style.width).toBe(String(1280 - 8 - (288 + 704 + 12)) + 'px');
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

describe('cardSpot, the placement decision on a wide screen', () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

  it('keeps below, then above, for a place that leaves room there', () => {
    expect(kit.cardSpot(box(300, 100, 400, 60), 352, 180, 1440, 900)).toEqual({ top: 172, left: 300, side: 'below' });
    expect(kit.cardSpot(box(300, 600, 400, 280), 352, 180, 1440, 900)).toEqual({ top: 408, left: 300, side: 'above' });
  });

  it('stands at the right, then the left, at the card\'s own width when a side holds it', () => {
    expect(kit.cardSpot(box(0, 50, 256, 850), 352, 180, 1440, 900)).toEqual({ top: 50, left: 268, side: 'right' });
    expect(kit.cardSpot(box(1180, 60, 260, 840), 352, 180, 1440, 900)).toEqual({ top: 60, left: 816, side: 'left' });
  });

  it('narrows the card to the wider side when neither side holds its own width', () => {
    const at = kit.cardSpot(box(288, 0, 704, 800), 352, 180, 1280, 800);
    expect(at).toMatchObject({ side: 'right', left: 1004, width: 268 });
    // A place a little to the right leaves the left side wider: 280 px there, 256 at the right.
    const l = kit.cardSpot(box(300, 0, 704, 800), 352, 180, 1280, 800);
    expect(l).toMatchObject({ side: 'left', width: 280, left: 8 });
  });

  it('goes over the place at the top edge only when no side has 220 px', () => {
    const at = kit.cardSpot(box(150, 0, 980, 800), 352, 180, 1280, 800);
    expect(at).toEqual({ top: 8, left: 150, side: 'over' });
  });
});

describe('where a tour starts, and the tour served alone', () => {
  const steps = [{ title: 'One', text: 'First.' }, { title: 'Two', text: 'Second.' }, { title: 'Three', text: 'Third.' }];
  const title = () => doc.body.querySelector('[data-ak-part="title"]')?.textContent;
  const counter = () => doc.body.querySelector('[data-ak-part="counter"]')?.textContent;

  it('starts at the step it is given, counts from there, and walks on from it', () => {
    const tr = kit.tour({ steps });
    expect(tr.start(0, { at: 1 })).toBe(true);
    expect(title()).toBe('Two');
    expect(counter()).toBe('Step 2 of 3');
    tr.next();
    expect(title()).toBe('Three');
    tr.end();
  });

  it('holds a step past the end to the last one, and starts at the first without one', () => {
    const tr = kit.tour({ steps });
    tr.start(0, { at: 9 });
    expect(title()).toBe('Three');
    tr.end();
    tr.start();
    expect(title()).toBe('One');
    tr.end();
  });

  it('is the same tour as the kit\'s when served alone as aimeat-tour.js', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const lib = await import('../../src/static/sdk-libs/tour/index.js');
    expect((window as any).AIMEAT.tour).toBe(lib.tourLib);
    expect(lib.tourLib.tour).toBe(kit.tour);
    expect(typeof lib.tourLib.i18n.setLang).toBe('function');
    const tr = lib.tourLib.tour({ steps });
    tr.start(0, { at: 2 });
    expect(title()).toBe('Three');
    tr.end();
  });
});
