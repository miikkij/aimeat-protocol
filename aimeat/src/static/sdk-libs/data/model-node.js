/**
 * @file data/model-node.js
 * @description An app's data model without a page: the collections model.js makes, on calls the caller
 *   gives. The node runs the tools a model offers through it (src/services/app-model-tools/), so a
 *   record an agent saves is read, checked, stored on its version and marked with who wrote it by the
 *   code that does it for the form on the screen, and the two cannot drift.
 *
 *   Not in the browser bundle: a page uses AIMEAT.data.model().
 *
 *   WHAT IT LEAVES OUT. Nothing is followed live, and a rule or a condition the app states in its own
 *   code (rule(), condition()) is not in the model, so it is not known here. A kind whose rule must hold
 *   for every writer is saved by the app's own server code (`"store": "app"`).
 * @structure nodeModel(block, calls, at, dropped) → { <kind>: Collection }
 * @usage
 *   const model = nodeModel(block, { data, organism, rows }, { orgId, wsId });
 *   await model.deal.load();
 *   await model.deal.save({ name: 'A new deal' }, { by: 'agent', who: 'claude#alice@node' });
 * @version-history
 *   v1.1.0 — 2026-12-26 — Kinds in the places beside the main workspace, and kinds with a memory record per record.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { Collection } from './model.js';
import { mineStore, publicStore, teamPlace, teamStore } from './model-stores.js';
import { placesOf, placedStore } from './model-places.js';
import { keyStore } from './model-keys.js';
import { rowStore } from './model-rows.js';

/**
 * @param {any} block  the aimeat-model block, as declared
 * @param {{ data: any, organism: any, rows: any }} calls  the calls of AIMEAT.data, AIMEAT.organism and
 *   AIMEAT.rows the stores use; `data.me` is the person whose records they are
 * @param {{ orgId: string, wsId: string }|null} [at]  the workspace, when the caller names one
 * @param {Set<string>} [dropped]  gets the stored pictures that a change took from their record
 * @returns {Record<string, Collection>}
 */
export function nodeModel(block, calls, at, dropped) {
  const place = teamPlace(calls.organism, block.app);
  if (at) place.choose(at);
  const places = placesOf(block, calls.organism, place);
  const kinds = Object.keys(block.kinds).filter(function (name) { return block.kinds[name].store !== 'app'; });
  /** @type {Record<string, Collection>} */
  const model = {};
  const none = function () {};
  const drop = function (/** @type {any} */ value) { if (dropped) dropped.add(String(value)); };
  /** @type {any} */
  const inner = Object.assign(Object.create(null), {
    app: block.app, kinds: kinds, me: calls.data.actor || calls.data.me, signedIn: function () { return true; },
    // Who may delete a record is asked where it is deleted: the node's own write decides.
    isCaller: function () { return true; }, pictures: { dropped: drop, unsaved: none, later: none },
    follow: none, followStore: none, reload: async function () {}, inOwnWords: function (/** @type {any} */ e) { return e; },
  });
  const lookup = new Proxy(inner, { get: function (t, k) { return k in t ? t[k] : model[String(k)]; } });
  kinds.forEach(function (name) {
    const raw = block.kinds[name];
    const inWorkspace = function (/** @type {any} */ w) { return raw.rows ? rowStore(calls.rows, w, raw.space || name, raw.rows === true ? {} : raw.rows) : teamStore(calls.organism, w, raw.space || name); };
    const beside = raw.place ? places.get(raw.place) : null;
    const store = raw.store === 'mine' ? (raw.key ? keyStore(calls.data, raw.key, { tags: raw.tags }) : mineStore(calls.data, block.app, name))
      : raw.store === 'public' ? publicStore(calls.data, block.app, name)
        : beside ? placedStore(beside, inWorkspace) : inWorkspace(place);
    model[name] = new Collection(lookup, name, raw, store);
    model[name].place = beside;
  });
  return model;
}
