/**
 * @file atelier/pick-control.js
 * @description One choice among many, found by typing. A select is right for a handful of options; with
 *   hundreds of customers it is a list nobody can read to the end. This control is a text field over the
 *   same options: typing narrows them, the arrows and Enter pick, and the field shows the chosen one's name.
 *
 *   THE VALUE IS ALWAYS ONE OF THE OPTIONS OR NOTHING. Typed text that names no option is put back when the
 *   person leaves the field, and an emptied field is no choice. So a form never stores a half-written name.
 *
 *   THE LIST OPENS ON A PRESS OR ON TYPING, not when the field is merely entered: a refused form moves the
 *   focus here, and an open list would cover the words that say what is missing.
 * @structure MANY · matching(options, q) · pickControl(field, id, describedBy)
 * @usage const c = pickControl({ name: 'company', label: 'Company', value: 'c1', options }, id, describedBy); c.read();
 * @version-history
 *   v0.83.0 — 2026-12-25 — In a dialog the opened list is brought into view.
 *   v0.82.0 — 2026-12-25 — Initial (wish-atelier-taso-2-tietomalli-lukee-ty-tilan-rivitaulut-dokument).
 */
import { el, clear, uid } from './dom.js';
import { tb } from './model-i18n.js';

/** From how many options a field that points at another kind is found by typing. */
export const MANY = 40;

/** The most options drawn at once; the rest are found by typing more. */
const SHOWN = 50;

const fold = (/** @type {any} */ v) => String(v == null ? '' : v).toLocaleLowerCase().trim();

/**
 * The options that hold every typed word, the ones that begin with the text first.
 * @param {{ value: string, label: string }[]} options @param {string} q
 */
export function matching(options, q) {
  const text = fold(q);
  if (!text) return options.slice();
  const words = text.split(/\s+/);
  const found = options.filter(function (o) { const name = fold(o.label); return words.every(function (w) { return name.indexOf(w) >= 0; }); });
  const first = found.filter(function (o) { return fold(o.label).indexOf(text) === 0; });
  return first.concat(found.filter(function (o) { return first.indexOf(o) < 0; }));
}

/** @param {any} field  a form field with `options` @param {string} id @param {string} describedBy @returns {import('./form-controls.js').Control} */
export function pickControl(field, id, describedBy) {
  /** The empty option of a select is this field left empty. @type {{ value: string, label: string }[]} */
  const options = (field.options || []).filter(function (/** @type {any} */ o) { return o.value !== ''; });
  let value = field.value == null ? '' : String(field.value);
  const listId = uid('ak-pick');
  const input = /** @type {HTMLInputElement} */ (el('input', {
    id: id, type: 'text', class: 'ak-input', 'data-ak-part': 'input', autocomplete: 'off', placeholder: tb('pickHint', { n: options.length }),
    role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': listId, 'aria-describedby': describedBy,
  }));
  const list = el('ul', { id: listId, class: 'ak-mem__suggest ak-pp__list', 'data-ak-part': 'suggest', role: 'listbox', 'aria-label': String(field.label || ''), hidden: true });
  const body = el('div', { class: 'ak-mem__field ak-pick', 'data-ak-part': 'pick' }, [input, list]);
  /** @type {{ node: HTMLElement, option: { value: string, label: string } }[]} */
  let rows = [];
  let active = -1;

  const chosen = function () { return options.find(function (o) { return String(o.value) === value; }) || null; };
  const show = function () { const o = chosen(); input.value = o ? o.label : ''; };

  /** @param {boolean} on */
  function setOpen(on) {
    list.hidden = !on;
    input.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (!on) { active = -1; input.removeAttribute('aria-activedescendant'); }
    // In a dialog the list takes its own room under the field, which can be below what is in view.
    else if (list.closest && list.closest('.ak-dialog__body') && list.scrollIntoView) list.scrollIntoView({ block: 'nearest' });
  }

  /** @param {number} i */
  function mark(i) {
    rows.forEach(function (r, n) {
      r.node.classList.toggle('is-active', n === i);
      r.node.setAttribute('aria-selected', n === i ? 'true' : 'false');
    });
    active = i;
    if (i < 0 || !rows[i]) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant', rows[i].node.id);
    if (typeof rows[i].node.scrollIntoView === 'function') rows[i].node.scrollIntoView({ block: 'nearest' });
  }

  /** The form listens to the control's own events, so a choice made here is said the same way. @param {string} next */
  function choose(next) {
    const changed = next !== value;
    value = next;
    show();
    setOpen(false);
    if (changed) input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  /** @param {string} q */
  function draw(q) {
    const found = matching(options, q);
    clear(list);
    rows = found.slice(0, SHOWN).map(function (o) {
      const node = el('li', { id: uid('ak-pick-o'), role: 'option', 'aria-selected': 'false', class: 'ak-mem__pick ak-pp__pick', 'data-ak-part': 'pick-row', on: {
        // A press on a row must not take the focus out of the field before the click picks it.
        mousedown: function (/** @type {Event} */ e) { e.preventDefault(); },
        click: function () { choose(String(o.value)); },
      } }, o.label);
      list.appendChild(node);
      return { node: node, option: o };
    });
    const note = !found.length ? tb('pickNone', { q: q.trim() }) : found.length > SHOWN ? tb('pickMore', { n: found.length - SHOWN }) : '';
    if (note) list.appendChild(el('li', { class: 'ak-pp__note', 'data-ak-part': 'pick-note', role: 'presentation' }, note));
    setOpen(true);
    mark(q.trim() && rows.length ? 0 : rows.findIndex(function (r) { return String(r.option.value) === value; }));
  }

  input.addEventListener('focus', function () { input.select(); });
  input.addEventListener('click', function () { if (list.hidden) draw(''); });
  input.addEventListener('input', function () { draw(input.value); });
  // The control hands over its own change, when a choice is made; the browser's says the typed text changed.
  input.addEventListener('change', function (/** @type {Event} */ e) { if (e.isTrusted) e.stopImmediatePropagation(); });
  input.addEventListener('blur', function () {
    setOpen(false);
    const typed = fold(input.value);
    const now = chosen();
    if (typed === fold(now && now.label)) return;
    const same = options.filter(function (o) { return fold(o.label) === typed; });
    if (!typed) choose('');
    else if (same.length === 1) choose(String(same[0].value));
    else show();
  });
  input.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.hidden) { draw(''); if (active < 0 && rows.length) mark(0); return; }
      if (!rows.length) return;
      mark((active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault();
      if (active >= 0 && rows[active]) choose(String(rows[active].option.value));
    } else if (e.key === 'Escape' && !list.hidden) {
      // The list closes and the dialog around the form stays.
      e.preventDefault();
      e.stopPropagation();
      show();
      setOpen(false);
    }
  });
  show();

  return {
    input: input, body: body,
    read: function () { return value; },
    write: function (v) { value = v == null ? '' : String(v); show(); },
  };
}
