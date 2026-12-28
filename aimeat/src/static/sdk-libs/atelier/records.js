/**
 * @file atelier/records.js
 * @description Records with what a person can do to them: a loan and "Returned", a booking and
 *   "Cancel", a report and "Mark fixed". One component draws an app's own records as rows, cards, a
 *   timeline or a table, and the same call covers all four: the app says which of its fields is the
 *   name, the person and the days, and which actions a record has.
 *
 *   It exists because three builds of one app, small, medium and large, each wrote this row by hand:
 *   a list row is itself a button, so it can hold none. Each rewrite had defects of its own.
 *
 *   FOUR THINGS CHANGE WITHOUT TOUCHING THE REST.
 *   - The DATA: `fields` binds places to the app's fields, so the records are passed as they are
 *     stored. `uses()` names the fields each place reads, so a change of the data model shows which
 *     places it reaches.
 *   - The LAYOUT: rows, cards, timeline or table. set({ layout }) changes it on the page.
 *   - The LOOK: every value is a token; `look` gives this one component a look of its own.
 *   - The FEEL: `feel: 'now'` acts at once and offers Undo in the row; `feel: 'ask'` asks in the row
 *     first. An action may name its own, so a deletion asks while a return does not.
 *
 *   IT CAN TAKE THE APP'S DATA MODEL. With `from: model.loan` (AIMEAT.data.model()) the component reads,
 *   follows and stores the records itself: a place is a field's name and the model gives the label and
 *   the format, an action is the change it makes, 'edit' and 'remove' need no code, `add` puts the
 *   button that asks a new record above, `bulk` lets a person choose several and act on them at once
 *   (records-pick.js), and loading, failure and sign-in are drawn (model-bind.js).
 *
 *   AN ACTION IS A PROMISE. The row's buttons wait while `run(rec)` is pending, a failure is said in
 *   the row, and a record that left the app's items stays in place until its Undo has passed.
 * @structure records(spec) → { el, set, uses, destroy }
 * @usage
 *   AIMEAT.atelier.records({
 *     target: box, items: loans, data: 'loan',
 *     fields: { title: 'name', person: 'who', end: { from: 'due', label: 'Return' } },
 *     actions: [{ id: 'back', label: 'Returned', run: (l) => giveBack(l), undo: (l) => lendAgain(l) }],
 *   });
 *   // The same from the data model:
 *   AIMEAT.atelier.records({ target: box, from: AIMEAT.data.model().loan, add: true, onPick: 'open',
 *     fields: { title: 'name', person: 'who', end: 'due' },
 *     actions: [{ id: 'back', label: 'Returned', set: { state: 'back' } }, 'edit', 'remove'] });
 * @parts records root · tools · bulk · axis · list · more · row · picture · mark · body · title · person · when · note · extra · origin · state · track · actions
 * @slots records mark(record) · title(record) · person(record) · when(record) · note(record) · extra(record) · state(record)
 * @variants records dense · plain
 * @tokens records --ak-records-gap · --ak-records-pad-y · --ak-records-mark-size · --ak-records-title-size · --ak-records-card-min · --ak-records-picture · --ak-records-bar
 * @fork records Do not fork it for a layout or a look: set `layout`, `look` or a token. For content it does not have, fill the `extra` slot.
 * @use records list · view · act · status
 * @version-history
 *   v0.86.1 — 2026-12-28 — A field with an empty word takes no place on the row.
 *   v0.83.0 — 2026-12-25 — `page` holds for `items` too.
 *   v0.83.0 — 2026-12-25 — A heading of a table over a view orders it by that field; `scroll` for a table with many columns.
 *   v0.82.0 — 2026-12-25 — The first 100 records of a collection are drawn, and a button shows the next ones (`page`). In a
 *     table that is short of room (`rowActions` names those that stay on the row) the buttons give way first, and an amount, a day and a choice are never broken.
 *   v0.81.0 — 2026-12-25 — `onPick: 'select'` chooses the record in the view the page's components share, and the
 *     chosen one is marked; a record an AI or an agent wrote says so (`origin: false` leaves it out).
 *   v0.80.0 — 2026-12-25 — `bulk`: several records chosen and acted on at once; `related` for the opened record.
 *     A table whose words do not fit its width is drawn as rows; it broke the words before.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-rivikomponentti).
 */
import { el, clear, resolve } from './dom.js';
import { keyedRows } from './arrive.js';
import { emptyState } from './state.js';
import { t } from './i18n.js';
import { partEl, slotInto, hasPart, applyVariant } from './parts-model.js';
import { tr, actionFault } from './records-i18n.js';
import { isCollection, boundFields, boundActions, standIn, follow, pick, chosenId, markChosen, byMachine } from './model-bind.js';
import { openRecord } from './detail.js';
import { editRecord } from './model-form.js';
import { addButton, mainAt, sortHead } from './fact-parts.js';
import { bulkBar } from './records-pick.js';
import { tb } from './model-i18n.js';
import { moreButton, pageSize, partOf } from './model-more.js';
import { textOf, valueOf, labelOf, whenOf, markOf, axisOf, dayOf, dayText, fieldUse } from './records-data.js';

