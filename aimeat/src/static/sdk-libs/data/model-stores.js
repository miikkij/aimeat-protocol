/**
 * @file data/model-stores.js
 * @description Where the records of an app's data model are kept: one adapter per `store` a kind may
 *   name, all with the same four calls, so the collection (model.js) knows none of the differences.
 *
 *   mine    the signed-in person's own memory: one record `<app>.<kind>` = { items: { <id>: rec } },
 *           readable by the person and their agents. A change goes as a merge patch of the one item,
 *           so two open tabs, or a tab and an AI, do not write over each other.
 *   public  the same record, public: every user keeps their own, and a list reads everybody's. An id that the
 *           app gives to everybody (a poll) is one record for each person who saves under it.
 *   team    a workspace of an organism: one space per kind (a row table for a kind with `rows`, in
 *           model-rows.js), the workspace the app remembers
 *           (AIMEAT.organism.recall, chosen in the kit's workspacePicker). A record goes whole, so each
 *           save names the version it was made on, and is made again on the newest when that has changed.
 *   app     the app's own server code: the calls the app gives to AIMEAT.data.model().
 * @structure mineStore · publicStore · teamStore · appStore: each { list, save, remove, domains } · savedByApp
 * @usage const store = mineStore(data, 'lent-items', 'loan'); await store.list();
 * @version-history
 *   v1.5.0 — 2026-12-28 — A deletion of what another member added says so in the person's language.
 *   v1.4.0 — 2026-12-26 — In a public kind a save with an id that only others hold makes the person's own record
 *     under it, whatever number of people have one. Such a record is `<maker>@@<id>` for the others from the first
 *     one on, and says the app's id in `_givenId` (security review portion 56).
 *   v1.4.0 — 2026-12-26 — Who holds a record (`writer`) and whether the person may save here (`mayWrite`), for a
 *     space of a workspace. teamPlace() takes how its workspace is found, for a place beside the main one.
 *   v1.3.1 — 2026-12-26 — What one person read or began to save in a workspace, their own record or the public one is
 *     not what the next person on the page saves on.
 *   v1.3.0 — 2026-12-25 — The app's own `save` is also told what changed, what was there before and which step it takes.
 *     `complete`: the fields the app puts on a record at each save, which the library itself still stores.
 *     `list` of a team kind: an app that keeps a copy on the device reads the records from there.
 *     The workspace is read by the spaces the loading kinds keep, never whole.
 *   v1.2.0 — 2026-12-25 — savedByApp: a team kind that people read in the workspace and the app's server code saves.
 *     Read without a page, `data.me` says whose records they are.
 *   v1.1.0 — 2026-12-25 — Security review portion 56: in a public kind a record keeps its maker (a
 *     stranger's record with the same id stands beside it and only the maker saves it); what is known
 *     about a record and the chosen workspace is asked again for the next person on the page; a save that
 *     another workspace is opened under is refused, so no field of one goes into a record of the other.
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */
import { applyPatch, say } from './model-fields.js';
import { UUID } from './model-refs.js';
import { accountNow } from '../_core/account-change.js';

/**
 * @typedef {object} Store
 * @property {() => Promise<any[]>} list  every record, each with its id
 * @property {(id: string, patch: Record<string, any>, whole: any, isNew: boolean, about?: SaveAbout) => Promise<any>} save
 *   `patch` is what changed, `whole` the record after it; answers the stored record when the store
 *   made changes of its own, else nothing
 * @property {(id: string, make: (rows: any[]) => Record<string, any>|null, fresh: boolean) => Promise<any[]>} [guarded]
 *   save for a kind with a rule: `make` gets the records as stored at this moment and answers the
 *   patch, or throws to refuse. The patch is stored only on those records, so when another device wrote
 *   in between, the newest are read and `make` is asked again. `fresh` asks for a read before the first
 *   try where the store would else use its last one. Answers the records it was made on
 * @property {boolean} [whole]  a save replaces the whole record, so every save goes through `guarded`
 * @property {(patches: Record<string, any>) => Promise<any>} [saveAll]  changes to many records in one write
 * @property {(id: string, rec: any) => Promise<any>} remove
 * @property {() => string[]} domains  the live domains that say a record changed; [] until known
 * @property {(workspace?: string) => Record<string, any>} [files]  the storage options a picture of this kind is saved with
 * @property {() => boolean} [byApp]  whether the app's own server code saves this kind
 * @property {(whole: any, before: any, patch: Record<string, any>) => Record<string, any>|null|undefined} [complete]
 *   the fields the app adds to a change, such as who changed the record last; null empties one
 * @property {(rec: any) => boolean} [owns]  whether the signed-in person may change the record
 * @property {(rec: any) => string} [writer]  the account that holds the record, '' when the store does not know
 * @property {(workspace?: string) => Promise<boolean|null>} [mayWrite]  whether the person may save here, null when it cannot be asked
 * @property {(id: string, change: boolean) => { id: string, isNew: boolean, given: boolean }} [claim]
 *   for a kind where each person keeps their own records: whose record a save with this id is about. Answers the
 *   person's own, or that a new one is made (`given`: it is stored with the id as the app's); throws NOT_YOURS for
 *   somebody else's. `change`: the call says that it changes a record that is there
 * @property {(id: string) => string} [named]  the id the record is listed under, for the id its app gave it or its whole one
 * @property {() => any[]} [others]  the records of other people as they are listed now
 */

