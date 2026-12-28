/**
 * @file atelier/model-app.js
 * @description A whole app from its data model, in one call: the frame, the sign-in, the choice of the
 *   workspace, an overview, a page for each kind and the people of the workspace. An app starts from this
 *   and writes code only for what is its own.
 *
 *   WHERE EACH THING COMES FROM. A kind of the model is a page: its records with search and filters, the
 *   opened record with its fields and what points at it, and, when a choice has `moves`, the same records as
 *   a board. The buttons are the model's `moves` and the `tools` with a `label`. The overview shows a figure
 *   for each kind and each condition with a tone, what the signed-in person has begun, and what a condition
 *   says is late. So a change of the model is a change of the app.
 *
 *   EVERY PAGE CAN BE CHANGED, FROM LITTLE TO ALL. `pages: { task: { list: { … } } }` adds to the list and
 *   detail, `above` and `below` draw the app's own part beside it, and a function draws the page whole. A
 *   page of the app's own is one more entry.
 *
 *   AN ADDRESS FOR EACH PAGE AND RECORD: #task and #task/<id>, which a reload, a link and the back button keep.
 * @parts modelApp page · top · heading · switch · body
 * @use modelApp navigate · list · status
 * @fork modelApp Call app() and draw the pages yourself with listDetail(), records() and the other parts; you give up the overview, the board, the addresses and the workspace choice, and write each page that a new kind needs. Give `pages` a function for one page instead.
 * @structure modelApp(spec) → { app, model, open, page, destroy }
 * @usage
 *   AIMEAT.atelier.modelApp({ title: 'Lent items', mark: 'box', motto: 'Who has what' });
 * @version-history
 *   v0.86.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { el, clear } from './dom.js';
import { app as shell } from './shell.js';
import { i18n } from './i18n.js';
import { partEl } from './parts-model.js';
import { listDetail, kanban, statRow, queue } from './bound.js';
import { filters } from './filters.js';
import { segmented } from './controls.js';
import { workspacePicker } from './workspace-picker.js';
import { workspaceTeam } from './workspace-team.js';
import { stageField } from './model-steps.js';
import { formDialog, editRecord } from './model-form.js';
import { toast } from './parts-ui.js';
import { actionFault } from './records-i18n.js';
import { tb } from './model-i18n.js';

const OVERVIEW = 'overview';
const PEOPLE = 'people';
/** How many figures the overview shows, and how many filters a page offers. */
const MOST_TILES = 6;
const MOST_FILTERS = 4;
/** The tones of a condition that asks for something. */
const ASKING = ['err', 'warn'];
/** The field types a filter offers its values from. */
const FILTERED = ['choice', 'person', 'ref', 'yesno'];

/** Whether the app asked for the right to let people into its workspace; the people page has nothing to show without it. */
function mayInvite() {
  const m = document.querySelector('meta[name="aimeat-scopes"]');
  return /(^|\s)organism:(invite|\*)(\s|$)/.test((m && m.getAttribute('content')) || '');
}

/** A text of the app: as it is, from a function, or one per language. */
const said = (/** @type {any} */ v) => (typeof v === 'function' ? v() : v && typeof v === 'object' ? v[i18n.lang()] || v.en || Object.values(v)[0] : v);

/** The field that says whose a record is: the one a step fills with "me", else the first person field. @param {any} col */
function holderOf(col) {
  const taken = col.moves().map(function (/** @type {any} */ m) { return Object.keys(m.set || {}).find(function (n) { return m.set[n] === 'me'; }); }).find(Boolean);
  return taken || Object.keys(col.fields).find(function (n) { return col.fields[n].type === 'person'; }) || '';
}

/** The kinds of the model that point at this one, and by which field. @param {any} model @param {any} col */
function pointersOf(model, col) {
  return model.kinds.flatMap(function (/** @type {string} */ k) {
    const by = Object.keys(model[k].fields).find(function (n) { return model[k].fields[n].type === 'ref' && model[k].fields[n].to === col.name; });
    return by ? [{ col: model[k], by: by }] : [];
  });
}

