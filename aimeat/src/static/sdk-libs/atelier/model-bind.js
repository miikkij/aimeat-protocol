/**
 * @file atelier/model-bind.js
 * @description How a component draws a collection of the app's data model (AIMEAT.data.model()): its
 *   fields by name with their labels and formats, the actions a record can have without any code of
 *   the app's, and what stands in the component's place while there is nothing to draw.
 *
 *   The kit still fetches nothing: the collection reads and stores, and the component follows it.
 *
 *   A FIELD IS NAMED, AND THE MODEL SAYS THE REST. `person: 'who'` takes its label, its format and its
 *   choices from the model, so a label or a type that changes there changes everywhere at once. An app
 *   may still give a whole binding (`{ from, label, show }`) or a function.
 *
 *   AN ACTION THAT CHANGES A RECORD IS DATA: `{ id: 'back', label: 'Returned', set: { state: 'back' } }`
 *   saves the change and offers Undo, which puts the earlier values back. 'edit' and 'remove' by name
 *   open the form and ask before a deletion.
 * @structure isCollection(v) · boundFields(col, fields) · autoFields(col) · boundActions(col, actions, openers) ·
 *   standIn(col, host, empty) · follow(col, fn)
 * @usage
 *   const fields = boundFields(loans, { title: 'thing', end: 'due' });
 * @version-history
 *   v0.79.0 — 2026-12-25 — What an action asks follows `when` with the values the action sets.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { emptyState, skeleton } from './state.js';
import { i18n, t } from './i18n.js';
import { refusal } from './members-shared.js';
import { tb } from './model-i18n.js';

/** Fields the date line, the bar and the mark count days from: these stay as stored. */
const DAY_PLACES = ['start', 'end'];
/** How many further fields a component shows when the app names none. */
const MORE_SHOWN = 3;

/** Whether a component's `from` is a collection of the data model. @param {any} v */
export function isCollection(v) {
  return !!v && typeof v === 'object' && typeof v.items === 'function' && typeof v.on === 'function' && !!v.fields;
}

/** @param {any} col @param {string} name @param {string} place @returns {boolean} */
function known(col, name, place) {
  if (col.fields[name]) return true;
  console.warn('aimeat-atelier: "' + place + '" asks for "' + name + '", which ' + col.name + ' does not have. It has: ' + Object.keys(col.fields).join(', '));
  return false;
}

/** One place's binding, filled in from the model. @param {any} col @param {any} field @param {string} place @returns {any} */
function boundField(col, field, place) {
  if (field == null || typeof field === 'function') return field;
  const b = typeof field === 'string' ? { from: field } : Object.assign({}, field);
  const from = b.from == null ? [] : [].concat(b.from);
  if (!from.length || !from.every(function (/** @type {string} */ n) { return known(col, n, place); })) return field;
  const first = from[0];
  if (b.label == null) b.label = function () { return col.fields[first].label; };
  if (place === 'picture') {
    if (!b.load && typeof col.pictureUrl === 'function') b.load = function (/** @type {any} */ v) { return col.pictureUrl(v); };
  } else if (!b.show && DAY_PLACES.indexOf(place) < 0) {
    b.show = function (/** @type {any} */ rec) {
      return from.map(function (/** @type {string} */ n) { return col.text(rec, n); }).filter(Boolean).join(', ');
    };
  }
  return b;
}

/** Which field goes where when the app names none: by type, in the order the model lists them. @param {any} col */
export function autoFields(col) {
  const names = Object.keys(col.fields);
  const used = [col.title];
  const take = function (/** @type {string[]} */ types) {
    const n = names.find(function (x) { return used.indexOf(x) < 0 && types.indexOf(col.fields[x].type) >= 0; });
    if (n) used.push(n);
    return n;
  };
  /** @type {any} */
  const out = { title: col.title };
  const put = function (/** @type {string} */ place, /** @type {string|undefined} */ name) { if (name) out[place] = name; };
  put('person', take(['person']));
  put('picture', take(['picture']));
  put('state', take(['choice']));
  // Two days are a span with an end that can pass; one day alone says nothing about being late.
  const day = take(['date']);
  const end = day && take(['date']);
  if (end) { put('start', day); put('end', end); } else put('when', day);
  put('note', take(['longtext']));
  out.more = names.filter(function (n) { return used.indexOf(n) < 0; }).slice(0, MORE_SHOWN);
  return out;
}

