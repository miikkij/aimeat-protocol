/**
 * @file atelier/source-choice.js
 * @description One choice from a source: a collection of the data model, a view of one, or a plain list. The
 *   message part offers its templates and recipients with it, and the rows inside a record their products.
 *   Many records are found by typing, as in the form (pick-control.js).
 * @structure sourceChoice(spec) → { paint(source), rec(), value(), set(id), rows(), destroy } · nameOf(source, rec, label)
 * @usage
 *   const who = sourceChoice({ target: box, label: 'Recipient', onPick: () => preview() });
 *   who.paint(model.contact);
 * @version-history
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { form } from './form.js';
import { MANY } from './pick-control.js';
import { isCollection, standIn } from './model-bind.js';
import { clear } from './dom.js';

/** The control's name inside its own small form. */
const NAME = 'choice';

/** What a record is called: the app's own words, the model's title, or the usual fields of a plain list. @param {any} source @param {any} rec @param {((rec: any) => any)} [label] @returns {string} */
export function nameOf(source, rec, label) {
  const own = label ? label(rec) : isCollection(source) ? source.text(rec, source.title) : '';
  return String(own || rec.label || rec.name || rec.title || rec.email || rec.id || '');
}

/**
 * @param {{
 *   target: HTMLElement, label: string|(() => string), first?: () => string, hint?: () => string,
 *   labelOf?: () => (((rec: any) => any)|undefined), onPick: (rec: any) => void,
 * }} spec  `first` words the choice of no record; without it the first record is chosen from the start
 */
export function sourceChoice(spec) {
  /** @type {any} */
  let drawn = null;
  /** @type {any} */
  let waits = null;
  /** @type {Map<string, any>} */
  let byId = new Map();
  let said = '';
  let value = '';

  const put = function (/** @type {string} */ id) { value = id; if (drawn) drawn.setValues({ [NAME]: id }); };
  const drop = function () { if (drawn) { drawn.destroy(); drawn = null; } said = ''; };

  return {
    /** Read the source again. The choice stays while its record is there. @param {any} source */
    paint(source) {
      if (waits) { waits.destroy(); waits = null; clear(spec.target); }
      if (isCollection(source) && source.state !== 'ready') {
        drop();
        byId = new Map();
        waits = standIn(source, spec.target);
        return;
      }
      const list = isCollection(source) ? source.items({ sort: source.title }) : source || [];
      byId = new Map(list.map(function (/** @type {any} */ rec, /** @type {number} */ i) { return [rec.id == null ? 'row-' + i : String(rec.id), rec]; }));
      if (!byId.has(value)) value = spec.first ? '' : byId.size ? byId.keys().next().value : '';
      if (!byId.size && !spec.first) { drop(); return; }
      const label = spec.labelOf ? spec.labelOf() : undefined;
      const options = Array.from(byId, function (one) { return { value: one[0], label: nameOf(source, one[1], label) || one[0] }; });
      const pick = options.length > MANY;
      if (spec.first) options.unshift({ value: '', label: spec.first() });
      /** @type {any} */
      const field = {
        name: NAME, label: typeof spec.label === 'function' ? spec.label() : spec.label, type: pick ? 'pick' : 'select', options: options, value: value,
        hint: pick && spec.hint ? spec.hint() : undefined,
        onChange: function (/** @type {any} */ v) { value = String(v || ''); spec.onPick(byId.get(value) || null); },
      };
      const now = JSON.stringify([field.label, field.hint, options]);
      if (drawn && now === said) return;
      said = now;
      if (drawn) drawn.set({ fields: [field] });
      else drawn = form({ target: spec.target, submit: false, fields: [field] });
      put(value);
    },
    /** The chosen record, or null. */
    rec() { return byId.get(value) || null; },
    value() { return value; },
    /** Choose without telling onPick. @param {string} id */
    set(id) { put(id); },
    rows() { return Array.from(byId.values()); },
    destroy() { if (waits) waits.destroy(); drop(); },
  };
}