/**
 * What the app's own `save(rec, isNew, about)` is told beside the record, so it can call the server action
 * that fits the change.
 * @typedef {object} SaveAbout
 * @property {Record<string, any>} patch  the fields that changed, as stored, a sum with its currency; null for one that was emptied
 * @property {any} before  the record as it was stored, with what the server put on it; null for a new one
 * @property {{ id: string|null, field: string, from: any, to: any }|null} move  the step of a choice with `moves`
 */

/**
 * @typedef {object} ModelOptions  what the app gives for the kinds its own server code keeps
 * @property {Record<string, any>} [stores]  kind → { list, save(rec, isNew, { patch, before, move }), remove(rec), live };
 *   a team kind the app keeps a copy of on the device gives `list` too, and calls load() when the copy changed;
 *   for a team kind the library saves, `complete(rec, before, patch)` → the fields that go with every change, such as who changed it
 * @property {() => Promise<Record<string, any[]>>} [load]  one call that answers every such kind: { loan: [...], item: [...] }
 * @property {(kind: string, rec: any, isNew: boolean, about?: SaveAbout) => any} [save]
 * @property {(kind: string, rec: any) => any} [remove]
 * @property {Record<string, any>} [refusals]  the server's refusal code → the sentence the person reads,
 *   or `{ field, message, ask }`, which the form shows at that field, or asks the fields `ask` names; also a function of the error
 * @property {Record<string, any>} [pictures]  the storage options a picture is saved with, such as `{ visibility: 'members' }`; the person's own unless said
 * @property {string|string[]} [live]  the live domains that say the records changed, such as "ext:lent-items"
 */

/** A store with nowhere to keep records yet: a state of the collection, not a failure. */
export class StoreWaits extends Error {
  /** @param {'signedOut'|'unset'} state @param {string} message */
  constructor(state, message) {
    super(message);
    this.state = state;
    /** The code a refused save carries, for a place that is not there. @type {string|undefined} */
    this.code = undefined;
  }
}

/** The records of a collection record, oldest first: the ids are made in the order of time. @param {any} value @returns {any[]} */
function rowsOf(value) {
  const items = value && typeof value === 'object' && value.items && typeof value.items === 'object' ? value.items : {};
  return Object.keys(items).filter(function (id) { return items[id] && typeof items[id] === 'object'; }).sort()
    .map(function (id) { return Object.assign({}, items[id], { id: id }); });
}

/** How often a save starts again on newer records before it gives up. */
const TRIES = 5;

/** The signed-in person, as their records and files name them. */
export const myName = accountNow;

/** A write that began for one person does not go on as the next one. @param {string} who */
function stillFor(who) {
  if (myName() !== who) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
}

/** Between the maker's name and the id, in the id of another person's record whose id the app gave. */
const OF = '@@';
/** Such an id: the maker's full name, then the id. */
const OF_MAKER = /^([^@]+@[^@]+)@@([^]+)$/;

/**
 * The id the app gave, beside the record's own: what records of several people under one id have in common.
 * It is stored in a record that is made with an id from the app, and only said of an older one when it is
 * read. A field of a model starts with a letter, so none has this name.
 */
export const GIVEN = '_givenId';

/** Whether a record was stored as one that each person has their own of. @param {any} r */
const isGiven = (r) => r[GIVEN] === r.id;

