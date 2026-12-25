/**
 * @file atelier/model-more.js
 * @description The first part of a long list and the button that shows the next one. A component that reads a
 *   data model gets every record at once, and 5 000 rows drawn together take seconds and a page of 300 000
 *   pixels. The count, the filters and "choose all" still read every record; only the drawing is in parts.
 *
 *   A record the person is busy with is drawn wherever it stands in the order: the chosen one, one just added
 *   and a card just moved.
 * @structure partOf(all, shown, keep) · pageSize(asked, usual) · moreButton(onPress) → { el, set(left) }
 * @usage const part = partOf(rows, 100, (rec) => rec.id === chosen); more.set(part.left);
 * @version-history
 *   v0.82.0 — 2026-12-25 — Initial.
 */
import { el } from './dom.js';
import { num } from '../_core/format.js';
import { tb } from './model-i18n.js';

/** How many records are drawn at first: the app's own number, all of them with `false`, or the usual. @param {any} asked @param {number} usual @returns {number} */
export function pageSize(asked, usual) {
  if (asked === false) return Infinity;
  return typeof asked === 'number' && asked > 0 ? asked : usual;
}

/**
 * The first `shown` of the records, and after them those further down that `keep` names.
 * @param {any[]} all @param {number} shown @param {(rec: any) => boolean} [keep]
 * @returns {{ rows: any[], left: number }}
 */
export function partOf(all, shown, keep) {
  if (all.length <= shown) return { rows: all, left: 0 };
  const rows = all.slice(0, shown).concat(keep ? all.slice(shown).filter(keep) : []);
  return { rows: rows, left: all.length - rows.length };
}

/** @param {() => void} onPress @returns {{ el: HTMLElement, set: (left: number) => void }} */
export function moreButton(onPress) {
  const button = el('button', { type: 'button', class: 'ak-btn', 'data-ak-act': 'more', 'data-ak-noguard': true, on: { click: function () { onPress(); } } });
  const root = el('div', { class: 'ak-more', 'data-ak-part': 'more' });
  root.hidden = true;
  return {
    el: root,
    set: function (left) {
      root.hidden = !left;
      // Without records to show there is no button at all, also not for a program that reads the page.
      if (!left) { button.remove(); return; }
      if (button.parentNode !== root) root.appendChild(button);
      const text = tb('showMore', { n: num(left) });
      if (button.textContent !== text) button.textContent = text;
    },
  };
}
