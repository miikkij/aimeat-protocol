/**
 * @file atelier/sheet-grid-form.js
 * @description One row of the editable grid (sheet-grid.js) on its own: a card in a narrow place, and the form
 *   that a card opens. The form is also on the row's menu in the grid. A form that is closed without Done
 *   says that its changes were not kept, and gives them back.
 * @structure forms(g) — adds titleOf, paintCards, openForm to the grid's shared object `g`
 * @usage import { forms } from './sheet-grid-form.js'; forms(g); g.openForm(row);
 * @version-history
 *   v0.84.0 — 2026-12-26 — Initial.
 */
import { el, uid } from './dom.js';
import { dialog } from './dialog.js';
import { toast } from './parts-ui.js';
import { ts, many } from './sheet-grid-i18n.js';
import { isNumeric, langOf, lookOf, plainNumber, readValue, standInText, words } from './sheet-grid-values.js';

/** How many further fields a card shows when no column says. */
const SUB_MAX = 5;

/** @param {any} g  the grid's shared object, described in sheet-grid.js */
export function forms(g) {
  /** What a row is called: its first text. @param {any} row @returns {string} */
  function titleOf(row) {
    const i = Math.max(g.cols.findIndex(function (/** @type {any} */ c) { return c.type === 'text'; }), 0);
    return g.lookAt(row, i).text || ts('row', { n: g.rows.indexOf(row) + 1 });
  }

  // ── Cards ──
  /** @param {any} v */
  function cardOf(v) {
    const row = v.row;
    /** @type {any[]} */
    const looks = g.cols.map(function (/** @type {any} */ c, /** @type {number} */ i) { return Object.assign({ c: c }, g.lookAt(row, i)); });
    /** @type {any[]} */
    const used = [];
    const take = function (/** @type {string} */ place, /** @type {(c: any) => boolean} */ test) {
      const l = looks.find(function (x) { return x.c.card === place; }) || looks.find(function (x) { return x.c.card === undefined && used.indexOf(x) < 0 && test(x.c); });
      if (l) used.push(l);
      return l || { text: '' };
    };
    const title = take('title', function (c) { return c.type === 'text'; });
    const aside = take('aside', function (c) { return c.type === 'money'; });
    const chosen = looks.filter(function (l) { return l.c.card === 'sub'; });
    const rest = looks.filter(function (l) { return used.indexOf(l) < 0 && l.c.card === undefined && l.c.type !== 'longtext'; }).slice(0, SUB_MAX);
    const sub = (chosen.length ? chosen : rest).filter(function (l) { return l.text && !l.why && l.c.name !== g.groupBy; });
    const bad = looks.find(function (l) { return l.why; });
    const currency = aside.c && aside.c.type === 'money' && aside.text ? '\u00a0' + (aside.c.currency === 'EUR' ? '€' : aside.c.currency || '') : '';
    const press = function () { g.openForm(g.rows.find(function (/** @type {any} */ r) { return r.id === row.id; })); };
    return el('li', {}, el('button', { type: 'button', class: 'ak-sheetgrid__card', 'data-id': row.id, 'data-ak-noguard': true, 'data-ak-part': 'card', on: { click: press } }, [
      el('span', { class: 'ak-sheetgrid__title', 'data-dim': title.dim ? '' : null }, title.text || ts('row', { n: g.rows.indexOf(row) + 1 })),
      el('span', { class: 'ak-sheetgrid__aside' }, aside.why ? '' : aside.text + currency),
      sub.length ? el('span', { class: 'ak-sheetgrid__sub' }, sub.map(function (l) { return (isNumeric(l.c) ? g.heading(l.c) + ' ' : '') + l.text; }).join(' · ')) : null,
      bad ? el('span', { class: 'ak-sheetgrid__why' }, g.heading(bad.c) + ': ' + (bad.text ? '"' + bad.text + '". ' : '') + bad.why) : null,
    ]));
  }

  /** @param {any} v */
  function groupCard(v) {
    const summed = g.cols.find(function (/** @type {any} */ c) { return c.sum; });
    return el('li', {}, el('button', { type: 'button', class: 'ak-sheetgrid__cardgroup', 'data-id': v.id, 'aria-expanded': String(v.open), 'data-ak-noguard': true, 'data-ak-part': 'group', on: { click: function () { g.fold(v); } } }, [
      el('span', { class: 'ak-sheetgrid__fold', 'aria-hidden': 'true' }), el('span', {}, v.group.label || ts('noGroup')), el('span', { class: 'ak-sheetgrid__n' }, many('count', v.group.rows.length)),
      summed ? el('span', { class: 'ak-sheetgrid__aside' }, g.subtotal(summed, v.group.rows)) : null,
    ]));
  }

  /** @param {string} id @returns {HTMLElement|undefined} */
  const cardAt = function (id) { return Array.from(/** @type {NodeListOf<HTMLElement>} */ (g.cards.querySelectorAll('[data-id]'))).find(function (n) { return n.dataset.id === String(id); }); };

  function paintCards() {
    const now = /** @type {HTMLElement|null} */ (document.activeElement);
    const at = now && g.cards.contains(now) ? now.dataset.id : null;
    const lines = g.view.filter(function (/** @type {any} */ v) { return v.k !== 'new'; });
    g.cards.replaceChildren.apply(g.cards, lines.map(function (/** @type {any} */ v) { return v.k === 'row' ? cardOf(v) : groupCard(v); }));
    const again = at ? cardAt(at) : null;
    if (again) again.focus({ preventScroll: true });
  }

  // ── The form of one row ──
  /** One field of the form. @param {any} asked  its column @param {any} base @param {any} row  null for a new one */
  function fieldOf(asked, base, row) {
    const col = asked.languages ? Object.assign({}, asked, { lang: langOf(asked) }) : asked;
    const id = uid('ak-sheetgrid-f'), i = g.cols.indexOf(asked), old = base[col.name], look = lookOf(col, base, g.rows);
    const was = look.dim ? '' : row ? g.openText(row, i) : isNumeric(col) && typeof old === 'number' ? plainNumber(old) : look.text;
    const input = g.control(col, was, old, true);
    const error = el('p', { class: 'ak-form__error', id: id + '-e', role: 'alert' });
    const other = col.languages ? standInText(col, old) : '';
    const hint = other ? ts('other', { text: other }) : words(col.hint);
    error.hidden = true;
    input.id = id;
    input.setAttribute('aria-describedby', id + '-e' + (hint ? ' ' + id + '-h' : ''));
    const fixed = g.fixed(col, base);
    if (fixed) input.disabled = true;
    const value = function () {
      if (col.type === 'yesno') return input.checked || (old ? false : old);
      if (col.type === 'choice') return g.pickedValue(col, input.value, old);
      return input.value === was ? old : readValue(col, input.value, old).value;
    };
    /** @param {string} [said]  what the store answered */
    const check = function (said) {
      const l = lookOf(col, Object.assign({}, base, { [col.name]: value() }), g.rows);
      error.textContent = said || l.why || (col.required && !fixed && !l.text ? ts('required') : '');
      error.hidden = !error.textContent;
      if (error.hidden) input.removeAttribute('aria-invalid'); else input.setAttribute('aria-invalid', 'true');
    };
    input.addEventListener('change', function () { check(); });
    if (row && g.lookAt(row, i).why) check(g.lookAt(row, i).why);
    const label = el('label', { class: 'ak-form__label', for: id }, g.heading(col) + (col.languages ? ' (' + langOf(col) + ')' : ''));
    const node = el('div', { class: 'ak-form__field' + (col.type === 'yesno' ? ' ak-form__field--inline' : ''), 'data-type': col.type, 'data-ak-field': col.name },
      [label, input, hint ? el('p', { class: 'ak-form__hint', id: id + '-h' }, hint) : null, error]);
    const box = col.type === 'yesno';
    return { col: col, input: input, node: node, fixed: fixed, value: value, text: function () { return box ? input.checked : input.value; },
      put: function (/** @type {any} */ v) { if (box) input.checked = v; else input.value = v; } };
  }

  /** @param {any} row  null for a new one @param {any[]|null} [draft]  the texts of a form that was closed @param {string} [name]  the field to begin with */
  function openForm(row, draft, name) {
    const base = row || g.blankRow(null);
    const live = function () { return g.rows.find(function (/** @type {any} */ r) { return r.id === base.id; }); };
    const fields = g.cols.filter(function (/** @type {any} */ c) { return !c.value; }).map(function (/** @type {any} */ c) { return fieldOf(c, base, row); });
    const texts = function () { return fields.map(function (/** @type {any} */ f) { return f.text(); }); };
    const save = function () {
      const patch = Object.fromEntries(fields.filter(function (/** @type {any} */ f) { return !f.fixed; }).map(function (/** @type {any} */ f) { return [f.col.name, f.value()]; }));
      if (live()) { g.put(new Map([[base.id, patch]]), 'edit'); return; }
      const made = Object.assign({}, base, patch);
      if (!row && g.holds(made)) g.commit(g.rows.concat(made), 'add', [made.id], { id: made.id, c: 0 });
    };
    const act = function (/** @type {string} */ label, /** @type {(r: any) => void} */ run) {
      return el('button', { type: 'button', class: 'ak-btn ak-btn--ghost', on: { click: function () { save(); const now = live(); d.close('act'); if (now) run(now); } } }, label);
    };
    let first = '';
    const d = dialog({
      title: row ? titleOf(row) : ts('newRow'), from: g.narrow ? 'bottom' : 'center', size: 'roomy',
      body: function (/** @type {HTMLElement} */ host) {
        host.append(el('div', { class: 'ak-sheetgrid__form', 'data-ak-part': 'form' }, fields.map(function (/** @type {any} */ f) { return f.node; })));
        if (!row || !g.may()) return;
        const moves = g.conf.order !== false;
        host.append(el('div', { class: 'ak-sheetgrid__formacts' }, [
          g.mayAdd() ? act(ts('duplicate1'), function (r) { g.duplicate([r]); }) : null,
          moves ? act(ts('up'), function (r) { g.move([r], -1); }) : null, moves ? act(ts('down'), function (r) { g.move([r], 1); }) : null,
          g.mayRemove(row) ? act(ts('remove1'), function (r) { g.remove([r]); }) : null,
        ]));
      },
      actions: g.may() ? [{ id: 'cancel', label: ts('cancel') }, { id: 'done', label: ts('done'), tone: 'primary', run: save }] : [],
      onClose: function (/** @type {string} */ reason) {
        if (g.gone) return;
        const now = texts();
        if (reason === 'dismiss' && JSON.stringify(now) !== first && g.may()) {
          toast({ title: ts('left'), action: { label: ts('resume'), onPick: function () { if (!g.gone) openForm(live() || (row ? null : row), now); } } });
        }
        const card = g.narrow ? cardAt(base.id) : null;
        if (card) card.focus({ preventScroll: true }); else if (!g.narrow) g.focusCell();
      },
    });
    first = JSON.stringify(texts());
    if (draft) fields.forEach(function (/** @type {any} */ f, /** @type {number} */ i) { f.put(draft[i]); });
    const begin = fields.find(function (/** @type {any} */ f) { return f.col.name === name; }) || (row ? null : fields.find(function (/** @type {any} */ f) { return !f.fixed; }));
    if (begin) begin.input.focus();
  }

  Object.assign(g, { titleOf: titleOf, paintCards: paintCards, openForm: openForm });
}
