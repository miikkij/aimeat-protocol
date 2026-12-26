/**
 * @file atelier/saved-filters.js
 * @description One menu button beside the filters: the filters a person has kept, a new one, and a change
 *   of the one in use. The filter in use narrows the view that rows, a calendar and a chart share.
 *
 *   A FILTER NEED NOT BE KEPT. A person who wants an answer once builds the conditions and uses them; a name
 *   is asked only for a filter that is saved.
 *
 *   WHERE THEY ARE KEPT. Without `store`, in the signed-in person's own memory, one record per kind
 *   (`<app>.filters.<kind>`), written one filter at a time as a kind stored as "mine" is, so two open tabs do
 *   not write over each other. A kind of the model may hold them instead, with a text field for the name and
 *   a longtext field for the conditions, which are stored as JSON text because no field type holds an object.
 *
 *   A SAVE THAT FAILS TAKES NOTHING AWAY: the filter stays in use and the person is told that it is not kept.
 *
 *   A FILTER IN USE IS THE PERSON'S, kept or not: when another person, or nobody, is signed in, none is in use.
 *
 *   A CONDITION WHOSE FIELD IS GONE is left out of the matching and named beside the button, so records are
 *   not hidden by something nobody can see.
 * @parts savedFilters root · button · name · note · editor · name-field · share · problem
 * @use savedFilters search · pick
 * @fork savedFilters Do not: give `store` to keep the filters elsewhere. For a list of your own, call use() with an id or a set.
 * @structure personStore · kindStore · savedFilters(spec) → { el, view, value, use, set, destroy }
 * @usage
 *   const seen = model.loan.view();
 *   AIMEAT.atelier.savedFilters({ target: '#find', from: seen });
 *   AIMEAT.atelier.records({ target: '#loans', from: seen });
 * @version-history
 *   v0.84.0 — 2026-12-26 — The filter one person uses does not stay for the next (security review portion 84).
 *   v0.83.0 — 2026-12-25 — Initial.
 */
import { el, resolve, uid } from './dom.js';
import { partEl } from './parts-model.js';
import { menu } from './menu.js';
import { dialog, confirm } from './dialog.js';
import { toast } from './parts-ui.js';
import { toggle } from './controls.js';
import { follow, isCollection } from './model-bind.js';
import { conditionEditor, readerOf, ruleFields } from './condition-editor.js';
import { tc } from './condition-editor-i18n.js';
import { cleaned, matches } from '../_core/rule-set.js';
import { id as newId } from '../_core/id.js';
import { onAccountChange, onPersonChange } from '../_core/account-change.js';
import { mineStore } from '../data/model-stores.js';

/** The name this part narrows the view under. */
const NARROW = 'saved';

/**
 * @typedef {object} SavedFilter
 * @property {string|null} id  null for one that is not kept
 * @property {string} name
 * @property {import('../_core/rule-set.js').RuleSet} rules
 * @property {boolean} [shared]  others see it too
 * @property {boolean} [mine]  false when this person may use it and not change it
 */

/**
 * @typedef {object} FilterStore
 * @property {() => Promise<SavedFilter[]|null>|SavedFilter[]|null} list  null while it is not known yet
 * @property {(filter: SavedFilter) => any} save  a new one comes with an id; an answer with an id takes its place
 * @property {(id: string) => any} remove
 * @property {(fn: () => void) => (() => void)|void} [on]  calls `fn` when the list has changed
 * @property {boolean} [shares]  false when the store cannot show a filter to others
 */

const textOf = (/** @type {unknown} */ e) => (e instanceof Error ? e.message : String(e || ''));

/** @param {any} raw @param {string} name @returns {import('../_core/rule-set.js').RuleSet} */
function setOf(raw, name) {
  let set = raw;
  if (typeof raw === 'string' && raw) {
    try { set = JSON.parse(raw); } catch (e) { console.warn('aimeat-atelier: the conditions of the saved filter "' + name + '" are not JSON:', textOf(e)); set = null; }
  }
  return { join: set && set.join === 'or' ? 'or' : 'and', rules: set && Array.isArray(set.rules) ? set.rules : [] };
}

