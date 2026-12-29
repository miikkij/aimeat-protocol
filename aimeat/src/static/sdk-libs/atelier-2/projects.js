/**
 * @file atelier-2/projects.js
 * @description Every project the person is in, on one page: what waits for them in any of them, each project with
 *   its state, invitations and a new project.
 *
 *   ONE PROJECT IS ONE ORGANISM with one workspace of the app, so its people and its records never mix with those of
 *   another. A project of the app is found by the name the data model gives its workspace, in any of its languages,
 *   and by the mark in the workspace itself; a workspace of another app with the same name is passed over.
 *
 *   IT FOLLOWS CHANGES. A live event of a project reads that project again and no other. An event of anything else
 *   reads the list of organisms, which is how a project the person was let into appears by itself.
 *
 *   An app may not accept an invitation in a person's name: the row opens AIMEAT's own page, where they do.
 * @structure projectHub(model, kind, opts) → { list, invites, error, on, read, find, destroy } · projectsPage(host, hub, ctx) ·
 *   invitedRows(host) → { set, destroy } · phaseOf(col, rec) · newProject(hub, ctx) · nodeAddress()
 * @usage const hub = projectHub(model, 'project'); hub.on(draw); hub.read();
 * @version-history
 *   v2.0.2 — 2026-12-29 — An app on a domain of its own gives an AI the node's address, not the app's.
 *   v2.0.1 — 2026-12-28 — A project that is not in its usual state says so, and one that has ended stands last.
 *   v2.0.0 — 2026-12-28 — Initial.
 */
import { section } from '../atelier/shell.js';
import { records } from '../atelier/records.js';
import { callout } from '../atelier/bound.js';
import { emptyState } from '../atelier/state.js';
import { stageField } from '../atelier/model-steps.js';
import { formDialog } from '../atelier/model-form.js';
import { APEX_URL } from '../_core/config.js';
import { onPersonChange } from '../_core/account-change.js';
import { t2, blockOf } from './words.js';
import { waitOf } from './waits.js';

/** How many organisms or workspaces are read at once. */
const AT_ONCE = 6;
const LIVE_MS = 3000;
/** The live events after which the person may be in another organism, or have an invitation. */
const LISTED = /^(organisms?|notifications?|workspaces?)\b(?!:)/;

const ns = () => /** @type {any} */ (window).AIMEAT || {};

/**
 * The address of the AIMEAT this app is on, which the node writes into the library. An app has an address of its own,
 * under the node's or on another domain, so the page's address says it only when the library has none. A page the node
 * serves itself (`/v1/…`) keeps the address the person opened: it works from their machine, as the written one may not.
 * @returns {string}
 */
export function nodeAddress() {
  const read = location.origin.replace(/\/\/.*?\.apps\./, '//');
  if (read === location.origin && String(location.pathname).startsWith('/v1/')) return read;
  return (APEX_URL || read).replace(/\/+$/, '');
}

/** One call after another, a few at a time. @template T, R @param {T[]} all @param {(x: T) => Promise<R>} fn @returns {Promise<R[]>} */
async function eachOf(all, fn) {
  /** @type {R[]} */
  const out = [];
  let next = 0;
  const run = async function () { while (next < all.length) { const i = next++; out[i] = await fn(all[i]); } };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, all.length) }, run));
  return out;
}

/** @typedef {{ orgId: string, wsId: string, name: string, role: string, rec: any, records: Record<string, any[]> }} Project */

/**
 * The person's projects, read once and kept up to date.
 * @param {any} model  AIMEAT.data.model()
 * @param {string} [kind]  the kind whose one record says what a project is; its name is the organism's without it
 * @param {{ anyName?: boolean }} [opts]  anyName: when no workspace has the app's name, one that carries its mark is found too
 */
