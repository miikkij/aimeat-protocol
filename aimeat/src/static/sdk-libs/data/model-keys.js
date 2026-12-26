/**
 * @file data/model-keys.js
 * @description The store of a kind of the person's own whose every record is a memory record of its own
 *   (`"store": "mine", "key": "budget.plans.<id>"`): the shape for one large thing, such as a plan with its
 *   lines, that the app, an agent and the person's other devices all write. A key without `<id>` is a kind
 *   with one record, whose id is `only`. Same calls as the stores of model-stores.js.
 *
 *     a read       takes every record under the prefix, the person's own and those their agents keep. Two
 *                  copies of one key are one record: the person's own goes first, then the newest.
 *     a save       names the version the record was read at. Somebody changed it meanwhile: nothing is
 *                  stored, the newest is read, and the person is told (VERSION_CONFLICT). A record an agent
 *                  keeps is saved whole into the person's own memory, and the agent's copy is left as it is.
 *     a removal    takes every copy of the key, also those the person's agents keep: with one of them left the
 *                  record would come back at the next read.
 *     a failed read  is never saved over: a save reads again first, and is refused when that fails too.
 * @structure keyStore(data, pattern, opts): Store · keyParts(pattern)
 * @usage const store = keyStore(data, 'budget.plans.<id>', { tags: ['budget'] });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { applyPatch, say } from './model-fields.js';
import { accountNow } from '../_core/account-change.js';

/** @typedef {import('./model-stores.js').Store} Store */

/** The id of the one record of a key without `<id>`. */
export const ONLY = 'only';
const MARK = '<id>';
/** One call deletes one copy, and each agent of the person may keep one. */
const MOST_COPIES = 50;

/** The parts of the key around the id; `one` for a key that names one record. @param {string} pattern */
export function keyParts(pattern) {
  const at = pattern.indexOf(MARK);
  return at < 0 ? { one: true, before: pattern, after: '' } : { one: false, before: pattern.slice(0, at), after: pattern.slice(at + MARK.length) };
}

