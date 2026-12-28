/**
 * @file data/model.js
 * @description AIMEAT.data.model(): the app's data model as live collections. The page declares once
 *   which kinds of record the app keeps (the aimeat-model block), and this reads, stores, checks and
 *   follows them, so an app writes no loading, saving or refreshing code of its own.
 *
 *   ONE COLLECTION PER KIND, at `model.<kind>`. A kit component takes it as `from` and draws it:
 *   AIMEAT.atelier.records({ from: model.loan }). The collection knows the fields and their labels,
 *   so a change of the model reaches every component bound to it with no code changed.
 *
 *   A RECORD NAMES ITS FIELDS AS THE MODEL DOES NOW. A field that was renamed (`was`) is read from its
 *   earlier name, and the next save of that record writes the new one.
 *
 *   A SAVE IS A CHANGE, NOT A COPY. `save({ id, due })` changes one field and keeps the rest, and only
 *   what changed is sent.
 *
 *   A RULE BETWEEN RECORDS IS STATED ONCE (`rule`), and every form, action and Undo obeys it. It is asked
 *   about the records as they are stored at that moment, so a change made on another device counts too.
 *
 *   WHO WROTE IT STAYS WITH IT, for a kind that declares `writers`, and what an AI proposes is in no list
 *   and no sum before a person accepts it (model-origin.js).
 *
 *   IT FOLLOWS THE DATA. While something listens (`on`), a change made elsewhere arrives over
 *   AIMEAT.live, when aimeat-live is on the page, and the records are read again. Nothing polls.
 *   A PICTURE GOES WITH ITS RECORD. One that no record shows any more is deleted after the Undo has
 *   passed (model-pictures.js).
 *
 *   A KIND MAY LIVE IN ANOTHER WORKSPACE THAN THE MAIN ONE (`place`, model-places.js), and a kind of the
 *   person's own may keep each record in a memory record of its own (`key`, model-keys.js).
 * @structure Collection (items, get, text, inner, moment, writer, mayRemove, mayWrite, sign, moves, tally, amount, view, condition, check, rule, form, trouble, origin, checked, propose, proposals, changesOf, accept, unaccept, on, load, save, run, link, usedBy, remove, removeUnused, upload) · appModel(data, opts) → { <kind>: Collection, kinds, places, app, loaded, today(), workspace(), reload() }
 * @usage
 *   const { loan } = AIMEAT.data.model();
 *   AIMEAT.atelier.records({ target: '#loans', from: loan });
 *   await loan.save({ id, state: 'back' });
 * @version-history
 *   v1.9.0 — 2026-12-28 — A step keeps what it writes over, for a kind with a `keeps` list (model-kept.js).
 *   v1.8.0 — 2026-12-28 — save() takes `seen`, the record as the person saw it: a value somebody else changed after that
 *     is not replaced unawares (model-guarded.js).
 *   v1.7.0 — 2026-12-28 — step(): the app's own code takes a step of the model; the steps extend() adds join those of the block.
 *   v1.6.1 — 2026-12-27 — When another person signs in, or another workspace is opened, during together(), what follows
 *     the kind is told at once and not when the work is over (security review portion 84).
 *   v1.6.0 — 2026-12-26 — In a public kind a save with an id that only other people hold makes the person's own record
 *     (model-claim.js), and save() takes `{ change: true }` (security review portion 56).
 *   v1.5.0 — 2026-12-26 — Fields with parts: a text in several languages, lines, an object, several choices, local
 *     times; a change names only the part it changes. Places beside the main workspace, a memory record per
 *     record, who holds a record and whether the person may save.
 *   v1.4.1 — 2026-12-26 — An answer to a save or a deletion that comes after another person signed in, or after another
 *     workspace was opened, does not change what the page shows now, and link() stops there.
 *   v1.4.0 — 2026-12-25 — extend(): fields and choices the app's own settings add while it runs. The app's `save` is
 *     told what changed and which step it takes, and a refusal may name the fields it still needs. A later extend() adds
 *     to the earlier ones; extend({}) takes them all back.
 *   v1.3.0 — 2026-12-25 — A team kind may be kept in a row table (`rows`) or in a space of another name (`space`),
 *     may hold the documents of a workspace (`documents`), and may be saved by the app's own server code (`stores: { deal: { save } }`).
 *     A collection works without a page too: the node runs an app's tools through it (model-node.js).
 *   v1.2.1 — 2026-12-25 — An answer the previous person on the page asked for is not shown to the next
 *     one, and the next one does not join a running load() of theirs. The record they chose, what their
 *     acceptances changed and when they read are not the next person's either (security review portion 56).
 *   v1.2.0 — 2026-12-25 — Origin and proposals (model-origin.js), and `trouble`: records that are shown while
 *     the connection or the right to read them is gone say so (model-trouble.js).
 *   v1.1.0 — 2026-12-25 — Conditions by name, the moves of a choice, figures (tally, amount) and a view that
 *     several components share (model-asks.js, model-tally.js, model-view.js).
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { id as newId } from '../_core/id.js';
import { onAccountChange } from '../_core/account-change.js';
import { readModelBlock, words, fieldsOf, toView, toStored, patchBetween, applyPatch, madeAgain, plainText, problemOf, orderOf, dayNow, datedValues, withDefaults, wholeMoney, given as partly, fieldAt, valueAt, say } from './model-fields.js';
import { innerOf } from './model-inner.js';
import { momentOf } from './model-types.js';
import { eachNewDay, whenMomentsPass } from './model-day.js';
import { placesOf, placedStore, workspaceSpec } from './model-places.js';
import { keyStore, keyParts, ONLY } from './model-keys.js';
import { ruleContext, inOwnWords } from './model-rules.js';
import { UUID, usersOf, readUsers, usedBy, linkOf, putAllOf } from './model-refs.js';
import { pictureCare, uploadFor } from './model-pictures.js';
import { conditionsOf, whereOf, signOf, movesOf, takenMove } from './model-asks.js';
import { takeStep, joinedMoves } from './model-step.js';
import { keptOf } from './model-kept.js';
import { tallyOf, amountOf } from './model-tally.js';
import { viewOf } from './model-view.js';
import { putOrigin, isProposal, originText, check, propose, proposalsOf, changesOf, accept, unaccept, forgetTaken } from './model-origin.js';
import { troubleOf, saveError } from './model-trouble.js';
import { meWritten } from './model-me.js';
import { saveGuarded, writtenMeanwhile } from './model-guarded.js';
import { actsOf, runAct } from './model-acts.js';
import { StoreWaits, myName, mineStore, publicStore, teamPlace, teamStore, appStore, savedByApp } from './model-stores.js';
import { claimed, besideMine } from './model-claim.js';
import { rowStore } from './model-rows.js';
import { appRef } from '../_core/app-ref.js';
import { heldLang } from '../_core/lang.js';

/** How soon a live event may cause the next read of the same collection. */
const LIVE_MS = 1500;

