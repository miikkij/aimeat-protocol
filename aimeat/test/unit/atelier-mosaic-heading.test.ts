/**
 * @file test/unit/atelier-mosaic-heading.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A mosaic's table and timeline block with `heading`: the kit's section title above the
 *   block, in the page's language and again after a language switch, naming the table and the list by
 *   reference. A table's caption is read by a screen reader only and a timeline drew no title at all,
 *   so a page could not show what either block holds. Without `heading` the markup of both blocks is
 *   the one the kit wrote before the option (BEFORE, taken from 0.87.0), and the node's validator
 *   takes the option on these two blocks only.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-mosaic-heading.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (atelier 0.88.0).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';
import { validateUiLayout } from '../../src/services/app-ui/validate.js';

let restore: any;
let doc: any;
let mosaic: (spec: any) => any;
let i18n: any;
const surfaces: any[] = [];

beforeAll(async () => {
  restore = installGlobals({ motion: 'auto' });
  doc = restore.document;
  ({ mosaic } = await import(new URL('../../src/static/sdk-libs/atelier/mosaic.js', import.meta.url).href));
  ({ i18n } = await import(new URL('../../src/static/sdk-libs/atelier/i18n.js', import.meta.url).href));
});
afterAll(() => { if (restore) restore(); });
afterEach(() => { while (surfaces.length) surfaces.pop().destroy(); i18n.setLang('en'); });

const SOURCES = {
  orders: () => ({ columns: [{ key: 'name', label: 'Name' }, { key: 'n', label: 'Count', align: 'right' }], rows: [{ id: 'r1', name: 'Alice', n: 3 }] }),
  events: () => [{ id: 'e1', ts: 'Day 1', title: 'Opened', sub: 'by Bob' }],
};

async function mount(blocks: any[], extra: any = {}) {
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const surface = mosaic({ target: host, layout: { v: 1, blocks, ...extra }, fallback: null, sources: SOURCES });
  surfaces.push(surface);
  await settle();
  const unit = (id: string) => host.querySelector('[data-ak-block="' + id + '"]') as any;
  return { host, surface, unit };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

/** An element as text: its tag, its attributes in name order without the inline motion style, and what is in it. */
function shape(node: any): string {
  if (node.nodeType === 3) return node.textContent;
  const attrs = Array.from(node.attributes as any[])
    .filter((a) => a.name !== 'style').sort((a, b) => (a.name < b.name ? -1 : 1)).map((a) => ` ${a.name}="${a.value}"`).join('');
  const inner = Array.from(node.childNodes as any[]).map(shape).join('') || (node.childNodes.length ? '' : node.textContent);
  return `<${node.tagName.toLowerCase()}${attrs}>${inner}</${node.tagName.toLowerCase()}>`;
}

const table = (props: any = {}) => ({ id: 'tbl', component: 'table', props: { source: 'orders', ...props } });
const timeline = (props: any = {}) => ({ id: 'hist', component: 'timeline', props: { source: 'events', ...props } });

const UNIT = 'class="ak-mosaic__unit ak-mosaic__unit--full ak-reveal"';
/** What kit 0.87.0 wrote for these two blocks. */
const BEFORE = {
  tbl: `<section ${UNIT} data-ak-block="tbl"><div class="ak-root ak-table" data-ak-part="root"><table class="ak-table__table" data-ak-part="table">`
    + '<caption class="ak-sr-only" data-ak-part="caption">Orders by person</caption>'
    + '<thead data-ak-part="head"><tr><th data-ak-key="name" data-ak-part="headcell" scope="col">Name</th><th class="ak-table__num" data-ak-key="n" data-ak-part="headcell" scope="col">Count</th></tr></thead>'
    + '<tbody data-ak-part="body"><tr data-ak-id="r1" data-ak-part="row"><td data-ak-key="name" data-ak-part="cell">Alice</td><td class="ak-table__num" data-ak-key="n" data-ak-part="cell">3</td></tr></tbody></table></div></section>',
  hist: `<section ${UNIT} data-ak-block="hist"><ol class="ak-root ak-timeline" data-ak-part="root"><li class="ak-timeline__item" data-ak-id="e1" data-ak-part="item">`
    + '<span aria-hidden="true" class="ak-timeline__dot ak-timeline__dot--plain" data-ak-part="dot"></span><div class="ak-timeline__body" data-ak-part="body">'
    + '<span class="ak-timeline__when" data-ak-part="when">Day 1</span><span class="ak-timeline__title" data-ak-part="title">Opened</span><span class="ak-timeline__sub" data-ak-part="sub">by Bob</span></div></li></ol></section>',
};

describe('without heading', () => {
  it('both blocks have the markup they had before the option, a title and a caption included', async () => {
    const { unit } = await mount([table({ title: 'Orders', caption: 'Orders by person' }), timeline({ title: 'History' })]);
    expect(shape(unit('tbl'))).toBe(BEFORE.tbl);
    expect(shape(unit('hist'))).toBe(BEFORE.hist);
  });

  it('an empty heading draws nothing', async () => {
    const { unit } = await mount([table({ caption: 'Orders by person', heading: '' }), timeline({ heading: '' })]);
    expect(shape(unit('tbl'))).toBe(BEFORE.tbl);
    expect(shape(unit('hist'))).toBe(BEFORE.hist);
  });
});

