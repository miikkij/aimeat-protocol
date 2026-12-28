/**
 * @file atelier-2/model-app.js
 * @description A whole app from its data model, in one call: the frame, the sign-in, the choice of the
 *   workspace, an overview, a page for each kind, the start of an AI and the people of the workspace. An app
 *   starts from this and writes code only for what is its own.
 *
 *   WHERE EACH THING COMES FROM. A kind of the model is a page: its records with search and filters, the
 *   opened record with its fields and what points at it, and, when a choice has `moves`, the same records as
 *   a board. The buttons are the model's `moves` and the `tools` with a `label`. The overview shows a figure
 *   for each kind and each condition with a tone, what waits for a person, what the signed-in person has begun
 *   and what has happened since they were last here. So a change of the model is a change of the app.
 *
 *   OPEN AND FINISHED. When a state of the kind is a finished one (tone "quiet" or `off`), its page has two lists,
 *   each with the search and the filters; `pages: { task: { finished: false } }` keeps them in one.
 *
 *   MANY PROJECTS. With `projects` the first page is every project the person is in, and each project has its own
 *   people and records: `projects: 'project'` names the kind whose one record says what a project is, `true` when
 *   the model has none.
 *
 *   EVERY PAGE CAN BE CHANGED, FROM LITTLE TO ALL. `pages: { task: { list: { … } } }` adds to the list and
 *   detail, `above` and `below` draw the app's own part beside it, and a function draws the page whole. A
 *   page of the app's own is one more entry.
 *
 *   AN ADDRESS FOR EACH PAGE AND RECORD: #task and #task/<id>, which a reload, a link and the back button keep.
 *   In a project the workspace stands first: #<workspace>/task/<id>.
 * @parts modelApp page · top · heading · switch · body
 * @use modelApp navigate · list · status
 * @fork modelApp Call app() and draw the pages yourself with listDetail(), records() and the other parts; you give up the overview, the board, the addresses and the workspace choice, and write each page that a new kind needs. Give `pages` a function for one page instead.
 * @structure modelApp(spec) → { app, model, open, page, destroy }
 * @usage
 *   AIMEAT.atelier.modelApp({ title: 'Lent items', mark: 'box', motto: 'Who has what' });
 *   AIMEAT.atelier.modelApp({ title: 'Team Tasks', mark: 'people', projects: 'project' });
 * @version-history
 *   v2.0.1 — 2026-12-28 — The overview shows what a waiting step is about beside its button. A kind's page has its finished
 *     records in a list of their own, and a row says whom a step waits for.
 *   v2.0.0 — 2026-12-28 — Initial, in the library of Atelier 2 (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { el, clear } from '../atelier/dom.js';
import { app as shell } from '../atelier/shell.js';
import { i18n } from '../atelier/i18n.js';
import { partEl } from '../atelier/parts-model.js';
import { listDetail, kanban, statRow, queue, statusBand } from '../atelier/bound.js';
import { facts, actionBar } from '../atelier/record-parts.js';
import { proposals } from '../atelier/model-proposals.js';
import { emptyState } from '../atelier/state.js';
import { section } from '../atelier/shell.js';
import { announceWorkspace } from '../atelier/workspace-choice.js';
import { onPersonChange } from '../_core/account-change.js';
import { filters } from '../atelier/filters.js';
import { segmented } from '../atelier/controls.js';
import { workspacePicker } from '../atelier/workspace-picker.js';
import { stageField } from '../atelier/model-steps.js';
import { formDialog, editRecord } from '../atelier/model-form.js';
import { toast } from '../atelier/parts-ui.js';
import { actionFault } from '../atelier/records-i18n.js';
import { tb } from '../atelier/model-i18n.js';
import { t2, said, isAi } from './words.js';
import { ASKING, askedOf, broughtBy, holderOf, personStep, hasPersonSteps, takesProposals } from './waits.js';
import { projectHub, projectsPage, waitsIn } from './projects.js';
import { activity } from './activity.js';
import { aiPage, offersAi } from './ai-start.js';
import { peoplePage, mayInvite } from './people.js';
import { placeFinder } from './place-find.js';
import { introductionOf, tourOf } from './model-tour.js';
import { twoLists } from './finished.js';

const OVERVIEW = 'overview';
const PEOPLE = 'people';
const PROJECTS = 'projects';
const AI = 'ai';
/** The pages that are no kind of the model. */
const OWN = [PROJECTS, OVERVIEW, AI, PEOPLE];
const ICONS = { [PROJECTS]: 'folder', [OVERVIEW]: 'home', [AI]: 'ai', [PEOPLE]: 'people' };
/** How many figures the overview shows, and how many filters a page offers. */
const MOST_TILES = 6;
const MOST_FILTERS = 4;
/** How many pages of an app with projects stand in the bar at the bottom of a phone; the rest are in its menu. */
const MOST_BOTTOM = 3;
/** The field types a filter offers its values from. */
const FILTERED = ['choice', 'person', 'ref', 'yesno'];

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
 * @property {false} [finished] the page of a kind with its finished records among the others
 * @property {false} [activity] the overview without what has happened
 * @property {any[]} [tiles] @property {any[]} [waits] the overview's own figures (statRow) and lists (queue)
 */