/** The filters in the person's own memory. @param {any} view @returns {FilterStore} */
function personStore(view) {
  const ns = function () { return /** @type {any} */ (window).AIMEAT || {}; };
  // The library is looked up at each call, as the model does, so the page may load it after this one.
  const data = /** @type {any} */ ({
    getEntry: function (/** @type {any[]} */ ...a) { return ns().data.getEntry(...a); },
    patch: function (/** @type {any[]} */ ...a) { return ns().data.patch(...a); },
  });
  const store = mineStore(data, view.model.app, 'filters.' + view.name);
  return {
    shares: false,
    list: async function () {
      if (!view.model.signedIn()) return [];
      return (await store.list()).map(function (r) { return { id: String(r.id), name: String(r.name || ''), rules: setOf(r.rules, r.name), mine: true }; });
    },
    save: async function (f) {
      if (!view.model.signedIn()) throw new Error(tc('signIn'));
      const kept = { name: f.name, rules: f.rules };
      await store.save(String(f.id), kept, kept, false);
    },
    remove: function (id) { return store.remove(id, null); },
    on: function (fn) { return onAccountChange(fn); },
  };
}

/** The filters as records of a kind of the model. @param {any} col @param {any} conf @returns {FilterStore} */
function kindStore(col, conf) {
  const name = conf.nameField || 'name';
  const rules = conf.rulesField || 'rules';
  const share = conf.sharedField || 'shared';
  [name, rules].forEach(function (f) { if (!col.fields[f]) throw new Error('savedFilters: ' + col.name + ' has no field "' + f + '" to keep a filter in. Name the fields with `nameField` and `rulesField`.'); });
  const hasShare = !!col.fields[share];
  const own = col.raw.store === 'mine';
  return {
    shares: hasShare,
    list: async function () {
      if (col.state === 'idle' || col.state === 'loading') await col.load();
      if (col.state === 'failed') throw col.error;
      if (col.state !== 'ready') return [];
      return col.items().map(function (/** @type {any} */ r) {
        const mine = col.owns(r);
        // Where others read the same records, a filter without a mark of its own is seen by them.
        return { id: String(r.id), name: String(r[name] || ''), rules: setOf(r[rules], r[name]), mine: mine, shared: hasShare ? !!r[share] || !mine : !own && !(col.raw.store === 'public' && mine) };
      });
    },
    save: function (f) { return col.save(Object.assign({ id: f.id, [name]: f.name, [rules]: JSON.stringify(f.rules) }, hasShare ? { [share]: !!f.shared } : null)); },
    remove: function (id) { return col.remove(id); },
    on: function (fn) { return col.on(fn); },
  };
}

/**
 * @param {{
 *   target?: string|Element, from: any, fields?: Parameters<typeof ruleFields>[1], store?: FilterStore|any,
 *   nameField?: string, rulesField?: string, sharedField?: string, canShare?: boolean,
 *   allow?: string[]|Record<string, string[]>, onChange?: (filter: (SavedFilter & { saved: boolean })|null, view: any) => void, look?: string,
 * }} spec  `from` is a view of a collection, or a collection, and then the view this makes is `.view` of the
 *   answer. `fields` and `allow` go to the editor. `store` is a FilterStore or a collection of the model,
 *   whose fields `nameField`, `rulesField` and `sharedField` name when they are not name, rules and shared.
 *   `canShare` lets the person show a filter to others, where the store can
 */