/** The drawn title of a unit and the component it names. */
const drawn = (unit: any, selector: string) => ({
  titles: Array.from(unit.querySelectorAll('.ak-section__title')) as any[],
  named: unit.querySelector(selector) as any,
});

describe('with heading', () => {
  it('a string is drawn above both blocks as the section title, and names the table and the list', async () => {
    const { unit, host } = await mount([
      { id: 'sec', component: 'section', props: { title: 'A section' } },
      table({ heading: 'Orders' }), timeline({ heading: 'History' }),
    ]);
    const section = unit('sec').querySelector('.ak-section__title');
    const ids = new Set<string>();
    for (const [id, selector, words] of [['tbl', '.ak-table__table', 'Orders'], ['hist', '.ak-timeline', 'History']]) {
      const { titles, named } = drawn(unit(id), selector);
      expect(titles.map((n) => n.textContent)).toEqual([words]);
      // The same tag, class and part as the section block's own title.
      expect([titles[0].tagName, titles[0].className, titles[0].getAttribute('data-ak-part')])
        .toEqual([section.tagName, section.className, section.getAttribute('data-ak-part')]);
      expect(named.getAttribute('aria-labelledby')).toBe(titles[0].id);
      expect(titles[0].id).toBeTruthy();
      ids.add(titles[0].id);
      // Above: the title stands first in the column that holds the component.
      expect(titles[0].parentNode.childNodes[0]).toBe(titles[0]);
    }
    expect(ids.size).toBe(2);
    expect(host.querySelectorAll('caption').length).toBe(0);
  });

  it('a caption with the same words is left out, and one with other words stays', async () => {
    const same = await mount([table({ heading: { fi: 'Tilaukset', en: 'Orders' }, caption: { fi: 'Tilaukset', en: 'Orders' } })]);
    expect(same.host.querySelectorAll('caption').length).toBe(0);
    const other = await mount([table({ heading: 'Orders', caption: 'Orders by person, newest first' })]);
    expect(other.host.querySelector('caption').textContent).toBe('Orders by person, newest first');
  });

  it('a language map is drawn in the page\'s language and again after a switch, still naming the component', async () => {
    i18n.setLang('fi');
    const { unit } = await mount([table({ heading: { fi: 'Tilaukset', en: 'Orders' } }), timeline({ heading: { fi: 'Tapahtumat', en: 'History' } })]);
    const words = () => ['tbl', 'hist'].map((id) => drawn(unit(id), 'table').titles.map((n) => n.textContent).join('|'));
    expect(words()).toEqual(['Tilaukset', 'Tapahtumat']);
    i18n.setLang('en');
    await settle();
    expect(words()).toEqual(['Orders', 'History']);
    for (const [id, selector] of [['tbl', '.ak-table__table'], ['hist', '.ak-timeline']]) {
      const { titles, named } = drawn(unit(id), selector);
      expect(named.getAttribute('aria-labelledby')).toBe(titles[0].id);
    }
  });

  it('the block is named by its heading in a tab row when it has no title', async () => {
    const { host } = await mount([table({ heading: 'Orders' }), timeline({ heading: 'History', title: 'Log' })], { nav: 'tabs' });
    const tabs = Array.from(host.querySelectorAll('[role="tab"]') as any[]).map((n: any) => n.textContent);
    expect(tabs).toEqual(['Orders', 'Log']);
  });

  it('new rows go into the same table under the same title, and destroy() leaves nothing', async () => {
    const { host, surface, unit } = await mount([table({ heading: 'Orders' })]);
    const { titles, named } = drawn(unit('tbl'), '.ak-table__table');
    await surface.refresh('orders');
    const after = drawn(unit('tbl'), '.ak-table__table');
    expect(after.titles).toEqual(titles);
    expect(after.named).toBe(named);
    surface.destroy();
    surfaces.length = 0;
    expect(host.childNodes.length).toBe(0);
  });
});

describe('the stored arrangement', () => {
  const layout = (component: string, props: any) => ({ v: 1, blocks: [{ id: 'b', component, props }] });

  it('takes a string heading on a table and a timeline', () => {
    for (const component of ['table', 'timeline']) {
      const out = validateUiLayout(layout(component, { source: 's', heading: 'Orders' }));
      expect(out.blocks[0].props).toEqual({ source: 's', heading: 'Orders' });
    }
  });

  it('refuses it on a list, and refuses one longer than 80 characters', () => {
    expect(() => validateUiLayout(layout('list', { source: 's', heading: 'Orders' }))).toThrow(/no setting called "heading"/);
    expect(() => validateUiLayout(layout('table', { source: 's', heading: 'x'.repeat(81) }))).toThrow(/"heading"/);
  });
});