/** Whether a kind is a part of another one: it points at that and has no state of its own. @param {any} model @param {any} col */
function isPart(model, col) {
  const points = Object.keys(col.fields).some(function (n) { return col.fields[n].type === 'ref' && col.fields[n].to !== col.name && model[col.fields[n].to]; });
  return points && !stageField(col) && !col.conditions.length;
}

/**
 * @typedef {object} ModelPage
 * @property {any} [label] the name in the navigation: a text, one per language or a function; a kind's `plural` without it
 * @property {string} [icon] a name of nav-icons.js  @property {string} [group]
 * @property {(host: HTMLElement, ctx: any) => any} [draw] draws the page whole
 * @property {(host: HTMLElement, ctx: any) => any} [above] @property {(host: HTMLElement, ctx: any) => any} [below]
 * @property {any} [list] what listDetail() takes, over what the model says @property {any} [filters] what filters() takes, or false
 * @property {any} [board] what kanban() takes, false for none, or `'first'` to open on the board
 * @property {any[]} [tiles] @property {any[]} [waits] the overview's own figures (statRow) and lists (queue)
 */

/**
 * @param {Record<string, any> & { model?: any, data?: any, pages?: Record<string, false|ModelPage|((host: HTMLElement, ctx: any) => any)>, order?: string[], start?: string, onOpen?: (page: string, id: string|null) => void }} [spec]
 *   what app() takes (`title`, `motto`, `mark`, `introduction`, `signInWhy` …), and: `pages`, by the kind's
 *   name, 'overview', 'people' or a name of your own: `false` leaves one out, a function draws it whole, and
 *   an object changes it (`label`, `icon`, `group`, `above(host, ctx)`, `below(host, ctx)`, `list` as
 *   listDetail() takes it, `filters`, `board`, and for the overview `tiles` and `waits`). `order` is the order of
 *   the pages, `start` the first one. `data` is what AIMEAT.data.model() takes (`refusals`, `load`, `save`).
 *   `ctx` is `{ model, app, open(page, id), page, id }`, and a drawing function may answer a handle with
 *   destroy() or a function, called when the page is left
 * @returns {{ app: any, model: any, open: (page: string, id?: string|null) => void, page: () => string, destroy: () => void }}
 */