const ns = () => (typeof window === 'undefined' ? {} : /** @type {any} */ (window).AIMEAT || {});
const signedIn = () => { const a = ns().auth; return !!(a && a.getSession && a.getSession()); };

/** The records of one kind. */
export class Collection {
  /** @param {any} model @param {string} name @param {any} raw @param {import('./model-stores.js').Store} store */
  constructor(model, name, raw, store) {
    this.model = model;
    this.name = name;
    this.raw = raw;
    /** The kind as the page declares it; `raw` also has what extend() added. */
    this.block = raw;
    /** What extend() has added. @type {{ fields: Record<string, any>, options: Record<string, any>, moves: Record<string, any> }} */
    this.added = { fields: {}, options: {}, moves: {} };
    this.store = store;
    /** What the last read came to: idle, loading, ready, failed, signedOut or unset (no workspace chosen). */
    this.state = 'idle';
    /** @type {any} */
    this.error = null;
    /** @type {number|null} when the records shown were read */
    this.readAt = null;
    /** @type {any} */
    this.waiting = null;
    /** @type {{ lang: string, raw: any, fields: Record<string, import('./model-fields.js').ModelField> }|null} the fields in the page's language */
    this.known = null;
    /** @type {Map<string, any>} the records as stored */
    this.stored = new Map();
    /** @type {Set<(c: Collection) => void>} */
    this.listeners = new Set();
    /** How many `together()` runs are on, and whether something changed in them. A new one begins with another person or workspace. */
    this.hold = { on: 0, untold: false };
    /** @type {Set<() => void>} collections whose refs point here */
    this.pointers = new Set();
    /** @type {((rec: any, by: any) => any)|null} */
    this.asks = null;
    /** @type {any[]|null} what form() said every form of this kind asks */
    this.formFields = null;
    /** @type {Record<string, any>} conditions the app gave in code */
    this.given = {};
    /** @type {Promise<Collection>|null} */
    this.reading = null;
    this.again = false;
    /** One more each time a person leaves the page: a view knows by it that its choice is not the next person's. */
    this.left = 0;
    /** The place of the block a team kind lives in, null for the main workspace. @type {any} */
    this.place = null;
    /** What mayWrite() answered last, null before it. @type {boolean|null} */
    this.canWrite = null;
    /** One more each time another person or another workspace is read. */
    this.turn = 0;
  }

  /**
   * @private Asked before a write. The answer says whether the page still shows the same person's records of the
   * same workspace: when it does not, what the write answered is not put on the page.
   * @returns {() => boolean}
   */
  sameTurn() {
    const turn = this.turn;
    const who = myName();
    return () => this.turn === turn && myName() === who;
  }

  /** The person who used the page is gone, and what the page noted for them goes too. Called by the model only. */
  forget() {
    this.left += 1;
    this.error = null;
    this.readAt = null;
    this.canWrite = null;
    forgetTaken(this);
  }

  /** What one record is called, in the page's language. */
  get label() { return words(this.raw.label); }

  /** What several records are called: the kind's `plural`, or its label. */
  get plural() { return words(this.raw.plural) || this.label; }

  /** The fields by name, in the page's language. */
  get fields() {
    const lang = heldLang();
    // Read for every record drawn or counted, so it is made once per language.
    if (!this.known || this.known.lang !== lang || this.known.raw !== this.raw.fields) this.known = { lang: lang, raw: this.raw.fields, fields: fieldsOf(this.raw.fields) };
    return this.known.fields;
  }

