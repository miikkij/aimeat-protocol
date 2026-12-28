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
 *
 *   THE CHOSEN RECORD IS THE VIEW'S. A press with onPick: 'select' chooses the record in the view the
 *   components share; each marks it, and a part of one record without an `id` shows it.
 * @structure isCollection(v) · boundFields(col, fields) · autoFields(col) · boundActions(col, actions, openers) ·
 *   chosenId(col) · pick(col, rec) · aimed(conf) · markChosen(node, on)
 * @usage
 *   const fields = boundFields(loans, { title: 'thing', end: 'due' });
 * @version-history
 *   v0.86.1 — 2026-12-28 — A step that asks fields stores only the ones the person changed, and its Undo puts back only those.
 *   v0.86.0 — 2026-12-28 — A step says its name when it is saved, so of two who take it one is refused. 'acts': the actions of the app's server code that the model gives a button. The texts of an
 *     action may be one per language.
 *   v0.83.1 — 2026-12-26 — What an action asks is saved as a change of the record it stands on (`{ change: true }`).
 *   v0.84.0 — 2026-12-26 — A place takes one field of an object by `cash.date`; Undo puts back one language or one value of an object.
 *   v0.83.0 — 2026-12-25 — A step that the app's server code refuses for a missing field opens a form for it and is then taken.
 *   v0.82.0 — 2026-12-25 — An action's `when` is a function, a condition's name or `{ field: value }`, as everywhere else; a
 *     place knows the type of its field.
 *   v0.81.0 — 2026-12-25 — 'accept', 'edit' and 'reject' for what is proposed and 'check' for what an AI wrote; the
 *     record chosen in a view (pick, chosenId, aimed, markChosen). standIn() and follow() moved to model-states.js.
 *   v0.80.0 — 2026-12-25 — 'moves' expands to the steps the model declares; a state place takes conditions
 *     and wears the tone the model gives it; the days to an end day are counted only while the
 *     condition that reads that day can still hold; toneBy() for every part that colours a record; a filter that
 *     leaves nothing says so and clears.
 *   v0.79.0 — 2026-12-25 — What an action asks follows `when` with the values the action sets.
 *   v0.78.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { holds } from '../_core/condition.js';
import { tb } from './model-i18n.js';
import { fieldAt, valueAt, words } from '../data/model-fields.js';
import { backTo } from '../data/model-types.js';

export { standIn, follow, cover } from './model-states.js';

/** Fields the date line, the bar and the mark count days from: these stay as stored. */
const DAY_PLACES = ['start', 'end'];
/** How many further fields a component shows when the app names none. */
const MORE_SHOWN = 3;

/** Whether a component's `from` is a collection of the data model. @param {any} v */
export function isCollection(v) {
  return !!v && typeof v === 'object' && typeof v.items === 'function' && typeof v.on === 'function' && !!v.fields;
}

/** The id of the record chosen in a view, or '' for none and for a collection that is no view. @param {any} col @returns {string} */
export function chosenId(col) {
  const rec = col && typeof col.select === 'function' ? col.selected : null;
  return rec ? String(rec.id) : '';
}

/** What a press with 'select' does. @param {any} col @param {any} rec */
export function pick(col, rec) {
  if (col && typeof col.select === 'function') { col.select(rec); return; }
  console.warn('aimeat-atelier: \'select\' needs a view that the components share: const seen = model.' + (col ? col.name : 'kind') + '.view(), and from: seen in each');
}

/** Which record a part of one record shows: its `id`, else the one chosen in the view. @param {any} conf @returns {string|null} */
export function aimed(conf) {
  if (conf.id != null && conf.id !== 'selected') return conf.id;
  return chosenId(conf.from) || null;
}

/** Mark a drawn record as the chosen one, for the eye and for a screen reader. @param {Element} node @param {boolean} on */
export function markChosen(node, on) {
  node.toggleAttribute('data-ak-chosen', on);
  if (on) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current');
}