/** A record as it is read, with the id its app gave. @param {any} r */
const noted = (r) => (isGiven(r) || UUID.test(r.id) ? r : Object.assign({}, r, { [GIVEN]: r.id }));

/** What is known of the person's own record: its text as read, '' once this page changed it, and isGiven(). @typedef {{ text: string, given: boolean }} Own */

/** @param {any[]} rows  as stored @returns {Map<string, Own>} */
const ownOf = (rows) => new Map(rows.map(function (r) { return [r.id, { text: JSON.stringify(r), given: isGiven(r) }]; }));

/**
 * The records of other people beside the person's own, each id one record. The person's own keeps its id.
 * A record made with an id the app gave is `<maker>@@<id>` for everybody else, however many people have one
 * under that id: each is its maker's, also when two say the same.
 * A record from before `_givenId`, or one whose id the library made, keeps its plain id while it is the only
 * one with it. An id is what its writer chose, so a stranger can use the id of another person's record: two
 * with one id and different content both get `<maker>@@<id>`, because nobody can say here who had it first,
 * and a link to the id must not open the other one's text. The same content twice is one record: link()
 * makes such copies.
 * @param {Map<string, Own>} own @param {{ owner: string, rows: any[] }[]} others @returns {any[]} rows
 */
function besideOwn(own, others) {
  /** @type {Map<string, string>} */
  const seen = new Map(Array.from(own.entries()).map(function (e) { return [e[0], e[1].text]; }));
  const twice = new Set(own.keys());
  /** @type {Set<string>} */
  const same = new Set();
  const all = others.flatMap(function (o) { return o.rows.map(function (r) { return { owner: o.owner, rec: r, text: JSON.stringify(r) }; }); });
  all.forEach(function (x) {
    const id = x.rec.id;
    if (!seen.has(id)) seen.set(id, x.text);
    else if (seen.get(id) !== x.text) twice.add(id);
  });
  return all.flatMap(function (x) {
    const id = x.rec.id;
    if (!isGiven(x.rec)) {
      if (!twice.has(id) && id.indexOf(OF) < 0) {
        if (same.has(id)) return [];
        same.add(id);
        return [noted(x.rec)];
      }
      if (own.has(id) && seen.get(id) === x.text) return [];
    }
    return [Object.assign({}, x.rec, { id: x.owner + OF + id, [GIVEN]: id })];
  });
}

/** What the workspace read adds to a record (`_version`, `_updatedAt`) is not the record's, and is never stored in it. @param {any} v */
function withoutRead(v) {
  /** @type {any} */
  const out = {};
  Object.keys(v || {}).forEach(function (k) { if (k.charAt(0) !== '_') out[k] = v[k]; });
  return out;
}

/** One memory record that holds the collection. @param {any} data @param {string} key @param {'owner'|'public'} visibility */
function collectionRecord(data, key, visibility) {
  /** Whose record is known to be there: each person has one of their own. @type {string|null} */
  let existsFor = null;
  /**
   * The visibility is said when the record is made and not again, so a person who changed it keeps that.
   * Whether it is there is asked of the record itself: a list of public records leaves a private one out.
   * @param {Record<string, any>} items
   */
  const write = async function (items) {
    const who = myName();
    const exists = existsFor === who || !!(await data.getEntry(key));
    stillFor(who);
    try {
      await data.patch(key, { items: items }, exists ? {} : { visibility: visibility, ifVersion: 0 });
    } catch (e) {
      // Another device made the record in between, so this is a change to it.
      if (exists || /** @type {any} */ (e).code !== 'VERSION_CONFLICT') throw e;
      stillFor(who);
      await data.patch(key, { items: items }, {});
    }
    existsFor = who;
  };
  return {
    async read() {
      const who = myName();
      // The person's own record alone: get() would answer the app maker's public one where there is none.
      const entry = await data.getEntry(key);
      existsFor = entry ? who : null;
      return rowsOf(entry && entry.value);
    },
    /** @param {string} id @param {Record<string, any>} patch */
    async save(id, patch) { await write({ [id]: patch }); },
    /** @param {Record<string, any>} patches */
    async saveAll(patches) { await write(patches); },
    /** @param {string} id @param {(rows: any[]) => Record<string, any>|null} make */
    async guarded(id, make) {
      const who = myName();
      for (let n = 1; ; n++) {
        const entry = await data.getEntry(key);
        stillFor(who);
        const rows = rowsOf(entry && entry.value);
        const patch = make(rows);
        if (!patch) return rows;
        try {
          // Version 0 is "not there yet", so two devices that both make the first record do not pass each other.
          await data.patch(key, { items: { [id]: patch } }, entry ? { ifVersion: entry.version } : { ifVersion: 0, visibility: visibility });
          existsFor = who;
          return rows;
        } catch (e) {
          if (/** @type {any} */ (e).code !== 'VERSION_CONFLICT' || n >= TRIES) throw e;
        }
      }
    },
    /** @param {string} id */
    async remove(id) { await write({ [id]: null }); },
  };
}