export function projectHub(model, kind, opts) {
  const anyName = !!(opts && opts.anyName);
  const spec = model.workspace();
  const block = blockOf();
  const names = new Set([spec.name, block.app].concat(block.name && typeof block.name === 'object' ? Object.values(block.name) : block.name || []).filter(Boolean).map(function (n) { return String(n).trim().toLowerCase(); }));
  /** The kinds whose records a workspace answers with. */
  const spaces = spec.objectTypes.filter(function (/** @type {any} */ t) { return t.backing === 'memory' && model[t.name]; });
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const hub = {
    /** @type {Project[]|null} null until they are read */
    list: null,
    /** @type {{ id: string, title: string, who: string, link: string }[]} */
    invites: [],
    /** @type {any} */
    error: null,
    on: function (/** @type {() => void} */ fn) { listeners.add(fn); return function () { listeners.delete(fn); }; },
    find: function (/** @type {string} */ wsId) { return (hub.list || []).find(function (p) { return p.wsId === wsId; }) || null; },
    read: read,
    destroy: function () { over = true; listeners.clear(); offPerson(); if (typeof offLive === 'function') offLive(); },
  };
  let over = false;
  let known = '';
  /** One more with another person: what was read for the one before is not shown. */
  let turn = 0;
  /** @type {Promise<void>|null} */
  let running = null;
  /** What is asked while a read runs: null for everything. @type {string[]|null|undefined} */
  let next;
  /** @type {any} */
  let offLive = null;
  const tell = function () { listeners.forEach(function (fn) { fn(); }); };

  /** @param {{ orgId: string, wsId: string, role: string, orgName: string, named?: boolean }} at @returns {Promise<Project|null>} */
  async function one(at) {
    const r = await ns().organism.read(at.orgId, at.wsId, { spaces: spaces.map(function (/** @type {any} */ s) { return s.namespace; }) });
    const mark = r.manifest && r.manifest.kind;
    if (at.named === false ? mark !== spec.kind : mark && mark !== spec.kind) return null;
    /** @type {Record<string, any[]>} */
    const found = {};
    spaces.forEach(function (/** @type {any} */ s) {
      const sp = r.spaces.find(function (/** @type {any} */ x) { return x.name === s.name || x.namespace === s.namespace; });
      found[s.name] = ((sp && sp.items) || []).filter(function (/** @type {any} */ i) { return i.value; }).map(function (/** @type {any} */ i) { return Object.assign({}, i.value, { id: i.id }); });
    });
    const rec = kind ? (found[kind] || []).find(function (x) { return !(x.origin && x.origin.proposed); }) : null;
    return { orgId: at.orgId, wsId: at.wsId, role: at.role, rec: rec || null, name: (rec && model[/** @type {string} */ (kind)].text(rec, model[/** @type {string} */ (kind)].title)) || at.orgName, records: found };
  }

  async function invitations(/** @type {any[]} */ orgs) {
    const r = await ns().auth.getSession().fetch('/v1/notifications');
    return ((r.data || {}).notifications || []).filter(function (/** @type {any} */ n) {
      return n.type === 'organism_invitation' && !n.read && !orgs.some(function (o) { return JSON.stringify(n.actions || []).includes(o.id); });
    }).map(function (/** @type {any} */ n) {
      const m = /^(\S+) .*"(.+)"$/.exec(n.title) || [0, '', n.title];
      return { id: String(n.id), title: m[2], who: m[1], link: n.link };
    });
  }

  /** Everything, or with `changed` what a live event names. One read at a time, and what is asked meanwhile comes after it. @param {string[]} [changed] @returns {Promise<void>} */
  function read(changed) {
    if (running) { next = next === null || !changed ? null : (next || []).concat(changed); return running; }
    running = look(changed).then(function () {
      running = null;
      if (next === undefined || over) return;
      const more = next || undefined;
      next = undefined;
      return read(more);
    });
    return running;
  }

  /** @param {string[]} [changed] */
  async function look(changed) {
    const auth = ns().auth;
    if (over || !auth || !auth.getSession()) return;
    const mine = turn;
    const stale = function () { return over || mine !== turn; };
    try {
      const hit = changed && hub.list ? hub.list.filter(function (p) { return changed.includes('workspace:' + p.orgId + '/' + p.wsId); }) : [];
      if (hit.length) {
        const fresh = await eachOf(hit, function (p) { return one({ orgId: p.orgId, wsId: p.wsId, role: p.role, orgName: p.name }); });
        if (stale()) return;
        hub.list = (hub.list || []).map(function (p) { return fresh.find(function (f) { return f && f.wsId === p.wsId; }) || p; });
      } else if (!changed || !hub.list || changed.some(function (d) { return LISTED.test(d); })) {
        const orgs = await ns().organism.organisms();
        const now = orgs.map(function (/** @type {any} */ o) { return o.id; }).sort().join();
        const asked = await invitations(orgs).catch(function (e) { console.warn('[aimeat-atelier] the invitations could not be read:', e); return hub.invites; });
        if (stale()) return;
        hub.invites = asked;
        if (!changed || !hub.list || now !== known) {
          const session = auth.getSession();
          const at = (await eachOf(orgs, async function (/** @type {any} */ o) {
            const r = await session.fetch('/v1/organisms/' + encodeURIComponent(o.id) + '/workspaces');
            const d = r.data !== undefined ? r.data : r;
            return (r.ok === false ? [] : d.workspaces || d.items || []).filter(function (/** @type {any} */ w) { return w && w.id && !w.archived && w.access !== 'none'; })
              .map(function (/** @type {any} */ w) { return { orgId: o.id, wsId: w.id, role: o.role, orgName: o.name, named: names.has(String(w.name || '').trim().toLowerCase()) }; });
          })).flat();
          let all = (await eachOf(at.filter(function (x) { return x.named; }), one)).filter(Boolean);
          if (!all.length && anyName) all = (await eachOf(at.filter(function (x) { return !x.named; }), one)).filter(Boolean);
          if (stale()) return;
          known = now;
          hub.list = /** @type {Project[]} */ (all);
        }
      }
      hub.error = null;
    } catch (e) {
      if (stale()) return;
      hub.error = e;
    }
    tell();
  }

  const offPerson = onPersonChange(function () { hub.list = null; hub.invites = []; known = ''; turn++; tell(); read(); });
  if (ns().live && ns().live.subscribe) offLive = ns().live.subscribe(null, function (/** @type {any} */ domains) { read(domains ? Array.from(domains) : undefined); }, { minIntervalMs: LIVE_MS });
  return hub;
}

