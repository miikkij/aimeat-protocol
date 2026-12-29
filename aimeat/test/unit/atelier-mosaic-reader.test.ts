/**
 * @file test/unit/atelier-mosaic-reader.test.ts
 * @description A mosaic in the reader's language (appdev pitfall atelier/mosaic-two-language-headings).
 *   A two-language app kept its block headings in one language after the language switch, and a
 *   bound figure printed 40000 without digit grouping. Now a block's words may be a language map
 *   that the mosaic writes in the page's language and draws again on a language change, and a
 *   figure takes `format` (a function, or 'number') from its record or its block. A plain string
 *   title and a figure without a format are asserted unchanged, on the mounted surface.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-mosaic-reader.test.ts
 * @version-history
 *   v1.0.0 - 2026-12-29 - Initial (atelier 0.87.0).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

let restore: any;
let doc: any;
let mosaic: (spec: any) => any;
let i18n: any;
let reader: any;
let coreNum: (n: number) => string;
const surfaces: any[] = [];

beforeAll(async () => {
  restore = installGlobals({ motion: 'auto' });
  doc = restore.document;
  ({ mosaic } = await import(new URL('../../src/static/sdk-libs/atelier/mosaic.js', import.meta.url).href));
  ({ i18n } = await import(new URL('../../src/static/sdk-libs/atelier/i18n.js', import.meta.url).href));
  reader = await import(new URL('../../src/static/sdk-libs/atelier/mosaic-reader.js', import.meta.url).href);
  ({ num: coreNum } = await import(new URL('../../src/static/sdk-libs/_core/format.js', import.meta.url).href));
});
afterAll(() => { if (restore) restore(); });
afterEach(() => { while (surfaces.length) surfaces.pop().destroy(); i18n.setLang('en'); });

async function mountLayout(blocks: any[], sources: Record<string, () => any> = {}) {
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const surface = mosaic({ target: host, layout: { v: 1, blocks }, fallback: null, sources });
  surfaces.push(surface);
  await new Promise((r) => setTimeout(r, 20));
  const parts = (name: string) => Array.from(host.querySelectorAll('[data-ak-part="' + name + '"]')) as any[];
  return { host, surface, parts };
}

describe('a block title written as a language map', () => {
  it('is drawn in the page\'s language and again in the next one after a switch', async () => {
    i18n.setLang('fi');
    const { parts } = await mountLayout([{ id: 'orders', component: 'section', props: { title: { fi: 'Tilaukset', en: 'Orders' } } }]);
    expect(parts('title').map((n) => n.textContent)).toEqual(['Tilaukset']);
    i18n.setLang('en');
    expect(parts('title').map((n) => n.textContent)).toEqual(['Orders']);
  });

  it('falls back to English, then to the first language written', async () => {
    i18n.setLang('es');
    const { parts } = await mountLayout([
      { id: 'a', component: 'section', props: { title: { fi: 'Tilaukset', en: 'Orders' } } },
      { id: 'b', component: 'section', props: { title: { fi: 'Vain suomeksi' } } },
    ]);
    expect(parts('title').map((n) => n.textContent)).toEqual(['Orders', 'Vain suomeksi']);
  });

  it('a plain string title is exactly what it was, and a language change draws nothing again', async () => {
    i18n.setLang('fi');
    const { parts } = await mountLayout([{ id: 'plain', component: 'section', props: { title: 'Tilaukset' } }]);
    const before = parts('title')[0];
    expect(before.textContent).toBe('Tilaukset');
    i18n.setLang('en');
    // The same element: a layout of plain strings is not drawn again on a language change.
    expect(parts('title')[0]).toBe(before);
  });

  it('explain() names the block in the page\'s language', async () => {
    i18n.setLang('fi');
    const { surface } = await mountLayout([{ id: 'orders', component: 'section', props: { title: { fi: 'Tilaukset', en: 'Orders' } } }]);
    expect(surface.explain()[0]).toMatch(/^Tilaukset/);
  });

  it('a destroyed mosaic does not draw on a later language change', async () => {
    i18n.setLang('fi');
    const { host, surface } = await mountLayout([{ id: 'orders', component: 'section', props: { title: { fi: 'Tilaukset', en: 'Orders' } } }]);
    surface.destroy();
    surfaces.length = 0;
    i18n.setLang('en');
    expect(host.querySelectorAll('[data-ak-part="title"]').length).toBe(0);
  });

  it('inLanguage leaves the layout it was given unchanged, and a layout without a map is the same object', () => {
    const given = { v: 1, blocks: [{ id: 'a', component: 'section', props: { title: { fi: 'A', en: 'B' } } }] };
    const out = reader.inLanguage(given, 'fi');
    expect(out.blocks[0].props.title).toBe('A');
    expect(given.blocks[0].props.title).toEqual({ fi: 'A', en: 'B' });
    const plain = { v: 1, blocks: [{ id: 'a', component: 'section', props: { title: 'A' } }] };
    expect(reader.inLanguage(plain, 'fi')).toBe(plain);
  });

  it('a map whose keys are not language codes is not a language map', () => {
    expect(reader.isWordMap({ fi: 'A' })).toBe(true);
    expect(reader.isWordMap({ 'pt-BR': 'A' })).toBe(true);
    expect(reader.isWordMap({ label: 'A', count: 'B' })).toBe(false);
    expect(reader.isWordMap({ fi: 3 })).toBe(false);
    expect(reader.isWordMap({})).toBe(false);
    expect(reader.isWordMap(['fi'])).toBe(false);
  });
});

describe('a bound figure\'s format', () => {
  const figureOf = async (record: any, props: any = {}) => {
    const { parts } = await mountLayout([{ id: 'fig', component: 'figure', props: Object.assign({ source: 's' }, props) }], { s: () => record });
    return parts('value')[0].textContent as string;
  };

  it('without a format the figure writes the rounded number, as before', async () => {
    expect(await figureOf({ value: 40000, label: 'Sales' })).toBe('40000');
  });

  it("the record's format 'number' writes the reader's digit grouping", async () => {
    const shown = await figureOf({ value: 40000.4, label: 'Sales', format: 'number' });
    expect(shown).not.toBe('40000');
    expect(shown.replace(/\D/g, '')).toBe('40000');
    // The grouping is the one the SDK's own number writer gives (_core/format.js num).
    expect(shown).toBe(coreNum(40000));
  });

  it("the block's format 'number' works too, and a function from the record wins over it", async () => {
    expect((await figureOf({ value: 1234567 }, { format: 'number' })).replace(/\D/g, '')).toBe('1234567');
    expect(await figureOf({ value: 40, format: (n: number) => n + ' k€' }, { format: 'number' })).toBe('40 k€');
  });

  it('an unknown format word is no format', async () => {
    expect(await figureOf({ value: 40000, format: 'currency' })).toBe('40000');
  });
});