/** @param {any} data @param {string} app @param {string} kind @returns {Store} */
export function mineStore(data, app, kind) {
  const rec = collectionRecord(data, app + '.' + kind, 'owner');
  return { list: rec.read, save: rec.save, saveAll: rec.saveAll, guarded: rec.guarded, remove: rec.remove, domains: function () { return ['memory']; }, files: function () { return { visibility: 'owner' }; } };
}

/** @param {any} data @param {string} app @param {string} kind @returns {Store} */
export function publicStore(data, app, kind) {
  const key = app + '.' + kind;
  const rec = collectionRecord(data, key, 'public');
  /** @type {Map<string, Own>} */
  let own = new Map();
  /** What the others keep, as last read: a rule sees it beside the person's own newest records. @type {{ owner: string, rows: any[] }[]} */
  let others = [];
  /** The same as they are listed. @type {any[]} */
  let theirs = [];
  /** An id the app gave → the id of the only listed record with it, or null where there are several. @type {Map<string, string|null>} */
  let only = new Map();
  /** The person's own records deleted in this page, by person and id: what Undo gives back. @type {Map<string, boolean>} */
  const gone = new Map();
  const goneKey = function (/** @type {string} */ id) { return myName() + '\n' + id; };
  const listTheirs = function () {
    theirs = besideOwn(own, others);
    only = new Map();
    theirs.forEach(function (r) { if (r[GIVEN]) only.set(r[GIVEN], only.has(r[GIVEN]) ? null : r.id); });
  };
  const isTheirs = function (/** @type {string} */ id) { return !own.has(id) && theirs.some(function (r) { return r.id === id; }); };
  const me = function () { return data.me || myName(); };
  /** The person's own record's id where the id names them as its maker. @param {string} id */
  const plain = function (id) {
    const m = own.has(id) ? null : OF_MAKER.exec(id);
    return m && m[1] === me() ? m[2] : id;
  };
  /** @param {Record<string, any>} patches  by id, what was stored of the person's own records */
  const saved = function (patches) {
    Object.keys(patches).forEach(function (id) {
      const was = own.get(id);
      own.set(id, { text: '', given: patches[id][GIVEN] === id || (!!was && was.given) });
    });
    listTheirs();
  };
  return {
    async list() {
      // The person's own record is read beside the public ones, so they see it also when they made it private.
      const read = await Promise.all([data.list({ prefix: key }), data.discover(key, { limit: 200, includeMine: false })]);
      const rows = function (/** @type {any[]} */ found) { return found.filter(function (r) { return r.key === key; }); };
      const mine = rows((read[0] && read[0].items) || []).filter(function (r) { return r.visibility === 'public' || !r.owner_gaii || r.owner_gaii === me(); });
      const from = new Set(mine.map(function (r) { return r.owner_gaii; }));
      const items = mine.flatMap(function (r) { return rowsOf(r.value); });
      own = ownOf(items);
      others = rows(read[1]).filter(function (r) { return !from.has(r.owner_gaii); }).map(function (r) { return { owner: String(r.owner_gaii), rows: rowsOf(r.value) }; });
      listTheirs();
      return items.map(noted).concat(theirs);
    },
    claim(asked, change) {
      const id = plain(asked);
      if (own.has(id)) return { id: id, isNew: false, given: false };
      const back = gone.get(goneKey(id));
      // The id of somebody else's record, or one that the library made for theirs, is no id the app gives to
      // everybody. A plain one that the app gave them is refused only when the call says that it is a change.
      if (OF_MAKER.test(id) || (isTheirs(id) && back === undefined && (change || UUID.test(id) || id.indexOf(OF) >= 0))) {
        throw Object.assign(new Error(say('notYours')), { code: 'NOT_YOURS' });
      }
      return { id: id, isNew: true, given: back === undefined || back };
    },
    named(id) {
      const at = plain(id);
      return at !== id ? (own.has(at) ? at : id) : own.has(id) ? id : only.get(id) || id;
    },
    others: function () { return theirs; },
    async save(id, patch) {
      const who = myName();
      await rec.save(id, patch);
      if (myName() === who) saved({ [id]: patch });
    },
    /** What link() changes in every record at once: each person's own part is theirs to write. */
    async saveAll(patches) {
      /** @type {Record<string, any>} */
      const mine = {};
      Object.keys(patches).forEach(function (id) { if (!isTheirs(id)) mine[id] = patches[id]; });
      if (!Object.keys(mine).length) return;
      const who = myName();
      await rec.saveAll(mine);
      if (myName() === who) saved(mine);
    },
    async guarded(id, make) {
      // The id is the person's own from here on, so a record of somebody else is never the one that is changed.
      const beside = function (/** @type {any[]} */ rows) {
        const now = ownOf(rows);
        if (!now.has(id)) now.set(id, { text: '', given: false });
        return rows.map(noted).concat(besideOwn(now, others));
      };
      const who = myName();
      /** @type {any} */
      let patch = null;
      const mine = await rec.guarded(id, function (rows) { patch = make(beside(rows)); return patch; });
      if (myName() === who) saved({ [id]: patch || {} });
      return beside(mine);
    },
    async remove(id) {
      const who = myName();
      const at = goneKey(id);
      const was = own.get(id);
      await rec.remove(id);
      if (!was) return;
      gone.set(at, was.given);
      if (myName() === who) { own.delete(id); listTheirs(); }
    },
    domains: function () { return ['memory']; },
    files: function () { return { visibility: 'public' }; },
    owns: function (r) { return own.has(r.id); },
  };
}

