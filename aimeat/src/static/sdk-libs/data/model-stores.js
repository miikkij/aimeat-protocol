/**
 * @file data/model-stores.js
 * @description Where the records of an app's data model are kept: one adapter per `store` a kind may
 *   name, all with the same four calls, so the collection (model.js) knows none of the differences.
 *
 *   mine    the signed-in person's own memory: one record `<app>.<kind>` = { items: { <id>: rec } },
 *           readable by the person and their agents. A change goes as a merge patch of the one item,
 *           so two open tabs, or a tab and an AI, do not write over each other.
 *   public  the same record, public: every user keeps their own, and a list reads everybody's.
 *   team    a workspace of an organism: one space per kind, the workspace the app remembers
 *           (AIMEAT.organism.recall, chosen in the kit's workspacePicker).
 *   app     the app's own server code: the calls the app gives to AIMEAT.data.model().
 * @structure mineStore · publicStore · teamStore · appStore: each { list, save, remove, domains }
 * @usage const store = mineStore(data, 'lent-items', 'loan'); await store.list();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-atelier-taso-2-tietomalli-ensin-komponentit-siihen-kytkettyn).
 */

/**
 * @typedef {object} Store
 * @property {() => Promise<any[]>} list  every record, each with its id
 * @property {(id: string, patch: Record<string, any>, whole: any, isNew: boolean) => Promise<any>} save
 *   `patch` is what changed, `whole` the record after it; answers the stored record when the store
 *   made changes of its own, else nothing
 * @property {(id: string, make: (rows: any[]) => Record<string, any>|null) => Promise<any[]>} [guarded]
 *   save for a kind with a rule: `make` gets the records as stored at this moment and answers the
 *   patch, or throws to refuse. The patch is stored only on those records, so when another device wrote
 *   in between, the newest are read and `make` is asked again. Answers the records it was made on
 * @property {(patches: Record<string, any>) => Promise<any>} [saveAll]  changes to many records in one write
 * @property {(id: string, rec: any) => Promise<any>} remove
 * @property {() => string[]} domains  the live domains that say a record changed; [] until known
 * @property {() => Record<string, any>} [files]  the storage options a picture of this kind is saved with
 * @property {(rec: any) => boolean} [owns]  whether the signed-in person may change the record
 */

/** A store with nowhere to keep records yet: a state of the collection, not a failure. */
export class StoreWaits extends Error {
  /** @param {'signedOut'|'unset'} state @param {string} message */
  constructor(state, message) { super(message); this.state = state; }
}

/** The records of a collection record, oldest first: the ids are made in the order of time. @param {any} value @returns {any[]} */
function rowsOf(value) {
  const items = value && typeof value === 'object' && value.items && typeof value.items === 'object' ? value.items : {};
  return Object.keys(items).filter(function (id) { return items[id] && typeof items[id] === 'object'; }).sort()
    .map(function (id) { return Object.assign({}, items[id], { id: id }); });
}

/** How often a save starts again on newer records before it gives up. */
const TRIES = 5;