const isObject = (/** @type {any} */ v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** An identity such as `helper#alice@node` is an agent's. @param {any} who */
const isAgent = (who) => String(who || '').indexOf('#') > 0;
/** @param {string} key @param {string} code */
const refusal = (key, code) => Object.assign(new Error(say(/** @type {any} */ (key))), { code: code });

/**
 * @param {any} data  AIMEAT.data @param {string} pattern
 * @param {{ tags?: string[] }} [opts]  the tags a new record gets
 * @returns {Store}
 */
export function keyStore(data, pattern, opts) {
  const parts = keyParts(pattern);
  const tags = (opts && opts.tags) || undefined;
  /** The records as last read or saved. @type {Map<string, { rec: any, key: string, version: number, own: boolean }>} */
  let known = new Map();
  /** Whose reading it is, and whether the last one failed. @type {string|null} */
  let knownBy = null;
  let failed = false;

  /** The id a key names, or null for a key that is not of this kind. @param {string} key */
  const idOf = function (key) {
    if (parts.one) return key === pattern ? ONLY : null;
    if (key.indexOf(parts.before) !== 0 || key.slice(key.length - parts.after.length) !== parts.after) return null;
    const id = key.slice(parts.before.length, key.length - parts.after.length);
    // A longer key under the prefix is another thing's, such as budget.plans.<id>.history.
    return id && id.indexOf('.') < 0 ? id : null;
  };
  /** @param {string} id */
  const keyOf = function (id) { return parts.one ? pattern : parts.before + id + parts.after; };
  const rows = function () { return Array.from(known.values()).map(function (k) { return k.rec; }); };

  const read = async function () {
    const who = accountNow();
    let found;
    try { found = await data.list({ prefix: parts.before, ownerScope: true }); } catch (e) { failed = true; throw e; }
    /** @type {Map<string, any>} */
    const next = new Map();
    ((found && found.items) || []).forEach(function (/** @type {any} */ r) {
      const id = idOf(String(r.key));
      if (id === null || !isObject(r.value)) return;
      const own = !isAgent(r.owner_gaii);
      const at = String(r.updated_at || '');
      const there = next.get(id);
      if (there && (there.own !== own ? there.own : there.at >= at)) return;
      next.set(id, { rec: Object.assign({}, r.value, { id: id }), key: String(r.key), version: Number(r.version) || 0, own: own, at: at });
    });
    known = new Map(Array.from(next.entries()).sort(function (a, b) { return a[0] < b[0] ? -1 : 1; }));
    knownBy = who;
    failed = false;
    return rows();
  };

  /** What the save is made on is read, by this person; a read that fails refuses the save. */
  const ready = async function () {
    if (!failed && knownBy === accountNow()) return;
    const before = knownBy === accountNow() ? known : null;
    try { await read(); } catch (e) { throw Object.assign(refusal('unread', 'READ_FAILED'), { cause: e }); }
    // The person saw what was read before the failure: a record that has changed since is theirs to look at first.
    if (before && Array.from(before.entries()).some(function (e) { const now = known.get(e[0]); return !now || now.version !== e[1].version; })) throw refusal('changed', 'VERSION_CONFLICT');
  };

  /** A write that began for one person does not go on as the next one, nor on what another one read. @param {string} who */
  const stillFor = function (who) {
    if (accountNow() !== who || knownBy !== who) throw refusal('moved', 'RECORD_CHANGED');
  };

  /** @type {NonNullable<Store['guarded']>} */
  const guarded = async function (id, make, fresh) {
    const who = accountNow();
    await ready();
    const shown = known.get(id);
    if (fresh) {
      await read();
      const now = known.get(id);
      if (now && (!shown || now.version !== shown.version || now.own !== shown.own)) throw refusal(shown ? 'changed' : 'taken', 'VERSION_CONFLICT');
    }
    stillFor(who);
    const before = rows();
    const patch = make(before);
    if (!patch) return before;
    const old = known.get(id);
    // The id is the key's. A record another program wrote may hold an `id` of its own, which stays.
    const change = Object.assign({}, patch);
    if (old || parts.one) delete change.id;
    const whole = applyPatch(old ? old.rec : parts.one ? {} : { id: id }, change);
    const stored = Object.assign({}, whole);
    if (parts.one) delete stored.id;
    try {
      const done = old && old.own ? await data.patch(old.key, change, { ifVersion: old.version })
        : await data.patch(keyOf(id), stored, Object.assign({ ifVersion: 0, visibility: 'owner' }, tags ? { tags: tags } : {}));
      const version = Number(done && done.version) || (old && old.own ? old.version + 1 : 1);
      if (accountNow() === who && knownBy === who) known.set(id, { rec: Object.assign({}, whole, { id: id }), key: old && old.own ? old.key : keyOf(id), version: version, own: true });
      return before;
    } catch (e) {
      if (/** @type {any} */ (e).code !== 'VERSION_CONFLICT') throw e;
      await read().catch(function (err) { console.warn('[aimeat-data] the newest of "' + keyOf(id) + '" could not be read after a refused save:', err); });
      throw Object.assign(refusal(old ? 'changed' : 'taken', 'VERSION_CONFLICT'), { cause: e });
    }
  };

  return {
    list: read,
    whole: true,
    guarded: guarded,
    async save(id, patch, whole, isNew) {
      await guarded(id, function (now) { return isNew || now.some(function (r) { return String(r.id) === id; }) ? patch : null; }, false);
    },
    async remove(id) {
      const who = accountNow();
      await ready();
      for (let n = 0; n === 0 || known.has(id); n++) {
        stillFor(who);
        if (n === MOST_COPIES) throw refusal('changed', 'VERSION_CONFLICT');
        const old = known.get(id);
        try { await data.delete(old ? old.key : keyOf(id), { ownerScope: true }); } catch (e) {
          // Another device took the copy between the read and this call.
          if (n === 0 || /** @type {any} */ (e).code !== 'NOT_FOUND') throw e;
        }
        if (accountNow() !== who) return;
        await read();
      }
    },
    domains: function () { return ['memory']; },
    files: function () { return { visibility: 'owner' }; },
  };
}