  /**
   * What the app's own settings add to this kind while it runs: `fields` (as in the block; `in` names the
   * object of the record that holds them), and the `options` and `moves` of a choice whose block says
   * `"options": "app"`. A later call adds: it replaces the options or the moves an earlier call gave the choices it
   * names and leaves the others, and `fields` names all the fields the app adds. `extend({})` takes everything back.
   * The steps the block declares stay: an added one with the `id` of one of them takes its place.
   * @param {{ fields?: Record<string, any>, options?: Record<string, any>, moves?: Record<string, any[]> }} more
   */
  extend(more) {
    const base = this.block;
    const all = Object.keys(more).length ? {
      fields: more.fields || this.added.fields,
      options: Object.assign({}, this.added.options, more.options),
      moves: Object.assign({}, this.added.moves, more.moves),
    } : { fields: {}, options: {}, moves: {} };
    /** @type {Record<string, any>} */
    const fields = Object.assign({}, base.fields);
    Object.keys(all.fields).forEach(function (n) { if (!base.fields[n]) fields[n] = Object.assign({ open: true }, all.fields[n]); });
    /** @type {['options', 'moves']} */ (['options', 'moves']).forEach((part) => {
      Object.keys(all[part]).forEach((n) => {
        if (fields[n]) fields[n] = Object.assign({}, fields[n], { [part]: part === 'moves' ? joinedMoves(n, base.fields[n], all[part][n]) : all[part][n], open: true });
        else if ((more[part] || {})[n]) throw new Error('extend(): ' + this.name + ' has no field "' + n + '".');
      });
    });
    this.added = all;
    if (JSON.stringify(fields) === JSON.stringify(this.raw.fields)) return this;
    this.raw = Object.assign({}, base, { fields: fields });
    this.tell();
    return this;
  }

  /** The field that names a record. */
  get title() { return this.raw.title || Object.keys(this.raw.fields)[0]; }

  /**
   * The records. `where` is a function that answers true for those to keep, the name of a condition
   * ('late', '!late' for the rest), fields and values ({ state: 'out' }), or a list of these; `sort` is a
   * field's name, "-name", or a compare function. Without `sort` they come in the order they were made.
   * @param {{ where?: any, sort?: string|((a: any, b: any) => number) }} [opts]
   * @returns {any[]}
   */
  items(opts) {
    const fields = this.fields;
    return this.listed(this.rows(Array.from(this.stored.values())).map(function (r) { return toView(r, fields); }), opts);
  }

  /** @private The stored records without what is only proposed. @param {any[]} stored */
  rows(stored) { return this.raw.writers ? stored.filter(function (r) { return !isProposal(r); }) : stored; }

  /** @private Records kept and ordered as items() is asked. @param {any[]} recs @param {any} [opts] */
  listed(recs, opts) {
    const o = opts || {};
    const fields = this.fields;
    let out = recs;
    const where = whereOf(this, o.where);
    if (where) out = out.filter(where);
    return o.sort ? orderOf(out, fields, o.sort, (rec, name) => this.text(rec, name)) : out;
  }

  /** One record, or null. In a public kind also by the id its app gave it, while one person alone has a record under it. @param {string} id */
  get(id) {
    const r = this.stored.get(this.idOf(id));
    return r ? toView(r, this.fields) : null;
  }

  /** The id under which a record is listed: a ref, or a link, may hold the one its maker sees. @param {any} id @returns {string} */
  idOf(id) {
    const k = String(id);
    return this.store.named && !this.stored.has(k) ? this.store.named(k) : k;
  }

  /**
   * What is wrong while the records may still be shown: `{ kind: 'offline'|'denied'|'failed', since }`,
   * `since` being when they were read, or null when all is well.
   * @returns {{ kind: 'offline'|'denied'|'failed', since: number|null }|null}
   */
  get trouble() { return troubleOf(this.error, this.readAt); }

  /** Who wrote a record, from what and who checked it: `{ by, who, at, source, checked, changed, proposed, text }`, or null. @param {any} rec */
  origin(rec) { return originText(rec); }

  /** Say that the signed-in person has checked a record an AI or an agent wrote; `false` takes it back. Refused with RECORD_CHANGED when it is not as they saw it any more. @param {any} rec @param {boolean} [on] */
  checked(rec, on) { return check(this, rec, on); }

  /**
   * Store what an AI or an agent proposes, one record or a list. It is shown by `proposals` alone until a
   * person accepts it. A record with the id of one that is there proposes a change of it. A ref is given by
   * name or id and a choice by label or value; a value the field cannot take is left empty.
   * @param {any} recs @param {{ by?: 'ai'|'agent', who?: string, source?: string }} [by]
   */
  propose(recs, by) { return propose(this, recs, by); }

  /** What waits for a person, as a collection a component takes as `from`; a proposed change is shown on its record. */
  get proposals() { return this.waiting || (this.waiting = proposalsOf(this)); }

  /** What a proposal would change: `{ field, label, before, after }` per field, none for a new record. @param {any} rec */
  changesOf(rec) { return changesOf(this, rec); }

  /** Take a proposal, with `values` the person corrected. Refused as save() refuses. @param {any} rec @param {any} [values] */
  accept(rec, values) { return accept(this, rec, values); }

  /** Undo an acceptance made in this page: the proposal waits again. @param {any} rec  the proposal */
  unaccept(rec) { return unaccept(this, rec); }

  /** Whether the signed-in person may change the record; only a public kind holds other people's. @param {any} rec */
  owns(rec) { return this.store.owns ? this.store.owns(rec) : true; }

  /** Whether the app's own server code saves the records, so its rules and its refusals decide. */
  get byApp() { return this.raw.store === 'app' || !!(this.store.byApp && this.store.byApp()); }

  /** One field of a record as a person reads it: a date in their format, a choice's label, a ref's name. @param {any} rec @param {string} field @returns {string} */
  text(rec, field) {
    const raw = this.raw.fields[field];
    if (!rec) return '';
    if (!raw) {
      const f = fieldAt(this.fields, field);
      const w = field === 'workspace' && this.workspaces.find(function (x) { return x.wsId === rec.workspace; });
      return f ? plainText(f, valueAt(rec, field)) : w ? w.name : '';
    }
    const v = rec[field];
    if (raw.type === 'ref') {
      const to = this.model[raw.to];
      const there = v ? to.get(v) : null;
      if (there) return to.text(there, to.title);
      // A field that was a text before holds the name itself until link() has run.
      return raw.was && v && to.state === 'ready' && !UUID.test(String(v)) ? String(v) : '';
    }
    return plainText(this.fields[field], v);
  }