/** The records component's `fields`, from the names the app gave or from the types. @param {any} col @param {any} [fields] */
export function boundFields(col, fields) {
  const asked = fields && Object.keys(fields).length ? fields : autoFields(col);
  /** @type {any} */
  const out = {};
  Object.keys(asked).forEach(function (place) {
    out[place] = Array.isArray(asked[place])
      ? asked[place].map(function (/** @type {any} */ f) { return boundField(col, f, place); })
      : boundField(col, asked[place], place);
  });
  return out;
}

/** The earlier values of the fields an action changes; null empties one that held nothing. */
function earlier(/** @type {any} */ rec, /** @type {Record<string, any>} */ set) {
  /** @type {any} */
  const out = { id: rec.id };
  Object.keys(set).forEach(function (k) { out[k] = rec[k] === undefined ? null : rec[k]; });
  return out;
}

/** The app's own step on a record; for a kind the server keeps, its refusal comes back in the app's words. @param {any} col @param {() => any} step */
function ownStep(col, step) { return typeof col.run === 'function' ? col.run(step) : step(); }

/**
 * An action that asks something first: its `fields` in a dialog named after it, then `set` with what the
 * person answered, or `run(rec, values)`. It has happened when the dialog closes on an answer. `fields`,
 * `title` and `text` (a line above the form) take a function of the record too.
 * @param {any} col @param {any} a @param {(rec: any) => boolean} mine @param {(rec: any) => any} change @param {(rec: any, opts: any) => void} ask
 */
function askingAction(col, a, mine, change, ask) {
  const label = function (/** @type {any} */ rec) { return typeof a.label === 'function' ? String(a.label(rec)) : String(a.label || ''); };
  const own = function (/** @type {any} */ v, /** @type {any} */ rec) { return typeof v === 'function' ? v(rec) : v; };
  const names = function (/** @type {any} */ rec) { return own(a.fields, rec).flatMap(function (/** @type {any} */ f) { return typeof f === 'string' ? [f] : [f.name, f.to]; }).filter(function (/** @type {any} */ n) { return n && col.fields[n]; }); };
  const out = Object.assign({}, a, {
    feel: 'now', when: a.set ? mine : a.when,
    run: function (/** @type {any} */ rec) {
      return new Promise(function (resolve) {
        ask(rec, {
          title: own(a.title, rec) || label(rec), text: own(a.text, rec), submitLabel: a.submitLabel || label(rec),
          fields: own(a.fields, rec), prepare: a.prepare, sets: a.set ? Object.assign({}, rec, change(rec)) : {}, onClosed: resolve,
          onSubmit: function (/** @type {any} */ next) {
            const values = Object.assign({}, next);
            delete values.id;
            if (a.run) return ownStep(col, function () { return a.run(rec, values); });
            return col.save(Object.assign({}, change(rec), values, { id: rec.id }));
          },
        });
      });
    },
  });
  if (a.set && !a.undo) {
    out.undo = function (/** @type {any} */ rec) {
      const held = Object.assign({}, change(rec));
      names(rec).forEach(function (/** @type {string} */ n) { held[n] = null; });
      return col.save(earlier(rec, held));
    };
  }
  delete out.fields;
  return out;
}

/**
 * The actions in the shape records() runs. `openers` opens what this file does not draw.
 * @param {any} col
 * @param {any} actions  names ('edit', 'remove'), `{ id, label, set }`, `{ id, label, fields, run }`, `{ use: 'edit', … }`, whole actions, or a function of the record
 * @param {{ edit: (rec: any, opts: any) => void, open: (rec: any, opts: any) => void }} openers
 */