/**
 * The team kinds of one model share a workspace, so they share its reads: collections that load
 * together make one request.
 * @param {any} organism  AIMEAT.organism @param {string} app
 * @param {() => Promise<{ orgId: string, wsId: string }|null>} [find]  how the workspace is found; without it, the one the app remembers
 */
export function teamPlace(organism, app, find) {
  /** @type {{ orgId: string, wsId: string }|null} */
  let at = null;
  /** @type {Promise<any>|null} */
  let asking = null;
  /** The read that has not left yet, with the spaces asked so far. @type {{ spaces: Set<string>, answer: Promise<any> }|null} */
  let next = null;
  /** One more at each choice, also the one a change of the account makes: an answer asked before it is not used. */
  let turn = 0;
  return {
    /** @param {{ orgId: string, wsId: string }|null} choice */
    choose(choice) { at = choice; asking = null; next = null; turn++; },
    /** @returns {Promise<{ orgId: string, wsId: string }>} */
    async where() {
      if (!at) {
        const asked = turn;
        // Many kinds ask at the first load; the choice is looked up once for all of them.
        if (!asking) {
          const mine = find ? find() : organism.recall(app, { verify: true });
          asking = mine;
          const over = function () { if (asking === mine) asking = null; };
          mine.then(over, over);
        }
        const found = await asking;
        if (asked !== turn) return this.where();
        if (!at) at = found;
      }
      if (!at) throw new StoreWaits('unset', 'No workspace has been chosen for the app yet.');
      return at;
    },
    /**
     * What the workspace holds in a space, and which workspace it is.
     * @param {string} space  the space's name or namespace
     * @returns {Promise<{ place: { orgId: string, wsId: string }, answer: any }>}
     */
    async read(space) {
      const asked = turn;
      const place = await this.where();
      if (asked !== turn) return this.read(space);
      if (!next) {
        const spaces = /** @type {Set<string>} */ (new Set());
        // The kinds that load together ask one read, of their own spaces alone; a later load asks again.
        /** @type {{ spaces: Set<string>, answer: Promise<any> }} */
        const mine = { spaces: spaces, answer: Promise.resolve().then(function () {
          if (next === mine) next = null;
          return organism.read(place.orgId, place.wsId, { spaces: Array.from(spaces) });
        }) };
        next = mine;
      }
      next.spaces.add(space);
      try {
        const answer = await next.answer;
        if (asked === turn) return { place: place, answer: answer };
      } catch (e) { if (asked === turn) throw e; }
      return this.read(space);
    },
    domains() { return at ? ['workspace:' + at.orgId + '/' + at.wsId] : []; },
    files() { return at ? { visibility: 'workspace', workspaceRef: at.orgId + '/' + at.wsId } : { visibility: 'owner' }; },
  };
}

