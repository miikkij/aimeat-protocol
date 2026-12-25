/**
 * @file sdk-auth-ink-ground.test.ts
 * @description The signed-out sign-in row draws its words straight on what the page has behind it
 *   (src/static/sdk-libs/auth/ink.js guardGround). On an app bar in a dark colour the ink was dark on
 *   dark. The row then asks for its own paper; on a ground where the words read it stays as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-ink-ground.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';

let guardGround: (at: any) => void;
const MARK = 'data-aimeat-on-paper';

/** An element with a colour, a ground and a parent, as getComputedStyle would resolve them. */
function box(style: Record<string, string>, parentElement: any = null, classes: string[] = []) {
  const attrs = new Set<string>();
  return {
    style, parentElement, isConnected: true, classList: { contains: (c: string) => classes.includes(c) },
    setAttribute: (n: string) => attrs.add(n), removeAttribute: (n: string) => attrs.delete(n), hasAttribute: (n: string) => attrs.has(n),
  };
}
const row = (ink: string, parent: any) => box({ color: ink, backgroundColor: 'rgba(0, 0, 0, 0)', backgroundImage: 'none' }, parent, ['aimeat-auth-out']);
const ground = (backgroundColor: string, parent: any = null, backgroundImage = 'none') => box({ color: '', backgroundColor, backgroundImage }, parent);

beforeAll(async () => {
  const g = globalThis as any;
  g.getComputedStyle = (el: any) => el.style;
  let drawn = [0, 0, 0, 0];
  const pen = {
    fillStyle: '', clearRect: () => { drawn = [0, 0, 0, 0]; }, getImageData: () => ({ data: drawn }),
    fillRect() { const [r, gr, b, a = 1] = String(this.fillStyle).match(/[\d.]+/g)!.map(Number); drawn = [r, gr, b, a * 255]; },
  };
  g.document = { createElement: () => ({ getContext: () => pen }) };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ guardGround } = await import('../../src/static/sdk-libs/auth/ink.js'));
});

describe('the ground under the signed-out sign-in row', () => {
  it('asks for paper when the bar behind it is too dark for the ink', () => {
    const at = row('rgb(26, 26, 46)', ground('rgba(0, 0, 0, 0)', ground('rgb(13, 37, 71)')));
    guardGround(at);
    expect(at.hasAttribute(MARK)).toBe(true);
  });

  it('leaves the row as it was on a ground where the ink reads', () => {
    for (const at of [row('rgb(26, 26, 46)', ground('rgb(255, 255, 255)')), row('rgb(255, 255, 255)', ground('rgb(13, 37, 71)'))]) {
      guardGround(at);
      expect(at.hasAttribute(MARK)).toBe(false);
    }
  });

  it('takes the paper back when the page changes to a ground that reads', () => {
    const bar = ground('rgb(13, 37, 71)'), at = row('rgb(26, 26, 46)', bar);
    guardGround(at);
    bar.style.backgroundColor = 'rgb(250, 250, 248)';
    guardGround(at);
    expect(at.hasAttribute(MARK)).toBe(false);
  });

  it('does not judge a picture, and does not touch the signed-in pill', () => {
    const picture = row('rgb(26, 26, 46)', ground('rgba(0, 0, 0, 0)', ground('rgb(13, 37, 71)'), 'url(x.png)'));
    const pill = box({ color: 'rgb(26, 26, 46)' }, ground('rgb(13, 37, 71)'), ['aimeat-auth-pill']);
    for (const at of [picture, pill]) { guardGround(at); expect(at.hasAttribute(MARK)).toBe(false); }
  });
});
