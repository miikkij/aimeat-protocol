/**
 * @file organism/first-run.js
 * @description An app's first run, for AIMEAT.organism: list the caller's organisms with the role
 *   they hold, find the app's workspace in one of them or create it, and remember the choice in the
 *   owner's memory so the app does not ask again. Five apps wrote this by hand. Every method calls existing node routes: GET /v1/organisms,
 *   POST /v1/organisms, GET and POST /v1/organisms/:id/workspaces, GET /v1/organisms/:id/workspace,
 *   and /v1/memory (through AIMEAT.data when it is loaded). A refusal throws the node's own message.
 *   An app may also keep the private choice (no shared workspace, as LATTICE offers) and a list of
 *   workspaces it switches between (as LÄHETIN keeps), all under the one `<app>.workspace` key.
 * @structure firstRun(h, organism) → { organisms, findOrCreateWorkspace, join, leave, remember, recall,
 *   rememberList, recallList }; store/stored read and write the key, readableIn lists one organism.
 * @usage Object.assign(organism, firstRun({ authFetch, fail, getSession }, organism));
 *   const home = await AIMEAT.organism.recall('cadence', { verify: true })
 *     || await AIMEAT.organism.findOrCreateWorkspace({ org: orgId, name: 'CRM', kind: 'cadence-crm', objectTypes });
 *   await AIMEAT.organism.rememberList('lahetin', [a, b], b);
 * @version-history
 *   v1.4.0 — 2026-12-28 — findOrCreateWorkspace({ whenClosed: 'answer' }): the app's workspace the person may not
 *     open is answered as `closed`, where a second one was made beside it and the group worked in two.
 *   v1.3.0 — 2026-12-26 — findOrCreateWorkspace({ find: 'schemas' }): the app's workspace is known by the record
 *     forms it holds, so one a person renamed is found and no second one is made.
 *   v1.2.1 — 2026-12-25 — organisms() asks for, and names the role of, the person in full: a visitor of
 *     another node is not this node's account of the same name (security review portion 56).
 *   v1.2.0 — 2026-11-29 — join(orgId) and leave(orgId): the signed-in person into and out of an
 *     organism that named this app, with organism:join (POST /v1/organisms/:id/join and /leave).
 *   v1.1.0 — 2026-10-02 — remember({ private: true }) and recall(app, { private: true }) for the
 *     choice of no shared workspace; rememberList and recallList for an app that keeps several
 *     workspaces, stored with the current one in orgId and wsId so recall() still reads it.
 *   v1.0.0 — 2026-10-01 — Initial (IAM plan Phase D block 3).
 */
import { accountName, isPerson } from '../_core/account-name.js';

/**
 * @typedef {Object} OrgHttp
 * @property {(path: string, opts?: RequestInit) => Promise<any>} authFetch
 * @property {(res: any, fallback: string) => Error} fail
 * @property {() => any} getSession
 */

/**
 * One organism the caller belongs to.
 * @typedef {Object} MyOrganism
 * @property {string} id
 * @property {string} name
 * @property {'owner'|'admin'|'member'} role  owner: holds the organism; admin: manages it; member: belongs.
 * @property {string} [type]
 * @property {string} [description]
 * @property {boolean} archived
 * @property {any} raw                         The node's organism record, as listed.
 */

/**
 * Where an app's data lives.
 * @typedef {Object} WorkspaceChoice
 * @property {string} orgId
 * @property {string} wsId
 */

/** '/v1/organisms/<id>' with the id encoded. */
function orgPath(orgId) {
  return '/v1/organisms/' + encodeURIComponent(orgId);
}

/** The data of an envelope. */
function dataOf(res) {
  return res && res.data !== undefined ? res.data : res;
}

/** The AIMEAT.data library, when the page loaded it. */
function dataLib() {
  var d = window.AIMEAT && window.AIMEAT.data;
  return d && typeof d.get === 'function' && typeof d.set === 'function' ? d : null;
}

/** The memory key a choice is kept under: `<appKey>.workspace`. */
function choiceKey(appKey) {
  var k = typeof appKey === 'string' ? appKey.trim() : '';
  if (!k || /\s/.test(k)) throw new Error('appKey must be a non-empty key prefix without spaces, e.g. "cadence"');
  return k + '.workspace';
}

/** A stored value that names a workspace, or null. */
function asChoice(v) {
  return v && typeof v === 'object' && typeof v.orgId === 'string' && v.orgId && typeof v.wsId === 'string' && v.wsId
    ? { orgId: v.orgId, wsId: v.wsId } : null;
}