  /** The workspaces of a kind whose place is `many`, each `{ orgId, wsId, name }`; none for any other. */
  get workspaces() { return /** @type {{ orgId: string, wsId: string, name: string }[]} */ (this.place && this.place.many ? this.place.list : []); }

  /** The fields of a `lines` or an `object` field as a collection of their own: `{ fields, text(line, name), check(line) }`. @param {string} path */
  inner(path) { return innerOf(this, path); }

  /** The instant a `localtime` field means in its zone, as ISO, or null; the end of a whole-day event is the midnight after it. @param {any} rec @param {string} field */
  moment(rec, field) {
    const f = fieldAt(this.fields, field);
    return f && rec ? momentOf(valueAt(rec, field), f.zone ? rec[f.zone] : '') : null;
  }

  /** The account that holds a record of a team kind ("alice@node"), '' where the store does not know. @param {any} rec @returns {string} */
  writer(rec) { return (rec && this.store.writer && this.store.writer(rec)) || ''; }

  /** Whether the signed-in person may delete the record: in a workspace a member deletes what they or their agents hold. @param {any} rec */
  mayRemove(rec) {
    const who = this.writer(rec);
    return this.owns(rec) && (!who || this.model.isCaller(who.slice(who.indexOf('#') + 1)));
  }

  /**
   * Whether the person may save a record of this kind, asked of the node, which stores nothing. Null when only
   * a save tells: the app's server code decides, or the kind is in a row table. `canWrite` keeps the answer.
   * @param {string} [workspace]  which one, for a kind whose place has many @returns {Promise<boolean|null>}
   */
  async mayWrite(workspace) {
    let may = /** @type {boolean|null} */ (null);
    const here = this.sameTurn();
    try {
      if (!this.byApp) may = this.raw.store !== 'team' ? this.model.signedIn() : this.store.mayWrite ? await this.store.mayWrite(workspace) : null;
    } catch (e) {
      if (!(e instanceof StoreWaits)) throw e;
      may = false;
    }
    // What another person or another workspace was asked about is not what the page shows now.
    if (here() && may !== this.canWrite) { this.canWrite = may; this.tell(); }
    return may;
  }

  /** The conditions of this kind, in the page's language: `{ id, label, tone, when }`. */
  get conditions() { return conditionsOf(this); }

  /**
   * A condition the block cannot say, such as one that reads another kind. Used by its name like the others.
   * @param {string} id @param {{ label: any, tone?: string, when: any }} def
   */
  condition(id, def) { this.given[id] = def; return this; }

  /** Whether a record meets a condition. @param {any} rec @param {any} where  as items() takes it */
  is(rec, where) { const fn = whereOf(this, where); return !!rec && (!fn || !!fn(rec)); }

  /** What a record's badge says and its tone: the first of these conditions and fields that applies. @param {any} rec @param {string|string[]} [names] */
  sign(rec, names) { return signOf(this, rec, names); }

  /** The steps the `moves` of a choice field declare; with a record, those it can take now. @param {any} [rec] */
  moves(rec) { return movesOf(this, rec); }

  /**
   * Take one of moves() from the app's own code: what the step sets, the values asked and the new state in one save.
   * @param {string} id @param {any} rec  the record or its id @param {Record<string, any>} [values]  what the step asks @param {any} [by]
   */
  step(id, rec, values, by) { return takeStep(this, id, rec, values, by); }

  /** The actions of the app's own server code that the model gives a button; with a record, those that stand on it now. @param {any} [rec] */
  acts(rec) { return actsOf(this, rec); }

  /** Run one of acts(), on a record and with what its form asked. @param {string} id @param {any} [rec] @param {Record<string, any>} [values] */
  act(id, rec, values) { return runAct(this, id, rec, values); }

  /** The records in groups with a figure each. @param {import('./model-tally.js').TallyOptions} opts */
  tally(opts) { return tallyOf(this, opts); }

  /** One figure: how many, or the `sum`, `avg`, `least` or `most` of a field, of the records `where` keeps. @param {any} [opts] */
  amount(opts) { return amountOf(this, this.items({ where: opts && opts.where }), opts); }

  /** A part of the records that several components share as their `from`; a filter narrows all of them. */
  view() { return viewOf(this); }

  /** Values with "today" in a date field and "now" in a datetime field written out, as save() stores them. @param {any} values */
  dated(values) { return meWritten(this, datedValues(this.fields, values)); }

  /** A new record as it starts: what `values` says, and the `default` of every other field. @param {any} [values] */
  fresh(values) { return meWritten(this, withDefaults(this.fields, values || {})); }

  /**
   * The rule a record must pass beside the others. `fn(rec, { before, others, overlap })` answers null
   * when it is right, else `{ field, message }`: the sentence stands at that field of the form, or on the
   * row whose action broke it. A kind has one rule; a second call replaces it.
   * @param {(rec: any, by: ReturnType<typeof ruleContext>) => ({ field?: string, message: string }|null|undefined|false)} fn
   */
  rule(fn) { this.asks = fn; return this; }