export function modelApp(spec) {
  const o = Object.assign({}, spec);
  const ns = /** @type {any} */ (window).AIMEAT || {};
  const model = o.model || ns.data.model(o.data);
  const own = o.pages || {};
  const cols = model.kinds.map(function (/** @type {string} */ k) { return model[k]; });
  /** Whether the app's main workspace holds a kind, so that one has to be chosen. */
  const inTeam = function (/** @type {any} */ col) { return col.raw.store === 'team' && !col.place; };
  const team = cols.some(inTeam);
  const setOf = function (/** @type {string} */ id) { const p = own[id]; return typeof p === 'function' ? { draw: p } : p || {}; };

  const ids = [OVERVIEW].concat(cols.filter(function (/** @type {any} */ c) { return own[c.name] || !isPart(model, c); }).map(function (/** @type {any} */ c) { return c.name; }))
    .concat(Object.keys(own).filter(function (k) { return k !== OVERVIEW && k !== PEOPLE && !model.kinds.includes(k); })).concat(team && (mayInvite() || own[PEOPLE]) ? [PEOPLE] : [])
    .filter(function (id) { return own[id] !== false; });
  const order = o.order || [];
  const at = function (/** @type {string} */ id) { const n = order.indexOf(id); return n < 0 ? order.length : n; };
  ids.sort(function (a, b) { return at(a) - at(b); });

  const nameOf = function (/** @type {string} */ id) { return said(setOf(id).label) || (id === OVERVIEW ? tb('overview') : id === PEOPLE ? tb('people') : model[id] ? model[id].plural : id); };
  const iconOf = function (/** @type {string} */ id) { return setOf(id).icon || (id === OVERVIEW ? 'home' : id === PEOPLE ? 'people' : model[id] && model[id].moves().length ? 'tasks' : 'list'); };

  /** @type {any} */
  let frame = null;
  let page = '';
  /** @type {string|null} */
  let record = null;
  /** The workspace is chosen, or the app has none. */
  let placed = !team;
  let waiting = 0;
  /** What the open page has drawn. @type {any[]} */
  let drawn = [];
  /** The views and the chosen shape of each kind's page: a return to it finds them as they were. @type {Map<string, any>} */
  const views = new Map();
  /** @type {Map<string, string>} */
  const shapes = new Map();
  const host = partEl('div', 'ak-root ak-page', 'page');
  /** The line of the page's name, with the choice between a list and a board. */
  let top = host;
  const choice = el('div', { class: 'ak-page__place' });

  const keep = function (/** @type {any} */ handle) { if (handle) drawn.push(handle); return handle; };
  const leave = function () {
    drawn.forEach(function (h) { if (typeof h === 'function') h(); else if (typeof h.destroy === 'function') h.destroy(); });
    drawn = [];
    clear(host);
  };
  const context = function () { return { model: model, app: frame, open: open, page: page, id: record }; };
  const entries = function () {
    return ids.map(function (id) { return { id: id, label: nameOf(id), icon: iconOf(id), group: said(setOf(id).group), count: id === OVERVIEW && waiting ? waiting : undefined, onPick: function () { open(id); } }; });
  };

  /** Whether a person adds and changes the records on the page: the app's server code needs the app's own save(). @param {any} col */
  function written(col) {
    const d = o.data || {};
    if (col.raw.store === 'app' && !d.save && !((d.stores || {})[col.name] || {}).save) return false;
    return Object.keys(col.fields).some(function (n) { return !col.fields[n].readonly; });
  }
  const actionsOf = function (/** @type {any} */ col) { return ['moves', 'acts'].concat(written(col) ? ['edit', 'remove'] : []); };
  /** Conditions first, so that "late" is read before the state it is late in. @param {any} col */
  const stateOf = function (col) { const stage = stageField(col); return col.conditions.map(function (/** @type {any} */ c) { return c.id; }).concat(stage || []); };
  /** The fields of a row: what the types say, with the conditions in the place of the state. @param {any} col */
  function rowOf(col) {
    const names = Object.keys(col.fields);
    const day = names.find(function (n) { return ['date', 'datetime', 'localtime'].includes(col.fields[n].type); });
    const who = holderOf(col) || names.find(function (n) { return n !== col.title && ['ref', 'choice'].includes(col.fields[n].type) && n !== stageField(col); });
    return Object.assign({ title: col.title }, who ? { person: who } : {}, day ? { when: day } : {}, stateOf(col).length ? { state: stateOf(col) } : {});
  }

  function overview(/** @type {ModelPage} */ p) {
    const shown = cols.filter(function (/** @type {any} */ c) { return ids.includes(c.name); });
    const asking = shown.flatMap(function (/** @type {any} */ c) { return c.conditions.filter(function (/** @type {any} */ x) { return ASKING.includes(x.tone); }).map(function (/** @type {any} */ x) { return { from: c, where: x.id }; }); });
    const tiles = p.tiles || shown.map(function (/** @type {any} */ c) { return { from: c, label: c.plural }; }).slice(0, Math.max(1, MOST_TILES - asking.length)).concat(asking).slice(0, MOST_TILES);
    if (tiles.length) keep(statRow({ target: host, tiles: tiles }));
    const mine = shown.filter(function (/** @type {any} */ c) { return c.moves().length && holderOf(c); }).map(function (/** @type {any} */ c) {
      return { from: c, title: tb('yours', { what: c.plural }), where: [{ [holderOf(c)]: 'me' }, function (/** @type {any} */ rec) { return c.moves(rec).length > 0; }] };
    });
    const waits = p.waits || mine.concat(asking);
    /** With no record at all, the first thing to do in place of "nothing is waiting": the first kind that needs no other one. */
    const start = function () {
      const first = shown.find(function (/** @type {any} */ c) { return written(c) && !Object.keys(c.fields).some(function (n) { return c.fields[n].type === 'ref' && c.fields[n].required; }); });
      if (!first || !shown.every(function (/** @type {any} */ c) { return c.state === 'ready' && !c.items().length; })) return {};
      return { title: tb('start'), action: { label: tb('addTitle', { what: first.label }), onClick: function () { editRecord(first, null, { onSaved: function (/** @type {any} */ rec) { open(first.name, rec && rec.id); } }); } } };
    };
    if (waits.length) {
      keep(queue({ target: host, empty: start, from: waits.map(function (/** @type {any} */ w) { return Object.assign({ actions: ['moves', 'acts'], fields: rowOf(w.from), onPick: function (/** @type {any} */ rec) { open(w.from.name, rec.id); } }, w); }),
        onCount: function (/** @type {number} */ n) { if (n !== waiting) { waiting = n; if (frame && frame.nav) frame.nav.set({ items: entries() }); } } }));
    }
  }

  /** The buttons that stand on no record: what the model declares without giving it one. @param {any} col */
  function loose(col) {
    const acts = col.acts().filter(function (/** @type {any} */ a) { return a.alone; });
    if (!acts.length) return;
    host.appendChild(el('div', { class: 'ak-records__tools' }, acts.map(function (/** @type {any} */ a) {
      return el('button', { type: 'button', class: 'ak-btn', 'data-ak-act': a.id, on: { click: function () {
        const run = function (/** @type {any} */ values) { return col.act(a.id, null, values); };
        const step = a.ask.length ? formDialog({ title: a.label, text: a.text, submitLabel: a.label, fields: a.ask, from: col, run: run, done: a.done })
          : run({}).then(function () { if (a.done) toast({ title: a.done, tone: 'ok' }); });
        Promise.resolve(step).catch(function (/** @type {any} */ e) { toast({ title: actionFault('modelApp', a.id, e), tone: 'err' }); });
      } } }, a.label);
    })));
  }

  function kindPage(/** @type {any} */ col, /** @type {ModelPage} */ p) {
    if (!views.has(col.name)) views.set(col.name, col.view());
    const seen = views.get(col.name);
    const stage = stageField(col);
    const names = Object.keys(col.fields);
    if (col.place && col.place.raw.choose) { const box = el('div'); host.appendChild(box); keep(workspacePicker(Object.assign(model.workspace(col.place.name), { target: box }))); }
    loose(col);
    if (p.filters !== false) {
      const day = names.find(function (n) { return ['date', 'datetime'].includes(col.fields[n].type); });
      keep(filters(Object.assign({ target: host, from: seen, conditions: col.conditions.map(function (/** @type {any} */ c) { return c.id; }), sort: [col.title].concat(day ? [day, '-' + day] : []),
        fields: names.filter(function (n) { return FILTERED.includes(col.fields[n].type) && !col.fields[n].languages; }).slice(0, MOST_FILTERS) }, p.filters)));
    }
    const boards = p.board !== false && (!!p.board || col.moves().some(function (/** @type {any} */ m) { return m.field === stage; })) && !!stage;
    const body = partEl('div', 'ak-page__body', 'body');
    /** @type {any} */
    let shape = null;
    const add = written(col);
    const draw = function () {
      if (shape) shape.destroy();
      const list = Object.assign({ related: pointersOf(model, col).map(function (x) {
        return { from: x.col, by: x.by, title: x.col.plural, add: written(x.col) || undefined, actions: ['moves', 'acts'], onPick: ids.includes(x.col.name) ? function (/** @type {any} */ rec) { open(x.col.name, rec.id); } : 'open' };
      }), actions: actionsOf(col), add: add || undefined }, p.list);
      if (shapes.get(col.name) === 'board') {
        const who = holderOf(col);
        shape = kanban(Object.assign({ target: body, from: seen, by: stage, add: list.add, actions: list.actions, related: list.related, fields: Object.assign({}, who ? { sub: who } : {}, col.conditions.length ? { badge: col.conditions.map(function (/** @type {any} */ c) { return c.id; }) } : {}) }, typeof p.board === 'object' ? p.board : {}));
        return;
      }
      shape = listDetail(Object.assign({ target: body, from: seen, selected: record || undefined, fields: rowOf(col) }, list));
    };
    if (boards && !shapes.has(col.name)) shapes.set(col.name, p.board === 'first' ? 'board' : 'list');
    // A link to one record opens it, and the list is where a record is open.
    if (record) shapes.set(col.name, 'list');
    if (boards) {
      keep(segmented({ target: top, label: nameOf(col.name), value: shapes.get(col.name), items: [{ id: 'list', label: tb('asList') }, { id: 'board', label: tb('asBoard') }], onChange: function (/** @type {string} */ v) { shapes.set(col.name, v); draw(); } }));
    }
    host.appendChild(body);
    draw();
    keep(function () { if (shape) shape.destroy(); });
    let was = record;
    // What is open is the page's address, so a copied link and a reload find it.
    keep(seen.on(function () {
      const now = seen.selected ? String(seen.selected.id) : null;
      if (now === was || col.state !== 'ready') return;
      was = now;
      record = now;
      history.replaceState(null, '', '#' + page + (now ? '/' + encodeURIComponent(now) : ''));
      if (o.onOpen) o.onOpen(page, now);
    }));
  }

  /** The choice of the workspace is the whole page until it is made, and stands with the people after it. */
  const needsPlace = function (/** @type {string} */ id) { return !placed && (id === PEOPLE || (model[id] ? inTeam(model[id]) : cols.every(inTeam))); };

  function draw() {
    leave();
    const p = setOf(page);
    top = partEl('div', 'ak-page__top', 'top');
    top.appendChild(partEl('h2', 'ak-page__title', 'heading', { text: nameOf(page) }));
    host.appendChild(top);
    if (needsPlace(page)) { host.appendChild(choice); return; }
    if (p.above) keep(p.above(host, context()));
    if (p.draw) keep(p.draw(host, context()));
    else if (page === OVERVIEW) overview(p);
    else if (page === PEOPLE) { keep(workspaceTeam({ target: host, app: model.app })); host.appendChild(choice); }
    else kindPage(model[page], p);
    if (p.below) keep(p.below(host, context()));
  }

  /** Open a page, and with an id the record on it. @param {string} id @param {string|null} [rec] */
  function open(id, rec) {
    page = ids.includes(id) ? id : ids[0];
    record = rec ? String(rec) : null;
    const to = '#' + page + (record ? '/' + encodeURIComponent(record) : '');
    if (location.hash !== to) { if (location.hash) history.pushState(null, '', to); else history.replaceState(null, '', to); }
    if (views.has(page)) views.get(page).select(record);
    if (frame && frame.nav) frame.nav.set({ value: page });
    draw();
    if (o.onOpen) o.onOpen(page, record);
  }
  const fromAddress = function () {
    const parts = String(location.hash || '').replace(/^#\/?/, '').split('/');
    const id = ids.includes(parts[0]) ? parts[0] : o.start && ids.includes(o.start) ? o.start : ids[0];
    /** @type {string|null} */
    let rec;
    try { rec = parts[1] ? decodeURIComponent(parts[1]) : null; } catch (e) { console.warn('[aimeat-atelier] modelApp: the address names no record that can be read:', e); rec = null; }
    open(id, rec);
  };
  const moved = function () { if (host.parentNode) fromAddress(); };

  /** @type {any} */
  let picker = null;
  const first = String(location.hash || '').replace(/^#\/?/, '').split('/')[0];
  frame = shell(/** @type {any} */ (Object.assign({ nav: ids.length > 1 ? 'side' : undefined, title: model.app }, o, {
    navItems: ids.length > 1 ? entries() : undefined, navValue: ids.includes(first) ? first : o.start || ids[0], pages: undefined, model: undefined, data: undefined,
    onReady: function (/** @type {any} */ session) {
      frame.main.append(host);
      if (team && !picker) {
        picker = workspacePicker(Object.assign(model.workspace(), { target: choice, onReady: function (/** @type {any} */ c) {
          const news = placed !== !!c;
          placed = !!c;
          if (news) draw();
        } }));
      }
      fromAddress();
      window.addEventListener('hashchange', moved);
      window.addEventListener('popstate', moved);
      if (o.onReady) o.onReady(session);
    },
  })));
  const offLang = i18n.onChange(function () {
    if (!page) return;
    if (frame.nav) frame.nav.set({ items: entries() });
    draw();
  });

  return {
    app: frame, model: model, open: open, page: function () { return page; },
    destroy: function () {
      window.removeEventListener('hashchange', moved);
      window.removeEventListener('popstate', moved);
      offLang();
      leave();
      if (picker) picker.destroy();
      frame.destroy();
    },
  };
}
