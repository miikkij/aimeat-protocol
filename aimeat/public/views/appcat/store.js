/**
 * @file public/views/appcat/store.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description appcat's shared state: the node's app listing (own and community), the stars, the
 *   bound skills, and the few acts every part of the page needs (reload, star, notice, open the
 *   detail). One store for the page; a part reads it with useCatalog() and never keeps its own copy.
 *   Nothing about apps is kept in the browser's own storage (Jouni):
 *   the stars live on the node (the memory record app-catalog.favorites, which the
 *   home page reads too), the listing is read again on every load.
 *
 *   The listing (features.md F179): GET /v1/apps?limit=200&offset=n, page after page while a page is
 *   full and below `total`, with the owner's session when signed in (so the owner's unlisted apps and
 *   their access codes come back). Own versus community (F45, F351): the bare owner name against the
 *   session's; signed out every app is the community's. `loaded` turns true when the first listing has
 *   answered, success or failure (F41). The stars (F181, F182) and the bound skills (F180, the "No
 *   skill" row) are read beside it; a star is flipped at once and the whole set written back.
 * @structure useCatalog() · getCatalog() · reloadCatalog() · toggleFavourite(ref) · notice(text, kind) ·
 *   clearNotice() · openDetail(app) · closeDetail() · appRef(app) · openedOn(app) · isOwn(app) ·
 *   findApp(owner, filename) · subscribe(fn) · setState(patch) · reloadCompliance() · complianceOf(app)
 * @usage const cat = useCatalog(); cat.own.map(…)
 * @version-history
 *   v1.8.0 — 2026-12-24 — `compliance.unread`: the own apps the server could not check in full (security
 *     review portion 52, F-7e88f1e0c8).
 *   v1.7.0 — 2026-12-20 — `mscRoles`: whether the caller may read an app's roles in Central services (sections/msc-roles.js).
 *   v1.6.0 — 2026-12-15 — `msc`: the detail's Microservices Central section keeps its reads here (sections/msc.js).
 *   v1.5.0 — 2026-12-02 — `compliance`: what the law still asks of each own app (GET
 *     /v1/compliance/apps), read after the lists and again by reloadCompliance(); complianceOf(app)
 *     reads one app's matters (wish-compliance-asiat-n-kyviin-app-catalogin-listaan-ja-sovelluks).
 *   v1.4.0 — 2026-11-20 — findApp finds an app named without `.html`, so a link `?app=owner/notes`
 *     opens `notes.html` (the node's order, src/services/app-record/app-ref.ts).
 *   v1.3.0 — 2026-11-14 — `opened`: the day the signed-in person last used each app, from their own
 *     usage report (apps-used, last_bucket), read beside the listing; openedOn(app) reads it. Recently
 *     opened (recent.js) and the six-month section (lists.js) stand on it.
 *   v1.2.0 — 2026-10-16 — `favouritesLoaded`: a star is written only after the stored set was read once;
 *     before that the press is refused with a notice, because the write replaces the whole set (QA
 *     audit F6-04).
 *   v1.1.0 — 2026-10-04 — `building`: the apps somebody else owns and the person holds a development
 *     right on (GET /v1/apps?building=true), read beside the stars when signed in, for the Building for
 *     others view (wish-appcatin-sovellussivulle-design-spec-roadmap-rakentajat-ja-l).
 *   v1.0.0 — 2026-09-27 — The listing with paging, own and community, the stars and the bound skills on
 *     the node, the notice (drawn by the shell with the Toast component), findApp, getCatalog. isOwn
 *     compares bare owner names (F351).
 *   v0.1.0 — 2026-09-27 — The contract (the shell's builder fills it in).
 */
import { useEffect, useState } from 'preact/hooks';
import { api, apiPost } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { t } from '/js/i18n.js';

