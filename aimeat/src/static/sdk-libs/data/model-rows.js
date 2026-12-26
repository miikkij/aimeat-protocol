/**
 * @file data/model-rows.js
 * @description The store of a team kind whose records are the rows of a workspace row table
 *   (`"store": "team", "rows": true`): the shape for what a group gathers in thousands, where a record
 *   space reads all of itself on every change. Same calls as the stores of model-stores.js.
 *
 *   A row is replaced whole and has no history of its own, which decides three things here:
 *
 *     a save       names the version of the row it was made on. When somebody changed the row meanwhile,
 *                  the newest is read and the change is made again on that, so two people who change
 *                  different fields of one row both keep their change.
 *     a read       takes the whole table once, page by page, and after that only what changed since. The
 *                  number of rows says when one is gone, which no change tells, and then all is read again.
 *     a deletion   leaves an empty row that says when: an app may never delete a row of a group. What the
 *                  record held is gone from it, and a deletion taken back writes the record again. A table
 *                  whose other app marks a deleted row and keeps it names that field (`gone`), and then this
 *                  app marks its deletions the same way. A table whose rows have required fields and which names
 *                  no such field has no form for a deletion: nothing is written, and the person is told so.
 * @structure rowStore(rows, place, space, opts): Store
 * @usage const store = rowStore(AIMEAT.rows, place, 'crm.rows.contact', { at: 'day', days: 90 });
 * @version-history
 *   v1.2.1 — 2026-12-26 — A save that began for one person is not tried again as the next one on the page.
 *   v1.2.0 — 2026-12-26 — What one person read is not shown to the next person on the page, an answer that comes
 *     after another workspace was opened is asked again, and a save opened in the one is refused in the other.
 *   v1.1.0 — 2026-12-25 — `gone`: the field with which a shared table marks a deleted row. A deletion the
 *     table's schema refuses says so (NOT_DELETED).
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-tietomalli-lukee-ty-tilan-rivitaulut-dokument).
 */
import { applyPatch, say } from './model-fields.js';
import { accountNow } from '../_core/account-change.js';

/** @typedef {import('./model-stores.js').Store} Store */

const PAGE = 500;
const TRIES = 5;
/** A row gets its time before it is stored, so one may appear after a later one was read. */
const OVERLAP_MS = 60000;
const DAY_MS = 86400000;
/** The one field of a row whose record was deleted. */
const GONE = 'removed_at';

/** @param {any} body */
const isGone = function (body) { return !!body && typeof body[GONE] === 'string' && Object.keys(body).length === 1; };

/** The moment a day or a time means, or nothing when the field holds none. @param {any} v */
function instant(v) {
  const t = typeof v === 'string' && v ? Date.parse(v) : NaN;
  return isNaN(t) ? undefined : new Date(t).toISOString();
}

/**
 * @param {any} rows  AIMEAT.rows
 * @param {ReturnType<typeof import('./model-stores.js').teamPlace>} place
 * @param {string} space  the table's name or namespace in the workspace
 * @param {{ at?: string, days?: number, gone?: string }} opts  `at`: the date field that says when a record happened;
 *   `days`: only the rows of this many last days are read; `gone`: the field that is filled in a deleted row
 * @returns {Store}
 */