  /**
   * What a form of this kind asks, stated once: every component that adds or changes a record uses it, the
   * button that makes one from another form too. Names, or `{ name, … }` with what the form adds to a field.
   * Without it a form asks every field that is not `readonly`.
   * @param {any[]} fields
   */
  form(fields) { this.formFields = fields; return this; }

  /** What is wrong with a record: `{ field, label, message }`, or null. @param {any} rec */
  check(rec) { return this.problem(rec, Array.from(this.stored.values())); }

  /** @private @param {any} rec @param {any[]} rows  the records as stored */
  problem(rec, rows) {
    const fields = this.fields;
    const wrong = problemOf(fields, rec);
    if (wrong || !this.asks) return wrong;
    const views = this.rows(rows).map(function (r) { return toView(r, fields); });
    const id = String(rec.id);
    const said = this.asks(rec, ruleContext(rec, views.find(function (r) { return String(r.id) === id; }) || null, views.filter(function (r) { return String(r.id) !== id; })));
    if (!said) return null;
    return { field: said.field, label: said.field && fields[said.field] ? fields[said.field].label : '', message: said.message };
  }

  /**
   * Call `fn` after every change of the records or of the state. The first listener starts the
   * read and the live connection. Answers the function that stops it.
   * @param {(c: Collection) => void} fn
   */
  on(fn) {
    this.listeners.add(fn);
    this.model.follow(this);
    if (this.state === 'idle') this.load();
    return () => { this.listeners.delete(fn); };
  }

  /** Read the records again. Calls made while a read runs share one more read after it. @returns {Promise<Collection>} */
  load() {
    if (this.reading) { this.again = true; return this.reading; }
    const run = async () => {
      do {
        this.again = false;
        await this.read();
      } while (this.again);
      this.reading = null;
      return this;
    };
    this.reading = run();
    return this.reading;
  }

  /** @private */
  async read() {
    const trouble = this.trouble;
    const before = this.state === 'ready' ? JSON.stringify(Array.from(this.stored.values())) : null;
    if (before === null) { this.state = 'loading'; this.tell(); }
    const who = myName();
    try {
      if (!this.model.signedIn() && this.raw.store !== 'app') throw new StoreWaits('signedOut', 'Nobody is signed in.');
      const rows = await this.store.list();
      // Another person signed in meanwhile: this answer is not theirs, so load() asks again as them.
      if (myName() !== who) { this.again = true; return; }
      this.stored = new Map(rows.map(function (r) { return [String(r.id), r]; }));
      this.state = 'ready';
      this.error = null;
      this.readAt = Date.now();
      this.model.followStore(this);
      this.model.pictures.later();
      if (!trouble && before === JSON.stringify(Array.from(this.stored.values()))) return;
    } catch (e) {
      if (myName() !== who) { this.again = true; return; }
      // A read that fails after records were shown keeps them: old records with a warning beat none. The
      // records of someone whose right to read them has ended are not kept.
      this.error = e;
      if (e instanceof StoreWaits) { this.state = e.state; this.stored = new Map(); }
      else {
        // Without a page the caller gets the error itself, and nobody reads a console.
        if (typeof window !== 'undefined') console.error('[aimeat-data] the records of "' + this.name + '" could not be read:', e);
        const now = /** @type {any} */ (this.trouble);
        if (before === null || now.kind === 'denied') { this.state = 'failed'; this.stored = new Map(); }
        else if (trouble && trouble.kind === now.kind) return;
      }
    }
    this.tell();
  }

  /** Say to everything that follows this collection that it changed. */
  tell() {
    if (this.hold.on) { this.hold.untold = true; return; }
    const all = Array.from(this.listeners);
    all.forEach((fn) => {
      try { fn(this); } catch (e) { console.error('[aimeat-data] a listener of "' + this.name + '" threw:', e); }
    });
    // A record that points here shows this record's name, so what shows it draws again too.
    this.pointers.forEach(function (fn) { fn(); });
  }

  /**
   * Many saves shown as one change: what shows the kind draws once, when the work is over, also when it fails.
   * @template T @param {() => Promise<T>} work @returns {Promise<T>}
   */
  async together(work) {
    const hold = this.hold;
    hold.on++;
    try { return await work(); } finally {
      if (!--hold.on && hold.untold) { hold.untold = false; if (hold === this.hold) this.tell(); }
    }
  }

