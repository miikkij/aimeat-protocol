/**
 * @file atelier-2/people.js
 * @description The people of the workspace and the AIs that have worked in it. Whoever may let people in gets the
 *   invitations and the roles; a member sees who is here.
 * @structure peoplePage(host, { model, at })
 * @usage const page = peoplePage(host, { model: model, at: { orgId, wsId } });
 * @version-history
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { el } from '../atelier/dom.js';
import { section } from '../atelier/shell.js';
import { list } from '../atelier/list.js';
import { callout } from '../atelier/bound.js';
import { workspaceTeam } from '../atelier/workspace-team.js';
import { t2, nameOf, isAi } from './words.js';

/** Whether the app asked for the right to let people into its workspace. */
export function mayInvite() {
  const m = document.querySelector('meta[name="aimeat-scopes"]');
  return /(^|\s)organism:(invite|\*)(\s|$)/.test((m && m.getAttribute('content')) || '');
}

/** The AIs the records name: who made them, who changed them, and whom a person field names. @param {any[]} cols @returns {string[]} */
export function aisIn(cols) {
  const seen = new Set();
  cols.forEach(function (col) {
    const named = Object.keys(col.fields).filter(function (n) { return col.fields[n].type === 'person'; });
    col.items().forEach(function (/** @type {any} */ rec) {
      const o = rec.origin || {};
      named.map(function (n) { return rec[n]; }).concat([o.who, o.changed && o.changed.who]).filter(isAi).forEach(function (w) { seen.add(nameOf(w)); });
      // What a person brought from an AI without a connection is the person's record, with the AI's name as its source.
      [o, o.changed || {}].forEach(function (x) { if (x.by === 'ai' && x.source && !isAi(x.who)) seen.add(nameOf(x.source + '#' + String(x.who || '').split('@')[0])); });
    });
  });
  return Array.from(seen).sort();
}

/** @param {HTMLElement} host @param {{ model: any, at: { orgId: string, wsId: string, name?: string } }} ctx */
export function peoplePage(host, ctx) {
  const box = host.appendChild(el('div', { class: 'ak2-people' }));
  const cols = ctx.model.kinds.map(function (/** @type {string} */ k) { return ctx.model[k]; }).filter(function (/** @type {any} */ c) { return c.raw.store === 'team' && !c.place; });
  /** @type {any[]} */
  const drawn = [];
  let over = false;
  const organism = /** @type {any} */ (window).AIMEAT.organism;
  (async function () {
    const org = mayInvite() ? (await organism.organisms()).find(function (/** @type {any} */ o) { return o.id === ctx.at.orgId; }) : null;
    if (over) return;
    if (org && org.role !== 'member') { drawn.push(workspaceTeam({ target: box, org: ctx.at.orgId, ws: ctx.at.wsId, title: t2('peopleTitle'), inviteInto: [{ ws: ctx.at.wsId, role: 'contributor', label: ctx.at.name || t2('project') }] })); return; }
    const rows = await organism.people(ctx.at.orgId);
    if (over) return;
    const s = section({ target: box, title: t2('peopleTitle') });
    drawn.push(s, list({ target: s.body, items: rows.map(function (/** @type {any} */ p) { return { id: p.account, title: p.displayName || p.account, sub: !p.role || p.role === 'member' ? '' : t2('invites') }; }) }));
  })().catch(function (e) { if (!over) drawn.push(callout({ target: box, tone: 'err', text: String((e && e.message) || e) })); });
  const ais = section({ target: host, title: t2('aisHere') });
  const names = list({ target: ais.body, items: [], empty: { title: t2('noAis'), hint: t2('noAisHint') } });
  const draw = function () { names.set({ items: aisIn(cols).map(function (n) { return { id: n, title: n }; }) }); };
  const stops = cols.map(function (/** @type {any} */ c) { return c.on(draw); });
  draw();
  return { destroy: function () { over = true; stops.forEach(function (/** @type {() => void} */ f) { f(); }); drawn.concat([names, ais]).forEach(function (h) { h.destroy(); }); } };
}