const LAYOUTS = ['rows', 'cards', 'timeline', 'table'];
const VARIANTS = ['dense', 'plain'];
/** How long an Undo stays in the row, and how soon it is looked at again while someone is on it. */
const UNDO_MS = 8000;
const UNDO_AGAIN_MS = 1500;
/** Below this width a table's columns no longer hold their words, so it is drawn as rows. */
const TABLE_MIN = 640;
/** From this width a table stays a table, and its longest words break instead. */
const TABLE_WIDE = 960;
/** How many records of a collection are drawn at first. */
const PAGE = 100;
/** The types whose words are one piece: a table never breaks them. */
const WHOLE = ['money', 'number', 'date', 'datetime', 'choice', 'yesno', 'phone'];

/**
 * One thing a person can do to a record.
 * @typedef {object} RecordAction
 * @property {string} id
 * @property {string | ((rec: any) => string)} label
 * @property {(rec: any) => any} run  a promise keeps the buttons waiting; false means nothing happened
 * @property {(rec: any) => boolean} [when]  whether this record has the action now
 * @property {(rec: any) => any} [undo]  puts it back; without it no Undo is offered
 * @property {string | ((rec: any) => string)} [done]  what the row says afterwards
 * @property {string | ((rec: any) => string)} [ask]  the question of `feel: 'ask'`
 * @property {'now'|'ask'} [feel]  this action's own, over the component's
 * @property {'main'|'quiet'|'danger'} [tone]  left out: the record's first action that is not a step back is the main one, and in a dense list none is
 */

/**
 * What one record is in the middle of.
 * @typedef {{ kind: 'busy'|'ask'|'done'|'failed', action: RecordAction, rec: any, index: number,
 *   text?: string, undo?: boolean, timer?: any, left?: boolean }} Moment
 */

/** A label, a question or a sentence the app gives as a string or per record. */
function say(v, rec) {
  return typeof v === 'function' ? String(v(rec)) : v == null ? '' : String(v);
}

/** @param {any} v @param {string[]} allowed @param {string} what @returns {string} */
function oneOf(v, allowed, what) {
  if (v == null) return allowed[0];
  if (allowed.indexOf(v) >= 0) return v;
  console.warn('aimeat-atelier: records has no ' + what + ' "' + v + '"; it has: ' + allowed.join(', '));
  return allowed[0];
}

/**
 * The app's records, each with its own actions.
 * IN A TEST a record is reached by `[data-ak-id="<id>"]` and its action by `[data-ak-act="do:<action id>"]`.
 * @param {{
 *   target?: string|Element, items?: any[],
 *   rowActions?: string[]|false,
 *   from?: any, where?: (rec: any) => boolean, sort?: string|((a: any, b: any) => number), limit?: number, page?: number|false, with?: any[],
 *   add?: boolean|string|{ label?: string, title?: string, fields?: any[], values?: any, prepare?: any, onSaved?: (rec: any) => void },
 *   bulk?: boolean|any[], related?: any[],
 *   id?: string|((rec: any) => string),
 *   data?: string,
 *   fields?: { title?: any, person?: any, note?: any, start?: any, end?: any, when?: any, state?: any,
 *     picture?: any, more?: any[] },
 *   mark?: 'due'|'date'|'state'|'none'|false|{ from?: string, show?: (rec: any) => any }|((rec: any) => any),
 *   actions?: any[]|((rec: any) => any[]),
 *   onPick?: 'open'|'edit'|'select'|((rec: any) => void), origin?: boolean,
 *   layout?: 'rows'|'cards'|'timeline'|'table', scroll?: boolean,
 *   feel?: 'now'|'ask',
 *   look?: string,
 *   variant?: 'dense'|'plain',
 *   parts?: Record<string, any>,
 *   label?: string,
 *   today?: string,
 *   undoMs?: number,
 *   empty?: { title?: string, hint?: string, action?: { label: string, onClick?: () => void } },
 * }} spec  `from` is a collection of the data model, in place of `items`; `where`, `sort` ("due", "-due")
 *   and `limit` choose what is shown of it; `page` is how many are drawn at first (100 of a collection, and `false` draws
 *   them all), with a button for the next ones. Without `fields` the model's types place them. `with` lists
 *   further collections your own places read (`with: [model.loan]`), so a change there draws this again.
 *   `bulk` gives each row a box and names the actions for all the chosen (true: the model's steps and
 *   deleting). `related` is what the opened record lists under itself (detail.js).
 *   `scroll` lets a table wider than its box scroll sideways, for one with many columns, in place of
 *   being drawn as rows.
 *   `id` is the field that identifies a record ('id'); `data` names the kind of record for
 *   uses(). A field is a name, a dotted path, `{ from, label, show }` or a function of the record;
 *   `fields.picture` also takes `load(value, rec)`, a URL or a promise of one, for a picture that
 *   needs a sign-in, and `fields.state` takes `{ show, tone }`, where `tone(rec)` answers 'ok', 'warn',
 *   'err' or 'quiet'. `mark` is what stands first: 'due' counts the days to the end day; a function
 *   answers `{ text, unit, tone, word }`, or undefined to leave a record to 'due'. With `onPick: 'open'`
 *   the actions 'edit' and 'remove' by name stand in the opened record and not on the row, and `rowActions`
 *   names those the row shows (by name or id, `false` for none): a table of many columns has room for few. `today`
 *   (YYYY-MM-DD) fixes the day for a test or a picture
 * @returns {{ el: HTMLElement, set: (patch: Record<string, any>) => void,
 *   uses: () => { data: string|null, places: Record<string, string[]>, fields: string[] },
 *   destroy: () => void }}
 */