/** Whether an AI or an agent wrote the record or was the last to change it. @param {any} rec */
export function byMachine(rec) {
  const o = rec && rec.origin;
  return !!o && ((!!o.by && o.by !== 'person') || (!!o.changed && o.changed.by !== 'person'));
}

/** @param {any} col @param {string} name @param {string} place @returns {boolean} */
function known(col, name, place) {
  if (fieldAt(col.fields, name)) return true;
  console.warn('aimeat-atelier: "' + place + '" asks for "' + name + '", which ' + col.name + ' does not have. It has: ' + Object.keys(col.fields).join(', '));
  return false;
}

/** The tones a part of the kit draws. */
const TONES = ['ok', 'warn', 'err', 'accent', 'quiet'];

/**
 * The tone of a record: the app's own function, one tone for all, or what the model says of the named
 * conditions and fields. Left out, it is the first condition that holds, then the choice's own tone.
 * @param {any} col @param {any} tone @param {string} [fallback] @returns {(rec: any) => string}
 */
export function toneBy(col, tone, fallback) {
  const other = fallback || 'accent';
  if (typeof tone === 'function') return function (rec) { return tone(rec) || other; };
  if (typeof tone === 'string' && TONES.indexOf(tone) >= 0) return function () { return tone; };
  if (typeof col.sign !== 'function') return function () { return other; };
  return function (rec) { const s = col.sign(rec, tone || undefined); return (s && s.tone) || other; };
}

/** A state place: a field, a condition, or several of which the first that applies is shown. @param {any} col @param {any} field */
function boundState(col, field) {
  const names = typeof field === 'string' ? [field] : field;
  if (!Array.isArray(names) || !names.every(function (n) { return typeof n === 'string'; }) || typeof col.sign !== 'function') return null;
  const conditions = col.conditions || [];
  const only = names.length === 1 && fieldAt(col.fields, names[0]);
  // One plain field stays a named field, so its label heads the table's column and uses() answers its name.
  if (only) return Object.assign(boundField(col, names[0], 'state-field'), { tone: function (/** @type {any} */ rec) { const s = col.sign(rec, names); return s && s.tone; } });
  const right = names.every(function (/** @type {string} */ n) { return conditions.some(function (/** @type {any} */ c) { return c.id === n; }) || known(col, n, 'state'); });
  if (!right) return null;
  const first = names.find(function (/** @type {string} */ n) { return fieldAt(col.fields, n); });
  return {
    label: first ? function () { return /** @type {any} */ (fieldAt(col.fields, first)).label; } : null,
    show: function (/** @type {any} */ rec) { const s = col.sign(rec, names); return s ? s.text : ''; },
    tone: function (/** @type {any} */ rec) { const s = col.sign(rec, names); return s && s.tone; },
  };
}

/** One place's binding, filled in from the model. @param {any} col @param {any} field @param {string} place @returns {any} */
function boundField(col, field, place) {
  if (field == null || typeof field === 'function') return field;
  const b = typeof field === 'string' ? { from: field } : Object.assign({}, field);
  const from = b.from == null ? [] : [].concat(b.from);
  if (!from.length || !from.every(function (/** @type {string} */ n) { return known(col, n, place); })) return field;
  const first = from[0];
  const def = function () { return /** @type {any} */ (fieldAt(col.fields, first)); };
  if (b.label == null) b.label = function () { return def().label; };
  if (b.type == null && from.length === 1) b.type = def().type;
  if (place === 'picture') {
    if (!b.load && typeof col.pictureUrl === 'function') b.load = function (/** @type {any} */ v) { return col.pictureUrl(v); };
  } else if (!b.show && DAY_PLACES.indexOf(place) < 0) {
    b.show = function (/** @type {any} */ rec) {
      return from.map(function (/** @type {string} */ n) { return col.text(rec, n); }).filter(Boolean).join(', ');
    };
  }
  if (place === 'end' && from.length === 1) b.runs = runsBy(col, first);
  return b;
}

