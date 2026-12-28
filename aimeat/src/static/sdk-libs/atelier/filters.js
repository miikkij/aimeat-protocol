/**
 * @file atelier/filters.js
 * @description Search, filters and order for the records of a data model. The choices come from the
 *   fields and from the records that are there, each with how many it would leave, and what a person
 *   picks narrows a view that rows, a calendar, a chart and a board share as their `from`.
 *
 *   THE APP NAMES FIELDS AND WRITES NO FILTERING. `searchBar` and `facets` draw it; a field with many
 *   values becomes a menu, a date is offered by the month, and a choice follows a model that changes.
 * @parts filters root · search · fold · menus · menu · chips
 * @variants filters dense · plain
 * @tokens filters --ak-filters-gap
 * @use filters search · pick
 * @fork filters Do not fork it for one more filter: `view.narrow('mine', (rec) => …)` adds the app's own beside these. For chips of your own over the same view, call narrow() from them.
 * @structure filters(spec) → { el, view, set, clear, destroy }
 * @usage
 *   const seen = model.loan.view();
 *   AIMEAT.atelier.filters({ target: '#find', from: seen, fields: ['state', 'category'], conditions: ['late'] });
 *   AIMEAT.atelier.records({ target: '#loans', from: seen });
 * @version-history
 *   v0.86.2 — 2026-12-28 — A value "all" of a field looked chosen while nothing was, and narrowed nothing.
 *   v0.84.0 — 2026-12-26 — Search reads the lines, the objects and the new kinds of time too; a month, a local time and a time zone can be filters.
 *   v0.83.0 — 2026-12-25 — A view keeps its filters, words and order when its page is drawn again; `start` is what
 *     is chosen at first.
 *   v0.82.0 — 2026-12-25 — In a narrow place two or more filters are behind one button that says how many are in use;
 *     an order offered both ways says which way each is.
 *   v0.81.0 — 2026-12-25 — Says when the records are not new.
 *   v0.80.0 — 2026-12-25 — Initial (wish-atelier-taso-2-loputkin-komponentit-lukevat-tietomallia-1-9-).
 */
import { el, clear, resolve } from './dom.js';
import { partEl, applyVariant } from './parts-model.js';
import { searchBar } from './table.js';
import { facets } from './flow-parts.js';
import { follow } from './model-bind.js';
import { tb } from './model-i18n.js';
import { langText } from '../data/model-types.js';

/** More choices than this stand in a menu instead of as chips. */
const CHIPS_AT_MOST = 8;
/** The key of a record that holds nothing in the field; facets() needs an id that is not empty. */
const NOTHING = '-';
/** The facet of the named conditions. */
const NAMED = '?';
/** What a search reads when the app names no fields. */
const SEARCHED = ['text', 'longtext', 'markdown', 'choice', 'ref', 'person', 'list', 'email', 'phone', 'url', 'number', 'date', 'lines', 'object', 'month', 'localtime', 'zone'];
/** The kinds of field a filter can offer the values of. */
const OFFERED = ['choice', 'ref', 'yesno', 'person', 'list', 'text', 'date', 'datetime', 'month', 'localtime', 'zone'];
/** The kinds of field offered by the month, the latest first. */
const DATED = ['date', 'datetime', 'month', 'localtime'];

/** What was chosen over a view, for the next time a page draws its filters. @type {WeakMap<object, { picked: Record<string, string[]>, words: string }>} */
const KEPT = new WeakMap();