/** What waits for a person in a project. @param {any} model @param {Project} p */
export function waitsIn(model, p) {
  return Object.keys(p.records).flatMap(function (k) {
    const col = model[k];
    return p.records[k].flatMap(function (rec) {
      const w = waitOf(col, rec);
      return w ? [{ id: p.wsId + '/' + k + '/' + rec.id, kind: k, rec: String(rec.id), title: col.text(rec, col.title) || col.label, project: p.name, at: p, word: w.word, tone: w.tone }] : [];
    });
  });
}

/** How the work of a project is divided: "Free 3, being done 2", from the first kind that has steps. @param {any} model @param {Project} p */
function workLine(model, p) {
  const col = Object.keys(p.records).map(function (k) { return model[k]; }).find(function (c) { return c.moves().length; });
  if (!col) return '';
  const stage = stageField(col);
  return (col.fields[stage].options || []).filter(function (/** @type {any} */ o) { return !o.off; }).map(function (/** @type {any} */ o) {
    const n = p.records[col.name].filter(function (r) { return !(r.origin && r.origin.proposed) && (r[stage] ?? col.fields[stage].default) === o.value; }).length;
    return n ? o.label + ' ' + n : '';
  }).filter(Boolean).join(', ');
}

/**
 * The state of a project in the model's own words, when it is not the one a new project has: "Ended". One in a
 * state with the quiet tone, or in one that is off, is over.
 * @param {any} col the kind that says what a project is, or nothing @param {any} rec @returns {{ word: string, tone: string, over: boolean }}
 */
export function phaseOf(col, rec) {
  const stage = col && rec ? stageField(col) : '';
  const now = stage ? rec[stage] ?? col.fields[stage].default : null;
  const o = stage && now !== col.fields[stage].default ? (col.fields[stage].options || []).find(function (/** @type {any} */ x) { return x.value === now; }) : null;
  return o ? { word: o.label, tone: o.tone || 'plain', over: o.tone === 'quiet' || !!o.off } : { word: '', tone: 'plain', over: false };
}

/** The first texts of the record that says what a project is, its name left out. @param {any} col @param {any} rec */
function firstText(col, rec) {
  const name = rec && Object.keys(col.fields).find(function (n) { return n !== col.title && ['longtext', 'text', 'markdown'].includes(col.fields[n].type) && rec[n]; });
  return name ? col.text(rec, name) : '';
}

/** Resolves when the kind's records are read in the workspace the page shows now. @param {any} col @returns {Promise<void>} */
function whenReady(col) {
  return new Promise(function (resolve, reject) {
    let off = function () { /* set below */ };
    const look = function () {
      if (col.state === 'ready') { off(); resolve(); } else if (col.state === 'failed') { off(); reject(col.error); }
    };
    off = col.on(look);
    look();
  });
}

/**
 * Ask for a new project, make it and open it.
 * @param {ReturnType<typeof projectHub>} hub
 * @param {{ model: any, kind?: string, choose: (at: any) => Promise<any>, open: (page: string) => void, first: string }} ctx
 */
export function newProject(hub, ctx) {
  const col = ctx.kind ? ctx.model[ctx.kind] : null;
  // What the record needs, and its first long text, which says what the project is for.
  const asked = col ? Object.keys(col.fields).filter(function (n) { const f = col.fields[n]; return !f.readonly && (f.required || n === col.title || (f.type === 'longtext' && n === Object.keys(col.fields).find(function (x) { return col.fields[x].type === 'longtext'; }))); }) : [];
  return formDialog({
    title: t2('newProject'), text: t2('newProjectText'), submitLabel: t2('make'), from: col || undefined,
    // The project has no people yet, so a person field does not offer those of the project that is open now.
    fields: col ? asked.map(function (n) { return col.fields[n].type === 'person' ? { name: n, org: '' } : n; }) : [{ name: 'name', label: t2('projectName'), required: true, maxLength: 80 }],
    run: async function (/** @type {any} */ values) {
      const name = String(values[col ? col.title : 'name'] || '').trim();
      const made = await ns().organism.findOrCreateWorkspace(Object.assign({}, ctx.model.workspace(), { org: { name: name } }));
      await ctx.choose({ orgId: made.orgId, wsId: made.wsId, name: name });
      if (col) { await whenReady(col); await col.save(values); }
      hub.read();
      ctx.open(ctx.first);
    },
  });
}