/**
 * The state. `loaded` turns true when the first listing has answered (success or failure).
 * `notice` is { text, kind, at } or null; `skillsLoaded` says the bound skills have been read.
 * @typedef {{ loaded: boolean, error: string|null, me: string|null, all: any[], own: any[],
 *   community: any[], building: any[], favourites: Set<string>, favouritesLoaded: boolean,
 *   skillsBound: Set<string>, skillsLoaded: boolean, opened: Map<string, string>|null,
 *   detail: any|null, notice: { text: string, kind: string, at: number }|null,
 *   compliance: { byRef: Map<string, any>, withRequired: number, withRecommended: number, prompt: string, unread: string[] }|null,
 *   msc?: Record<string, any>, mscRoles?: Record<string, boolean> }} CatalogState
 *   `msc`: per app ref, what the detail's Microservices Central section read from the app's data map
 *   (sections/msc.js), kept here so the read happens once per opened app. `mscRoles`: per app stable
 *   id, whether the caller may read its roles in Central services (sections/msc-roles.js).
 */
/** @type {CatalogState} */
const state = {
  loaded: false, error: null, me: null, all: [], own: [], community: [], building: [], favourites: new Set(),
  favouritesLoaded: false, skillsBound: new Set(), skillsLoaded: false, opened: null, detail: null, notice: null,
  compliance: null,
};

/**
 * How far back the days the person used their apps are read: the six months after which an own app
 * nobody changed moves to its own section (model.js STALE_DAYS), and one day more.
 */
const OPENED_WINDOW_DAYS = 181;
const listeners = new Set();
const FAV_KEY = 'app-catalog.favorites';
const PAGE = 200; // the node caps limit at 200

/** @param {() => void} fn */
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) fn(); }

/** @param {Partial<CatalogState>} patch */
export function setState(patch) { Object.assign(state, patch); emit(); }

/** The state as it is now, without subscribing (for an act that runs outside a render). */
export function getCatalog() { return state; }

/** The state, re-rendering the caller on every change. */
export function useCatalog() {
  const [, tick] = useState(0);
  useEffect(() => subscribe(() => tick((n) => n + 1)), []);
  return state;
}

/** The bare account name ("alice@node" → "alice"), lower case (F351). */
const bare = (name) => String(name || '').split('@')[0].toLowerCase();
const sameOwner = (a, b) => !!b && !!bare(a) && bare(a) === bare(b);

/** "owner/filename" for a listing row. */
export function appRef(app) { return app ? `${app.owner}/${app.filename}` : ''; }

/**
 * The day (`YYYY-MM-DD`) the signed-in person last used this app inside the read window, '' when not
 * in it, null when it is not known (signed out, or the read failed): a caller never takes null for
 * "not used".
 */
export function openedOn(app) {
  if (!state.opened || !app) return null;
  return state.opened.get(`${bare(app.owner)}/${app.filename}`) || '';
}

/**
 * What the law still asks of one own app, from GET /v1/compliance/apps: { must, should, matters }, or
 * null when nothing is open in it or the list has not been read.
 */
export function complianceOf(app) {
  const c = state.compliance;
  return (c && app && c.byRef.get(`${bare(app.owner)}/${app.filename}`)) || null;
}

/** Whether the signed-in person owns the app (bare names, as the old page compared them). */
export function isOwn(app) { return !!(app && state.me && sameOwner(app.owner, state.me)); }

/**
 * The listing row of owner/filename, or null. `notes` finds `notes.html`: the name as given first,
 * then with `.html` and `.htm`, the order the node resolves it in (src/services/app-record/app-ref.ts).
 */
export function findApp(owner, filename) {
  const name = String(filename || '');
  const names = /\.html?$/i.test(name) ? [name] : [name, `${name}.html`, `${name}.htm`];
  const own = state.all.filter((a) => a && sameOwner(a.owner, owner));
  for (const n of names) {
    const hit = own.find((a) => a.filename === n);
    if (hit) return hit;
  }
  return null;
}

