/**
 * @file data/model-places.js
 * @description The places of an app's data model beside its main workspace (`"places"` in the block): the
 *   workspace only the adults read, a workspace for each circle of people, the one the person chose for the
 *   bookkeeping. A kind that names a `place` is read from it and written to it, and nowhere else.
 *
 *   HOW A PLACE IS FOUND. One with a `kind` is looked for in the organism of the main workspace, by the kind
 *   that a workspace's manifest names; `name` is tried only for a workspace whose manifest names no kind. One
 *   with `choose` is picked by the person in workspacePicker, and remembered as `<app>.<place>`.
 *
 *   A PLACE THAT IS NOT THERE IS SAID, NEVER REPLACED. Its state is `missing` when no workspace is of that
 *   kind, `closed` when the organism also has workspaces this person may not open, `unset` when nothing was
 *   chosen. Its kinds hold no records then, and a save is refused (PLACE_NOT_READY): another workspace would
 *   show the record to other people.
 *
 *   MANY WORKSPACES OF ONE KIND (`"many": true`) are read together. Each record says which one it is in as
 *   `workspace`, which is never stored, and a new record says where it goes when there is more than one.
 * @structure placesOf(block, organism, main) → { get(name), view, take(app, choice), forget() } · manyStore(place, make): Store ·
 *   placedStore(place, make): Store · workspaceSpec(block, name, app)
 * @usage
 *   const places = placesOf(block, organism, mainPlace, reload);
 *   places.view.adults.state;   // "ready"
 * @version-history
 *   v1.1.0 — 2026-12-28 — workspaceSpec() asks the picker for one workspace for the whole group: `whenClosed` and `openTo`.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { applyPatch, say, words } from './model-fields.js';
import { nameOnly } from './model-rules.js';
import { StoreWaits, myName, teamPlace } from './model-stores.js';
import { isDenied } from './model-trouble.js';
import { rowSpace } from './model-rows.js';

/** @typedef {{ orgId: string, wsId: string, name: string }} Found  a workspace of a place */
/** @typedef {import('./model-stores.js').Store} Store */

/** How many manifests are read at a time. */
const AT_ONCE = 6;
/** Between the id and the workspace, in the id of a record whose own id another workspace uses too. */
const IN = '@';

/** @param {string} key @param {string} code */
const refusal = (key, code) => Object.assign(new Error(say(/** @type {any} */ (key))), { code: code });

/** What waits while a place is not ready: a state of the collection when it is read, a refusal when it is saved. */
class PlaceWaits extends StoreWaits {
  constructor() {
    super('unset', say('notReady'));
    this.code = 'PLACE_NOT_READY';
  }
}

/**
 * Every workspace of the main workspace's organism, with the kind its manifest names. Read once for all the
 * places that look at the same time.
 * @param {any} organism @param {{ where: () => Promise<{ orgId: string, wsId: string }> }} main
 */
function directory(organism, main) {
  /** @type {Promise<{ found: { orgId: string, wsId: string, name: string, kind: string }[], closed: boolean }>|null} */
  let asking = null;
  const look = async function () {
    const home = await main.where();
    const all = (await organism.workspaces(home.orgId)).filter(function (/** @type {any} */ w) { return w && w.id && !w.archived; });
    let closed = all.some(function (/** @type {any} */ w) { return w.access === 'none'; });
    const open = all.filter(function (/** @type {any} */ w) { return w.access !== 'none'; });
    /** @type {{ orgId: string, wsId: string, name: string, kind: string }[]} */
    const found = [];
    for (let i = 0; i < open.length; i += AT_ONCE) {
      const read = await Promise.all(open.slice(i, i + AT_ONCE).map(async function (/** @type {any} */ w) {
        const row = { orgId: home.orgId, wsId: String(w.id), name: String(w.name || ''), kind: '' };
        const said = w.kind !== undefined ? w : w.enrichment;
        if (said && said.kind !== undefined) return Object.assign(row, { kind: String(said.kind || '') });
        try {
          // A space nobody has, so the answer holds the manifest and no records.
          const answer = await organism.read(home.orgId, w.id, { spaces: ['_'] });
          return Object.assign(row, { kind: String((answer.manifest && answer.manifest.kind) || '') });
        } catch (e) {
          if (!isDenied(e)) throw e;
          closed = true;
          return null;
        }
      }));
      read.forEach(function (r) { if (r) found.push(r); });
    }
    return { found: found, closed: closed };
  };
  return {
    ask: function () {
      if (!asking) {
        const mine = look();
        asking = mine;
        const over = function () { if (asking === mine) asking = null; };
        mine.then(over, over);
      }
      return asking;
    },
    forget: function () { asking = null; },
  };
}

/** @typedef {'loading'|'ready'|'unset'|'missing'|'closed'|'failed'} PlaceState */

