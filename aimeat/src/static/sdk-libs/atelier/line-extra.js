/**
 * @file atelier/line-extra.js
 * @description The fields under the rows of a record (line-items.js), such as a discount of the whole order.
 *   They are form() fields. A number among them is asked as text, so that a decimal comma is a decimal there
 *   as it is in the rows.
 * @structure extraFields(host, onChange) → { draw, read, raw, write, wrong, refuse, destroy }
 * @usage const extra = extraFields(box, changed); extra.draw([{ name: 'discount', label: 'Discount', type: 'number' }], true);
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, clear } from './dom.js';
import { form } from './form.js';
import { compile } from '../validate/core.js';
import { schemaFromFields } from './form-check.js';
import { i18n } from './i18n.js';
import { NUMERIC, readNumber, showNumber, headingOf, textOf } from './line-cells.js';
import { tl } from './line-items-i18n.js';

const numeric = (/** @type {any} */ f) => NUMERIC.indexOf(f.type) >= 0;

/** @param {HTMLElement} host @param {() => void} onChange */
export function extraFields(host, onChange) {
  /** @type {any} */
  let drawn = null;
  /** @type {any[]} */
  let fields = [];

  const asked = function (/** @type {any} */ f) {
    if (!numeric(f)) return f;
    // The rules of a number are checked on the number that was read (wrong), not on its text.
    const own = Object.assign({}, f, { type: 'text', label: headingOf(f), value: showNumber(f.value, f.type === 'money'), width: f.width || 'short' });
    delete own.min; delete own.max; delete own.step;
    return own;
  };
  const wrapOf = function (/** @type {string} */ name) { return drawn ? Array.from(drawn.el.children).find(function (/** @type {any} */ n) { return n.getAttribute('data-ak-field') === name; }) : null; };
  const control = function (/** @type {string} */ name) { const w = /** @type {any} */ (wrapOf(name)); return w ? w.querySelector('[data-ak-part="input"]') : null; };

  const handle = {
    /** @param {any[]} next @param {boolean} editable */
    draw(next, editable) {
      if (drawn) { drawn.destroy(); drawn = null; }
      clear(host);
      fields = next || [];
      host.hidden = !fields.length;
      if (!fields.length) return;
      if (!editable) {
        host.appendChild(el('dl', { class: 'ak-lineitems__facts' }, fields.map(function (f) {
          const type = f.type === 'toggle' || f.type === 'checkbox' ? 'yesno' : f.type === 'select' || f.type === 'pick' ? 'choice' : f.type === 'range' ? 'number' : f.type;
          return el('div', {}, [el('dt', {}, f.label), el('dd', {}, textOf({ type: type, currency: f.currency, options: f.options }, f.value) || '–')]);
        })));
        return;
      }
      drawn = form({ target: host, submit: false, fields: fields.map(asked) });
      fields.filter(numeric).forEach(function (f) { const c = control(f.name); if (c) c.setAttribute('inputmode', 'decimal'); });
      drawn.el.addEventListener('input', onChange);
      drawn.el.addEventListener('change', onChange);
    },
    /** The values, with a number as a number; one that cannot be read is null. @returns {Record<string, any>} */
    read() {
      if (!drawn) return Object.fromEntries(fields.map(function (f) { return [f.name, f.value === undefined ? null : f.value]; }));
      const v = drawn.values();
      fields.filter(numeric).forEach(function (f) { if (f.name in v) { const n = readNumber(v[f.name]); v[f.name] = Number.isNaN(n) ? null : n; } });
      return v;
    },
    /** What the controls hold, as write() takes it back. @returns {Record<string, any>} */
    raw() { return drawn ? drawn.values({ hidden: true }) : {}; },
    /** @param {Record<string, any>} raw */
    write(raw) { if (drawn) drawn.setValues(raw); },
    /** Show what is wrong at the fields, and answer the control of the first. */
    wrong() {
      if (!drawn) return null;
      drawn.clearErrors();
      const v = drawn.values();
      const now = handle.read();
      const there = fields.filter(function (f) { return f.name in v; });
      const rules = compile(schemaFromFields(there.filter(numeric).map(function (f) { return Object.assign({}, f, { type: 'number' }); })));
      const found = Object.assign({}, drawn.check().fields, rules.check(now, { lang: i18n.lang() }).fields);
      const bad = there.filter(function (f) {
        const unread = numeric(f) && Number.isNaN(readNumber(v[f.name]));
        const message = unread ? tl('number', { example: showNumber(12.5, true) }) : found[f.name] && found[f.name].message;
        if (message) drawn.setError(f.name, message);
        return !!message;
      });
      return bad.length ? control(bad[0].name) : null;
    },
    /** A refusal of the app's own at a field; false when there is none of that name. @param {string} name @param {string} message */
    refuse(name, message) {
      const c = control(name);
      if (!c || /** @type {any} */ (wrapOf(name)).hidden) return false;
      drawn.setError(name, message);
      c.focus();
      return true;
    },
    destroy() { if (drawn) drawn.destroy(); drawn = null; },
  };
  return handle;
}