/** One memory record that holds the collection. @param {any} data @param {string} key @param {'owner'|'public'} visibility */
function collectionRecord(data, key, visibility) {
  let exists = false;
  /** @param {Record<string, any>} items */
  const write = async function (items) {
    // The visibility is said when the record is made and not again, so a person who shared it keeps that.
    await data.patch(key, { items: items }, exists ? {} : { visibility: visibility });
    exists = true;
  };
  return {
    async read() {
      const value = await data.get(key);
      exists = value !== null && value !== undefined;
      return rowsOf(value);
    },
    seen(/** @type {boolean} */ v) { exists = v; },
    /** @param {string} id @param {Record<string, any>} patch */
    async save(id, patch) { await write({ [id]: patch }); },
    /** @param {Record<string, any>} patches */
    async saveAll(patches) { await write(patches); },
    /** @param {string} id @param {(rows: any[]) => Record<string, any>|null} make */
    async guarded(id, make) {
      for (let n = 1; ; n++) {
        const entry = exists ? await data.getEntry(key) : null;
        const rows = rowsOf(entry && entry.value);
        const patch = make(rows);
        if (!patch) return rows;
        try {
          // Version 0 is "not there yet", so two devices that both make the first record do not pass each other.
          await data.patch(key, { items: { [id]: patch } }, entry ? { ifVersion: entry.version } : { ifVersion: 0, visibility: visibility });
          exists = true;
          return rows;
        } catch (e) {
          if (/** @type {any} */ (e).code !== 'VERSION_CONFLICT' || n >= TRIES) throw e;
          exists = true;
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
  /** @type {Set<string>} */
  let own = new Set();
  /** What the others keep, as last read: a rule sees it beside the person's own newest records. @type {any[]} */
  let theirs = [];
  return {
    async list() {
      const rows = (await data.discover(key, { limit: 200 })).filter(function (/** @type {any} */ r) { return r.key === key; });
      const next = new Set();
      /** @type {any[]} */
      const others = [];
      const out = rows.flatMap(function (/** @type {any} */ r) {
        const items = rowsOf(r.value);
        if (r.mine) { rec.seen(true); items.forEach(function (i) { next.add(i.id); }); }
        else others.push.apply(others, items);
        return items;
      });
      own = next;
      theirs = others;
      return out;
    },
    async save(id, patch) { await rec.save(id, patch); own.add(id); },
    async guarded(id, make) {
      const mine = await rec.guarded(id, function (rows) { return make(rows.concat(theirs)); });
      own.add(id);
      return mine.concat(theirs);
    },
    remove: rec.remove,
    domains: function () { return ['memory']; },
    files: function () { return { visibility: 'public' }; },
    owns: function (r) { return own.has(r.id); },
  };
}

/**
 * The team kinds of one model share a workspace, so they share its reads: collections that load
 * together make one request.
 * @param {any} organism  AIMEAT.organism @param {string} app
 */
export function teamPlace(organism, app) {
  /** @type {{ orgId: string, wsId: string }|null} */
  let at = null;
  /** @type {Promise<any>|null} */
  let reading = null;
  return {
    /** @param {{ orgId: string, wsId: string }|null} choice */
    choose(choice) { at = choice; reading = null; },
    async where() {
      if (!at) at = await organism.recall(app, { verify: true });
      if (!at) throw new StoreWaits('unset', 'No workspace has been chosen for the app yet.');
      return at;
    },
    async read() {
      const place = await this.where();
      if (!reading) {
        reading = organism.read(place.orgId, place.wsId);
        // The answer is shared by the calls made at the same time, never kept for a later load.
        const over = function () { reading = null; };
        reading.then(over, over);
      }
      return reading;
    },
    domains() { return at ? ['workspace:' + at.orgId + '/' + at.wsId] : []; },
    files() { return at ? { visibility: 'workspace', workspaceRef: at.orgId + '/' + at.wsId } : { visibility: 'owner' }; },
  };
}

/** @param {any} organism @param {ReturnType<typeof teamPlace>} place @param {string} kind @returns {Store} */
export function teamStore(organism, place, kind) {
  /** The bulk calls answer 200 with a refusal inside. @param {any} res @param {string} id */
  const check = function (res, id) {
    const rows = [].concat((res && res.results) || [], Array.isArray(res && res.failed) ? res.failed : []);
    const bad = /** @type {any} */ (rows.find(function (/** @type {any} */ r) { return r && (r.id || r.instance) === id && (r.ok === false || r.reason); }));
    if (bad) throw Object.assign(new Error(bad.message || bad.reason || bad.error || 'The record was not saved.'), { code: bad.code });
  };
  return {
    async list() {
      const read = await place.read();
      const space = (read.spaces || []).find(function (/** @type {any} */ s) { return s.namespace === kind || s.name === kind; });
      return space ? space.items.map(function (/** @type {any} */ i) { return Object.assign({}, i.latest || i.draft, { id: i.id }); }) : [];
    },
    async save(id, patch, whole) {
      const w = await place.where();
      check(await organism.publishRecords(w.orgId, w.wsId, kind, [{ id: id, value: whole }]), id);
    },
    async remove(id) {
      const w = await place.where();
      check(await organism.deleteRecords(w.orgId, w.wsId, kind, [id]), id);
    },
    domains: place.domains,
    files: place.files,
  };
}

/**
 * The app's own server code. `calls` is what the app gave for this kind, over what it gave for all.
 * @param {{ load?: () => Promise<Record<string, any[]>>, live?: string|string[], pictures?: Record<string, any>,
 *   save?: (kind: string, rec: any, isNew: boolean) => any, remove?: (kind: string, rec: any) => any }} all
 * @param {{ list?: () => any, save?: (rec: any, isNew: boolean) => any, remove?: (rec: any) => any, live?: string|string[] }} own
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
    async save(id, patch, whole, isNew) {
      if (own.save) return own.save(whole, isNew);
      if (all.save) return all.save(kind, whole, isNew);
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