/**
 * One place of the block.
 * @param {string} name @param {any} raw @param {{ app: string, organism: any, dir: ReturnType<typeof directory>, tell: () => void }} env
 */
function placeOf(name, raw, env) {
  const app = env.app + '.' + name;
  let state = /** @type {PlaceState} */ ('loading');
  /** @type {Found[]} */
  let list = [];
  /** @type {Promise<Found[]>|null} */
  let asking = null;
  let turn = 0;
  /** The shared reads of each workspace of the place. @type {Map<string, ReturnType<typeof teamPlace>>} */
  const at = new Map();
  const names = raw.name ? (typeof raw.name === 'object' ? Object.values(raw.name) : [raw.name]).map(nameOnly) : [];

  /** @returns {Promise<{ state: PlaceState, list: Found[] }>} */
  const chosen = async function () {
    const c = await env.organism.recall(app, { verify: true });
    return c ? { state: 'ready', list: [{ orgId: c.orgId, wsId: c.wsId, name: String(c.name || '') }] } : { state: 'unset', list: [] };
  };
  /** @returns {Promise<{ state: PlaceState, list: Found[] }>} */
  const looked = async function () {
    const all = await env.dir.ask();
    const mine = all.found.filter(function (w) { return w.kind ? w.kind === raw.kind : names.indexOf(nameOnly(w.name)) >= 0; })
      .map(function (w) { return { orgId: w.orgId, wsId: w.wsId, name: w.name }; })
      .sort(function (a, b) { return a.wsId < b.wsId ? -1 : a.wsId > b.wsId ? 1 : 0; });
    if (mine.length) return { state: 'ready', list: mine };
    return { state: all.closed ? 'closed' : 'missing', list: [] };
  };

  const find = async function () {
    if (state === 'ready') return list;
    if (!asking) {
      const mine = ++turn;
      const run = (raw.choose ? chosen() : looked()).then(function (r) {
        if (mine !== turn) return find();
        asking = null;
        const news = state !== r.state;
        state = r.state;
        list = r.list;
        if (news) env.tell();
        if (state !== 'ready') throw new PlaceWaits();
        return list;
      }, function (e) {
        if (mine !== turn) return find();
        asking = null;
        // No main workspace has been chosen, so there is nowhere to look yet.
        const next = e instanceof StoreWaits ? 'unset' : 'failed';
        const news = state !== next;
        state = next;
        if (news) env.tell();
        throw e instanceof StoreWaits ? new PlaceWaits() : e;
      });
      asking = run;
    }
    return asking;
  };

  /** The reads of one workspace of the place, shared by its kinds. @param {Found} w */
  const sharedAt = function (w) {
    let p = at.get(w.wsId);
    if (!p) { p = teamPlace(env.organism, app, async function () { return { orgId: w.orgId, wsId: w.wsId }; }); at.set(w.wsId, p); }
    return p;
  };
  /** The one workspace of a place that is not `many`. */
  const one = teamPlace(env.organism, app, async function () { const w = (await find())[0]; return { orgId: w.orgId, wsId: w.wsId }; });

  return {
    name: name,
    app: app,
    raw: raw,
    many: raw.many === true,
    get label() { return words(raw.label) || name; },
    one: one,
    find: find,
    sharedAt: sharedAt,
    get list() { return list; },
    get state() { return state; },
    /** Another number after every new look: what was read under the old one is not of this place any more. */
    get turn() { return turn; },
    /** Look again at the next read; with `choice` the person has just picked it. @param {{ orgId: string, wsId: string, name?: string }|null} [choice] */
    forget(choice) {
      turn++;
      asking = null;
      at.clear();
      one.choose(null);
      state = 'loading';
      list = [];
      if (choice && raw.choose) { state = 'ready'; list = [{ orgId: choice.orgId, wsId: choice.wsId, name: String(choice.name || '') }]; }
    },
  };
}

/**
 * The places the block names.
 * @param {any} block @param {any} organism  AIMEAT.organism
 * @param {{ where: () => Promise<{ orgId: string, wsId: string }> }} main  the main workspace
 */