/** Every page of the listing (F179): while a page is full and the rows are fewer than `total`. */
async function fetchAll() {
  let all = [];
  for (let offset = 0; ; offset += PAGE) {
    const json = await api(`/v1/apps?limit=${PAGE}&offset=${offset}`, { method: 'GET' });
    const apps = json?.data?.apps || [];
    all = all.concat(apps);
    const total = typeof json?.data?.total === 'number' ? json.data.total : all.length;
    if (apps.length < PAGE || all.length >= total) return all;
  }
}

/** The star set on the node (F181); an empty set when signed out or when none is stored. `ok` says
 *  the stored set was read: a star is written as the whole set, so it waits for a read that worked. */
async function fetchFavourites() {
  if (!getSession()) return { refs: new Set(), ok: false };
  try {
    const json = await api(`/v1/memory/${encodeURIComponent(FAV_KEY)}?soft=1`, { method: 'GET' });
    const refs = json?.data?.value?.refs;
    return { refs: new Set(Array.isArray(refs) ? refs.filter((r) => typeof r === 'string') : []), ok: true };
  } catch (err) {
    console.warn('[appcat] the stars could not be read', err);
    // A passing failure leaves the stars as they were, as the old page did.
    return { refs: state.favourites, ok: state.favouritesLoaded };
  }
}

/**
 * The apps somebody else owns that the person may build (one page: a development right is given by
 * hand, person by person). A refused read is no such apps.
 */
async function fetchBuilding() {
  try {
    const json = await api(`/v1/apps?building=true&limit=${PAGE}`, { method: 'GET' });
    return json?.data?.apps || [];
  } catch (err) {
    console.warn('[appcat] the apps you build for others could not be read', err);
    return [];
  }
}

/** The apps a skill of the person's own is bound to ("owner/filename"), for the "No skill" row (F180). */
async function fetchSkillsBound() {
  const json = await api('/v1/skills?scope=user', { method: 'GET' });
  const skills = json?.data?.skills || (Array.isArray(json?.data) ? json.data : []);
  const bound = new Set();
  for (const s of skills) {
    const b = (s && ((s.metadata && s.metadata.binding) || s.binding)) || '';
    if (typeof b === 'string' && b.startsWith('app:')) bound.add(b.slice(4));
  }
  return bound;
}

/**
 * The day the person last used each app, from their own usage report (GET /v1/usage/summary,
 * report apps-used: an open while signed in, and the app's calls in their name), keyed
 * "owner/filename" with the bare owner. Null when it cannot be read: then nothing is called unused.
 */