  /**
   * Store a record. With the id of a record that is there, the given fields are changed and the rest
   * kept (null empties one); else a new record is made, with an id when it has none. Refused with
   * `{ field, message }` when the model says the record is not right, which the kit's form shows at
   * the field. A date field takes "today" and a datetime field "now". Answers the record as it now is.
   * `by` says who wrote it when it is not the signed-in person: `{ by: 'ai', who, source }`, for a kind that
   * declares `writers`. A field with parts takes one of them: `{ name: { en: 'House' } }` is one language, `{ cash:
   * { amount: 5 } }` one value of an object; `lines` are given whole. In a public kind each person has a record of
   * their own under an id (model-claim.js), and `{ change: true }` says that the save changes a record that is
   * there: somebody else's is refused with NOT_YOURS.
   * @param {Record<string, any>} rec @param {{ by?: 'person'|'ai'|'agent', who?: string, source?: string, change?: boolean, step?: string, seen?: any, typed?: string[], as?: (origin: any, stored: any, rows: any[]) => any }} [by]  `step` is the step the save takes, as step() gives it, and `seen` the record as the person saw it when they began to write: a value somebody else changed after that is refused with FIELD_CHANGED, which says what it now is; `typed` names the fields they wrote in, when the save changes others too
   */
  async save(rec, by) {
    const own = this.store.claim ? await claimed(this, rec, by)
      : { id: rec.id ? String(rec.id) : this.raw.key && keyParts(this.raw.key).one ? ONLY : newId(), rec: rec, isNew: false };
    const id = own.id;
    if (this.store.guarded && (this.asks || this.store.whole || (by && (by.as || by.step || by.seen)) || Object.keys(own.rec).some((n) => (this.raw.fields[n] || {}).moves))) return this.saveGuarded(id, own.rec, by, own.isNew);
    const old = own.isNew ? undefined : this.stored.get(id);
    if (by && by.seen && !own.isNew && !old) throw Object.assign(new Error(say('gone')), { code: 'RECORD_GONE' });
    const change = this.change(id, own.rec, Array.from(this.stored.values()).filter(function (r) { return !own.isNew || String(r.id) !== id; }), by);
    // A store of the app's own reads no newest record, so what this page last read is what is compared.
    const late = by && by.seen && old ? writtenMeanwhile(this, by.seen, toView(old, this.fields), this.dated(own.rec), by.typed) : null;
    if (late) throw late;
    if (!change.patch) return change.next;
    const whole = applyPatch(old || {}, change.patch);
    const about = { patch: wholeMoney(this.fields, change.patch, whole), before: old || null, move: takenMove(this, old ? toView(old, this.fields) : null, change.next) };
    const here = this.sameTurn();
    const answer = await this.byServer(this.store.save(id, change.patch, whole, !old, about));
    if (!here()) return Object.assign({}, change.next);
    if (own.isNew) besideMine(this);
    // Server code that does not say what it stored may have changed more than was sent, so all is read again.
    if (this.byApp && !(answer && typeof answer === 'object' && answer.id)) {
      await this.model.reload();
      return this.get(id) || Object.assign({}, change.next);
    }
    if (answer && typeof answer === 'object' && answer.id) {
      if (String(answer.id) !== id) this.stored.delete(id);
      this.stored.set(String(answer.id), answer);
    } else this.stored.set(id, whole);
    this.state = 'ready';
    this.letGo(old, this.stored.get(answer && answer.id ? String(answer.id) : id));
    this.tell();
    return this.get(answer && answer.id ? String(answer.id) : id);
  }

  /** @private What the app's server code refuses is said in the app's words (`refusals`), and a lost connection in the page's language. @template T @param {Promise<T>} work @returns {Promise<T>} */
  async byServer(work) {
    try { return await work; } catch (e) { throw saveError(this.byApp ? this.model.inOwnWords(e) : e); }
  }

  /**
   * Run a step of the app's own on a record. For a kind its server code keeps, a refusal comes back in
   * the app's words and every kind is read again after it, so the app calls no reload().
   * @template T @param {() => T|Promise<T>} step @returns {Promise<T>}
   */
  async run(step) {
    const answer = await this.byServer(Promise.resolve().then(step));
    if (this.byApp && answer !== false) await this.model.reload();
    return answer;
  }

  /** A field a form asks beside the kind's own, read as the model reads its fields. @param {string} name @param {any} raw */
  ownField(name, raw) { return fieldsOf({ [name]: raw })[name]; }

  /** @private The record after the change and the patch that makes it, or a refusal. @param {string} id @param {any} rec @param {any[]} rows @param {any} [by] */
  change(id, rec, rows, by) {
    const old = rows.find(function (r) { return String(r.id) === id; }) || null;
    const was = old ? toView(old, this.fields) : null;
    if (old) { rec = this.dated(rec); rec = Object.assign({}, rec, keptOf(this, was, partly(this.fields, was, rec), by)); }
    const next = madeAgain(this.fields, Object.assign({}, was, partly(this.fields, was, old ? rec : this.fresh(this.dated(rec))), { id: id }), was);
    const kept = toStored(next, this.fields);
    if (this.raw.writers) {
      putOrigin(kept, old, rows, by);
      if (kept.origin) next.origin = kept.origin;
      else delete next.origin;
    }
    // A proposal may be incomplete: it is checked when a person accepts it.
    const wrong = isProposal(next) ? null : this.problem(next, rows);
    if (wrong) throw Object.assign(new Error(wrong.message), { code: 'INVALID_RECORD', field: wrong.field, label: wrong.label });
    // Against the record as stored, so a renamed field is written under its new name and the old one goes.
    const patch = patchBetween(old || {}, kept);
    if (!Object.keys(patch).length) return { next: next, patch: null };
    const more = this.store.complete && this.store.complete(applyPatch(old || { id: id }, patch), old, patch);
    return { next: next, patch: more ? Object.assign(patch, this.dated(more)) : patch };
  }

  /** @private The save on the newest record (model-guarded.js). @param {string} id @param {any} rec @param {any} [by] @param {boolean} [isNew] */
  saveGuarded(id, rec, by, isNew) { return saveGuarded(this, id, rec, by, isNew); }

  /**
   * For a field that was a text and now points at another kind (`"type": "ref", "was": "thing"`): every
   * record that still holds a name gets the record of that name, and one is made when there is none, with
   * `values` as its other fields. Safe to call at every start: when nothing is left to do it writes nothing.
   * @param {string} field @param {Record<string, any>} [values] @returns {Promise<number>} how many records were changed
   */
  link(field, values) { return linkOf(this, field, values); }

  /** @private Many changes, in one write where the store has one. @param {Record<string, any>} patches */
  putAll(patches) { return putAllOf(this, patches); }