/** Whether a stored value is the private choice: no shared workspace. */
function isPrivate(v) {
  return !!v && typeof v === 'object' && v.private === true && !asChoice(v);
}

/** The workspaces a stored value lists, each once; a value without a list lists its one choice. */
function listOf(v) {
  var raw = v && typeof v === 'object' && Array.isArray(v.list) ? v.list : [v];
  /** @type {WorkspaceChoice[]} */
  var out = [];
  raw.forEach(function (x) {
    var c = asChoice(x);
    if (c && !out.some(function (o) { return o.orgId === c.orgId && o.wsId === c.wsId; })) out.push(c);
  });
  return out;
}

/**
 * The first-run methods, bound to the session helpers and to the organism object they extend
 * (create and createWorkspace are its own).
 * @param {OrgHttp} h
 * @param {{ create: Function, createWorkspace: Function }} organism
 */
export function firstRun(h, organism) {
  /** The signed-in person: the account name with its node, and the name as the session holds it. */
  function me() {
    var s = h.getSession();
    return { ghii: String(s.ghii || ''), owner: String(s.owner || (s.user && s.user.owner) || '') };
  }

  /** Write the value under the app's key: AIMEAT.data.set when loaded, else POST /v1/memory. */
  async function store(appKey, value) {
    var key = choiceKey(appKey);
    var lib = dataLib();
    if (lib) {
      await lib.set(key, value, { visibility: 'owner' });
      return;
    }
    var res = await h.authFetch('/v1/memory', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: key, value: value, visibility: 'owner' }),
    });
    if (!res || res.ok === false) throw h.fail(res, 'Failed to save the workspace choice');
  }

  /** Read the value under the app's key: AIMEAT.data.get when loaded, else GET /v1/memory/<key>?soft=1. */
  async function stored(appKey) {
    var key = choiceKey(appKey);
    var lib = dataLib();
    if (lib) return lib.get(key);
    var res = await h.authFetch('/v1/memory/' + encodeURIComponent(key) + '?soft=1');
    if (!res || res.ok === false) throw h.fail(res, 'Failed to read the workspace choice');
    var d = dataOf(res);
    return d ? d.value : null;
  }

  /**
   * The readable workspaces of one organism as a Set of ids, or null when the node answers
   * ACCESS_DENIED or NOT_FOUND for it; any other refusal is thrown.
   */
  async function readableIn(orgId) {
    var listed = await h.authFetch(orgPath(orgId) + '/workspaces');
    if (!listed || listed.ok === false) {
      var code = listed && listed.error && listed.error.code;
      if (code === 'ACCESS_DENIED' || code === 'NOT_FOUND') return null;
      throw h.fail(listed, 'Failed to list workspaces');
    }
    var lw = dataOf(listed);
    var ids = new Set();
    ((lw && lw.workspaces) || []).forEach(function (w) { if (w && w.id && !w.archived && w.access !== 'none') ids.add(w.id); });
    return ids;
  }

  /** GET /v1/organisms/:id/workspaces → the rows, refusal thrown. */
  async function listWorkspaces(orgId) {
    var res = await h.authFetch(orgPath(orgId) + '/workspaces');
    if (!res || res.ok === false) throw h.fail(res, 'Failed to list workspaces');
    var d = dataOf(res);
    return (d && d.workspaces) || [];
  }

  /** The manifest kind of one workspace (GET /v1/organisms/:id/workspace?ws=), or null when unreadable. */
  async function manifestKind(orgId, wsId) {
    var res = await h.authFetch(orgPath(orgId) + '/workspace?ws=' + encodeURIComponent(wsId));
    if (!res || res.ok === false) return null;
    var d = dataOf(res);
    return (d && d.manifest && d.manifest.kind) || null;
  }

  /** A schema's name without its version: 'schema:crm.deal@2' → 'schema:crm.deal'. */
  function schemaName(ref) { return typeof ref === 'string' ? ref.trim().replace(/@[^@/]*$/, '') : ''; }

  /**
   * The first of the workspaces whose spaces name every one of the schemas, or null. A workspace the caller may no
   * longer read is passed over; any other refusal is thrown, because "not found" makes a second workspace.
   */
  async function withSchemas(orgId, rows, wanted) {
    for (var i = 0; i < rows.length; i++) {
      var res = await h.authFetch(orgPath(orgId) + '/workspace?ws=' + encodeURIComponent(rows[i].id));
      if (!res || res.ok === false) {
        var code = res && res.error && res.error.code;
        if (code === 'ACCESS_DENIED' || code === 'NOT_FOUND') continue;
        throw h.fail(res, 'Failed to read a workspace');
      }
      var d = dataOf(res);
      var held = ((d && d.manifest && d.manifest.objectTypes) || []).map(function (t) { return schemaName(t && t.schemaRef); });
      if (wanted.every(function (s) { return held.indexOf(s) >= 0; })) return rows[i];
    }
    return null;
  }

  /** `org` as an organism id; an object without an id creates a new organism named by it. */
  async function resolveOrg(org) {
    if (typeof org === 'string' && org) return { id: org, created: false };
    if (org && typeof org === 'object' && typeof org.id === 'string' && org.id) return { id: org.id, created: false };
    if (org && typeof org === 'object' && typeof org.name === 'string' && org.name.trim()) {
      var made = await organism.create(org.name.trim(), { type: org.type, visibility: org.visibility, join_policy: org.join_policy, description: org.description });
      if (!made || !made.id) throw new Error('The node created no organism id');
      return { id: made.id, created: true };
    }
    throw new Error('org must be an organism id, or { name } to create a new organism');
  }

  var api = {
    /**
     * The organisms the caller belongs to, with the role they hold: GET
     * /v1/organisms?member=<account>&per_page=100. Archived organisms are left out unless
     * `{ archived: true }`. Unlike list(), a refusal throws instead of falling back to the public list.
     * @param {{ archived?: boolean }} [opts]
     * @returns {Promise<MyOrganism[]>}
     */
    async organisms(opts) {
      opts = opts || {};
      var mine = me();
      var res = await h.authFetch('/v1/organisms?member=' + encodeURIComponent(accountName(mine.ghii || mine.owner)) + '&per_page=100');
      if (!res || res.ok === false) throw h.fail(res, 'Failed to list organisms');
      var d = dataOf(res);
      var list = (d && (d.organisms || d.items)) || (Array.isArray(d) ? d : []);
      // The lists name a person of this node bare or in full, and one of another node in full.
      function isMe(a) { return isPerson(mine, a); }
      function holds(arr) { return Array.isArray(arr) && arr.some(isMe); }
      return list.filter(function (o) { return o && o.id && (opts.archived || !o.archived); }).map(function (o) {
        /** @type {'owner'|'admin'|'member'} */
        var role = holds(o.owners) || isMe(o.creatorGhii) ? 'owner' : (holds(o.admins) ? 'admin' : 'member');
        return { id: o.id, name: o.name || o.id, role: role, type: o.type, description: o.description, archived: !!o.archived, raw: o };
      });
    },

    /**
     * Find the app's workspace in an organism, or create it.
     *
     * Found means: not archived, readable by the caller, and named `name` (case and outer spaces
     * ignored). With `kind`, the workspace's manifest must also carry that kind, which is the app's
     * marker: a workspace of the same name made by another app is passed over and a new one created.
     * `anyName: true` with `kind` also checks the other readable workspaces, so a renamed one is found;
     * each check is one workspace read. `create: false` answers null instead of creating.
     *
     * `find: 'schemas'` finds it by its record forms in place of its name and kind: the workspace whose
     * objectTypes name the `schemaRef` of every one of yours (the version after @ is not compared), those
     * named `name` looked at first. Every one of your objectTypes must then name a schemaRef of its own.
     *
     * `whenClosed: 'answer'`: a workspace named `name` that somebody else made and the caller may not open is
     * answered with `closed: true` and `createdBy`, and nothing is created: ask for access with requestAccess().
     * Without it a second workspace of the same name is made beside it.
     *
     * Creating calls createWorkspace() with `manifest`, or with { name, kind, summary: purpose,
     * objectTypes } built from the options; the node refuses a manifest without objectTypes, and that
     * refusal is thrown as it is. `org` may be `{ name, type?, visibility?, description? }` to create
     * a new organism first (needs organism:write).
     * @param {{ org: string | { id?: string, name?: string, type?: string, visibility?: string,
     *   join_policy?: string, description?: string }, name: string, kind?: string, purpose?: string,
     *   objectTypes?: any[], manifest?: any, schemas?: Record<string, any>, readme?: string,
     *   anyName?: boolean, find?: 'schemas', create?: boolean, whenClosed?: 'answer' }} opts
     * @returns {Promise<(WorkspaceChoice & { name: string, created: boolean, orgCreated: boolean, closed?: true, createdBy?: string }) | null>}
     */
    async findOrCreateWorkspace(opts) {
      opts = opts || /** @type {any} */ ({});
      var name = String(opts.name || '').trim();
      if (!name) throw new Error('findOrCreateWorkspace needs a workspace name');
      var org = await resolveOrg(opts.org);
      var kind = typeof opts.kind === 'string' && opts.kind ? opts.kind : null;
      var wanted = opts.find === 'schemas' ? ((opts.manifest && opts.manifest.objectTypes) || opts.objectTypes || []).map(function (t) { return schemaName(t && t.schemaRef); }) : [];
      if (opts.find === 'schemas' && (!wanted.length || wanted.indexOf('') >= 0)) throw new Error("find: 'schemas' needs objectTypes that each name a schemaRef");
      if (!org.created) {
        var held = (await listWorkspaces(org.id)).filter(function (w) { return w && w.id && !w.archived; });
        var rows = held.filter(function (w) { return w.access !== 'none'; });
        var lower = name.toLowerCase();
        var named = rows.filter(function (w) { return String(w.name || '').trim().toLowerCase() === lower; });
        if (wanted.length) {
          var ours = await withSchemas(org.id, named.concat(rows.filter(function (w) { return named.indexOf(w) < 0; })), wanted);
          if (ours) return { orgId: org.id, wsId: ours.id, name: ours.name || name, created: false, orgCreated: false };
          named = [];
        }
        var candidates = kind && opts.anyName && !wanted.length ? named.concat(rows.filter(function (w) { return named.indexOf(w) < 0; })) : named;
        for (var i = 0; i < candidates.length; i++) {
          var c = candidates[i];
          if (kind && (await manifestKind(org.id, c.id)) !== kind) continue;
          return { orgId: org.id, wsId: c.id, name: c.name || name, created: false, orgCreated: false };
        }
        var closed = opts.whenClosed === 'answer' ? held.filter(function (w) { return w.access === 'none' && String(w.name || '').trim().toLowerCase() === lower; })[0] : null;
        if (closed) return { orgId: org.id, wsId: closed.id, name: closed.name || name, created: false, orgCreated: false, closed: true, createdBy: closed.created_by };
      }
      if (opts.create === false) return null;
      var manifest = opts.manifest && typeof opts.manifest === 'object'
        ? Object.assign({}, opts.manifest)
        : { name: name, objectTypes: opts.objectTypes };
      if (kind && !manifest.kind) manifest.kind = kind;
      if (opts.purpose && !manifest.summary) manifest.summary = String(opts.purpose);
      var readme = opts.readme || (opts.purpose ? '# ' + name + '\n\n' + String(opts.purpose) : undefined);
      var made = await organism.createWorkspace(org.id, name, manifest, opts.schemas, readme);
      if (!made || !made.ws) throw new Error('The node created no workspace id');
      return { orgId: org.id, wsId: made.ws, name: name, created: true, orgCreated: org.created };
    },

    /**
     * Add the signed-in person to an organism that named this app (its `join_apps`), by the
     * organism's own join policy: POST /v1/organisms/:id/join. The app declares organism:join in its
     * aimeat-scopes and the person approves it when they sign in. The node checks the app from the
     * session it signed, so an organism that did not name this app refuses (NOT_APPS_ORGANISM, or
     * NOT_FOUND for a private one), whatever id the page sends.
     * @param {string} orgId
     * @param {{ message?: string }} [opts]  A message the owners read when the organism asks for approval.
     * @returns {Promise<{ status: 'joined' | 'pending' | 'member' }>}  'pending': a request waits for
     *   the organism's owners; 'member': the person already was one.
     */
    async join(orgId, opts) {
      var body = opts && typeof opts.message === 'string' ? { message: opts.message } : {};
      var res = await h.authFetch(orgPath(orgId) + '/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res && res.ok === false) {
        if (res.error && res.error.code === 'ALREADY_MEMBER') return { status: 'member' };
        throw h.fail(res, 'Failed to join the organism');
      }
      var d = dataOf(res);
      return { status: d && d.status === 'pending' ? 'pending' : 'joined' };
    },

    /**
     * Take the signed-in person out of an organism that named this app: POST /v1/organisms/:id/leave,
     * with the same permission and the same check as join().
     * @param {string} orgId
     * @returns {Promise<{ left: true }>}
     */
    async leave(orgId) {
      var res = await h.authFetch(orgPath(orgId) + '/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (res && res.ok === false) throw h.fail(res, 'Failed to leave the organism');
      return { left: true };
    },

    /**
     * Keep the app's workspace choice in the owner's memory under `<appKey>.workspace`, as
     * { orgId, wsId } with visibility 'owner' (the owner and their own agents read it). `{ private:
     * true }` keeps the choice of no shared workspace instead. Writes through AIMEAT.data.set when
     * aimeat-data is loaded, else POST /v1/memory.
     * @param {string} appKey  The app's key prefix, e.g. 'cadence'.
     * @param {WorkspaceChoice | { private: true }} choice
     * @returns {Promise<WorkspaceChoice | { private: true }>}
     */
    async remember(appKey, choice) {
      choiceKey(appKey);
      /** @type {WorkspaceChoice | { private: true } | null} */
      var value = asChoice(choice) || (isPrivate(choice) ? { private: true } : null);
      if (!value) throw new Error('remember needs { orgId, wsId } or { private: true }');
      await store(appKey, value);
      return value;
    },

    /**
     * The choice remember() kept, or null. Reads through AIMEAT.data.get when aimeat-data is loaded,
     * else GET /v1/memory/<key>?soft=1. With `{ verify: true }` it also lists the organism's
     * workspaces and answers null when the workspace is gone, archived or no longer readable, or the
     * node answers ACCESS_DENIED or NOT_FOUND for the organism; any other refusal is thrown.
     * A kept private choice answers null, or `{ private: true }` when `{ private: true }` is passed.
     * A list kept by rememberList() answers its current workspace.
     * @param {string} appKey
     * @param {{ verify?: boolean, private?: boolean }} [opts]
     * @returns {Promise<WorkspaceChoice | { private: true } | null>}
     */
    async recall(appKey, opts) {
      opts = opts || {};
      var value = await stored(appKey);
      if (isPrivate(value)) return opts.private ? { private: true } : null;
      var choice = asChoice(value);
      if (!choice || !opts.verify) return choice;
      var ids = await readableIn(choice.orgId);
      return ids && ids.has(choice.wsId) ? choice : null;
    },

    /**
     * Keep several workspaces for an app that switches between them, under the same
     * `<appKey>.workspace` key: { orgId, wsId, list } with the current one in orgId and wsId, so
     * recall() and the blocks that follow the app's choice read the current one. `current` may be
     * `{ private: true }` (no shared workspace in use) or null (none in use).
     * @param {string} appKey
     * @param {WorkspaceChoice[]} list
     * @param {WorkspaceChoice | { private: true } | null} [current]  Default: the first of the list.
     * @returns {Promise<WorkspaceList>}
     */
    async rememberList(appKey, list, current) {
      choiceKey(appKey);
      var all = listOf({ list: Array.isArray(list) ? list : [] });
      var now = current === undefined ? (all[0] || null) : (asChoice(current) || (isPrivate(current) ? { private: true } : null));
      var cur = asChoice(now);
      if (cur && !all.some(function (c) { return c.orgId === cur.orgId && c.wsId === cur.wsId; })) all.unshift(cur);
      /** @type {Record<string, any>} */
      var value = cur ? { orgId: cur.orgId, wsId: cur.wsId } : (now ? { private: true } : {});
      value.list = all;
      await store(appKey, value);
      return { list: all, current: cur, private: !cur && !!now };
    },

    /**
     * The list rememberList() kept, or null when the app kept nothing. A single choice kept by
     * remember() reads as a list of one. With `{ verify: true }` each organism's workspaces are listed
     * once, and a workspace that is gone, archived or no longer readable leaves the list (and stops
     * being current); ACCESS_DENIED or NOT_FOUND for an organism drops its workspaces, any other
     * refusal is thrown.
     * @param {string} appKey
     * @param {{ verify?: boolean }} [opts]
     * @returns {Promise<WorkspaceList | null>}
     */
    async recallList(appKey, opts) {
      opts = opts || {};
      var value = await stored(appKey);
      if (!value || typeof value !== 'object') return null;
      var list = listOf(value);
      var cur = asChoice(value);
      var priv = isPrivate(value);
      if (!list.length && !cur && !priv) return null;
      if (opts.verify && list.length) {
        var orgs = [];
        list.forEach(function (c) { if (orgs.indexOf(c.orgId) < 0) orgs.push(c.orgId); });
        var seen = await Promise.all(orgs.map(readableIn));
        list = list.filter(function (c) { var ids = seen[orgs.indexOf(c.orgId)]; return !!ids && ids.has(c.wsId); });
        if (cur && !list.some(function (c) { return c.orgId === cur.orgId && c.wsId === cur.wsId; })) cur = null;
      }
      return { list: list, current: cur, private: priv };
    },
  };
  return api;
}

/**
 * The workspaces an app keeps, and which one is in use.
 * @typedef {Object} WorkspaceList
 * @property {WorkspaceChoice[]} list
 * @property {WorkspaceChoice|null} current  The one in use; null when none is, or the private choice is.
 * @property {boolean} private               True when the private choice (no shared workspace) is in use.
 */
