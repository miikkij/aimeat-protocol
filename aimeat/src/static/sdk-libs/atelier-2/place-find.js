/**
 * @file atelier-2/place-find.js
 * @description The shared place of an app without projects, found for the person who has not chosen one yet.
 *
 *   A person who was invited opens the app before or after the answer to the invitation. Without this they saw only
 *   "you belong to no shared place, make a new one", and made an empty place of their own beside the group's. The
 *   invitation now stands above the choice, and when the person is in exactly one place of the app, it opens by
 *   itself, also when it was made under another name.
 * @structure placeFinder(host, { model, found }) → { destroy }
 * @usage const finder = placeFinder(box, { model: model, found: function (at) { … } });
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { projectHub, invitedRows } from './projects.js';

/** @param {HTMLElement} host @param {{ model: any, found: (at: { orgId: string, wsId: string, name: string }) => void }} ctx */
export function placeFinder(host, ctx) {
  const hub = projectHub(ctx.model, undefined, { anyName: true });
  const asked = invitedRows(host);
  let told = '';
  const off = hub.on(function () {
    asked.set(hub.invites);
    const list = hub.list || [];
    const only = list.length === 1 ? list[0] : null;
    if (only && only.wsId !== told) { told = only.wsId; ctx.found({ orgId: only.orgId, wsId: only.wsId, name: only.name }); }
  });
  hub.read();
  return { destroy: function () { off(); hub.destroy(); asked.destroy(); } };
}