  /**
   * Store a picture for a field of this kind, readable by those who read its records. Answers what the
   * field keeps. Needs aimeat-storage on the page.
   * @param {File} file @param {string} [workspace]  whose readers see it, for a kind whose place has many @returns {Promise<string>}
   */
  upload(file, workspace) { return uploadFor(this, ns().storage, file, workspace); }

  /** @private The pictures a record had and has no more. What the app's server code keeps is its own to clean. @param {any} before @param {any} [after] */
  letGo(before, after) {
    if (!before || this.byApp) return;
    const had = toView(before, this.fields);
    const has = after ? toView(after, this.fields) : {};
    Object.keys(this.raw.fields).forEach((f) => {
      if (this.raw.fields[f].type === 'picture' && had[f] && has[f] !== had[f]) this.model.pictures.dropped(had[f]);
    });
  }

  /** An address that shows a stored picture, also one that is not public. @param {any} value @returns {Promise<string>} */
  async pictureUrl(value) {
    const v = String(value || '');
    const storage = ns().storage;
    if (!v || /^(data|blob):/.test(v) || !storage) return v;
    return storage.viewUrl(v);
  }

  /** The collections with a ref field that points here, each with those fields. @returns {{ from: Collection, by: string[] }[]} */
  users() { return usersOf(this); }

  /** The records of any kind that point at this one, of the kinds read so far. @param {any} rec @returns {any[]} */
  usedBy(rec) { return usedBy(this, rec); }

  /**
   * Delete a record that no other record points at; one that is used is kept, because its name would
   * vanish from the others. This is what the kit's own deletion runs. @param {any} rec
   */
  async removeUnused(rec) {
    await readUsers(this);
    if (this.usedBy(rec).length) throw Object.assign(new Error(say('inUse')), { code: 'INVALID_RECORD' });
    return this.remove(rec);
  }

  /** Delete a record, given itself or its id. Answers the record that was there. @param {any} rec */
  async remove(rec) {
    const given = String(rec && typeof rec === 'object' ? rec.id : rec);
    const id = this.idOf(given);
    const old = this.get(id);
    // An id that names no record of the list itself may still find somebody else's: that one is not meant here.
    if (!old || (id !== given && !this.owns(old))) return null;
    const here = this.sameTurn();
    await this.byServer(this.store.remove(id, old));
    if (!here()) return old;
    this.stored.delete(id);
    this.letGo(old);
    this.tell();
    return old;
  }
}

/** @typedef {import('./model-stores.js').ModelOptions} ModelOptions */

/** @type {any} */
let made = null;

/** This app as a workspace names it, `owner/filename`; null on a page no node served. */
const myApp = function () { const r = appRef(); return r && r.owner + '/' + r.filename; };

/**
 * @param {any} data  AIMEAT.data @param {ModelOptions|undefined} opts
 * @param {(identity: string) => boolean} isCaller  whether an identity is the signed-in person of the page; given,
 *   because the node imports this file too and what answers it reads the page when it loads
 */
