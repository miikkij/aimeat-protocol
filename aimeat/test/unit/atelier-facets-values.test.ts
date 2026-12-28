/**
 * @file test/unit/atelier-facets-values.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description facets(): the option `all` stands for no filter, except in a facet of values, where a record may
 *   hold the value "all" and choosing it narrows the list like any other (sdk-libs/atelier/flow-parts.js).
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
let restore: () => void;
let facets: any;
beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ facets } = await import('../../src/static/sdk-libs/atelier/flow-parts.js'));
});
afterAll(() => restore());

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const chips = (root: any) => all(root).filter((n) => String(n.className || '').split(' ').includes('ak-facets__chip')).map((n) => n.getAttribute('aria-pressed'));
const options = [{ id: 'all', label: 'Everybody' }, { id: 'may', label: 'An AI may' }];

it('presses "all" while nothing is chosen, and not when it is a value', () => {
  const none = facets({ target: document.body, data: { facets: [{ id: 'who', label: 'Who', options }] } });
  expect(chips(none.el)).toEqual(['true', 'false']);
  const value = facets({ target: document.body, data: { facets: [{ id: 'who', label: 'Who', values: true, options }] } });
  expect(chips(value.el)).toEqual(['false', 'false']);
  value.set({ selected: { who: ['all'] } });
  expect(chips(value.el)).toEqual(['true', 'false']);
});