export function rowStore(rows, place, space, opts) {
  /** Every row as last read or saved, the emptied ones too. @type {Map<string, { rec: any, gone: boolean, hasId: boolean, version: string, at: string }>} */
  let known = new Map();
  let knownIn = '';
  /** Whose reading it is: a table may hold rows that one member may read and another may not. */
  let knownBy = '';
  let newest = '';
  /** Whether what is known is of this workspace and of the person who is signed in. @param {string} here */
  const isOf = function (here) { return knownIn === here && knownBy === accountNow(); };
  /** @param {{ orgId: string, wsId: string }} w */
  const nameOf = function (w) { return w.orgId + '/' + w.wsId; };

  /** The records, oldest first, as the other stores give theirs. */
  const live = function () {
    return Array.from(known.values()).filter(function (k) { return !k.gone; })
      .sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : String(a.rec.id) < String(b.rec.id) ? -1 : 1; })
      .map(function (k) { return k.rec; });
  };
  /** The start of what is read, for a kind that shows only its last days. */
  const since = function () { return opts.days ? new Date(Date.now() - opts.days * DAY_MS).toISOString() : undefined; };

  /** @param {any} r  a row as the node answers it */
  const take = function (r) {
    known.set(r.rowId, { rec: Object.assign({}, r.body, { id: r.rowId }), gone: isGone(r.body) || !!(opts.gone && r.body && r.body[opts.gone]), hasId: !!r.body && 'id' in r.body, version: r.updatedAt, at: r.occurredAt });
    if (r.updatedAt > newest) newest = r.updatedAt;
  };

  /** @param {{ orgId: string, wsId: string }} w @param {string} [changedSince] */
  const pages = async function (w, changedSince) {
    /** @type {string|null|undefined} */
    let cursor;
    const found = [];
    do {
      const page = await rows.read(w.orgId, w.wsId, space, { limit: PAGE, cursor: cursor, since: since(), changedSince: changedSince });
      found.push.apply(found, page.rows || []);
      cursor = page.cursor;
    } while (cursor);
    return found;
  };

  /** @param {boolean} [all] */
  const read = async function (all) {
    const w = await place.where();
    const here = nameOf(w);
    const who = accountNow();
    // Another workspace was opened or another person signed in while the rows came: they are not the ones to show.
    const moved = async function () { return nameOf(await place.where()) !== here || accountNow() !== who; };
    if (!all && isOf(here) && newest) {
      const from = new Date(Date.parse(newest) - OVERLAP_MS).toISOString();
      const answers = await Promise.all([pages(w, from), opts.days ? null : rows.stats(w.orgId, w.wsId, space)]);
      if (await moved() || !isOf(here)) return read(true);
      answers[0].forEach(take);
      if (opts.days) {
        const start = since() || '';
        known.forEach(function (k, id) { if (k.at < start) known.delete(id); });
        return live();
      }
      if (answers[1] && answers[1].rows === known.size) return live();
    }
    const found = await pages(w);
    if (await moved()) return read(true);
    known = new Map();
    newest = '';
    found.forEach(take);
    knownIn = here;
    knownBy = who;
    return live();
  };

  /** Store a row on the version it was read at. @param {{ orgId: string, wsId: string }} w @param {string} id @param {any} rec @param {any} body @param {boolean} gone */
  const put = async function (w, id, rec, body, gone) {
    const old = known.get(id);
    // A row that names no time gets the moment of the write, so a change says again when it happened.
    const at = (!gone && opts.at && instant(rec[opts.at])) || (old && old.at) || new Date().toISOString();
    const done = await rows.append(w.orgId, w.wsId, space, body, { rowId: id, occurredAt: at, expectedUpdatedAt: old ? old.version : null });
    if (!isOf(nameOf(w))) return;
    const version = (done.updated_at || {})[id] || '';
    known.set(id, { rec: rec, gone: gone, hasId: 'id' in body || (!!old && old.hasId), version: version, at: at });
    if (version > newest) newest = version;
  };

  /** Try on what is known, and again on the newest when the row had changed. @template T @param {(w: any) => Promise<T>} step @returns {Promise<T>} */
  const onNewest = async function (step) {
    const who = accountNow();
    const w = await place.where();
    if (!isOf(nameOf(w))) await read(true);
    for (let n = 1; ; n++) {
      // Another workspace was opened or another person signed in while this read: the save is not theirs.
      if (!isOf(nameOf(w)) || accountNow() !== who) throw Object.assign(new Error(say('moved')), { code: 'RECORD_CHANGED' });
      try { return await step(w); } catch (e) {
        if (/** @type {any} */ (e).code !== 'VERSION_CONFLICT' || n >= TRIES) throw e;
        // A row deleted for good tells no change, so the last tries read everything.
        await read(n > 1);
      }
    }
  };

  /** @type {NonNullable<Store['guarded']>} */
  const guarded = async function (id, make, fresh) {
    if (fresh) await read();
    return onNewest(async function (w) {
      const before = live();
      const patch = make(before);
      if (!patch) return before;
      const old = known.get(id);
      const rec = applyPatch(old && !old.gone ? old.rec : { id: id }, patch);
      const body = Object.assign({}, rec);
      // The row has the id already; it is written into the body only where the table's rows hold it, or the app
      // puts it there with `complete`.
      if (!(old ? old.hasId : 'id' in patch || Array.from(known.values()).some(function (k) { return k.hasId; }))) delete body.id;
      await put(w, id, rec, body, false);
      return before;
    });
  };

  return {
    list: function () { return read(); },
    whole: true,
    guarded: guarded,
    async save(id, patch, whole, isNew) {
      await guarded(id, function (now) { return isNew || now.some(function (r) { return String(r.id) === id; }) ? patch : null; }, false);
    },
    async remove(id) {
      await onNewest(async function (w) {
        const old = known.get(id);
        if (!old || old.gone) return;
        const now = new Date().toISOString();
        const marked = Object.assign({}, old.rec, opts.gone ? { [opts.gone]: now } : null);
        if (!old.hasId) delete marked.id;
        try {
          await put(w, id, opts.gone ? old.rec : { id: id }, opts.gone ? marked : { [GONE]: now }, true);
        } catch (e) {
          if (/** @type {any} */ (e).code !== 'SCHEMA_VALIDATION_FAILED') throw e;
          throw Object.assign(new Error(say('keeps'), { cause: e }), { code: 'NOT_DELETED' });
        }
      });
    },
    domains: place.domains,
    files: place.files,
  };
}

/** The table as the workspace declares it, open to this app. @param {string} name @param {any} raw @param {string|null} app  `owner/filename` */
export function rowSpace(name, raw, app) {
  return Object.assign({
    name: name, namespace: raw.space || name, schemaRef: 'schema:' + name + '@1', backing: 'rows', writeRole: 'member',
    cardinality: 'many', mode: 'records', indexOn: (raw.rows && raw.rows.by) || [],
  }, app ? { apps: [app] } : {});
}