/**
 * @param {Record<string, any> & { model?: any, data?: any, projects?: string|boolean, pages?: Record<string, false|ModelPage|((host: HTMLElement, ctx: any) => any)>, order?: string[], start?: string, onOpen?: (page: string, id: string|null) => void }} [spec]
 *   what app() takes (`title`, `motto`, `mark`, `introduction`, `signInWhy` …), and: `pages`, by the kind's
 *   name, 'projects', 'overview', 'ai', 'people' or a name of your own: `false` leaves one out, a function draws it whole, and
 *   an object changes it (`label`, `icon`, `group`, `above(host, ctx)`, `below(host, ctx)`, `list` as
 *   listDetail() takes it, `filters`, `board`, and for the overview `tiles` and `waits`). `order` is the order of
 *   the pages, `start` the first one. `projects` gives the app many projects. The introduction and the tour come from
 *   the model when the app gives none (`false` for neither). `data` is what AIMEAT.data.model() takes (`refusals`, `load`, `save`).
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
  const many = !!o.projects && team;
  /** The kind whose one record says what a project is. */
  const about = many && typeof o.projects === 'string' ? o.projects : '';
  if (about && !model[about]) throw new Error('modelApp({ projects: "' + about + '" }): the data model has no such kind. It has: ' + model.kinds.join(', '));
  const setOf = function (/** @type {string} */ id) { const p = own[id]; return typeof p === 'function' ? { draw: p } : p || {}; };

  const ids = (many ? [PROJECTS] : []).concat(OVERVIEW, cols.filter(function (/** @type {any} */ c) { return c.name !== about && (own[c.name] || !isPart(model, c)); }).map(function (/** @type {any} */ c) { return c.name; }))
    .concat(Object.keys(own).filter(function (k) { return !OWN.includes(k) && !model.kinds.includes(k); })).concat(offersAi(model) ? [AI] : [], team ? [PEOPLE] : [])
    .filter(function (id) { return own[id] !== false; });
  const order = o.order || [];
  const at = function (/** @type {string} */ id) { const n = order.indexOf(id); return n < 0 ? order.length : n; };
  ids.sort(function (a, b) { return at(a) - at(b); });

  const nameOf = function (/** @type {string} */ id) { return said(setOf(id).label) || (id === PROJECTS ? t2('projects') : id === OVERVIEW ? tb('overview') : id === AI ? t2('ai') : id === PEOPLE ? tb('people') : model[id] ? model[id].plural : id); };
  const iconOf = function (/** @type {string} */ id) { return setOf(id).icon || (/** @type {Record<string, string>} */ (ICONS)[id] || (model[id] && model[id].moves().length ? 'tasks' : 'list')); };
  /** Whether a page belongs to one project: every page but the list of them and what is the person's own. */
  const ofProject = function (/** @type {string} */ id) { return many && id !== PROJECTS && !(model[id] && !inTeam(model[id])); };

  /** @type {any} */
  let frame = null;
  let page = '';
  /** @type {string|null} */
  let record = null;
  /** The workspace is chosen, or the app has none. */
  let placed = !team;
  /** The workspace that is open. @type {{ orgId: string, wsId: string, name?: string }|null} */
  let place = null;
  const hub = many ? projectHub(model, about) : null;
  let waiting = 0;
  /** What the open page has drawn. @type {any[]} */
  let drawn = [];
  /** The views and the chosen shape of each kind's page: a return to it finds them as they were. @type {Map<string, any>} */
  const views = new Map();
  /** @type {Map<string, string>} */
  const shapes = new Map();
  /** The open and the finished records of each kind that has both. @type {Map<string, any>} */
  const lists = new Map();
  const host = partEl('div', 'ak-root ak-page', 'page');
  /** The line of the page's name, with the choice between a list and a board. */
  let top = host;
  const invited = el('div');
  const picking = el('div');
  const choice = el('div', { class: 'ak-page__place' }, [invited, picking]);

  const keep = function (/** @type {any} */ handle) { if (handle) drawn.push(handle); return handle; };
  const leave = function () {
    drawn.forEach(function (h) { if (typeof h === 'function') h(); else if (typeof h.destroy === 'function') h.destroy(); });
    drawn = [];
    clear(host);
  };
  const context = function () { return { model: model, app: frame, open: open, page: page, id: record }; };
  /** What the open project is called: its own record first, for that is what a person changes. */
  const placeName = function () {
    const rec = about && model[about].state === 'ready' ? model[about].items()[0] : null;
    const found = place && hub ? hub.find(place.wsId) : null;
    return (rec && model[about].text(rec, model[about].title)) || (found && found.name) || (place && place.name) || t2('project');
  };
  const countOf = function (/** @type {string} */ id) {
    if (id === PROJECTS && hub) return hub.list ? hub.list.reduce(function (n, p) { return n + waitsIn(model, p).length; }, 0) || undefined : undefined;
    return id === OVERVIEW && waiting ? waiting : undefined;
  };
  const entries = function () {
    let bottom = 0;
    return ids.filter(function (id) { return !ofProject(id) || placed; }).map(function (id) {
      return { id: id, label: nameOf(id), icon: iconOf(id), group: said(setOf(id).group) || (ofProject(id) ? placeName() : undefined), count: countOf(id), bottom: many ? ++bottom <= MOST_BOTTOM : undefined, onPick: function () { open(id); } };
    });
  };
  /** The menu again, when something in it is not what it shows. */
  let shownMenu = '';
  const menu = function () {
    if (!frame || !frame.nav) return;
    const now = JSON.stringify([i18n.lang(), entries().map(function (e) { return [e.id, e.label, e.group, e.count]; })]);
    if (now !== shownMenu) { shownMenu = now; frame.nav.set({ items: entries() }); }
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
    // Before anybody has decided, the row says who is asked.
    const asked = askedOf(col);
    const person = who && asked ? { show: function (/** @type {any} */ rec) { return col.text(rec, who) || (rec[asked] ? col.fields[asked].label + ': ' + col.text(rec, asked) : ''); } } : who;
    return Object.assign({ title: col.title }, person ? { person: person } : {}, day ? { when: day } : {}, stateOf(col).length ? { state: stateOf(col) } : {});
  }

  function overview(/** @type {ModelPage} */ p) {
    const shown = cols.filter(function (/** @type {any} */ c) { return ids.includes(c.name) && !(many && !inTeam(c)); });
    if (about) keep(projectBand(model[about]));
    const asking = shown.flatMap(function (/** @type {any} */ c) { return c.conditions.filter(function (/** @type {any} */ x) { return ASKING.includes(x.tone); }).map(function (/** @type {any} */ x) { return { from: c, where: x.id }; }); });
    const tiles = p.tiles || shown.map(function (/** @type {any} */ c) { return { from: c, label: c.plural }; }).slice(0, Math.max(1, MOST_TILES - asking.length)).concat(asking).slice(0, MOST_TILES);
    if (tiles.length) keep(statRow({ target: host, tiles: tiles }));
    const mine = shown.filter(function (/** @type {any} */ c) { return c.moves().length && holderOf(c); }).map(function (/** @type {any} */ c) {
      return { from: c, title: tb('yours', { what: c.plural }), where: [{ [holderOf(c)]: 'me' }, function (/** @type {any} */ rec) {
        // What the person's own AI does now waits for nobody, and neither does a finished record that could be opened again.
        return !isAi(rec[holderOf(c)]) && c.moves(rec).some(function (/** @type {any} */ m) { return m.tone !== 'quiet' && m.tone !== 'danger'; });
      }] };
    });
    // What only a person can do comes first, and a record stands once although several conditions hold for it.
    const forPerson = shown.filter(hasPersonSteps).map(function (/** @type {any} */ c) { return { from: c, title: t2('personStep', { what: c.plural }), fields: Object.assign(rowOf(c), { note: { show: function (/** @type {any} */ rec) { return broughtBy(c, rec); } } }), where: [function (/** @type {any} */ rec) { return !!personStep(c, rec); }] }; });
    const late = asking.map(function (/** @type {any} */ a, /** @type {number} */ i) {
      const before = asking.slice(0, i).filter(function (/** @type {any} */ b) { return b.from === a.from; });
      return { from: a.from, title: a.from.conditions.find(function (/** @type {any} */ x) { return x.id === a.where; }).label + ': ' + a.from.plural, where: [a.where, function (/** @type {any} */ rec) { return !personStep(a.from, rec) && !before.some(function (/** @type {any} */ b) { return a.from.is(rec, b.where); }); }] };
    });
    const begun = mine.map(function (/** @type {any} */ m) { return Object.assign({}, m, { where: m.where.concat(function (/** @type {any} */ rec) { return !personStep(m.from, rec) && !asking.some(function (/** @type {any} */ a) { return a.from === m.from && a.from.is(rec, a.where); }); }) }); });
    const waits = p.waits || forPerson.concat(late, begun);
    /** With no record at all, the first thing to do in place of "nothing is waiting": the first kind that needs no other one. */
    const start = function () {
      const first = shown.find(function (/** @type {any} */ c) { return written(c) && !Object.keys(c.fields).some(function (n) { return c.fields[n].type === 'ref' && c.fields[n].required; }); });
      if (!first || !shown.every(function (/** @type {any} */ c) { return c.state === 'ready' && !c.items().length; })) return {};
      return { title: tb('start'), action: { label: tb('addTitle', { what: first.label }), onClick: function () { editRecord(first, null, { onSaved: function (/** @type {any} */ rec) { open(first.name, rec && rec.id); } }); } } };
    };
    const told = shown.filter(takesProposals);
    if (waits.length || told.length) {
      const box = keep(section({ target: host, title: t2('waitsForYou') }));
      /** How many wait in each of the lists; nothing is said of them before all have answered. @type {(number|undefined)[]} */
      const counts = [waits.length ? undefined : 0].concat(told.map(function () { return undefined; }));
      /** @type {any} */
      let none = null;
      const count = function (/** @type {number} */ i, /** @type {number} */ n) {
        counts[i] = n;
        if (none) { none.destroy(); none = null; }
        if (counts.some(function (c) { return c === undefined; })) return;
        const all = counts.reduce(function (/** @type {number} */ a, c) { return a + (c || 0); }, 0);
        if (!all) { const e = start(); none = emptyState({ target: box.body, tone: 'quiet', title: e.title || t2('nothingWaits'), action: e.action }); }
        if (all !== waiting) { waiting = all; menu(); }
      };
      keep(function () { if (none) none.destroy(); });
      told.forEach(function (/** @type {any} */ c, /** @type {number} */ i) { keep(proposals({ target: box.body, from: c, title: t2('proposed', { what: c.plural }), bulk: false, onCount: function (/** @type {number} */ n) { count(i + 1, n); } })); });
      if (waits.length) keep(queue({ target: box.body, empty: false, from: waits.map(function (/** @type {any} */ w) { return Object.assign({ actions: ['moves', 'acts'], fields: rowOf(w.from), onPick: function (/** @type {any} */ rec) { open(w.from.name, rec.id); } }, w); }),
        onCount: function (/** @type {number} */ n) { count(0, n); } }));
    }
    const written2 = shown.concat(about ? [model[about]] : []).filter(function (/** @type {any} */ c) { return (c.raw.writers || []).length; }).map(function (/** @type {any} */ c) { return c.name; });
    if (written2.length && p.activity !== false) keep(activity({ target: host, model: model, kinds: written2, place: place ? place.wsId : undefined }));
  }

  /** What the project is, at the head of its overview, with the way to change it. @param {any} col */
  function projectBand(col) {
    const box = host.appendChild(el('div', { class: 'ak2-project', 'data-ak-part': 'project' }));
    /** @type {any[]} */
    let parts = [];
    const draw = function () {
      parts.forEach(function (x) { x.destroy(); });
      parts = [];
      if (col.state !== 'ready') return;
      const rec = col.items()[0];
      if (!rec) { parts.push(statusBand({ target: box, level: 2, title: t2('describe'), text: t2('describeText'), action: { label: t2('write'), onClick: function () { editRecord(col, null, {}); } } })); return; }
      const names = Object.keys(col.fields).filter(function (n) { return n !== col.title && rec[n] != null && rec[n] !== ''; });
      const lead = names.find(function (n) { return ['longtext', 'text'].includes(col.fields[n].type); });
      parts.push(statusBand({ target: box, level: 2, title: col.text(rec, col.title), text: lead ? col.text(rec, lead) : '', action: { label: t2('editIt'), kind: 'ghost', onClick: function () { editRecord(col, rec, {}); } } }));
      const rest = names.filter(function (n) { return n !== lead; });
      if (rest.length) parts.push(facts({ target: box, from: col, id: rec.id, fields: rest }));
      if (col.moves(rec).length) parts.push(actionBar({ target: box, from: col, id: rec.id, actions: ['moves'] }));
      menu();
    };
    const off = col.on(draw);
    draw();
    return { destroy: function () { off(); parts.forEach(function (x) { x.destroy(); }); } };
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
    if (!views.has(col.name)) {
      const both = p.finished === false ? null : twoLists(col);
      lists.set(col.name, both);
      views.set(col.name, both ? both.view : col.view());
    }
    const two = lists.get(col.name);
    const seen = views.get(col.name);
    const stage = stageField(col);
    const names = Object.keys(col.fields);
    if (col.place && col.place.raw.choose) { const box = el('div'); host.appendChild(box); keep(workspacePicker(Object.assign(model.workspace(col.place.name), { target: box }))); }
    loose(col);
    if (takesProposals(col)) keep(proposals({ target: host, from: col, title: t2('proposed', { what: col.plural }), bulk: false }));
    if (p.filters !== false) {
      const day = names.find(function (n) { return ['date', 'datetime'].includes(col.fields[n].type); });
      keep(filters(Object.assign({ target: host, from: seen, conditions: col.conditions.map(function (/** @type {any} */ c) { return c.id; }), sort: [col.title].concat(day ? [day, '-' + day] : []),
        fields: names.filter(function (n) { return FILTERED.includes(col.fields[n].type) && !col.fields[n].languages && (col.fields[n].type !== 'person' || n === holderOf(col)); }).slice(0, MOST_FILTERS) }, p.filters)));
    }
    const boards = p.board !== false && (!!p.board || col.moves().some(function (/** @type {any} */ m) { return m.field === stage; })) && !!stage;
    const body = partEl('div', 'ak-page__body', 'body');
    /** @type {any} */
    let shape = null;
    const add = written(col);
    const choices = two || boards ? top.appendChild(el('div', { class: 'ak2-choices' })) : top;
    /** The choice between the open and the finished ones, with how many there are; a board shows both. @type {any} */
    let choose = null;
    const label = function (/** @type {string} */ id, /** @type {any} */ n) { return { id: id, label: t2(id === 'done' ? 'finished' : 'underWay') + (n ? ' (' + n[id] + ')' : '') }; };
    let counted = '';
    const count = function () {
      const n = col.state === 'ready' ? two.counts() : null;
      const now = JSON.stringify(n);
      if (!choose || now === counted) return;
      counted = now;
      choose.set({ items: [label('open', n), label('done', n)] });
    };
    if (two) {
      // A link to a record opens the list that holds it, as soon as the records have been read.
      let sought = record;
      const find = function () {
        const rec = sought ? col.get(sought) : null;
        if (!rec) return;
        sought = null;
        two.show(two.holding(rec));
        if (choose) choose.set({ value: two.which });
      };
      find();
      choose = keep(segmented({ target: choices, label: t2('whichOnes'), value: two.which, items: [label('open', null), label('done', null)], onChange: function (/** @type {string} */ v) { sought = null; seen.select(null); two.show(v); draw(); } }));
      count();
      keep(col.on(function () { if (shapes.get(col.name) !== 'board') find(); count(); }));
    }
    const draw = function () {
      if (shape) shape.destroy();
      const board = shapes.get(col.name) === 'board';
      if (two) { choose.el.hidden = board; if (board) two.whole(); else two.show(two.which); }
      const list = Object.assign({ related: pointersOf(model, col).map(function (x) {
        return { from: x.col, by: x.by, title: x.col.plural, add: written(x.col) || undefined, actions: ['moves', 'acts'], onPick: ids.includes(x.col.name) ? function (/** @type {any} */ rec) { open(x.col.name, rec.id); } : 'open' };
      }), actions: actionsOf(col), add: add || undefined }, p.list);
      if (shapes.get(col.name) === 'board') {
        const who = holderOf(col);
        shape = kanban(Object.assign({ target: body, from: seen, by: stage, add: list.add, actions: list.actions, related: list.related, fields: Object.assign({}, who ? { sub: who } : {}, col.conditions.length ? { badge: col.conditions.map(function (/** @type {any} */ c) { return c.id; }) } : {}) }, typeof p.board === 'object' ? p.board : {}));
        return;
      }
      shape = listDetail(Object.assign({ target: body, from: seen, selected: record || undefined, fields: rowOf(col), empty: two ? { get title() { return col.items().length ? t2(two.which === 'done' ? 'noneFinished' : 'noneOpen') : undefined; } } : undefined }, list));
    };
    if (boards && !shapes.has(col.name)) shapes.set(col.name, p.board === 'first' ? 'board' : 'list');
    // A link to one record opens it, and the list is where a record is open.
    if (record) shapes.set(col.name, 'list');
    if (boards) {
      keep(segmented({ target: choices, label: nameOf(col.name), value: shapes.get(col.name), items: [{ id: 'list', label: tb('asList') }, { id: 'board', label: tb('asBoard') }], onChange: function (/** @type {string} */ v) { shapes.set(col.name, v); draw(); } }));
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
      history.replaceState(null, '', addressOf(page, now));
      if (o.onOpen) o.onOpen(page, now);
    }));
  }

  /** The choice of the workspace is the whole page until it is made, and stands with the people after it. */
  const needsPlace = function (/** @type {string} */ id) { return !many && !placed && (id === PEOPLE || (id === AI && team) || (model[id] ? inTeam(model[id]) : cols.every(inTeam))); };

  function draw() {
    leave();
    const p = setOf(page);
    top = partEl('div', 'ak-page__top', 'top');
    top.appendChild(partEl('h2', 'ak-page__title', 'heading', { text: nameOf(page) }));
    host.appendChild(top);
    if (needsPlace(page)) { host.appendChild(choice); return; }
    const at = place ? Object.assign({}, place, { name: many ? placeName() : '' }) : null;
    if (p.above) keep(p.above(host, context()));
    if (p.draw) keep(p.draw(host, context()));
    else if (page === PROJECTS && hub) keep(projectsPage(host, hub, { model: model, kind: about || undefined, now: function () { return place ? place.wsId : ''; }, go: go, choose: choose, open: open, first: ids.includes(PEOPLE) && mayInvite() ? PEOPLE : OVERVIEW }));
    else if (page === OVERVIEW) overview(p);
    else if (page === AI) keep(aiPage(host, { model: model, title: said(o.title) || model.app, at: at }));
    else if (page === PEOPLE) { if (at) keep(peoplePage(host, { model: model, at: at })); if (!many) host.appendChild(choice); }
    else kindPage(model[page], p);
    if (p.below) keep(p.below(host, context()));
  }

  const addressOf = function (/** @type {string} */ id, /** @type {string|null} */ rec) { return '#' + (place && ofProject(id) ? place.wsId + '/' : '') + id + (rec ? '/' + encodeURIComponent(rec) : ''); };

  /** Make a project the open one: its records are read in place of the ones before. @param {{ orgId: string, wsId: string, name?: string }} at */
  async function choose(at) {
    if (place && place.wsId === at.wsId) { place = Object.assign({}, place, at); return; }
    place = { orgId: at.orgId, wsId: at.wsId, name: at.name };
    placed = true;
    waiting = 0;
    // What was searched and opened in the project before is not the new one's.
    views.clear();
    announceWorkspace(model.app, place);
    menu();
    await /** @type {any} */ (window).AIMEAT.organism.remember(model.app, { orgId: at.orgId, wsId: at.wsId });
  }
  const chosenBad = function (/** @type {any} */ e) { toast({ title: String((e && e.message) || e), tone: 'err' }); };
  /** Open a project, and with a page and an id a record in it. @param {any} at @param {string} [id] @param {string} [rec] */
  function go(at, id, rec) { choose(at).catch(chosenBad); open(id || OVERVIEW, rec); }

  /** Open a page, and with an id the record on it. @param {string} id @param {string|null} [rec] */
  function open(id, rec) {
    page = ids.includes(id) ? id : ids[0];
    if (ofProject(page) && !placed) { page = PROJECTS; rec = null; }
    record = rec ? String(rec) : null;
    const to = addressOf(page, record);
    if (location.hash !== to) { if (location.hash) history.pushState(null, '', to); else history.replaceState(null, '', to); }
    if (views.has(page)) views.get(page).select(record);
    if (frame && frame.nav) frame.nav.set({ value: page });
    draw();
    if (o.onOpen) o.onOpen(page, record);
  }
  const partsNow = function () { return String(location.hash || '').replace(/^#\/?/, '').split('/'); };
  /** The project an address names, and without one the project that was open the last time. @param {string} wsId */
  async function placeFrom(wsId) {
    const organism = /** @type {any} */ (window).AIMEAT.organism;
    if (place && (!wsId || place.wsId === wsId)) return;
    const last = await organism.recall(model.app, { verify: true });
    if (last && (!wsId || last.wsId === wsId)) { await choose(last); return; }
    if (!wsId || !hub) return;
    if (!hub.find(wsId)) await hub.read();
    const found = hub.find(wsId);
    if (found) await choose(found); else toast({ title: t2('notFound'), tone: 'warn' });
  }
  /** Follow the address, after the project it names is open. */
  const follow = async function () {
    if (!many) return fromAddress();
    const first = partsNow()[0];
    const wsId = first.startsWith('ws-') ? first : '';
    if (!place || (wsId && place.wsId !== wsId)) await placeFrom(wsId).catch(chosenBad);
    fromAddress();
  };
  const fromAddress = function () {
    const parts = partsNow();
    if (many && parts[0].startsWith('ws-')) { if (!place || parts[0] !== place.wsId) parts.length = 0; else parts.shift(); if (!parts.length) parts.push(''); }
    const id = ids.includes(parts[0]) ? parts[0] : o.start && ids.includes(o.start) ? o.start : ids[0];
    /** @type {string|null} */
    let rec;
    try { rec = parts[1] ? decodeURIComponent(parts[1]) : null; } catch (e) { console.warn('[aimeat-atelier] modelApp: the address names no record that can be read:', e); rec = null; }
    open(id, rec);
  };
  const moved = function () { if (host.parentNode) follow(); };

  /** @type {any} */
  let picker = null;
  /** While no place is chosen: the invitations, and the places the person is in. @type {any} */
  let finder = null;
  const settled = function () { if (finder) { finder.destroy(); finder = null; } };
  const pickPlace = function () {
    if (picker) picker.destroy();
    picker = workspacePicker(Object.assign(model.workspace(), { target: picking, onReady: function (/** @type {any} */ c) {
      const news = placed !== !!c;
      placed = !!c;
      place = c ? { orgId: c.orgId, wsId: c.wsId, name: c.name } : null;
      if (c) settled();
      if (news) { menu(); draw(); }
    } }));
  };
  /** Somebody who was let in finds the place here, in place of making an empty one beside it. */
  const findPlace = async function () {
    const organism = /** @type {any} */ (window).AIMEAT.organism;
    if (placed || finder || await organism.recall(model.app)) return;
    if (placed || finder) return;
    finder = placeFinder(invited, { model: model, found: function (at) {
      settled();
      organism.remember(model.app, { orgId: at.orgId, wsId: at.wsId }).then(pickPlace).catch(chosenBad);
    } });
  };
  const first = partsNow().find(function (x) { return ids.includes(x); }) || '';
  const guide = o.tour !== undefined || document.getElementById('aimeat-tour') ? undefined
    : tourOf({ model: model, title: o.title || model.app, pages: ids, open: open, page: function () { return page; }, words: { [PROJECTS]: 'tourProjects', [OVERVIEW]: 'tourOverview', [AI]: 'tourAi', [PEOPLE]: 'tourPeople' } });
  const intro = o.introduction === undefined ? introductionOf(model, o.title || model.app) : o.introduction;
  frame = shell(/** @type {any} */ (Object.assign({ nav: ids.length > 1 ? 'side' : undefined, navStyle: 'cards', title: model.app, helpMenu: true }, o, guide === undefined ? {} : { tour: guide }, {
    introduction: intro || undefined, projects: undefined,
    navItems: ids.length > 1 ? entries() : undefined, navValue: ids.includes(first) ? first : o.start || ids[0], pages: undefined, model: undefined, data: undefined,
    onReady: function (/** @type {any} */ session) {
      frame.main.append(host);
      if (hub) hub.read();
      if (team && !many) {
        if (!picker) pickPlace();
        findPlace().catch(chosenBad);
      }
      // The page stands at once; the project of the address is looked up behind it.
      if (many && !partsNow()[0]) fromAddress();
      follow();
      window.addEventListener('hashchange', moved);
      window.addEventListener('popstate', moved);
      if (o.onReady) o.onReady(session);
    },
  })));
  const offLang = i18n.onChange(function () {
    if (!page) return;
    menu();
    draw();
  });
  const offHub = hub ? hub.on(menu) : null;
  // The place one person had open is not the next person's; the choice itself starts over in the picker.
  const offPerson = onPersonChange(function (now) {
    place = null;
    placed = false;
    waiting = 0;
    views.clear();
    settled();
    menu();
    if (page) { if (many) follow(); else draw(); }
    if (now && team && !many) findPlace().catch(chosenBad);
  });

  return {
    app: frame, model: model, open: open, page: function () { return page; },
    destroy: function () {
      window.removeEventListener('hashchange', moved);
      window.removeEventListener('popstate', moved);
      offLang();
      leave();
      settled();
      if (picker) picker.destroy();
      if (offHub) offHub();
      offPerson();
      if (hub) hub.destroy();
      if (guide) guide.destroy();
      frame.destroy();
    },
  };
}