/** @param {any} organism @param {ReturnType<typeof teamPlace>} place @param {string} kind  the space's name or namespace @returns {Store} */
export function teamStore(organism, place, kind) {
  /** The records as last read or saved, each with the version it has there and who holds it. @type {Map<string, { rec: any, version: number|undefined, writer: string }>} */
  let known = new Map();
  let knownIn = '';
  /** Who read them: what one person read is not what the next one saves on. */
  let knownBy = '';
  const isOf = function (/** @type {string} */ home) { return knownIn === home && knownBy === myName(); };
  /** The space's namespace: a deletion knows a space by that alone, and its name may be another word. */
  let namespace = kind;

  const read = async function () {
    const who = myName();
    const { place: w, answer } = await place.read(kind);
    const space = (answer.spaces || []).find(function (/** @type {any} */ s) { return s.namespace === kind || s.name === kind; });
    namespace = (space && space.namespace) || kind;
    known = new Map((space ? space.items : []).map(function (/** @type {any} */ i) {
      // A record that is only a draft has no published version yet.
      return [String(i.id), { rec: Object.assign(withoutRead(i.latest || i.draft), { id: i.id }), version: i.latest ? i.latest._version : 0, writer: String((i.latest || i.draft || {})._writtenBy || '') }];
    }));
    knownIn = w.orgId + '/' + w.wsId;
    knownBy = who;
    return rows();
  };
  const rows = function () { return Array.from(known.values()).map(function (k) { return k.rec; }); };

  /** The bulk calls answer 200 with a refusal inside. @param {any} res @param {string} id */
  const check = function (res, id) {
    const all = [].concat((res && res.results) || [], Array.isArray(res && res.failed) ? res.failed : []);
    const row = /** @type {any} */ (all.find(function (/** @type {any} */ r) { return r && (r.id || r.instance) === id; }));
    if (!row || !(row.ok === false || row.reason)) return row || {};
    const why = (row.violations || [])[0] || {};
    const stale = row.code === 'VERSION_CONFLICT' || why.schema_rule === 'write_guard_version_mismatch';
    throw Object.assign(new Error(row.message || why.message || row.reason || row.error || 'The record was not saved.'), { code: stale ? 'VERSION_CONFLICT' : row.code });
  };

  /** @type {NonNullable<Store['guarded']>} */
  const guarded = async function (id, make, fresh) {
    const w = await place.where();
    const home = w.orgId + '/' + w.wsId;
    const who = myName();
    if (fresh || !isOf(home)) await read();
    for (let n = 1; ; n++) {
      // Another workspace was opened while this read: its records are not what the save is made on.
      if (!isOf(home)) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
      stillFor(who);
      const before = rows();
      const patch = make(before);
      if (!patch) return before;
      const old = known.get(id);
      const at = old ? old.version : 0;
      const value = applyPatch(old ? old.rec : { id: id }, patch);
      try {
        // Version 0 is "not there yet"; the node refuses any version but the newest.
        const done = check(await organism.publishRecords(w.orgId, w.wsId, namespace, [{ id: id, value: value }], { [id]: at }), id);
        // An unchanged record keeps its version. A wrong guess here costs one more read, never a change.
        if (isOf(home)) known.set(id, { rec: value, version: done.skipped || at === undefined ? at : at + 1, writer: done.skipped && old ? old.writer : organism.me || myName() || '' });
        return before;
      } catch (e) {
        if (/** @type {any} */ (e).code !== 'VERSION_CONFLICT' || n >= TRIES) throw e;
        await read();
      }
    }
  };

  return {
    list: read,
    whole: true,
    guarded: guarded,
    async save(id, patch, whole, isNew) {
      // A record that another device deleted is not made again from the one field changed here.
      await guarded(id, function (now) { return isNew || now.some(function (r) { return String(r.id) === id; }) ? patch : null; }, false);
    },
    async remove(id) {
      const w = await place.where();
      const home = w.orgId + '/' + w.wsId;
      if (!isOf(home)) await read();
      const res = await organism.deleteRecords(w.orgId, w.wsId, namespace, [id]);
      // The node deletes a record for the one who added it, and says of another's only that it found nothing, as
      // it does of one that somebody has deleted meanwhile.
      if ((res && Array.isArray(res.failed) ? res.failed : []).some(function (/** @type {any} */ f) { return f && f.id === id && !f.code; })) {
        await read();
        if (known.has(id)) throw Object.assign(new Error(say('notAdder')), { code: 'NOT_YOURS' });
      } else check(res, id);
      if (isOf(home)) known.delete(id);
    },
    writer: function (rec) { const k = known.get(String(rec.id)); return k ? k.writer : ''; },
    async mayWrite() {
      const w = await place.where();
      // The right is asked of the namespace, which the read of the space knows.
      if (knownIn !== w.orgId + '/' + w.wsId) await read();
      return typeof organism.mayWrite === 'function' ? organism.mayWrite(w.orgId, w.wsId, namespace) : null;
    },
    domains: place.domains,
    files: place.files,
  };
}