/** The invitations that wait for the person, nothing while there are none. @param {HTMLElement} host */
export function invitedRows(host) {
  const box = section({ target: host, title: t2('invited') });
  const rows = records({ target: box.body, items: [], mark: 'none', fields: { title: 'title', person: 'who' },
    actions: [{ id: 'see', label: t2('seeInvite'), run: function (/** @type {any} */ n) { window.open(nodeAddress() + n.link, '_blank', 'noopener'); return false; } }] });
  box.el.hidden = true;
  return {
    set: function (/** @type {any[]} */ list) {
      box.el.hidden = !list.length;
      rows.set({ items: list.map(function (n) { return Object.assign({}, n, { who: n.who ? t2('invitedBy', { who: n.who.split('@')[0] }) : '' }); }) });
    },
    destroy: function () { rows.destroy(); box.destroy(); },
  };
}

/**
 * The page of all projects.
 * @param {HTMLElement} host
 * @param {ReturnType<typeof projectHub>} hub
 * @param {{ model: any, kind?: string, now: () => string, go: (at: any, page?: string, id?: string) => void, choose: (at: any) => Promise<any>, open: (page: string) => void, first: string }} ctx
 *   `now()` is the workspace open now, `go` opens a project, and with a page and an id a record in it
 */
export function projectsPage(host, hub, ctx) {
  const model = ctx.model;
  const make = function () { return newProject(hub, ctx); };
  const trouble = callout({ target: host, tone: 'err', text: '' });
  const invited = invitedRows(host);
  const waits = section({ target: host, title: t2('waitsForYou') });
  const all = section({ target: host, title: t2('projects') });
  const queue = records({ target: waits.body, items: [], mark: 'none', onPick: function (/** @type {any} */ r) { ctx.go(r.at, r.kind, r.rec); }, empty: { title: t2('nothingWaits') },
    fields: { title: 'title', person: 'project', state: { show: function (/** @type {any} */ r) { return r.word; }, tone: function (/** @type {any} */ r) { return r.tone; } } } });
  const cards = records({ target: all.body, items: [], layout: 'cards', mark: 'none', onPick: function (/** @type {any} */ p) { ctx.go(p.at); },
    fields: { title: 'name', person: 'line', note: 'work', state: { show: function (/** @type {any} */ p) { return [p.phase.word, p.waits ? t2('nWait', { n: p.waits }) : ''].filter(Boolean).join(', '); }, tone: function (/** @type {any} */ p) { return p.waits ? 'warn' : p.phase.tone; } } },
    actions: [{ id: 'open', label: t2('openIt'), tone: 'quiet', run: function (/** @type {any} */ p) { ctx.go(p.at); return false; } }], empty: { title: t2('noProjects') } });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'ak-btn ak-btn--primary ak2-add';
  add.setAttribute('data-ak-part', 'new-project');
  add.textContent = t2('newProject');
  add.addEventListener('click', make);
  host.appendChild(add);
  /** @type {any} */
  let none = null;
  const draw = function () {
    const list = hub.list || [];
    if (none) { none.destroy(); none = null; }
    trouble.el.hidden = !hub.error;
    if (hub.error) trouble.set({ text: t2('readFailed', { why: hub.error.message || String(hub.error) }) });
    invited.set(hub.invites);
    const rows = list.flatMap(function (p) { return waitsIn(model, p); });
    waits.el.hidden = !list.length;
    queue.set({ items: rows });
    all.el.hidden = !list.length;
    add.hidden = !list.length;
    cards.set({ items: list.map(function (p) {
      return { id: p.wsId, name: p.name, phase: phaseOf(ctx.kind ? model[ctx.kind] : null, p.rec), line: ctx.kind ? firstText(model[ctx.kind], p.rec) : '', work: workLine(model, p), waits: rows.filter(function (r) { return r.at === p; }).length, at: p };
    }).sort(function (a, b) { return Number(a.phase.over) - Number(b.phase.over); }) });
    if (!list.length && !hub.error) none = emptyState(hub.list ? { target: host, title: t2('noProjects'), hint: t2('noProjectsHint'), action: { label: t2('newProject'), onClick: make } } : { target: host, tone: 'quiet', title: '…' });
  };
  const off = hub.on(draw);
  draw();
  return { destroy: function () { off(); [invited, queue, cards, waits, all, trouble].forEach(function (x) { x.destroy(); }); if (none) none.destroy(); } };
}