export function records(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const col = isCollection(conf.from) ? conf.from : null;
  if (conf.from && !col) console.warn('aimeat-atelier: records({ from }) takes a collection of AIMEAT.data.model(), such as model.loan');
  /** What the app gave, kept so that set() binds it again. */
  const given = { fields: conf.fields, actions: conf.actions, onPick: conf.onPick, mark: conf.mark };
  const openers = {
    edit: function (/** @type {any} */ rec, /** @type {any} */ o) { editRecord(col, rec, o); },
    open: function (/** @type {any} */ rec, /** @type {any} */ o) {
      const acts = Array.isArray(given.actions) ? given.actions.filter(function (a) { return a !== 'open' && a.use !== 'open'; }) : given.actions;
      openRecord(col, rec, { fields: o && o.fields, actions: o && o.actions ? o.actions : acts, related: conf.related });
    },
  };
  /** The actions a row shows: 'edit' and 'remove' by name are in the opened record, when a press opens it. @returns {any} */
  function onRow(/** @type {any} */ actions) {
    if (given.onPick !== 'open') return actions;
    if (conf.rowActions === false) return [];
    if (typeof actions === 'function') return function (/** @type {any} */ rec) { return onRow(actions(rec)); };
    return (actions || []).filter(function (/** @type {any} */ a) {
      if (!Array.isArray(conf.rowActions)) return a !== 'edit' && a !== 'remove';
      return conf.rowActions.indexOf(typeof a === 'string' ? a : a.id || a.use) >= 0;
    });
  }
  /** Fill the places, the actions and the press from the data model. */
  function bindModel() {
    if (!col) return;
    conf.data = conf.data || col.name;
    conf.fields = boundFields(col, given.fields);
    conf.actions = boundActions(col, onRow(given.actions), openers);
    conf.mark = given.mark === undefined && !conf.fields.start && !conf.fields.end ? 'none' : given.mark;
    if (given.onPick === 'select') conf.onPick = function (/** @type {any} */ rec) { pick(col, rec); };
    if (given.onPick === 'open' || given.onPick === 'edit') {
      const way = given.onPick;
      conf.onPick = function (/** @type {any} */ rec) { openers[way](rec, null); };
    }
  }
  /** The collection's records as the app asked for them. */
  function chosen() {
    const all = col.items({ where: conf.where, sort: conf.sort });
    return conf.limit ? all.slice(0, conf.limit) : all;
  }
  bindModel();
  conf.fields = conf.fields || {};
  /** @type {any[]} */
  let items = col ? chosen() : conf.items || [];
  /** @type {Map<string, Moment>} */
  const moments = new Map();
  /** @type {Map<string, any>} the records on screen, by id */
  const shown = new Map();
  /** @type {Map<string, string>} a picture's address, once its load() answered */
  const pictures = new Map();
  /** How many of a collection's records are drawn, and those drawn although they stand further down. */
  let drawnTo = col || typeof conf.page === 'number' ? pageSize(conf.page, PAGE) : Infinity;
  const kept = new Set();
  let emptyCard = /** @type {any} */ (null);
  let alive = true;
  /** The button that was pressed, so the keyboard's place survives a redraw. */
  let held = /** @type {{ id: string, act: string, index: number }|null} */ (null);

  const live = el('div', { class: 'ak-sr-only', role: 'status' });
  const well = el('div', { class: 'ak-records__well' });
  const list = partEl('ul', 'ak-records__list', 'list', { tabindex: '-1' });
  const root = partEl('div', 'ak-root ak-records', 'root', { 'data-ak-data': conf.data || null });
  if (col && conf.add) {
    root.appendChild(partEl('div', 'ak-records__tools', 'tools')).appendChild(addButton(col, conf.add, { cls: 'ak-btn--primary', saved: function (/** @type {any} */ made) {
      if (made && made.id) { kept.add(String(made.id)); paint(); }
    } }));
  }
  /** Choosing several at once, for the records of a collection. */
  const bulk = col && conf.bulk ? bulkBar(col, { actions: conf.bulk, listed: function () { return items; }, changed: function () { paint(); } }) : null;
  if (bulk) root.appendChild(bulk.el);
  root.appendChild(well);
  const more = moreButton(function () {
    const last = list.lastElementChild;
    drawnTo += pageSize(conf.page, PAGE);
    paint();
    // The keyboard goes on from the first of the new ones.
    const next = last && last.isConnected ? last.nextElementSibling : null;
    const to = next && next.querySelector('[data-ak-act]');
    if (to) /** @type {HTMLElement} */ (to).focus({ preventScroll: true });
  });
  root.appendChild(more.el);
  root.appendChild(live);
  const variant = applyVariant(root, conf, VARIANTS);
  if (conf.target) resolve(conf.target).appendChild(root);

  const idOf = function (rec) { return String(typeof conf.id === 'function' ? conf.id(rec) : rec[conf.id || 'id']); };
  const acts = function () { return typeof conf.actions === 'function' || !!(conf.actions && conf.actions.length); };
  /** The actions this record has now. @returns {RecordAction[]} */
  const actionsOf = function (rec) {
    const all = typeof conf.actions === 'function' ? conf.actions(rec) : conf.actions;
    return (all || []).filter(function (a) { return a && (!a.when || a.when(rec)); });
  };
  const today = function () { return conf.today || /** @type {string} */ (dayOf(Date.now())); };

  // What the table needs to keep its words whole, measured when it is drawn; and whether they may break.
  let needs = 0;
  /** 0: as wide as it likes; 1: the buttons stand on several lines; 2: long words may break too. */
  let tight = 0;
  /** The arrangement last drawn. A table that does not fit is drawn again at once, and nobody saw where its rows were. */
  let drawn = '';
  /** The heading just pressed, which takes the focus back when the table is drawn in its new order. */
  let pressed = '';
  const crowded = function () {
    return root.getAttribute('data-ak-layout') === 'table' && !conf.scroll && tight < 2 && well.clientWidth > 0 && well.scrollWidth > well.clientWidth + 1;
  };

  /** The layout on screen: the one asked for, or rows where a table does not fit. */
  function layoutNow() {
    const asked = oneOf(conf.layout, LAYOUTS, 'layout');
    const wide = root.clientWidth || 0;
    return asked === 'table' && wide > 0 && wide < Math.max(TABLE_MIN, needs) ? 'rows' : asked;
  }

  // ── One record ────────────────────────────────────────────────────────────────────────────────

  /** @returns {HTMLElement} */
  function markNode(rec) {
    const box = partEl('div', 'ak-records__mark', 'mark');
    if (hasPart(conf, 'mark')) {
      slotInto(box, conf, 'mark', null, { args: [rec] });
      return box;
    }
    const m = markOf(rec, conf, today());
    if (!m) return box;
    if (m.tone) box.setAttribute('data-ak-tone', m.tone);
    box.appendChild(el('span', { class: 'ak-records__figure' + (m.word ? ' ak-records__figure--word' : '') }, m.text));
    if (m.unit) box.appendChild(el('span', { class: 'ak-records__unit' }, m.unit));
    return box;
  }

  /** @returns {HTMLElement} */
  function pictureNode(rec) {
    const box = partEl('div', 'ak-records__picture', 'picture');
    const field = conf.fields.picture;
    const v = valueOf(rec, field);
    if (!v) return box;
    if (v instanceof Node) { box.appendChild(v); return box; }
    const key = String(v);
    const put = function (url) {
      box.appendChild(el('img', { src: url, alt: '', loading: 'lazy', decoding: 'async' }));
    };
    if (typeof field.load !== 'function') { put(key); return box; }
    const known = pictures.get(key);
    if (known) { put(known); return box; }
    Promise.resolve(field.load(v, rec)).then(function (url) {
      if (!url || !alive) return;
      pictures.set(key, url);
      if (!box.firstChild) put(url);
    }).catch(function (e) { console.warn('[atelier] records: a picture could not be loaded', e); });
    return box;
  }

  /** The words of one record, a named part each. @returns {HTMLElement[]} */
  function wordNodes(rec, asTable) {
    const f = conf.fields;
    /** @type {HTMLElement[]} */
    const out = [];
    const put = function (name, cls, own, always) {
      const host = el('div');
      // An empty word takes no place on the row: its gap would push the next one in.
      let node = slotInto(host, conf, name, own === '' ? null : own, { tag: 'div', cls: cls, args: [rec] });
      if (!node && always) node = partEl('div', cls, name);
      if (node) out.push(node);
      return node;
    };
    const name = textOf(rec, f.title);
    put('title', 'ak-records__title', conf.onPick
      ? el('button', { type: 'button', class: 'ak-records__open', 'data-ak-act': '', 'data-ak-noguard': true }, name)
      : name, true);
    const column = function (field) { return asTable && field != null; };
    put('person', 'ak-records__person', valueOf(rec, f.person), column(f.person));
    const when = whenOf(rec, f);
    // In a table the heading says the label, so a day of another kind (no end day) keeps its own.
    const other = when.label !== (labelOf(f.when) || labelOf(f.end));
    const said = when.value == null || when.value === '' ? null : when.label
      ? [el('span', { class: 'ak-records__label' + (other ? ' ak-records__label--own' : '') }, when.label + ' '), when.value] : when.value;
    put('when', 'ak-records__when', said, column(f.when || f.start || f.end));
    (f.more || []).forEach(function (field) {
      const v = valueOf(rec, field);
      const label = labelOf(field);
      const node = el('div', { class: 'ak-records__more' });
      if (v != null && v !== '') {
        if (label) node.appendChild(el('span', { class: 'ak-records__label' }, label + ' '));
        node.appendChild(v instanceof Node ? v : document.createTextNode(textOf(rec, field)));
      }
      if (asTable || node.firstChild) out.push(node);
    });
    if (f.state != null || hasPart(conf, 'state')) {
      const v = valueOf(rec, f.state);
      const tone = f.state && typeof f.state.tone === 'function' ? f.state.tone(rec) : null;
      const badge = v == null || v === '' ? null
        : v instanceof Node ? v : el('span', { class: 'ak-badge' + (tone ? ' ak-badge--' + tone : '') }, String(v));
      put('state', 'ak-records__state', badge, asTable);
    }
    // A table keeps the free lines under the name, where they have room.
    const words = asTable ? out[0] : null;
    // A person's own record needs no such line; what an AI wrote is told apart in every list.
    const from = col && conf.origin !== false && typeof col.origin === 'function' && byMachine(rec) ? col.origin(rec) : null;
    [['note', valueOf(rec, f.note)], ['extra', null], ['origin', from ? from.text : null]].forEach(function (p) {
      const node = put(p[0], 'ak-records__' + p[0], p[1], false);
      if (node && words) { out.pop(); words.appendChild(node); }
    });
    return out;
  }

  /** @returns {HTMLElement} */
  function button(act, label, tone, busy, wait, about) {
    const cls = tone === 'main' ? ' ak-btn--primary' : tone === 'danger' ? ' ak-btn--danger' : '';
    return el('button', {
      type: 'button', class: 'ak-btn ak-records__act' + cls + (busy ? ' ak-busy' : ''),
      'data-ak-act': act, 'data-ak-noguard': true,
      'aria-busy': busy ? 'true' : null, 'aria-disabled': wait ? 'true' : null,
      'aria-label': about ? label + ': ' + about : null,
    }, label);
  }

  /** The record's actions, or the question, the waiting, the answer or the failure in their place. */
  function actionsNode(rec) {
    const box = partEl('div', 'ak-records__acts', 'actions');
    const m = moments.get(idOf(rec));
    const about = textOf(rec, conf.fields.title);
    if (m && m.kind === 'ask') {
      box.setAttribute('data-ak-moment', 'ask');
      box.appendChild(el('span', { class: 'ak-records__said' }, m.text));
      box.appendChild(button('yes', say(m.action.label, rec), m.action.tone === 'danger' ? 'danger' : 'main', false, false, about));
      box.appendChild(button('no', tr('cancel'), 'quiet', false, false, null));
      return box;
    }
    if (m && (m.kind === 'done' || (m.kind === 'busy' && m.undo))) {
      box.setAttribute('data-ak-moment', 'done');
      box.appendChild(el('span', { class: 'ak-records__said' }, m.text));
      if (m.undo) box.appendChild(button('undo', tr('undo'), 'quiet', m.kind === 'busy', m.kind === 'busy', about));
      return box;
    }
    const waits = !!m && m.kind === 'busy';
    const now = actionsOf(rec);
    // A dense list is a history or a side list: a main button on every row would outshout the page's own.
    const main = variant === 'dense' ? -1 : mainAt(now, rec);
    now.forEach(function (a, i) {
      const tone = a.tone || (i === main ? 'main' : 'quiet');
      box.appendChild(button('do:' + a.id, say(a.label, rec), tone, waits && m.action.id === a.id, waits, about));
    });
    if (m && m.kind === 'failed') box.appendChild(el('span', { class: 'ak-records__fault' }, m.text));
    return box;
  }

  /** @param {ReturnType<typeof axisOf>} axis @returns {HTMLElement} */
  function trackNode(rec, axis) {
    const box = partEl('div', 'ak-records__track', 'track', { 'aria-hidden': 'true' });
    const s = axis.span(rec);
    if (!s) return box;
    const bar = function (cls, from, to) {
      const b = el('span', { class: 'ak-records__bar' + cls });
      b.style.setProperty('--ak-from', from.toFixed(2) + '%');
      b.style.setProperty('--ak-to', (100 - to).toFixed(2) + '%');
      box.appendChild(b);
    };
    bar(s.open ? ' ak-records__bar--open' : '', s.from, s.to);
    if (s.late > s.to) bar(' ak-records__bar--late', s.to, s.late);
    return box;
  }

  function fill(row, rec, layout, axis) {
    const asTable = layout === 'table';
    const next = el('div');
    if (bulk) next.appendChild(bulk.box(rec));
    if (conf.fields.picture != null) next.appendChild(pictureNode(rec));
    if (conf.mark !== false && conf.mark !== 'none') next.appendChild(markNode(rec));
    const words = wordNodes(rec, asTable);
    if (asTable) words.forEach(function (w) { next.appendChild(w); });
    else next.appendChild(el('div', { class: 'ak-records__body', 'data-ak-part': 'body' }, words));
    if (axis) next.appendChild(trackNode(rec, axis));
    if (acts()) next.appendChild(actionsNode(rec));
    if (asTable) Array.from(next.children).forEach(function (c) { c.setAttribute('role', 'cell'); });
    const mark = next.querySelector('.ak-records__mark');
    const tone = mark ? mark.getAttribute('data-ak-tone') : null;
    if (tone) row.setAttribute('data-ak-tone', tone); else row.removeAttribute('data-ak-tone');
    if (asTable) row.setAttribute('role', 'row'); else row.removeAttribute('role');
    row.classList.toggle('ak-records__row--gone', gone(idOf(rec)));
    if (col) markChosen(row, chosenId(col) === idOf(rec));
    // An app that sends the same records again on every live event keeps its elements: a press that
    // began before the event still lands, and a picture is not loaded twice.
    if (typeof next.innerHTML === 'string' && row.innerHTML === next.innerHTML) return;
    clear(row);
    Array.from(next.childNodes).forEach(function (n) { row.appendChild(n); });
  }

  // ── The whole list ────────────────────────────────────────────────────────────────────────────

  /** Whether a record has left the app's items and is only here for its Undo. */
  function gone(id) { return !items.some(function (r) { return idOf(r) === id; }); }

  /** The app's items, with the records that left them put back where they stood. */
  function onScreen() {
    const here = col ? chosenId(col) : '';
    const part = partOf(items, drawnTo, function (rec) { const id = idOf(rec); return id === here || kept.has(id) || moments.has(id); });
    more.set(part.left);
    const out = part.rows.slice();
    Array.from(moments.values())
      .filter(function (m) { return gone(idOf(m.rec)) && m.kind !== 'ask' && m.kind !== 'failed'; })
      .sort(function (a, b) { return a.index - b.index; })
      .forEach(function (m) { out.splice(Math.min(m.index, out.length), 0, m.rec); });
    return out;
  }

  /** The table's heading row and the column widths, from the places the app declared. */
  function headNode() {
    const f = conf.fields;
    const least = tight > 1 ? 'minmax(7ch, 1fr)' : 'minmax(min-content, 1fr)';
    const wide = function (/** @type {any} */ field) { return field && WHOLE.indexOf(field.type) >= 0 ? 'max-content' : least; };
    const cols = /** @type {[string, string|null, any, any?][]} */ ([
      ['max-content', tb('choose'), !!bulk],
      ['max-content', '', f.picture != null],
      ['max-content', tr('col.mark'), conf.mark !== false && conf.mark !== 'none'],
      [tight > 1 ? 'minmax(9ch, 1.6fr)' : 'minmax(min-content, 1.6fr)', labelOf(f.title) || tr('col.title'), true, f.title],
      [least, labelOf(f.person) || tr('col.person'), f.person != null, f.person],
      ['max-content', labelOf(f.when) || labelOf(f.end) || tr('col.when'), f.when || f.start || f.end, f.when || f.end],
    ]);
    (f.more || []).forEach(function (field) { cols.push([wide(field), labelOf(field) || '', true, field]); });
    cols.push(['max-content', labelOf(f.state) || tr('col.state'), f.state != null || hasPart(conf, 'state'), f.state]);
    cols.push([tight ? 'fit-content(22%)' : 'fit-content(40%)', tr('col.acts'), acts()]);
    const used = cols.filter(function (c) { return !!c[2]; });
    root.style.setProperty('--ak-records-cols', used.map(function (c) { return c[0]; }).join(' '));
    return el('div', { class: 'ak-records__head', role: 'row' }, used.map(function (c) {
      return sortHead(col, c[3], c[1] || '', function (name) { pressed = name; });
    }));
  }

  /** @param {ReturnType<typeof axisOf>} axis */
  function axisNode(axis) {
    const line = el('div', { class: 'ak-records__days' }, axis.ticks.map(function (tick) {
      const s = el('span', {
        class: tick.today ? 'ak-records__day--today' : tick.minor ? 'ak-records__day--minor' : null,
      }, tick.today ? tr('today') : dayText(tick.day, false));
      s.style.setProperty('--ak-from', tick.at.toFixed(2) + '%');
      return s;
    }));
    return partEl('div', 'ak-records__axis', 'axis', { 'aria-hidden': 'true' }).appendChild(line).parentNode;
  }

  function paint() {
    if (!alive) return;
    // "Done, Undo" stands for a record that left the list. One that came back is an ordinary row again.
    moments.forEach(function (m, id) {
      if (m.kind !== 'done') return;
      const there = items.some(function (r) { return idOf(r) === id; });
      if (!there) m.left = true;
      else if (m.left) moment(id, null);
    });
    const layout = layoutNow();
    const recs = onScreen();
    const at = document.activeElement;
    if (!held && at && list.contains(at)) held = placeOf(/** @type {HTMLElement} */ (at));

    root.setAttribute('data-ak-layout', layout);
    root.toggleAttribute('data-ak-tight', tight > 1);
    root.toggleAttribute('data-ak-scroll', !!conf.scroll);
    if (conf.look) root.setAttribute('data-ak-look', conf.look); else root.removeAttribute('data-ak-look');

    if (emptyCard) { emptyCard.destroy(); emptyCard = null; }
    const axis = layout === 'timeline' && recs.length ? axisOf(recs, conf.fields, today()) : null;
    if (axis) root.style.setProperty('--ak-today', axis.today.toFixed(2) + '%');
    Array.from(well.children).forEach(function (c) { if (c !== list) well.removeChild(c); });
    if (list.parentNode !== well) well.appendChild(list);
    if (layout === 'table' && recs.length) {
      const head = well.insertBefore(headNode(), list);
      const again = pressed ? /** @type {HTMLElement|null} */ (head.querySelector('[data-ak-sort="' + pressed + '"]')) : null;
      pressed = '';
      if (again) again.focus();
      well.setAttribute('role', 'table');
      list.setAttribute('role', 'rowgroup');
      if (conf.label) well.setAttribute('aria-label', conf.label);
    } else {
      well.removeAttribute('role');
      well.removeAttribute('aria-label');
      list.removeAttribute('role');
      if (conf.label) list.setAttribute('aria-label', conf.label);
    }
    if (axis) well.insertBefore(/** @type {Node} */ (axisNode(axis)), list);

    shown.clear();
    recs.forEach(function (rec) { shown.set(idOf(rec), rec); });
    const arranged = layout + tight;
    keyedRows(list, recs, {
      key: idOf,
      move: arranged === drawn,
      build: function (rec) {
        const row = partEl('li', 'ak-records__row', 'row');
        fill(row, rec, layout, axis);
        return row;
      },
      update: function (row, rec) { fill(row, rec, layout, axis); },
    });
    drawn = arranged;
    // The button that adds stands only where a record can be stored.
    const tools = /** @type {HTMLElement|null} */ (root.querySelector(':scope > .ak-records__tools'));
    if (tools) tools.hidden = col.state !== 'ready';
    if (bulk) bulk.prune();
    if (!recs.length && col) emptyCard = standIn(col, well, conf.empty);
    else if (!recs.length) {
      const e = conf.empty || {};
      emptyCard = emptyState({
        target: well, tone: 'quiet',
        title: e.title || t('empty'), hint: e.title ? e.hint : e.hint || t('emptyHint'), action: e.action || null,
      });
    }
    if (crowded()) {
      if (root.clientWidth < TABLE_WIDE) needs = Math.min(well.scrollWidth + 2, TABLE_WIDE); else tight += 1;
      paint();
      return;
    }
    giveBack();
  }

  /** Drawn again for other records or another place: what fits is measured anew. */
  function repaint() { needs = 0; tight = 0; paint(); }

  // ── The keyboard's place ──────────────────────────────────────────────────────────────────────

  function rowOf(node) { return /** @type {HTMLElement|null} */ (node.closest('.ak-records__row')); }

  function placeOf(node) {
    const row = rowOf(node);
    if (!row) return null;
    return {
      id: String(row.getAttribute('data-ak-id')),
      act: node.getAttribute('data-ak-act') || '',
      index: Array.from(list.children).indexOf(row),
    };
  }

  /** After a redraw, focus returns to the same button, else to what took its place, else to the next record. */
  function giveBack() {
    if (!held) return;
    const at = document.activeElement;
    const mine = held;
    const m = moments.get(mine.id);
    if (!m || m.kind !== 'busy') held = null;
    if (at && at !== document.body && at.isConnected) return;
    const rows = /** @type {HTMLElement[]} */ (Array.from(list.children));
    const row = rows.find(function (r) { return r.getAttribute('data-ak-id') === mine.id; });
    const buttons = row ? /** @type {HTMLElement[]} */ (Array.from(row.querySelectorAll('[data-ak-act]'))) : [];
    const same = buttons.find(function (b) { return b.getAttribute('data-ak-act') === mine.act; });
    const inActs = row && row.querySelector('.ak-records__acts [data-ak-act]');
    const next = rows[Math.min(mine.index, rows.length - 1)];
    const to = same || inActs || buttons[0] || (next && next.querySelector('[data-ak-act]')) || list;
    /** @type {HTMLElement} */ (to).focus({ preventScroll: true });
  }

  // ── What a press does ─────────────────────────────────────────────────────────────────────────

  /** @param {string} id @param {Moment|null} m */
  function moment(id, m) {
    const was = moments.get(id);
    if (was && was.timer) clearTimeout(was.timer);
    if (m) moments.set(id, m); else moments.delete(id);
  }

  /** The end of an Undo, put off while the pointer or the keyboard is on the row. */
  function expire(id, ms) {
    const m = moments.get(id);
    if (!m) return;
    m.timer = setTimeout(function () {
      if (!alive || moments.get(id) !== m) return;
      const row = Array.from(list.children).find(function (r) { return r.getAttribute('data-ak-id') === id; });
      const at = document.activeElement;
      if (row && (row.matches(':hover') || (at && row.contains(at) && at.matches(':focus-visible')))) {
        expire(id, UNDO_AGAIN_MS);
        return;
      }
      moment(id, null);
      paint();
    }, ms);
  }

  /** What went wrong, in the row. */
  function failed(id, m, e) {
    const text = actionFault('records', m.action.id, e);
    moment(id, { kind: 'failed', action: m.action, rec: m.rec, index: m.index, text: text });
    live.textContent = text;
    paint();
  }

  /**
   * Run one step (an action or its undo) and draw what became of it.
   * @param {Moment} m @param {(rec: any) => any} step @param {(answer: any) => void} after
   */
  function perform(m, step, after) {
    const id = idOf(m.rec);
    moment(id, m);
    let work;
    try { work = step(m.rec); } catch (e) { failed(id, m, e); return; }
    if (!work || typeof work.then !== 'function') { after(work); paint(); return; }
    paint();
    work.then(function (v) {
      if (!alive) return;
      after(v);
      paint();
    }, function (e) { if (alive) failed(id, m, e); });
  }

  /** @param {RecordAction} action @param {any} rec @param {number} index @param {boolean} asked */
  function go(action, rec, index, asked) {
    const id = idOf(rec);
    const text = action.done ? say(action.done, rec) : tr('done');
    perform({ kind: 'busy', action: action, rec: rec, index: index }, action.run, function (answer) {
      const undo = !asked && typeof action.undo === 'function';
      if (answer === false || !(undo || action.done)) { moment(id, null); return; }
      moment(id, { kind: 'done', action: action, rec: rec, index: index, text: text, undo: undo });
      live.textContent = textOf(rec, conf.fields.title) + ': ' + text;
      expire(id, conf.undoMs || UNDO_MS);
    });
  }

  /** @param {string} id @param {string} act @param {number} index */
  function press(id, act, index) {
    const rec = shown.get(id);
    const m = moments.get(id);
    if (rec === undefined || (m && m.kind === 'busy')) return;
    if (act === '') { if (conf.onPick) conf.onPick(rec); return; }
    if (act === 'no') { moment(id, null); paint(); return; }
    if (act === 'yes' && m) { go(m.action, rec, index, true); return; }
    if (act === 'undo' && m && m.action.undo) {
      const title = textOf(m.rec, conf.fields.title);
      perform(Object.assign({}, m, { kind: 'busy', timer: null }), m.action.undo, function () {
        moment(id, null);
        live.textContent = tr('undone', { title: title });
      });
      return;
    }
    const action = actionsOf(rec).find(function (a) { return 'do:' + a.id === act; });
    if (!action) return;
    if (oneOf(action.feel || conf.feel, ['now', 'ask'], 'feel') === 'now') { go(action, rec, index, false); return; }
    const question = action.ask ? say(action.ask, rec) : tr('ask', { label: say(action.label, rec) });
    moment(id, { kind: 'ask', action: action, rec: rec, index: index, text: question });
    live.textContent = question;
    paint();
  }

  list.addEventListener('click', function (ev) {
    const b = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (ev.target).closest('[data-ak-act]'));
    if (!b || !list.contains(b)) return;
    const place = placeOf(b);
    if (!place) return;
    if (document.activeElement === b) held = place;
    press(place.id, place.act, place.index);
    if (place.act === '') held = null;
  });
  list.addEventListener('change', function (ev) {
    const box = /** @type {HTMLInputElement} */ (ev.target);
    const row = bulk && box.hasAttribute('data-ak-pick') && rowOf(box);
    if (row) bulk.press(String(row.getAttribute('data-ak-id')), box.checked);
  });
  list.addEventListener('keydown', function (ev) {
    if (/** @type {KeyboardEvent} */ (ev).key !== 'Escape') return;
    const place = placeOf(/** @type {HTMLElement} */ (ev.target));
    const m = place && moments.get(place.id);
    if (!place || !m || m.kind !== 'ask') return;
    ev.stopPropagation();
    held = { id: place.id, act: 'do:' + m.action.id, index: place.index };
    press(place.id, 'no', place.index);
  });

  // The width decides whether a table fits, and it is known only once the component is on the page.
  const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(function () {
    if (tight && root.clientWidth < TABLE_WIDE) repaint();
    else if (crowded() || root.getAttribute('data-ak-layout') !== layoutNow()) paint();
  }) : null;
  if (watch) watch.observe(root);

  paint();
  const unfollow = col ? follow(col, function () { items = chosen(); repaint(); }, conf.with, root) : null;

  return {
    el: root,
    /**
     * Any part of the spec: the items after a change, or another layout, look, feel or binding.
     * @param {Record<string, any>} patch
     */
    set(patch) {
      Object.assign(conf, patch || {});
      if (unfollow) unfollow.lift();
      if (col) {
        ['fields', 'actions', 'onPick', 'mark'].forEach(function (k) { if (patch && k in patch) /** @type {any} */ (given)[k] = patch[k]; });
        bindModel();
        items = chosen();
      } else if (patch && patch.items) items = patch.items;
      // A failure that was said belongs to the records it was said over.
      if (patch && patch.items) {
        Array.from(moments.keys()).forEach(function (id) {
          const m = moments.get(id);
          if (m && (m.kind === 'failed' || (m.kind === 'ask' && gone(id)))) moment(id, null);
        });
      }
      repaint();
    },
    /** Which fields of the record each place reads: what a change of the data model reaches. */
    uses() {
      const places = fieldUse(items, conf);
      const all = /** @type {string[]} */ ([]);
      Object.keys(places).forEach(function (p) {
        places[p].forEach(function (f) { if (all.indexOf(f) < 0) all.push(f); });
      });
      const key = conf.id || 'id';
      if (typeof key === 'string' && all.indexOf(key) < 0) all.push(key);
      return { data: conf.data || null, places: places, fields: all };
    },
    destroy() {
      alive = false;
      if (watch) watch.disconnect();
      if (unfollow) unfollow();
      moments.forEach(function (m) { if (m.timer) clearTimeout(m.timer); });
      if (emptyCard) emptyCard.destroy();
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