export function boundActions(col, actions, openers) {
  if (typeof actions === 'function') return function (/** @type {any} */ rec) { return /** @type {any[]} */ (boundActions(col, actions(rec) || [], openers)); };
  return (actions || []).filter(Boolean).map(function (/** @type {any} */ given) {
    const a = typeof given === 'string' ? { use: given } : given;
    const asked = a.when;
    const mine = function (/** @type {any} */ rec) { return col.owns(rec) && (!asked || asked(rec)); };
    if (a.use === 'edit') {
      return Object.assign({ id: 'edit', label: function () { return tb('edit'); }, tone: 'quiet' }, a, {
        feel: 'now', when: mine, run: function (/** @type {any} */ rec) { openers.edit(rec, a); },
      });
    }
    if (a.use === 'open') {
      return Object.assign({ id: 'open', label: function () { return tb('open'); }, tone: 'quiet' }, a, {
        feel: 'now', run: function (/** @type {any} */ rec) { openers.open(rec, a); },
      });
    }
    if (a.use === 'remove') {
      return Object.assign({
        id: 'remove', label: function () { return tb('remove'); }, tone: 'danger', feel: 'ask',
        ask: function (/** @type {any} */ rec) { return tb('removeAsk', { title: col.text(rec, col.title) }); },
        done: function () { return tb('removed'); },
        undo: function (/** @type {any} */ rec) { return col.save(rec); },
      }, a, {
        // A record others point at stays: without it they would lose the name they show.
        when: function (/** @type {any} */ rec) { return mine(rec) && !col.usedBy(rec).length; },
        run: function (/** @type {any} */ rec) { return col.removeUnused(rec); },
      });
    }
    if (a.use) { console.warn('aimeat-atelier: records has no action "' + a.use + '"; by name it has: edit, open, remove'); return a; }
    if (!a.set && !a.fields) return a.run ? Object.assign({}, a, { run: function (/** @type {any} */ rec) { return ownStep(col, function () { return a.run(rec); }); } }) : a;
    if (a.set && typeof a.set === 'object') Object.keys(a.set).forEach(function (n) { known(col, n, 'the action ' + a.id); });
    const change = function (/** @type {any} */ rec) { return typeof a.set === 'function' ? a.set(rec) : a.set; };
    if (a.fields) return askingAction(col, a, mine, change, openers.edit);
    return Object.assign({
      run: function (/** @type {any} */ rec) { return col.save(Object.assign({}, change(rec), { id: rec.id })); },
      undo: function (/** @type {any} */ rec) { return col.save(earlier(rec, change(rec))); },
    }, a, { when: mine });
  });
}

/** The sign-in button's work, when the page has the library. */
function signIn() {
  const auth = /** @type {any} */ (window).AIMEAT && /** @type {any} */ (window).AIMEAT.auth;
  if (!auth || typeof auth.signIn !== 'function') return null;
  return { label: t('signInAction'), onClick: function () {
    Promise.resolve(auth.signIn()).catch(function (/** @type {any} */ e) { console.debug('aimeat-atelier: sign-in closed', e); });
  } };
}

/**
 * What stands where the records would: the loading rows, the failure with Try again, the sign-in, the
 * missing workspace, or the app's own empty card.
 * @param {any} col @param {HTMLElement} host @param {any} [empty]  the app's `empty`
 * @returns {{ destroy: () => void }}
 */
export function standIn(col, host, empty) {
  if (col.state === 'idle' || col.state === 'loading') return skeleton({ target: host, rows: 3 });
  if (col.state === 'signedOut') return emptyState({ target: host, title: tb('signedOut'), action: signIn() });
  if (col.state === 'unset') return emptyState({ target: host, title: tb('unset'), hint: tb('unsetHint') });
  if (col.state === 'failed') {
    return emptyState({ target: host, tone: 'error', title: t('loadFailed'), hint: refusal(col.error) || t('loadFailedHint'),
      action: { label: t('retry'), onClick: function () { col.load(); } } });
  }
  const e = empty || {};
  return emptyState({ target: host, tone: 'quiet', title: e.title || t('empty'), hint: e.title ? e.hint : e.hint || t('emptyHint'), action: e.action || null });
}

/**
 * Draw again after every change of the records and of the language. `others` are further collections
 * whose records the app's own places read, such as the loans that say where a thing is.
 * @param {any} col @param {() => void} fn @param {any} [others] @returns {() => void}
 */
export function follow(col, fn, others) {
  const offs = [col].concat(others || []).map(function (c) { return c.on(fn); }).concat(i18n.onChange(fn));
  return function () { offs.forEach(function (off) { off(); }); };
}