/** The key a field gives a record in the groups of tally(). @param {any} def @param {any} v @returns {string[]} */
function keysOf(def, v) {
  if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) return [NOTHING];
  if (Array.isArray(v)) return v.map(String);
  if (def.languages) return [langText(def, v) || NOTHING];
  if (def.type === 'date' || def.type === 'month' || def.type === 'localtime') return [String(v).slice(0, 7) + '-01'];
  if (def.type === 'datetime') { const d = new Date(v); return [d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-01']; }
  return [String(v)];
}

/**
 * @param {{
 *   target?: string|Element, from: any, search?: boolean|string[], placeholder?: string,
 *   fields?: (string|{ field: string, label?: string, as?: 'chips'|'menu', multi?: boolean })[],
 *   conditions?: string[], sort?: (string|{ by: string, label: string })[], with?: any[],
 *   start?: Record<string, string|string[]>, onChange?: (view: any) => void, variant?: 'dense'|'plain', look?: string,
 * }} spec  `from` is a view of a collection (`model.loan.view()`), or a collection, and then the view this
 *   makes is `.view` of the answer. `search` names the fields searched; left out, all that read as text
 *   are, and false leaves the box out. `fields` are the filters, `conditions` the named conditions of the
 *   kind, and `sort` the orders offered ('due', '-due'). `start` is what is chosen when the view is new
 *   (`{ state: 'open' }`); a view that is used again keeps what the person chose.
 * @returns {{ el: HTMLElement, view: any, set: (patch: Record<string, any>) => void, clear: () => void, destroy: () => void }}
 */
export function filters(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const view = typeof conf.from.narrow === 'function' ? conf.from : conf.from.view();
  const root = partEl('div', 'ak-root ak-filters', 'root', { 'data-ak-data': view.name });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  const variant = applyVariant(root, conf, ['dense', 'plain']);
  const find = partEl('div', 'ak-filters__search', 'search');
  const menus = partEl('div', 'ak-filters__menus', 'menus');
  const chips = partEl('div', 'ak-filters__chips', 'chips');
  if (conf.target) resolve(conf.target).appendChild(root);

  /** @type {Record<string, string[]>} */
  let picked = {};
  let sort = '';
  /** @type {any} */
  let box = null;
  /** @type {any} */
  let chosen = null;
  /** @type {Map<string, HTMLSelectElement>} */
  const selects = new Map();

  const keep = function (/** @type {Record<string, any>} */ patch) { KEPT.set(view, Object.assign({ picked: picked, words: '' }, KEPT.get(view), patch)); };
  const asked = function () {
    return (conf.fields || []).map(function (/** @type {any} */ f) { return typeof f === 'string' ? { field: f } : f; }).filter(function (/** @type {any} */ f) {
      const def = view.fields[f.field];
      if (def && OFFERED.indexOf(def.type) >= 0) return true;
      console.warn('aimeat-atelier: filters cannot offer "' + f.field + '": ' + (def ? 'a ' + def.type + ' field has no list of values' : view.name + ' has no such field'));
      return false;
    });
  };

  function search(/** @type {string} */ text) {
    keep({ words: text });
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const names = Array.isArray(conf.search) ? conf.search : Object.keys(view.fields).filter(function (n) { return SEARCHED.indexOf(view.fields[n].type) >= 0; });
    view.narrow('search', !words.length ? null : function (/** @type {any} */ rec) {
      const all = names.map(function (/** @type {string} */ n) { return view.text(rec, n); }).join(' ').toLowerCase();
      return words.every(function (w) { return all.indexOf(w) >= 0; });
    });
    if (conf.onChange) conf.onChange(view);
  }

  /** On a phone the filters are opened with this button, so that the records are on the first screen. */
  const fold = partEl('button', 'ak-btn ak-filters__fold', 'fold', { type: 'button', 'aria-expanded': 'false', 'data-ak-noguard': true });
  fold.addEventListener('click', function () {
    const open = !root.hasAttribute('data-ak-open');
    root.toggleAttribute('data-ak-open', open);
    fold.setAttribute('aria-expanded', String(open));
  });
  root.append(el('div', { class: 'ak-filters__line' }, [find, fold, menus]), chips);
  function foldFor(/** @type {number} */ many) {
    const used = Object.keys(picked).filter(function (n) { return picked[n] && picked[n].length; }).length;
    root.toggleAttribute('data-ak-folds', many > 1);
    fold.textContent = used ? tb('filtersOn', { n: used }) : tb('more');
  }

  function pick(/** @type {Record<string, string[]>} */ next) {
    const names = Object.keys(Object.assign({}, picked, next));
    const before = picked;
    picked = next;
    keep({ picked: next });
    names.filter(function (n) { return String(before[n] || '') !== String(next[n] || ''); }).forEach(function (n) {
      const keys = next[n];
      if (!keys || !keys.length) { view.narrow('field-' + n, null); return; }
      if (n === NAMED) { view.narrow('field-' + n, function (/** @type {any} */ rec) { return keys.some(function (k) { return view.is(rec, k); }); }); return; }
      const def = view.fields[n];
      view.narrow('field-' + n, function (/** @type {any} */ rec) { return keysOf(def, rec[n]).some(function (k) { return keys.indexOf(k) >= 0; }); });
    });
    if (conf.onChange) conf.onChange(view);
  }

  /** The choices of one field with what each would leave under the other filters. @param {any} f */
  function groupOf(f) {
    const def = view.fields[f.field];
    const dated = DATED.indexOf(def.type) >= 0;
    // Every value there is stays offered; the count says what is left of it under the other filters.
    const every = view.tally({ by: f.field, step: 'month', rows: view.every(), empty: false }).groups;
    const left = new Map(view.tally({ by: f.field, step: 'month', rows: view.without('field-' + f.field) }).groups.map(function (/** @type {any} */ g) { return [g.key, g.count]; }));
    const mine = picked[f.field] || [];
    const options = every.map(function (/** @type {any} */ g) { return { id: g.key || NOTHING, label: g.label, count: left.get(g.key) || 0, there: g.count }; })
      .filter(function (/** @type {any} */ o) { return o.there || mine.indexOf(o.id) >= 0; });
    if (dated) options.reverse();
    return { id: f.field, label: f.label || def.label, values: true, multi: f.multi !== false, options: options, as: f.as || (variant === 'dense' || options.length > CHIPS_AT_MOST ? 'menu' : 'chips') };
  }

  function menu(/** @type {string} */ id, /** @type {string} */ label, /** @type {{ id: string, label: string }[]} */ options, /** @type {string} */ value, /** @type {string|null} */ first, /** @type {(v: string) => void} */ onPick) {
    let s = selects.get(id);
    if (!s) {
      s = /** @type {HTMLSelectElement} */ (el('select', { class: 'ak-input ak-filters__select' }));
      s.addEventListener('change', function () { onPick(/** @type {HTMLSelectElement} */ (s).value); });
      selects.set(id, s);
    }
    const said = JSON.stringify([first, options]);
    if (s.getAttribute('data-said') !== said) {
      s.setAttribute('data-said', said);
      clear(s);
      (first === null ? [] : [{ id: '', label: first }]).concat(options).forEach(function (o) { /** @type {HTMLElement} */ (s).appendChild(el('option', { value: o.id }, o.label)); });
    }
    s.value = value;
    const known = /** @type {HTMLElement|null} */ (s.closest('label'));
    const line = known || partEl('label', 'ak-filters__menu', 'menu');
    if (!known) line.append(el('span', { class: 'ak-filters__name' }), s);
    /** @type {HTMLElement} */ (line.firstChild).textContent = label;
    if (line.parentNode !== menus) menus.appendChild(line);
    return id;
  }

  function paint() {
    if (conf.search !== false && !box) {
      const word = conf.placeholder || tb('search');
      box = searchBar({ target: find, placeholder: word, label: word, value: (KEPT.get(view) || { words: '' }).words, onChange: search });
    }
    const groups = asked().map(groupOf);
    if (conf.conditions && conf.conditions.length) {
      const rows = view.without('field-' + NAMED);
      groups.unshift({
        id: NAMED, label: tb('more'), multi: true, as: 'chips',
        options: view.conditions.filter(function (/** @type {any} */ c) { return conf.conditions.indexOf(c.id) >= 0; })
          .map(function (/** @type {any} */ c) { return { id: c.id, label: c.label, count: rows.filter(function (/** @type {any} */ r) { return view.is(r, c.id); }).length }; }),
      });
    }
    const drawn = groups.filter(function (/** @type {any} */ g) { return g.as === 'menu' && g.options.length; }).map(function (/** @type {any} */ g) {
      return menu(g.id, g.label, g.options.map(function (/** @type {any} */ o) { return { id: o.id, label: o.label + ' (' + o.count + ')' }; }), (picked[g.id] || [''])[0], tb('any'), function (v) {
        const next = Object.assign({}, picked);
        if (v) next[g.id] = [v]; else delete next[g.id];
        pick(next);
      });
    });
    if (conf.sort && conf.sort.length) {
      // The order may have been chosen elsewhere, such as from a heading of the table.
      if (typeof view.sorted === 'string') sort = view.sorted;
      const orders = conf.sort.map(function (/** @type {any} */ o) {
        const by = typeof o === 'string' ? o : o.by;
        const def = view.fields[by.replace(/^-/, '')];
        const plain = def ? def.label : by;
        const other = by.charAt(0) === '-' ? by.slice(1) : '-' + by;
        const both = def && DATED.concat('number', 'money').indexOf(def.type) >= 0 && conf.sort.some(function (/** @type {any} */ x) { return (typeof x === 'string' ? x : x.by) === other; });
        const way = both ? (DATED.indexOf(def.type) >= 0 ? ['newest', 'oldest'] : ['largest', 'smallest'])[by.charAt(0) === '-' ? 0 : 1] : '';
        return { id: by, label: (typeof o === 'string' ? '' : o.label) || (way ? tb(way, { what: plain }) : plain) };
      });
      drawn.push(menu('sort by', tb('sortBy'), orders, orders.some(function (/** @type {any} */ o) { return o.id === sort; }) ? sort : '', null, function (v) { sort = v; view.order(v); if (conf.onChange) conf.onChange(view); }));
    }
    selects.forEach(function (s, id) { if (drawn.indexOf(id) < 0) { const l = s.closest('label'); if (l) l.remove(); selects.delete(id); } });
    menus.hidden = !drawn.length;

    const shown = groups.filter(function (/** @type {any} */ g) { return g.as === 'chips' && g.options.length; });
    chips.hidden = !shown.length;
    foldFor(shown.length + drawn.length);
    if (!shown.length) { if (chosen) { chosen.destroy(); chosen = null; } return; }
    if (!chosen) chosen = facets({ target: chips, data: { facets: shown }, selected: picked, onChange: pick, onClear: function () { view.clear(); } });
    else chosen.set({ data: { facets: shown }, selected: picked });
  }

  const offClear = view.onClear(function () { picked = {}; keep({ picked: {}, words: '' }); if (box) box.set({ value: '' }); });
  const was = KEPT.get(view);
  if (was) picked = was.picked;
  else if (conf.start) pick(Object.fromEntries(Object.entries(conf.start).map(function (p) { return [p[0], [].concat(/** @type {any} */ (p[1]))]; })));
  if (typeof view.sorted === 'string') sort = view.sorted;
  else if (conf.sort && conf.sort.length) { sort = typeof conf.sort[0] === 'string' ? conf.sort[0] : conf.sort[0].by; view.order(sort); }
  const off = follow(view, paint, conf.with, root);
  paint();
  return {
    el: root,
    /** What the components of the page take as `from`. */
    view: view,
    /** Other fields, conditions or orders. @param {Record<string, any>} patch */
    set(patch) { Object.assign(conf, patch || {}); off.lift(); paint(); },
    /** Take every filter and the search away. */
    clear() { view.clear(); },
    destroy() {
      off();
      offClear();
      if (box) box.destroy();
      if (chosen) chosen.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