export function savedFilters(spec) {
  const conf = /** @type {any} */ (Object.assign({}, spec));
  const view = typeof conf.from.narrow === 'function' ? conf.from : conf.from.view();
  const root = partEl('div', 'ak-root ak-saved', 'root', { 'data-ak-data': view.name });
  if (conf.look) root.setAttribute('data-ak-look', conf.look);
  const name = partEl('span', 'ak-saved__name', 'name');
  const button = partEl('button', 'ak-btn ak-saved__button', 'button', { type: 'button', 'data-ak-noguard': true });
  button.append(name, el('span', { class: 'ak-saved__mark', 'aria-hidden': 'true' }));
  const note = partEl('p', 'ak-saved__note', 'note', { role: 'status' });
  root.append(button, note);
  if (conf.target) resolve(conf.target).appendChild(root);

  /** @type {FilterStore} */
  let store;
  /** @type {(() => void)|void} */
  let offStore;
  /** @type {SavedFilter[]} */
  let list = [];
  let listed = false;
  /** @type {string} what went wrong in the last read */
  let unread = '';
  /** @type {(SavedFilter & { saved: boolean })|null} */
  let current = null;
  /** @type {string|null} an id asked for before the list was read */
  let wanted = null;
  let reads = 0;
  /** One more each time a person leaves: what they were still saving or deleting is not the next one's. */
  let people = 0;
  let gone = false;
  /** @type {ReturnType<typeof dialog>|null} */
  let open = null;

  const known = function () { return ruleFields(view, conf.fields).known; };
  /** The names of the fields a filter asks about that are not there. @param {SavedFilter} f @param {Map<string, any>} fields */
  const missing = function (f, fields) {
    return Array.from(new Set(f.rules.rules.filter(function (r) { return r && !fields.has(r.field); }).map(function (r) { return String(r.field); })));
  };

  /** Asked of every record, so what does not change between them is read once per change of the model. @param {SavedFilter} f */
  function keeps(f) {
    /** @type {any} */
    let of = null;
    /** @type {any} */
    let set = null;
    /** @type {any} */
    let read = null;
    return function (/** @type {any} */ rec) {
      if (of !== view.fields) {
        of = view.fields;
        const fields = known();
        set = cleaned(f.rules, fields);
        read = readerOf(fields);
      }
      return matches(set, read(rec));
    };
  }

  /** @param {(SavedFilter & { saved: boolean })|null} next */
  function apply(next) {
    wanted = null;
    if (!next && !current) return;
    current = next;
    view.narrow(NARROW, next ? keeps(next) : null);
    paint();
    if (conf.onChange) conf.onChange(value(), view);
  }

  function value() {
    return current ? { id: current.id, name: current.name, rules: current.rules, shared: !!current.shared, saved: current.saved } : null;
  }

  function items() {
    const fields = known();
    const row = function (/** @type {SavedFilter} */ f) {
      const lost = missing(f, fields);
      const says = [];
      if (current && current.id === f.id) says.push('✓ ' + tc('inUse'));
      if (f.shared) says.push(tc('shared'));
      if (lost.length) says.push(tc('goneShort', { names: lost.join(', ') }));
      return { id: 'use:' + f.id, label: f.name || tc('unnamed'), hint: says.join(' · ') };
    };
    /** @type {any[]} */
    const out = list.filter(function (f) { return !f.shared; }).map(row);
    const shared = list.filter(function (f) { return f.shared; }).map(row);
    if (out.length && shared.length) out.push('-');
    out.push(...shared);
    if (unread) out.push({ id: 'unread', label: tc('notRead'), disabled: true });
    if (out.length) out.push('-');
    out.push({ id: 'new', label: tc('new') });
    if (current) {
      out.push({ id: 'edit', label: tc('edit') }, { id: 'off', label: tc('off') });
      if (current.id && current.mine !== false && list.some(function (f) { return !!current && f.id === current.id; })) out.push('-', { id: 'delete', label: tc('delete'), danger: true });
    }
    return out;
  }

  let said = '';
  function paint() {
    if (gone) return;
    const label = current ? current.name || tc('unnamed') : tc('saved');
    name.textContent = label;
    if (current) button.setAttribute('aria-label', tc('saved') + ': ' + label); else button.removeAttribute('aria-label');
    root.toggleAttribute('data-ak-on', !!current);
    const lost = current ? missing(current, known()) : [];
    note.textContent = lost.length ? tc('gone', { names: lost.join(', ') }) : '';
    note.hidden = !lost.length;
    const now = items();
    // An open menu is drawn again by set(), so it is told only of what is new.
    if (JSON.stringify(now) !== said) { said = JSON.stringify(now); picker.set({ items: now }); }
  }

  /** Read the kept filters; only the newest read counts. */
  async function refresh() {
    const mine = ++reads;
    /** @type {SavedFilter[]|null} */
    let found = null;
    let wrong = '';
    try { found = await store.list(); } catch (e) {
      wrong = textOf(e) || tc('notRead');
      console.warn('aimeat-atelier: the saved filters of "' + view.name + '" could not be read:', e);
    }
    if (gone || mine !== reads) return;
    unread = wrong;
    if (!found) { paint(); return; }
    list = found.map(function (f) { return Object.assign({}, f, { id: String(f.id), rules: setOf(f.rules, f.name) }); });
    listed = true;
    if (wanted !== null) { use(wanted); return; }
    if (current && current.saved) {
      const at = list.find(function (f) { return !!current && f.id === current.id; });
      // Deleted elsewhere: the person still sees the records it left, so it stays in use, not kept.
      if (!at) current = Object.assign({}, current, { id: null, saved: false, mine: true, shared: false });
      else if (JSON.stringify([at.name, at.rules]) !== JSON.stringify([current.name, current.rules])) { apply(Object.assign({}, at, { saved: true })); return; }
    }
    paint();
  }

  /** Use a filter and keep it. @param {SavedFilter} f */
  async function keep(f) {
    const mine = Object.assign({}, f, { id: f.id || newId(), mine: true, saved: false });
    const by = people;
    apply(mine);
    try {
      const stored = await store.save({ id: mine.id, name: mine.name, rules: mine.rules, shared: !!mine.shared, mine: true });
      if (gone || by !== people) return;
      const kept = Object.assign({}, mine, { id: String((stored && stored.id) || mine.id), saved: true });
      const at = list.findIndex(function (x) { return x.id === mine.id; });
      list = at < 0 ? list.concat(kept) : list.map(function (x, i) { return i === at ? kept : x; });
      if (current === mine) current = kept;
      paint();
      refresh();
    } catch (e) {
      console.warn('aimeat-atelier: the filter "' + mine.name + '" was not saved:', e);
      if (!gone && by === people) toast({ title: tc('notKept'), sub: textOf(e), tone: 'err' });
    }
  }

  /** The dialog of a new filter, or of the one in use. @param {(SavedFilter & { saved: boolean })|null} f */
  function edit(f) {
    /** @type {any} */
    let editor = null;
    /** @type {any} */
    let share = null;
    const nameId = uid('ak-saved-name');
    const saidId = uid('ak-saved-said');
    const problem = partEl('p', 'ak-form__error', 'problem', { id: saidId, role: 'alert' });
    problem.hidden = true;
    const field = /** @type {HTMLInputElement} */ (partEl('input', 'ak-input ak-saved__field', 'name-field', { id: nameId, type: 'text', maxlength: 120, autocomplete: 'off', 'aria-describedby': saidId }));
    field.value = f ? f.name : '';
    const wrong = function (/** @type {string} */ text) { problem.textContent = text; problem.hidden = !text; };
    field.addEventListener('input', function () { wrong(''); field.removeAttribute('aria-invalid'); });

    /** The conditions when they are finished, else null with the reason on the screen. */
    const ready = function () {
      wrong('');
      if (editor.check()) return null;
      const set = editor.value();
      if (!set.rules.length) { wrong(tc('ruleNeeded')); return null; }
      return set;
    };
    // A filter of somebody else is not changed: what is made of it is this person's own.
    const own = !!f && f.mine !== false;
    let done = false;
    const box = dialog({
      title: f ? tc('editTitle') : tc('new'), size: 'wide',
      body: function (host) {
        const place = partEl('div', 'ak-saved__editor', 'editor');
        host.appendChild(place);
        // A new filter opens with its first condition ready to fill in.
        const first = ruleFields(view, conf.fields).offered[0];
        editor = conditionEditor({ target: place, from: view, fields: conf.fields, allow: conf.allow, value: f ? f.rules : null, onChange: function () { wrong(''); } });
        if (!f && first) /** @type {HTMLElement} */ (editor.el.querySelector('[data-ak-part="add"]')).click();
        host.append(
          el('label', { class: 'ak-form__label', for: nameId }, tc('name')), field,
          el('p', { class: 'ak-form__hint' }, tc('nameHint')),
        );
        if (conf.canShare && store.shares !== false) {
          share = toggle({ target: host, label: tc('share'), checked: own && !!f && !!f.shared });
          share.el.setAttribute('data-ak-part', 'share');
        }
        host.appendChild(problem);
      },
      actions: [
        { id: 'use', label: tc('use'), tone: 'ghost', run: function () {
          const set = !done && ready();
          if (!set) return false;
          done = true;
          apply({ id: null, name: field.value.trim(), rules: set, mine: true, saved: false });
          return true;
        } },
        { id: 'save', label: tc('save'), tone: 'primary', run: function () {
          const set = !done && ready();
          if (!set) return false;
          const called = field.value.trim();
          if (!called) {
            wrong(tc('nameNeeded'));
            field.setAttribute('aria-invalid', 'true');
            field.focus();
            return false;
          }
          done = true;
          // The filter is in use at once; keep() says it when the store refuses.
          keep({ id: own && f ? f.id : null, name: called, rules: set, shared: share ? share.value() : own && !!f && !!f.shared });
          return true;
        } },
      ],
      onClose: function () {
        editor.destroy();
        if (share) share.destroy();
        if (open === box) open = null;
      },
    });
    open = box;
  }

  async function removeCurrent() {
    const f = current;
    if (!f || !f.id) return;
    const by = people;
    const yes = await confirm({ title: tc('deleteAsk', { name: f.name || tc('unnamed') }), text: f.shared ? tc('deleteShared') : undefined, confirmLabel: tc('delete'), tone: 'danger' });
    if (!yes || gone || by !== people) return;
    try {
      await store.remove(f.id);
    } catch (e) {
      console.warn('aimeat-atelier: the filter "' + f.name + '" was not deleted:', e);
      if (!gone && by === people) toast({ title: tc('notDeleted'), sub: textOf(e), tone: 'err' });
      return;
    }
    if (gone || by !== people) return;
    list = list.filter(function (x) { return x.id !== f.id; });
    // The store may have told of the deletion already, and then the filter in use has lost its id.
    if (current && (current.id === f.id || (current.id === null && current.rules === f.rules))) apply(null); else paint();
    refresh();
  }

  /** Use a kept filter by its id, a set of conditions, or a filter `{ name, rules }`; null uses none. @param {any} which */
  function use(which) {
    if (which == null) { apply(null); return; }
    if (typeof which === 'object') {
      const bare = Array.isArray(which.rules);
      apply({ id: null, name: String(which.name || ''), rules: setOf(bare ? which : which.rules, which.name), mine: true, saved: false });
      return;
    }
    const f = list.find(function (x) { return x.id === String(which); });
    if (f) { apply(Object.assign({}, f, { saved: true })); return; }
    if (!listed) { wanted = String(which); return; }
    wanted = null;
    console.warn('aimeat-atelier: there is no saved filter "' + which + '" for ' + view.name);
    paint();
  }

  const picker = menu({
    anchor: button, items: [], label: tc('saved'),
    onPick: function (id) {
      if (id === 'new') edit(null);
      else if (id === 'edit') edit(current);
      else if (id === 'off') apply(null);
      else if (id === 'delete') removeCurrent();
      else if (id.indexOf('use:') === 0) use(id.slice(4));
    },
  });

  function connect() {
    if (offStore) offStore();
    store = !conf.store ? personStore(view) : isCollection(conf.store) ? kindStore(conf.store, conf) : conf.store;
    if (conf.canShare && store.shares === false) console.warn('aimeat-atelier: savedFilters cannot share the filters of "' + view.name + '" where they are kept. Give `store`: a kind the others read, with a yes-or-no field "shared".');
    offStore = store.on ? store.on(function () { refresh(); }) : undefined;
    refresh();
  }

  const offClear = view.onClear(function () {
    wanted = null;
    if (!current) return;
    current = null;
    paint();
    if (conf.onChange) conf.onChange(null, view);
  });
  const off = follow(view, paint);
  connect();
  paint();
  const offPerson = onPersonChange(function (_next, left) {
    // Where nobody was signed in the page has just opened: what the app asked for, or a visitor built, stays.
    if (!left) return;
    people++;
    if (open) open.destroy();
    list = [];
    listed = false;
    wanted = null;
    apply(null);
    paint();
    // The person's own memory is read on every account event already; another store may not hear of one.
    if (conf.store) refresh();
  });

  return {
    el: root,
    /** What the components of the page take as `from`. */
    view: view,
    /** The filter in use, `saved` false when it is not kept, or null. */
    value: value,
    use: use,
    /** Any part of the spec but `from`. @param {Record<string, any>} patch */
    set: function (/** @type {Record<string, any>} */ patch) {
      Object.assign(conf, patch || {});
      if (patch && 'store' in patch) { list = []; listed = false; connect(); }
      // What the app counts itself may have changed, so the records are asked again.
      if (patch && 'fields' in patch && current) view.narrow(NARROW, keeps(current));
      paint();
    },
    destroy: function () {
      gone = true;
      off();
      offClear();
      offPerson();
      if (offStore) offStore();
      if (open) open.destroy();
      picker.destroy();
      // Nothing on the page would say any more that the records are narrowed.
      if (current) view.narrow(NARROW, null);
      root.remove();
    },
  };
}
