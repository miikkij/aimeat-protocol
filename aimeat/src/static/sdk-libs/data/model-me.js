/**
 * @file data/model-me.js
 * @description Who is acting, in the records. "me" in a `person` field is the one who saves: a step says
 *   `"set": { "maker": "me" }`, a field says `"default": "me"`, and a condition or a `where` says
 *   `{ "maker": "me" }`. A person is stored by their account name, the one the kit's person field stores,
 *   and an agent as `claude#alice`: the agent and whose it is.
 *
 *   FOR A PERSON "ME" COVERS THEIR AGENTS. What Alice's agent took is hers to finish or to hand over, so a
 *   condition holds for `alice` and for `claude#alice`. For an agent it is that agent alone.
 *
 *   A STEP IS TAKEN BY ONE. A save goes on the newest record, field by field. That is right for a note and
 *   wrong for a step: the second of two people who press "Take" would write their name over the first one's.
 *   So a step is refused when the choice it changes was changed by somebody else meanwhile, and when the newest
 *   record can no longer take it: a step may leave the choice as it is and write only who took it.
 * @structure meOf(col) · meWritten(col, values) · meAsked(col, where) · stepLost(col, shown, newest, rec, step)
 * @usage meWritten(col, { maker: 'me' });   // { maker: 'alice' }
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */

/** The one who acts: an account name, or `agent#account` for an agent. '' for a guest. @param {any} col @returns {string} */
export function meOf(col) {
  const me = col.model.me;
  return String((typeof me === 'function' ? me() : me) || '').split('@')[0];
}

/** Whether a field of the kind holds a person. @param {any} col @param {string} name */
const isPerson = function (col, name) { return !!col.fields[name] && col.fields[name].type === 'person'; };

/** The values with "me" written out in each person field. @param {any} col @param {any} values */
export function meWritten(col, values) {
  const named = Object.keys(values).filter(function (n) { return values[n] === 'me' && isPerson(col, n); });
  if (!named.length) return values;
  const me = meOf(col);
  return Object.assign({}, values, Object.fromEntries(named.map(function (n) { return [n, me || null]; })));
}

/** Whether a stored person is the one who acts, or an agent of that person. @param {string} me @param {any} v */
const isMe = function (me, v) {
  const who = String(v == null ? '' : v).split('@')[0];
  return !!me && (who === me || (me.indexOf('#') < 0 && who.split('#')[1] === me));
};

/**
 * The `{ field: value }` of a condition without its "me" fields, and the test those are.
 * @param {any} col @param {any} where @returns {{ rest: any, test: ((rec: any) => boolean)|null }}
 */
export function meAsked(col, where) {
  const own = Object.keys(where).filter(function (n) {
    const w = where[n];
    return isPerson(col, n) && (w === 'me' || (!!w && typeof w === 'object' && !Array.isArray(w) && w.not === 'me'));
  });
  if (!own.length) return { rest: where, test: null };
  const rest = Object.assign({}, where);
  own.forEach(function (n) { delete rest[n]; });
  return { rest: rest, test: function (rec) {
    const me = meOf(col);
    return own.every(function (n) { return isMe(me, rec[n]) === (where[n] === 'me'); });
  } };
}

/**
 * The choice whose step somebody else took first, or null. `shown` is the record the step was pressed on.
 * @param {any} col @param {any} shown @param {any} newest @param {any} rec  what the save changes
 * @param {string} [step]  the step the save takes @returns {string|null}
 */
export function stepLost(col, shown, newest, rec, step) {
  const at = function (/** @type {any} */ r, /** @type {string} */ f) { return r[f] == null ? null : r[f]; };
  const changed = Object.keys(col.raw.fields).find(function (f) {
    return !!col.raw.fields[f].moves && f in rec && at(rec, f) !== at(shown, f) && at(newest, f) !== at(shown, f);
  });
  if (changed || !step) return changed || null;
  const is = function (/** @type {any} */ m) { return m.id === step; };
  const own = col.moves().find(is);
  return own && !col.moves(newest).some(is) ? own.field : null;
}