async function fetchOpened() {
  const from = new Date(Date.now() - OPENED_WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
  try {
    const json = await api(`/v1/usage/summary?report=apps-used&from=${from}&series=false&limit=2000`, { method: 'GET' });
    // A node whose usage fold never ran has no history to read, and every app would look unused.
    if (!json?.data?.computed_through) return null;
    const opened = new Map();
    for (const g of json.data.groups || []) {
      const id = g?.dims?.appId;
      const slash = typeof id === 'string' ? id.indexOf('/') : -1;
      if (slash <= 0 || typeof g.last_bucket !== 'string') continue;
      opened.set(`${bare(id.slice(0, slash))}/${id.slice(slash + 1)}`, g.last_bucket.slice(0, 10));
    }
    return opened;
  } catch (err) {
    console.warn('[appcat] the days you used your apps could not be read', err);
    return null;
  }
}

let complianceRound = 0;

/**
 * Read what the law still asks of the person's own apps (GET /v1/compliance/apps), after the listing
 * and on the `apps` and `compliance` change events. A failed read leaves the box out; nothing on the
 * page says an app is clear when the read failed.
 */
export async function reloadCompliance() {
  const mine = ++complianceRound;
  if (!getSession()) { setState({ compliance: null }); return; }
  try {
    const json = await api('/v1/compliance/apps', { method: 'GET' });
    const d = json?.data || {};
    const byRef = new Map();
    for (const a of d.apps || []) {
      const slash = String(a.app || '').indexOf('/');
      if (slash > 0) byRef.set(`${bare(a.app.slice(0, slash))}/${a.app.slice(slash + 1)}`, a);
    }
    if (mine === complianceRound) {
      setState({ compliance: { byRef, withRequired: d.with_required || 0, withRecommended: d.with_recommended || 0, prompt: d.prompt || '', unread: (d.unread || []).map((u) => u.name || u.app) } });
    }
  } catch (err) {
    console.warn('[appcat] what the law asks of your apps could not be read', err);
    if (mine === complianceRound) setState({ compliance: null });
  }
}

let round = 0;

/**
 * Read the listing again (on load, on a sign-in or sign-out, after a write, on a language change;
 * F342). A later call wins over an earlier one still on its way.
 */
export async function reloadCatalog() {
  const mine = ++round;
  const session = getSession();
  const me = session?.owner || null;
  const [listing, fav, building, opened] = await Promise.all([
    fetchAll().then((rows) => ({ rows, error: null }), (err) => ({ rows: [], error: err?.message || String(err) })),
    fetchFavourites(),
    me ? fetchBuilding() : Promise.resolve([]),
    me ? fetchOpened() : Promise.resolve(null),
  ]);
  if (mine !== round) return;
  const all = listing.rows;
  const own = me ? all.filter((a) => sameOwner(a.owner, me)) : [];
  const community = me ? all.filter((a) => !sameOwner(a.owner, me)) : all;
  setState({ loaded: true, error: listing.error || null, me, all, own, community, building, favourites: fav.refs, favouritesLoaded: fav.ok, opened });
  if (!me || listing.error) { setState({ skillsBound: new Set(), skillsLoaded: !!me, compliance: null }); return; }
  // What the law asks of the own apps is read beside the skills; it reads every app, so it waits for the lists.
  reloadCompliance();
  // The skills are read after the lists are up, so a slow or refused read only delays that one row.
  try {
    const bound = await fetchSkillsBound();
    if (mine === round) setState({ skillsBound: bound, skillsLoaded: true });
  } catch (err) {
    console.warn('[appcat] the bound skills could not be read', err);
    if (mine === round) setState({ skillsBound: new Set(), skillsLoaded: false });
  }
}

/**
 * Star or unstar an app (F78, F182): the star flips at once, then the whole set is written to the
 * node. Signed out, the write is skipped (the old page did the same).
 * @param {string} ref "owner/filename"
 */
export async function toggleFavourite(ref) {
  // The write replaces the whole set. Until the stored set has been read, a set built here holds
  // only this one star and would replace every star the person had.
  if (getSession() && !state.favouritesLoaded) { notice(t('common.settingsNotLoaded'), 'error'); return; }
  const next = new Set(state.favourites);
  if (next.has(ref)) next.delete(ref); else next.add(ref);
  setState({ favourites: next });
  if (!getSession()) return;
  try {
    await apiPost('/v1/memory', {
      key: FAV_KEY,
      value: { version: 1, updatedAt: new Date().toISOString(), refs: Array.from(next) },
      visibility: 'private',
    });
  // eslint-disable-next-line aimeat/no-silent-catch -- best effort, as the old page: the star stays as pressed, the next load says what the node kept
  } catch { /* nothing to undo */ }
}

/** Show a short message. kind: 'info' | 'success' | 'error' (the shell draws it with the Toast). */
export function notice(text, kind = 'info') { setState({ notice: { text: String(text ?? ''), kind, at: Date.now() } }); }

/** Take the message away (its time ran out, or it was pressed). */
export function clearNotice() { setState({ notice: null }); }

/** Open an app's detail view. */
export function openDetail(app) { setState({ detail: app }); }

/** Close the detail view. */
export function closeDetail() { setState({ detail: null }); }
