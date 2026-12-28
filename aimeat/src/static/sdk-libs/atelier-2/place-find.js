/**
 * @file atelier-2/place-find.js
 * @description The shared place of an app without projects, found for the person who has not chosen one yet.
 *
 *   A person who was invited opens the app before or after the answer to the invitation. Without this they saw only
 *   "you belong to no shared place, make a new one", and made an empty place of their own beside the group's. The
 *   invitation now stands above the choice, and so does every place of the app the person is already in, also one
 *   made under another name, with a button that opens it. Only a place the person made opens by itself: anybody may
 *   add a person to their own group, so what the person writes goes there after the person has chosen it.
 * @structure placesRows(host, pick) · placeFinder(host, { model, found }) → { destroy }
 * @usage const finder = placeFinder(box, { model: model, found: function (at) { … } });
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { projectHub, invitedRows } from './projects.js';
import { section } from '../atelier/shell.js';
import { records } from '../atelier/records.js';
import { t2 } from './words.js';

/** The places of the app the person is in, each with a button that opens it. @param {HTMLElement} host @param {(p: any) => void} pick */
function placesRows(host, pick) {
  const box = section({ target: host, title: t2('yourPlaces') });
  const rows = records({ target: box.body, items: [], mark: 'none', fields: { title: 'name' },
    actions: [{ id: 'open', label: t2('openIt'), run: function (/** @type {any} */ p) { pick(p); return false; } }] });
  box.el.hidden = true;
  return {
    set: function (/** @type {any[]} */ list) { box.el.hidden = !list.length; rows.set({ items: list.map(function (p) { return { id: p.wsId, orgId: p.orgId, wsId: p.wsId, name: p.name }; }) }); },
    destroy: function () { rows.destroy(); box.destroy(); },
  };
}

/** @param {HTMLElement} host @param {{ model: any, found: (at: { orgId: string, wsId: string, name: string }) => void }} ctx */
export function placeFinder(host, ctx) {
  const hub = projectHub(ctx.model, undefined, { anyName: true });
  const asked = invitedRows(host);
  let told = '';
  const tell = function (/** @type {any} */ p) { if (p.wsId === told) return; told = p.wsId; ctx.found({ orgId: p.orgId, wsId: p.wsId, name: p.name }); };
  const places = placesRows(host, tell);
  const off = hub.on(function () {
    asked.set(hub.invites);
    const list = hub.list || [];
    const only = list.length === 1 ? list[0] : null;
    if (only && only.role === 'creator') tell(only); else places.set(list);
  });
  hub.read();
  return { destroy: function () { off(); hub.destroy(); asked.destroy(); places.destroy(); } };
}