export function placesOf(block, organism, main) {
  /** @type {Set<(places: any) => void>} */
  const listeners = new Set();
  const tell = function () {
    Array.from(listeners).forEach(function (fn) { try { fn(view); } catch (e) { console.error('[aimeat-data] a listener of the places threw:', e); } });
  };
  const env = { app: block.app, organism: organism, dir: directory(organism, main), tell: tell };
  /** @type {Record<string, ReturnType<typeof placeOf>>} */
  const all = {};
  /** @type {any} */
  const view = {
    /** Call `fn` after every change of a place. Answers the function that stops it. @param {(places: any) => void} fn */
    on(fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
  };
  Object.keys(block.places || {}).forEach(function (name) {
    const p = placeOf(name, block.places[name], env);
    all[name] = p;
    Object.defineProperty(view, name, { enumerable: true, get: function () { return { name: name, label: p.label, state: p.state, list: p.list.slice() }; } });
  });
  return {
    /** @param {string} name */
    get(name) { return all[name]; },
    view: view,
    /** The person chose or made a workspace under one of the places' names. Answers the place, or null. @param {string} app @param {any} choice */
    take(app, choice) {
      const p = Object.values(all).find(function (x) { return x.app === app; });
      if (!p) return null;
      env.dir.forget();
      p.forget(choice);
      tell();
      return p;
    },
    /** Another main workspace or another person: every place is looked for again. */
    forget() {
      env.dir.forget();
      Object.values(all).forEach(function (p) { p.forget(null); });
      if (Object.keys(all).length) tell();
    },
  };
}

/** The store of a kind that names a place. @param {ReturnType<typeof placeOf>} place @param {(at: ReturnType<typeof teamPlace>) => Store} make @returns {Store} */
export function placedStore(place, make) { return place.many ? manyStore(place, make) : make(place.one); }

/** Whether the app asked for the right to let people into a workspace. */
function mayInvite() {
  const m = typeof document === 'undefined' ? null : document.querySelector('meta[name="aimeat-scopes"]');
  return !!m && /(^|\s)organism:(invite|\*)(\s|$)/.test(m.getAttribute('content') || '');
}

/**
 * What the kit's workspacePicker and AIMEAT.organism.findOrCreateWorkspace need to find or make a workspace:
 * the main one, or with `name` one of the places, each with the spaces of its own kinds.
 * @param {any} block @param {string|undefined} name @param {string|null} app  this app, `owner/filename`
 */
export function workspaceSpec(block, name, app) {
  const place = name === undefined ? null : (block.places || {})[name];
  if (name !== undefined && !place) throw new Error('workspace("' + name + '"): the model has no such place. It has: ' + (Object.keys(block.places || {}).join(', ') || 'none; declare it in "places"'));
  const own = words(block.name) || block.app;
  return {
    // One workspace for the group: the next member asks to be let in, and a new one opens to every member.
    whenClosed: 'ask', openTo: mayInvite() ? 'members' : undefined,
    app: place ? block.app + '.' + name : block.app, kind: place ? place.kind || block.app + '-' + name : block.app,
    name: place ? words(place.name) || words(place.label) || own : own, purpose: place ? words(place.purpose) || words(block.what) : words(block.what),
    objectTypes: Object.keys(block.kinds).filter(function (n) { return block.kinds[n].store === 'team' && block.kinds[n].place === name; }).map(function (n) {
      const raw = block.kinds[n];
      if (raw.rows) return rowSpace(n, raw, app);
      return { name: n, namespace: raw.space || n, schemaRef: 'schema:' + n + '@1', backing: 'memory', writeRole: 'member', cardinality: 'many', versioned: true, mode: raw.documents ? 'document' : 'records' };
    }),
  };
}

/**
 * The records of one kind in every workspace of a place, as one store.
 * @param {ReturnType<typeof placeOf>} place @param {(at: ReturnType<typeof teamPlace>) => Store} make  the store of the kind in one workspace
 * @returns {Store}
 */
export function manyStore(place, make) {
  /** @type {Map<string, { store: Store, at: ReturnType<typeof teamPlace>, rows: any[] }>} one per workspace, by its id */
  let parts = new Map();
  /** Where a record is, by the id it is shown with. @type {Map<string, { ws: string, id: string }>} */
  let homes = new Map();
  /** The workspace whose record has the plain id, from the first time the id was seen: the id never comes to mean
   *  the record of another workspace. Null when several had it then. @type {Map<string, string|null>} */
  let plain = new Map();
  /** Who read them, and at which look for the place. */
  let readBy = '';
  let readAt = -1;
  /** Whether the parts are what this person has in the place as it is now. */
  const current = function () { return parts.size > 0 && readBy === myName() && readAt === place.turn; };

  const open = async function () {
    const who = myName();
    const found = await place.find();
    /** @type {typeof parts} */
    const next = new Map();
    found.forEach(function (w) {
      const at = place.sharedAt(w);
      const old = parts.get(w.wsId);
      next.set(w.wsId, old && old.at === at ? old : { store: make(at), at: at, rows: [] });
    });
    parts = next;
    if (readBy !== who) plain = new Map();
    readBy = who;
    readAt = place.turn;
    return found;
  };

  /** The records of all of them, each with its workspace and with an id of its own. */
  const shown = function () {
    /** @type {Map<string, { ws: string, id: string }>} */
    const next = new Map();
    /** @type {Map<string, string|null>} */
    const seen = new Map();
    parts.forEach(function (p, ws) { p.rows.forEach(function (r) { const own = String(r.id); seen.set(own, seen.has(own) ? null : ws); }); });
    seen.forEach(function (ws, own) { if (!plain.has(own)) plain.set(own, ws); });
    const out = Array.from(parts.entries()).flatMap(function (e) {
      return e[1].rows.map(function (r) {
        const own = String(r.id);
        const id = plain.get(own) === e[0] ? own : own + IN + e[0];
        next.set(id, { ws: e[0], id: own });
        return Object.assign({}, r, { id: id, workspace: e[0] });
      });
    });
    homes = next;
    return out;
  };

  const read = async function () {
    await open();
    await Promise.all(Array.from(parts.entries()).map(async function (e) {
      try { e[1].rows = await e[1].store.list(); } catch (err) {
        // The person's right to one of them has ended: the others are still theirs to read.
        if (!isDenied(err)) throw err;
        console.warn('[aimeat-data] a workspace of "' + place.name + '" is closed to this person:', err);
        parts.delete(e[0]);
      }
    }));
    return shown();
  };

  /** The workspace a new record goes to. @param {any} said */
  const target = function (said) {
    const ids = Array.from(parts.keys());
    const ws = said ? String(said) : ids.length === 1 ? ids[0] : '';
    if (!parts.has(ws)) throw Object.assign(refusal('which', 'INVALID_RECORD'), { field: 'workspace' });
    return ws;
  };

  /** @type {NonNullable<Store['guarded']>} */
  const guarded = async function (id, make, fresh) {
    if (!current() || fresh) await read();
    if (readBy !== myName()) throw refusal('moved', 'RECORD_CHANGED');
    const home = homes.get(id);
    let ws = home && home.ws;
    if (!ws) {
      // An id that names its workspace is of a record that was there, so it is never made as a new one.
      if (Array.from(parts.keys()).some(function (w) { return id.endsWith(IN + w); })) throw refusal('gone', 'RECORD_GONE');
      const first = make(shown());
      if (!first) return shown();
      ws = target(first.workspace);
    }
    const part = /** @type {any} */ (parts.get(ws));
    const own = home ? home.id : id;
    /** @type {any[]} */
    let before = [];
    /** @type {any} */
    let sent = null;
    const rows = await part.store.guarded(own, function (/** @type {any[]} */ now) {
      part.rows = now;
      before = shown();
      if (!home && now.some(function (r) { return String(r.id) === own; })) throw refusal('taken', 'VERSION_CONFLICT');
      const patch = make(before);
      if (!patch) return null;
      if (home && 'workspace' in patch) throw Object.assign(refusal('stays', 'INVALID_RECORD'), { field: 'workspace' });
      const stored = Object.assign({}, patch);
      delete stored.workspace;
      // The collection shows the record with the workspace it went to, which the record itself does not hold.
      if (home) delete stored.id; else patch.workspace = ws;
      sent = stored;
      return stored;
    }, false);
    if (sent) {
      const was = rows.find(function (/** @type {any} */ r) { return String(r.id) === own; });
      const now = Object.assign(applyPatch(was || {}, sent), { id: own });
      part.rows = was ? rows.map(function (/** @type {any} */ r) { return r === was ? now : r; }) : rows.concat(now);
      shown();
    }
    return before;
  };

  const each = function () { return Array.from(parts.values()); };
  return {
    list: read,
    whole: true,
    guarded: guarded,
    async save(id, patch, whole, isNew) {
      const sent = Object.assign({}, patch);
      await guarded(id, function (now) { return isNew || now.some(function (r) { return String(r.id) === id; }) ? sent : null; }, false);
      if (isNew && sent.workspace) patch.workspace = sent.workspace;
    },
    async remove(id, rec) {
      if (!current()) await read();
      const home = homes.get(id);
      if (!home) return;
      const part = /** @type {any} */ (parts.get(home.ws));
      await part.store.remove(home.id, rec);
      part.rows = part.rows.filter(function (/** @type {any} */ r) { return String(r.id) !== home.id; });
    },
    writer: function (rec) {
      const home = homes.get(String(rec.id));
      const part = home && parts.get(home.ws);
      return part && part.store.writer ? part.store.writer({ id: /** @type {any} */ (home).id }) : '';
    },
    async mayWrite(ws) {
      if (!current()) await open();
      const part = parts.get(target(ws));
      return part && part.store.mayWrite ? part.store.mayWrite() : null;
    },
    domains: function () { return each().flatMap(function (p) { return p.store.domains(); }); },
    files: function (ws) {
      const part = ws ? parts.get(target(ws)) : parts.size === 1 ? each()[0] : null;
      return part && part.store.files ? part.store.files() : { visibility: 'owner' };
    },
  };
}