export function appModel(data, opts, isCaller) {
  if (made) { if (opts) made.give(opts); return made.model; }
  const block = readModelBlock();
  /** @type {ModelOptions} */
  const given = {};
  const organism = function () {
    const o = ns().organism;
    if (!o) throw new Error('A kind stored with the team needs /v1/libs/aimeat-organism.js on the page.');
    return o;
  };
  // The team library is looked up when it is first used, so the page may load it after this one.
  const lazy = /** @type {any} */ (new Proxy({}, { get: function (_, name) { const o = organism(); return typeof o[name] === 'function' ? o[name].bind(o) : o[name]; } }));
  const place = teamPlace(lazy, block.app);
  const places = placesOf(block, lazy, place);
  const rows = /** @type {any} */ (new Proxy({}, { get: function (_, name) {
    const r = ns().rows;
    if (!r) throw new Error('A kind kept in a row table needs /v1/libs/aimeat-rows.js on the page, and "organism:rows" in its aimeat-scopes.');
    return r[name].bind(r);
  } }));
  /** The app's one load() answers every kind, so collections that load together share the call. @type {Promise<any>|null} */
  let loading = null;
  /** The person it runs for: the next one on the page starts their own, with nothing of the last answer. */
  let loadingFor = myName();
  const all = {
    get load() {
      const fn = given.load;
      return fn && function () {
        if (myName() !== loadingFor) { loadingFor = myName(); loading = null; model.loaded = null; }
        if (!loading) {
          /** @type {Promise<any>} */
          const mine = Promise.resolve(fn()).then(function (answer) { if (loading === mine) model.loaded = answer || null; return answer; });
          loading = mine;
          const over = function () { if (loading === mine) loading = null; };
          mine.then(over, over);
        }
        return loading;
      };
    },
    get save() { return given.save; },
    get remove() { return given.remove; },
    get live() { return given.live; },
    get pictures() { return given.pictures; },
  };

  /** @type {any} */
  const model = {};
  const names = Object.keys(block.kinds);
  /** @type {Collection[]} */
  const collections = [];
  const followed = new Set();
  const heard = new Set();

  /** Listen to a collection's live domains once they are known. @param {Collection} c */
  const followStore = function (c) {
    const live = ns().live;
    if (!followed.has(c) || !live || typeof live.subscribe !== 'function') return;
    c.store.domains().forEach(function (d) {
      const key = c.name + ' ' + d;
      if (heard.has(key)) return;
      heard.add(key);
      live.subscribe([d], function () { if (c.listeners.size || c.pointers.size) c.load(); }, { minIntervalMs: LIVE_MS });
    });
  };

  /** @param {Collection} c */
  const follow = function (c) {
    if (followed.has(c)) return;
    followed.add(c);
    followStore(c);
    // What a ref points at is needed to name it, so it is read too and its changes redraw this one.
    Object.keys(c.raw.fields).forEach(function (f) {
      const to = c.raw.fields[f].to;
      if (!to || !model[to]) return;
      const target = model[to];
      target.pointers.add(function () { c.listeners.forEach(function (fn) { fn(c); }); });
      if (target === c) return;
      follow(target);
      if (target.state === 'idle') target.load();
    });
  };

  /** Read every collection that something has asked for again. */
  const readAgain = function () { return Promise.all(collections.filter(function (c) { return c.state !== 'idle'; }).map(function (c) { return c.load(); })); };
  const inner = { app: block.app, me: myName, home: place, action: function (/** @type {any[]} */ ...all) { return data.action(...all); }, signedIn: signedIn, isCaller: isCaller, pictures: pictureCare(block.app, collections), follow: follow, followStore: followStore, reload: readAgain, inOwnWords: function (/** @type {any} */ e) { return inOwnWords(e, given.refusals); } };
  const lookup = new Proxy(inner, { get: function (t, k) { return k in t ? /** @type {any} */ (t)[k] : model[k]; } });
  names.forEach(function (name) {
    const raw = block.kinds[name];
    /** @type {any} */
    const own = { get list() { return (given.stores || {})[name]?.list; }, get save() { return (given.stores || {})[name]?.save; }, get complete() { return (given.stores || {})[name]?.complete; },
      get remove() { return (given.stores || {})[name]?.remove; }, get live() { return (given.stores || {})[name]?.live; } };
    const at = raw.place ? places.get(raw.place) : null;
    const inWorkspace = function (/** @type {any} */ w) { return raw.rows ? rowStore(rows, w, raw.space || name, raw.rows === true ? {} : raw.rows) : teamStore(lazy, w, raw.space || name); };
    const store = raw.store === 'mine' ? (raw.key ? keyStore(data, raw.key, { tags: raw.tags }) : mineStore(data, block.app, name))
      : raw.store === 'public' ? publicStore(data, block.app, name)
        : raw.store === 'app' ? appStore(all, own, name)
          : savedByApp(at ? placedStore(at, inWorkspace) : inWorkspace(place), own, name);
    const c = new Collection(lookup, name, raw, store);
    c.place = at;
    collections.push(c);
    model[name] = c;
  });

  /** @param {(c: Collection) => boolean} which @param {boolean} [other]  true when the records before were another person's or another workspace's: they leave the page now, also while a together() runs */
  const reload = function (which, other) {
    const others = collections.filter(which);
    others.forEach(function (c) { c.turn += 1; if (other) c.hold = { on: 0, untold: false }; });
    return Promise.all(others.filter(function (c) { return c.state !== 'idle'; }).map(function (c) {
      c.state = 'loading';
      c.stored = new Map();
      c.canWrite = null;
      c.tell();
      return c.load();
    }));
  };

  eachNewDay(function () { collections.forEach(function (c) { if (c.state === 'ready') c.tell(); }); });
  whenMomentsPass(collections);

  /** The day on this device, YYYY-MM-DD: `where: (l) => l.due < model.today()`. */
  model.today = dayNow;
  model.app = block.app;
  model.kinds = names;
  model.reload = readAgain;
  /** The places of the block beside the main workspace: `model.places.adults.state`, and `on(fn)` for their changes. */
  if (block.places || !model.places) model.places = places.view;
  /**
   * The whole last answer of the app's `load()`, or null: what the server says beside the records, such as
   * who the person is or how many notices wait. It is there before any `on` listener is told.
   * @type {any}
   */
  model.loaded = null;
  /**
   * What the kit's workspacePicker needs to find or make the workspace of the team kinds:
   * AIMEAT.atelier.workspacePicker({ target, ...model.workspace() }). With a name it is one of the `places`.
   * @param {string} [name]
   */
  model.workspace = function (name) { return workspaceSpec(block, name, myApp()); };

  // The browser says when the connection goes and comes back, so nothing asks on a timer.
  window.addEventListener('offline', function () {
    collections.forEach(function (c) { if (c.state === 'ready' && !c.trouble) { c.error = new TypeError('offline'); c.tell(); } });
  });
  window.addEventListener('online', function () { collections.forEach(function (c) { if (c.trouble) c.load(); }); });

  let person = myName();
  onAccountChange(function () {
    // A person who signs in where nobody was keeps the choice the page opened with, such as a link to one record.
    const other = !!person && myName() !== person;
    if (other) collections.forEach(function (c) { c.forget(); });
    person = myName();
    place.choose(null);
    places.forget();
    reload(function () { return true; }, other);
  });
  window.addEventListener('aimeat-workspace-change', function (ev) {
    const d = /** @type {CustomEvent} */ (ev).detail || {};
    const choice = d.orgId && d.wsId ? { orgId: d.orgId, wsId: d.wsId, name: d.name } : null;
    if (d.app !== block.app) {
      const at = places.take(d.app, choice);
      if (at) reload(function (c) { return c.place === at; }, true);
      return;
    }
    const other = !choice || place.files().workspaceRef !== choice.orgId + '/' + choice.wsId;
    place.choose(choice && { orgId: d.orgId, wsId: d.wsId });
    places.forget();
    reload(function (c) { return c.raw.store === 'team'; }, other);
  });

  made = {
    model: model,
    give: function (/** @type {ModelOptions} */ o) {
      Object.assign(given, o, { stores: Object.assign({}, given.stores, o.stores) });
    },
  };
  if (opts) made.give(opts);
  return model;
}