/**
 * A team kind whose rules the app's server code holds: people read it in the workspace, and a save goes
 * through what the app gave for the kind, `stores: { deal: { save, remove } }`. The app gives that after the
 * model is made, so it is asked at each call. With `complete` instead of `save` the workspace store saves the
 * record, on its version, and the app only adds the fields that go with every change of it. An app that keeps a
 * copy of the kind on the device gives `list` as well: the records are then read from that copy, and the app says
 * when it changed (`load()`), so the workspace is not read a second time.
 * @param {Store} store @param {{ list?: () => any, save?: (rec: any, isNew: boolean, about?: SaveAbout) => any, complete?: Store['complete'],
 *   remove?: (rec: any) => any, live?: string|string[] }} own
 * @param {string} kind @returns {Store}
 */
export function savedByApp(store, own, kind) {
  return {
    list: async function () { return own.list ? (await own.list()) || [] : store.list(); },
    files: store.files,
    writer: store.writer,
    mayWrite: store.mayWrite,
    byApp: function () { return !!own.save; },
    complete: function (whole, before, patch) { return own.complete && !own.save ? own.complete(whole, before, patch) : null; },
    get guarded() { return own.save ? undefined : store.guarded; },
    get whole() { return !own.save && !!store.whole; },
    async save(id, patch, whole, isNew, about) { return own.save ? own.save(whole, isNew, about) : store.save(id, patch, whole, isNew); },
    async remove(id, rec) {
      if (own.remove) return own.remove(rec);
      if (own.save) throw new Error('"' + kind + '" is saved by the app\'s own server code, and the app gave no `remove` for it.');
      return store.remove(id, rec);
    },
    domains: function () { return (own.list ? [] : store.domains()).concat(own.live || []); },
  };
}

/**
 * The app's own server code. `calls` is what the app gave for this kind, over what it gave for all.
 * @param {{ load?: () => Promise<Record<string, any[]>>, live?: string|string[], pictures?: Record<string, any>,
 *   save?: (kind: string, rec: any, isNew: boolean, about?: SaveAbout) => any, remove?: (kind: string, rec: any) => any }} all
 * @param {{ list?: () => any, save?: (rec: any, isNew: boolean, about?: SaveAbout) => any, remove?: (rec: any) => any, live?: string|string[] }} own
 * @param {string} kind @returns {Store}
 */
export function appStore(all, own, kind) {
  const missing = function (/** @type {string} */ what) {
    return new Error('"' + kind + '" is kept by the app\'s own server code, and the app gave no `' + what + '` for it: AIMEAT.data.model({ stores: { ' + kind + ': { ' + what + ': … } } }).');
  };
  return {
    async list() {
      if (own.list) return (await own.list()) || [];
      if (!all.load) throw missing('list');
      return ((await all.load()) || {})[kind] || [];
    },
    async save(id, patch, whole, isNew, about) {
      if (own.save) return own.save(whole, isNew, about);
      if (all.save) return all.save(kind, whole, isNew, about);
      throw missing('save');
    },
    async remove(id, rec) {
      if (own.remove) return own.remove(rec);
      if (all.remove) return all.remove(kind, rec);
      throw missing('remove');
    },
    domains: function () { return /** @type {string[]} */ ([]).concat(own.live || all.live || []); },
    files: function () { return all.pictures || { visibility: 'owner' }; },
  };
}