/**
 * Whether a record's end day still counts. A condition such as "late" is { state: 'out', due: { before:
 * 'today' } }: once the rest of it does not hold (the thing is back), the day is only a day. Without such
 * a condition the model says nothing, and every end day counts.
 * @param {any} col @param {string} field @returns {((rec: any) => boolean)|undefined}
 */
function runsBy(col, field) {
  const rests = (col.conditions || []).filter(function (/** @type {any} */ c) {
    const r = c.when && typeof c.when === 'object' && c.when[field];
    return r && typeof r === 'object' && r.before !== undefined;
  }).map(function (/** @type {any} */ c) { const rest = Object.assign({}, c.when); delete rest[field]; return rest; });
  return rests.length ? function (rec) { return rests.some(function (/** @type {any} */ rest) { return holds(rest, rec); }); } : undefined;
}

/** Which field goes where when the app names none: by type, in the order the model lists them. @param {any} col */
export function autoFields(col) {
  const names = Object.keys(col.fields);
  const used = [col.title];
  const take = function (/** @type {string[]} */ types) {
    const n = names.find(function (x) { return used.indexOf(x) < 0 && types.indexOf(col.fields[x].type) >= 0 && !col.fields[x].many; });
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
  // A document's text and a list of lines belong to the opened view, not to a row.
  out.more = names.filter(function (n) { return used.indexOf(n) < 0 && ['markdown', 'lines'].indexOf(col.fields[n].type) < 0; }).slice(0, MORE_SHOWN);
  return out;
}

/** The records component's `fields`, from the names the app gave or from the types. @param {any} col @param {any} [fields] */
export function boundFields(col, fields) {
  const asked = fields && Object.keys(fields).length ? fields : autoFields(col);
  /** @type {any} */
  const out = {};
  Object.keys(asked).forEach(function (place) {
    const state = place === 'state' ? boundState(col, asked[place]) : null;
    if (state) { out[place] = state; return; }
    out[place] = Array.isArray(asked[place])
      ? asked[place].map(function (/** @type {any} */ f) { return boundField(col, f, place); })
      : boundField(col, asked[place], place);
  });
  return out;
}

/** The earlier values of the fields an action changes; null empties one that held nothing. */
function earlier(/** @type {any} */ col, /** @type {any} */ rec, /** @type {Record<string, any>} */ set) {
  /** @type {any} */
  const out = { id: rec.id };
  Object.keys(set).forEach(function (k) { out[k] = backTo(fieldAt(col.fields, k) || undefined, valueAt(rec, k)); });
  return out;
}

/** What a save says of the step it takes, so a step that somebody else took first is refused. @param {any} a  the action */
function takes(a) { return a.move ? { change: true, step: a.move.id } : undefined; }

/**
 * What a step stores of a form: its own values and what the person changed in the form. A field they left as it was
 * is not stored, because somebody else may have written in it while the form was open.
 * @param {any} set  the step's own values @param {any} values  everything the form holds @param {any} [how]  as boundForm() gives it
 */
function answered(set, values, how) {
  /** @type {any} */
  const out = Object.assign({}, set);
  Object.keys(values).forEach(function (n) { if (n !== 'id' && (n in set || !how || !how.changed || n in how.changed)) out[n] = how && how.changed && n in how.changed ? how.changed[n] : values[n]; });
  return out;
}

/** Who says what about a save from a form: the step, and what the person saw of the fields they wrote in. @param {any} by @param {any} [how] */
function withSeen(by, how) {
  return how && how.seen ? Object.assign({}, by, { seen: how.seen, typed: Object.keys(how.changed || {}) }) : by;
}

/**
 * Store what a step changes. When the app's server code refuses and names the fields it still needs (`ask`),
 * they are asked in a form with its sentence above them, and the step is stored with the answers.
 * @param {any} col @param {any} rec @param {any} values @param {string} label @param {(rec: any, opts: any) => void} ask @param {(names: string[]) => void} also
 * @param {any} by  as takes() gives it
 */
function saveStep(col, rec, values, label, ask, also, by) {
  return Promise.resolve(col.save(Object.assign({}, values, { id: rec.id }), by)).catch(function (e) {
    const more = ((e && e.ask) || []).filter(function (/** @type {string} */ n) { return col.fields[n]; });
    if (!more.length) throw e;
    return new Promise(function (resolve) {
      ask(rec, {
        title: label, text: e.message, submitLabel: label, fields: more, sets: Object.assign({}, rec, values), onClosed: resolve,
        onSubmit: function (/** @type {any} */ next, /** @type {any} */ _held, /** @type {any} */ how) { also(more); return col.save(Object.assign(answered(values, next, how), { id: rec.id }), withSeen(by, how)); },
      });
    });
  });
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
  /** @type {Map<string, string[]>} the fields a person changed at the last taking, for its Undo */
  const wrote = new Map();
  const out = Object.assign({}, a, {
    feel: 'now', when: a.set ? mine : a.when,
    run: function (/** @type {any} */ rec) {
      return new Promise(function (resolve) {
        ask(rec, {
          title: own(a.title, rec) || label(rec), text: own(a.text, rec), submitLabel: a.submitLabel || label(rec),
          fields: own(a.fields, rec), prepare: a.prepare, sets: a.set ? Object.assign({}, rec, change(rec)) : {}, onClosed: resolve,
          onSubmit: function (/** @type {any} */ next, /** @type {any} */ _held, /** @type {any} */ how) {
            const values = Object.assign({}, next);
            delete values.id;
            // What the model declares reads the records again and words its refusal itself.
            if (a.own) return a.run(rec, values);
            if (a.run) return ownStep(col, function () { return a.run(rec, values); });
            const set = change(rec);
            if (how && how.changed) wrote.set(String(rec.id), Object.keys(how.changed));
            return col.save(Object.assign(answered(set, values, how), { id: rec.id }), withSeen(takes(a) || { change: true }, how));
          },
        });
      });
    },
  });
  if (a.set && !a.undo) {
    out.undo = function (/** @type {any} */ rec) {
      const held = Object.assign({}, change(rec));
      const changed = wrote.get(String(rec.id));
      names(rec).forEach(function (/** @type {string} */ n) { if (!changed || changed.indexOf(n) >= 0) held[n] = null; });
      return col.save(earlier(col, rec, held));
    };
  }
  delete out.fields;
  return out;
}

/**
 * The actions of the app's server code that the model gives a button (data/model-acts.js). One that asks
 * something opens its form first, with the fields of the kind asked as the kind has them.
 * @param {any} col @param {any} a  'acts', or `{ use: 'acts', only }`
 */
function serverActions(col, a) {
  return (typeof col.acts === 'function' ? col.acts() : []).filter(function (/** @type {any} */ x) { return !x.alone && (!a.only || a.only.indexOf(x.id) >= 0); }).map(function (/** @type {any} */ x) {
    return Object.assign({ id: x.id, label: x.label, tone: x.tone || 'quiet', done: x.done, own: true, text: x.text,
      when: function (/** @type {any} */ rec) { return (!a.when || a.when(rec)) && col.acts(rec).some(function (/** @type {any} */ y) { return y.id === x.id; }); },
      run: function (/** @type {any} */ rec, /** @type {any} */ values) { return col.act(x.id, rec, values); },
    }, x.ask.length ? { fields: x.ask } : {});
  });
}

/** The steps of the model as actions: each stands on the records that can take it. @param {any} col @param {any} a  'moves', or `{ use: 'moves', only, run }` */
function moveActions(col, a) {
  return col.moves().filter(function (/** @type {any} */ m) { return !a.only || a.only.indexOf(m.id) >= 0; }).map(function (/** @type {any} */ m) {
    /** @type {any} */
    const out = { id: m.id, label: m.label, tone: m.tone, move: m, when: function (/** @type {any} */ rec) {
      return (!a.when || a.when(rec)) && col.moves(rec).some(function (/** @type {any} */ x) { return x.id === m.id; });
    } };
    out.back = function (/** @type {any} */ rec) {
      const at = function (/** @type {any} */ v) { return (col.fields[m.field].options || []).findIndex(function (/** @type {any} */ o) { return o.value === v; }); };
      return at(m.to) < at(rec[m.field]);
    };
    if (m.done) out.done = m.done;
    if (m.ask) out.fields = m.ask;
    if (a.run) out.run = function (/** @type {any} */ rec, /** @type {any} */ values) { return a.run(rec, m, values || {}); };
    else out.set = Object.assign({}, m.set, { [m.field]: m.to });
    return out;
  });
}

/**
 * What a person does to a proposal: accept it as it is, correct and accept it, or reject it, each with an
 * Undo. One that lacks a required field opens its form at the acceptance.
 * @param {any} col @param {any} a @param {(rec: any) => boolean} mine @param {(rec: any, opts: any) => void} ask
 */
function proposalAction(col, a, mine, ask) {
  const kind = col.model[col.name];
  const waits = function (/** @type {any} */ rec) { return mine(rec) && !!(rec.origin && rec.origin.proposed); };
  /** @type {Map<string, any>} the proposals as they were */
  const held = new Map();
  const keep = function (/** @type {any} */ rec) { held.set(String(rec.id), kind.get(rec.id)); };
  const undo = function (/** @type {any} */ rec) { return kind.unaccept(rec); };
  const corrected = function (/** @type {any} */ rec, /** @type {string} */ text) {
    return new Promise(function (resolve) {
      ask(rec, Object.assign({}, a, { text: text || a.text, submitLabel: a.submitLabel || tb('acceptThis'), onClosed: resolve,
        onSubmit: function (/** @type {any} */ values) { return kind.accept(rec, values); } }));
    });
  };
  if (a.use === 'accept') {
    return Object.assign({ id: 'accept', label: function () { return tb('accept'); }, tone: 'main', done: function () { return tb('accepted'); }, undo: undo }, a, {
      feel: 'now', when: waits, run: function (/** @type {any} */ rec) {
        return kind.accept(rec).catch(function (/** @type {any} */ e) {
          if (!e || e.code !== 'INVALID_RECORD') throw e;
          const f = e.field && col.fields[e.field];
          return corrected(rec, (f ? f.label + ': ' : '') + e.message);
        });
      },
    });
  }
  if (a.use === 'edit') return Object.assign({ id: 'edit', label: function () { return tb('edit'); }, tone: 'quiet', done: function () { return tb('accepted'); }, undo: undo }, a, { feel: 'now', when: waits, run: function (/** @type {any} */ rec) { return corrected(rec, ''); } });
  return Object.assign({ id: 'reject', label: function () { return tb('reject'); }, tone: 'quiet', done: function () { return tb('rejected'); }, undo: function (/** @type {any} */ rec) { return kind.save(held.get(String(rec.id))); } }, a, {
    feel: 'now', when: waits, run: function (/** @type {any} */ rec) { keep(rec); return kind.remove(rec.id); },
  });
}

/** The action with the texts it gives in several languages (`{ en, fi }`) as functions that answer the page's own. @param {any} a @returns {any} */
function inWords(a) {
  if (!a || typeof a !== 'object') return a;
  const own = ['label', 'done', 'title', 'text', 'ask', 'submitLabel'].filter(function (n) { return a[n] && typeof a[n] === 'object' && !Array.isArray(a[n]); });
  return own.length ? Object.assign({}, a, Object.fromEntries(own.map(function (n) { return [n, function () { return words(a[n]); }]; }))) : a;
}

/** The action with its `when` as a function: it may be a condition's name, `{ field: value }` or a list of them, as `where` is. @param {any} col @param {any} a @returns {any} */
function asked(col, a) {
  if (!a || !a.when || typeof a.when === 'function') return a;
  const where = a.when;
  return Object.assign({}, a, { when: function (/** @type {any} */ rec) { return col.is(rec, where); } });
}

/**
 * The actions in the shape records() runs. `openers` opens what this file does not draw.
 * @param {any} col
 * @param {any} actions  names ('edit', 'remove', 'open', 'moves' for the steps the model declares, 'acts' for the actions of the app's server code it gives a button, 'check' for what an AI wrote, and 'accept' and 'reject' for a proposal), `{ id, label, set }`, `{ id, label, fields, run }`, `{ use: 'edit', … }`, whole actions, or a function of the record
 * @param {{ edit: (rec: any, opts: any) => void, open: (rec: any, opts: any) => void }} openers
 */
export function boundActions(col, actions, openers) {
  if (typeof actions === 'function') return function (/** @type {any} */ rec) { return /** @type {any[]} */ (boundActions(col, actions(rec) || [], openers)); };
  const flat = (actions || []).filter(Boolean).flatMap(function (/** @type {any} */ a) {
    if (a === 'moves' || a.use === 'moves') return moveActions(col, a === 'moves' ? {} : asked(col, a));
    if (a === 'acts' || a.use === 'acts') return serverActions(col, a === 'acts' ? {} : asked(col, a));
    // One of them by its own name.
    return typeof a === 'string' && typeof col.acts === 'function' && col.acts().some(function (/** @type {any} */ x) { return x.id === a; }) ? serverActions(col, { only: [a] }) : [a];
  });
  return flat.map(function (/** @type {any} */ given) {
    const a = typeof given === 'string' ? { use: given } : inWords(asked(col, given));
    const mine = function (/** @type {any} */ rec) { return col.owns(rec) && (!a.when || a.when(rec)); };
    if (a.use === 'accept' || a.use === 'reject' || (a.use === 'edit' && col.proposed)) return proposalAction(col, a, mine, openers.edit);
    if (a.use === 'check') {
      return Object.assign({ id: 'check', label: function () { return tb('check'); }, tone: 'quiet', done: function () { return tb('checked'); } }, a, {
        when: function (/** @type {any} */ rec) { return mine(rec) && byMachine(rec) && !rec.origin.checked && !rec.origin.proposed; },
        run: function (/** @type {any} */ rec) { return col.checked(rec); }, undo: function (/** @type {any} */ rec) { return col.checked(rec, false); },
      });
    }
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
    if (a.use) { console.warn('aimeat-atelier: records has no action "' + a.use + '"; by name it has: edit, open, remove, moves, acts, check, accept, reject'); return a; }
    if (!a.set && !a.fields) return a.run && !a.own ? Object.assign({}, a, { run: function (/** @type {any} */ rec) { return ownStep(col, function () { return a.run(rec); }); } }) : a;
    if (a.set && typeof a.set === 'object') Object.keys(a.set).forEach(function (n) { known(col, n, 'the action ' + a.id); });
    const change = function (/** @type {any} */ rec) { return typeof a.set === 'function' ? a.set(rec) : a.set; };
    if (a.fields) return askingAction(col, a, mine, change, openers.edit);
    /** @type {Map<string, string[]>} the fields the server asked beside the step, for its Undo */
    const extra = new Map();
    return Object.assign({
      run: function (/** @type {any} */ rec) {
        return saveStep(col, rec, change(rec), typeof a.label === 'function' ? String(a.label(rec)) : String(a.label || ''), openers.edit, function (names) { extra.set(String(rec.id), names); }, takes(a));
      },
      undo: function (/** @type {any} */ rec) {
        const held = Object.assign({}, change(rec));
        (extra.get(String(rec.id)) || []).forEach(function (n) { held[n] = null; });
        return col.save(earlier(col, rec, held));
      },
    }, a, { when: mine });
  });
}
