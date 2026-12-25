/**
 * @file test/unit/print-hidden-content.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.print copies what the screen shows of the element an app prints: a part that is
 *   hidden there stays off the paper, and a radio button's value is printed only when it is chosen. The
 *   element itself is always printed, and data-print="always" prints a part the screen hides. The page is
 *   a small stand-in for the DOM that computes `display` for each element alone and inherits `visibility`,
 *   as a browser does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/print-hidden-content.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import { copyContent, content } from '../../src/static/sdk-libs/print/content.js';

type Kid = Node1 | string;
type Props = { attrs?: Record<string, string>; display?: string; visibility?: string; [k: string]: unknown };

/** An element (or a fragment, or a text) with the parts of the DOM that print/content.js reads. */
class Node1 {
  nodeType = 1; tagName: string; up: Node1 | null = null; childNodes: Node1[] = []; text = '';
  attrs: Record<string, string> = {}; display = ''; visibility = ''; [k: string]: any;
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  get ownerDocument() { return page; }
  get textContent(): string { return this.nodeType === 3 ? this.text : this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.childNodes = [text(v)]; }
  hasAttribute(k: string) { return k in this.attrs; }
  getAttribute(k: string) { return this.attrs[k] ?? null; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  appendChild(c: Node1) {
    if (c.nodeType === 11) { for (const k of c.childNodes) this.appendChild(k); return c; }
    c.up = this; this.childNodes.push(c); return c;
  }
}
const typed = (n: number, t = '') => { const x = new Node1('#'); x.nodeType = n; x.text = t; return x; };
const text = (t: string) => typed(3, t);
let attached = true;
const page: any = {
  createElement: (t: string) => new Node1(t), createTextNode: text, createDocumentFragment: () => typed(11), querySelector: () => null,
  defaultView: {
    getComputedStyle(e: Node1) {
      if (!attached) return { display: '', visibility: '' };
      let v = e.visibility;
      for (let up = e.up; !v && up; up = up.up) v = up.visibility;
      return { display: e.display || ('hidden' in e.attrs ? 'none' : 'block'), visibility: v || 'visible' };
    },
  },
};
function el(tag: string, props: Props, ...kids: Kid[]): Node1 {
  const e = new Node1(tag); Object.assign(e, props);
  for (const k of kids) e.appendChild(typeof k === 'string' ? text(k) : k);
  return e;
}
const shape = (n: Node1): string => n.nodeType === 3 ? n.text
  : n.nodeType === 11 ? n.childNodes.map(shape).join('') : `<${n.tagName.toLowerCase()}>${n.childNodes.map(shape).join('')}</${n.tagName.toLowerCase()}>`;
const printed = (e: Node1) => shape(copyContent(e, page));

const before = (globalThis as any).document;
beforeEach(() => { (globalThis as any).document = page; attached = true; });
afterEach(() => { (globalThis as any).document = before; });

describe('a part the screen hides', () => {
  it('is not on the paper, however it is hidden', () => {
    expect(printed(el('div', {},
      el('p', {}, 'shown'),
      el('p', { attrs: { hidden: '' } }, 'attribute'),
      el('p', { display: 'none' }, 'display'),
      el('p', { visibility: 'hidden' }, 'visibility'),
      el('p', { visibility: 'collapse' }, 'collapse'),
      el('div', { display: 'none' }, el('p', {}, 'inside')),
    ))).toBe('<div><p>shown</p></div>');
  });

  it('is not on the paper when it is a field or a drawing, and a hidden drawing refuses nothing', () => {
    const drawing = el('canvas', { display: 'none', toDataURL() { throw new Error('cross-origin'); } });
    expect(printed(el('div', {}, drawing, el('input', { type: 'text', value: 'draft', display: 'none' }), 'end'))).toBe('<div>end</div>');
  });

  it('leaves the child that is shown inside a hidden one', () => {
    expect(printed(el('div', {}, el('div', { visibility: 'hidden' }, 'covered', el('p', { visibility: 'visible' }, 'shown'))))).toBe('<div><p>shown</p></div>');
  });
});

describe('the element the app prints', () => {
  it('is printed when it is hidden itself, with what is hidden inside it left out', () => {
    for (const how of [{ display: 'none' }, { visibility: 'hidden' }, { attrs: { hidden: '' } }] as Props[]) {
      const sheet = el('section', how, 'sheet ', el('p', {}, 'row'), el('p', { display: 'none' }, 'note'));
      expect(printed(sheet), JSON.stringify(how)).toBe('<section>sheet <p>row</p></section>');
    }
  });

  it('is printed when a place around it is hidden, and a part shown again there starts anew', () => {
    const sheet = el('section', {}, el('div', { visibility: 'visible' }, 'a', el('p', { visibility: 'hidden' }, 'b')), el('p', {}, 'c'));
    el('div', { visibility: 'hidden' }, sheet);
    expect(printed(sheet)).toBe('<section><div>a</div><p>c</p></section>');
  });

  it('is printed when it is not in the page, where only the hidden attribute says what is hidden', () => {
    attached = false;
    expect(printed(el('section', {}, el('p', {}, 'row'), el('p', { attrs: { hidden: '' } }, 'note')))).toBe('<section><p>row</p></section>');
  });

  it('goes through content() the same way, and the other blocks of a sheet stay as they are', () => {
    const sheet = el('section', { display: 'none' }, el('p', {}, 'row'), el('p', { display: 'none' }, 'note'));
    expect(shape(content({ title: 'T', element: sheet, blocks: [{ type: 'text', text: 'end' }] }, page))).toBe('<div><h1>T</h1><section><p>row</p></section><p>end</p></div>');
  });
});

describe('data-print="always"', () => {
  const always = { 'data-print': 'always' };
  it('prints a part the screen hides, and what is hidden inside that part stays out', () => {
    expect(printed(el('div', {}, 'a', el('p', { display: 'none', attrs: always }, 'terms', el('span', { display: 'none' }, 'note'))))).toBe('<div>a<p>terms</p></div>');
    expect(printed(el('div', {}, el('p', { visibility: 'hidden', attrs: always }, 'terms ', el('span', {}, 'and more'))))).toBe('<div><p>terms <span>and more</span></p></div>');
  });
  it('is found inside a hidden part', () => {
    expect(printed(el('div', {}, el('div', { display: 'none' }, 'tab', el('p', { attrs: always }, 'terms'))))).toBe('<div><p>terms</p></div>');
  });
  it('does not undo data-print-ignore', () => {
    expect(printed(el('div', {}, el('p', { attrs: { ...always, 'data-print-ignore': '' } }, 'x')))).toBe('<div></div>');
  });
});

describe('the fields of a form', () => {
  it('print a radio button only when it is chosen', () => {
    expect(printed(el('div', {},
      el('input', { type: 'radio', value: 'red', checked: false }), el('input', { type: 'radio', value: 'blue', checked: true }),
    ))).toBe('<div><span></span><span>blue</span></div>');
  });
  it('print a checkbox, a text field, a list and a text box as before', () => {
    expect(printed(el('div', {},
      el('input', { type: 'checkbox', value: 'yes', checked: true }), el('input', { type: 'checkbox', value: 'no', checked: false }),
      el('input', { type: 'text', value: 'Alice' }), el('select', { value: 'b' }, el('option', {}, 'A')), el('textarea', { value: 'long' }),
      el('input', { type: 'password', value: 'secret' }), el('button', {}, 'Send'),
    ))).toBe('<div><span>✓</span><span></span><span>Alice</span><span>b</span><span>long</span></div>');
  });
});
