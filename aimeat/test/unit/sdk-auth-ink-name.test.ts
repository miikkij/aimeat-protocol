/**
 * @file sdk-auth-ink-name.test.ts
 * @description The account name in the signed-in pill is drawn in the page's accent. guardInk
 *   (src/static/sdk-libs/auth/ink.js) measures it against the pill's paper and sets a colour that reads
 *   when the accent does not: the coral was 3.4:1 on a light page.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-ink-name.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';

let guardInk: (at: any, host?: any) => void;
const LIGHT = 'rgb(250, 250, 248)', DARK = 'rgb(20, 21, 26)', CORAL = 'rgb(232, 86, 74)', NAME = '--aimeat-pill-name';

/** A pill on a paper, with the page's accent; the probes the guard makes read their colour from it. */
function pill(paper: string, accent: string) {
  const set = new Map<string, string>();
  const attrs = new Set<string>();
  const resolve = (expr: string): string => {
    if (expr.includes('--aimeat-paper')) return paper;
    if (expr.includes('--accent')) return set.get(NAME) ?? accent;
    // The other words read on either paper, so this test measures the name alone.
    return paper === LIGHT ? 'rgb(10, 20, 20)' : 'rgb(240, 240, 240)';
  };
  const el: any = {
    isConnected: true, children: [] as any[], parentElement: null,
    classList: { contains: () => false },
    style: { setProperty: (k: string, v: string) => set.set(k, v), removeProperty: (k: string) => set.delete(k), getPropertyValue: (k: string) => set.get(k) ?? '' },
    hasAttribute: (n: string) => attrs.has(n), setAttribute: (n: string) => attrs.add(n), removeAttribute: (n: string) => attrs.delete(n),
    appendChild(c: any) { c.resolve = resolve; return c; }, removeChild: () => {},
  };
  return { el, set };
}

beforeAll(async () => {
  const g = globalThis as any;
  let drawn = [0, 0, 0, 0];
  const pen = {
    fillStyle: '', clearRect: () => { drawn = [0, 0, 0, 0]; }, getImageData: () => ({ data: drawn }),
    fillRect() {
      const css = String(this.fillStyle);
      const [r, gr, b] = css.startsWith('#') ? [1, 3, 5].map((i) => parseInt(css.slice(i, i + 2), 16)) : css.match(/\d+/g)!.map(Number);
      drawn = [r, gr, b, 255];
    },
  };
  g.document = {
    createElement: (tag: string) => (tag === 'canvas' ? { getContext: () => pen } : { style: { cssText: '', color: '', backgroundColor: '' }, setAttribute: () => {}, remove: () => {} }),
  };
  g.getComputedStyle = (probe: any) => {
    const css = (prop: string, cssProp: string) => probe.style[prop] || new RegExp(`(?:^|;)\\s*${cssProp}\\s*:\\s*([^;]+)`).exec(probe.style.cssText)?.[1] || '';
    return { color: probe.resolve(css('color', 'color')), backgroundColor: probe.resolve(css('backgroundColor', 'background-color')) };
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ guardInk } = await import('../../src/static/sdk-libs/auth/ink.js'));
});

describe('the account name on the pill\'s paper', () => {
  it('gets a darker coral on a light paper where the accent does not read', () => {
    const p = pill(LIGHT, CORAL);
    guardInk(p.el);
    expect(p.set.get(NAME)).toBe('#C13A2E');
  });

  it('gets a lighter one on a dark paper where a dark accent does not read', () => {
    const p = pill(DARK, 'rgb(90, 20, 20)');
    guardInk(p.el);
    expect(p.set.get(NAME)).toBe('#FF7A6E');
  });

  it('EDGE: an accent that reads stays the page\'s own, on both papers', () => {
    for (const [paper, accent] of [[LIGHT, 'rgb(20, 90, 80)'], [DARK, CORAL]]) {
      const p = pill(paper, accent);
      guardInk(p.el);
      expect(p.set.has(NAME)).toBe(false);
    }
  });
});
