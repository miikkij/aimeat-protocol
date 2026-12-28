/**
 * @file organism/index.js
 * @description The aimeat-organism library (SDK-libs migration Phase 1). Organism/workspace content
 *   client for standalone published apps: wraps the workspace read contract (objects[] published +
 *   drafts[] as a separate map, merged by value.id with _meta handling) that apps otherwise
 *   re-derive and get wrong, plus organism/workspace CRUD, draft/publish/revert/delete (incl. the
 *   bulk publishRecords/deleteRecords bridge), readme, search, and a util namespace. Over the
 *   AIMEAT.auth session. Componentized ESM source esbuild bundles to the IIFE served, unchanged, at
 *   /v1/libs/aimeat-organism.js. Ported verbatim from lib-organism.ts; getSession/authFetch stay
 *   inline (authFetch keeps the defensive Response.json() reparse branch _core/session lacks).
 * @structure imports attach (namespace); field/normalize helpers; the `organism` object + util;
 *   the members.js and first-run.js methods assigned onto it; attach('organism', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-organism.js"></script>
 *   const ws = await AIMEAT.organism.read(orgId, wsId); ws.spaces[0].items[0].value
 * @version-history
 *   v1.10.0 — 2026-12-28 — requestAccess() from members.js; findOrCreateWorkspace({ whenClosed: 'answer' }).
 *   v1.9.0 — 2026-12-26 — mayWrite(orgId, wsId, namespace) from may-write.js: whether the person may save in a space,
 *     asked before they press. shareState, share, makeFeed and stopFeed from share.js; findOrCreateWorkspace({ find: 'schemas' }).
 *   v1.8.0 — 2026-12-25 — read(orgId, wsId, { spaces }): only the records of the named spaces, for a page that
 *     shows a few kinds of a large workspace.
 *   v1.7.1 — 2026-12-25 — Security review portion 56: a workspace record whose id is a name of the
 *     language's own ("__proto__", "constructor") is a record like any other and reaches no other object
 *     of the page; list() asks for a visitor of another node by the full identity.
 *   v1.7.0 — 2026-12-11 — people(orgId) from members.js: the organism's active members by name, for
 *     the kit's personPicker.
 *   v1.6.0 — 2026-10-13 — nameExtensions(orgId, wsId, space, entries) over
 *     POST /v1/organisms/:id/workspace/spaces/:space/extensions: an app names its own extension on a
 *     space of a workspace it built earlier. The list of a space that names extensions is otherwise
 *     changed only by the person or by an agent holding organism:direct (Jouni, 2026-10-13).
 *   v1.5.0 — 2026-10-02 — invitations and cancelInvitation (members.js) over the email-invitation
 *     list and cancel routes; remember/recall take the private choice, and rememberList/recallList
 *     keep several workspaces per app (first-run.js).
 *   v1.4.1 — 2026-10-01 — The schema createWorkspace fills for a records space admits every field:
 *     `patternProperties: { '^.*$': {} }` instead of `additionalProperties: true`, which the
 *     workspace's strict lock closed to every property. A space created before keeps its old lock.
 *   v1.4.0 — 2026-10-01 — Workspace members (access, members, requests, grant, revoke, decide,
 *     inviteByEmail) from members.js, and the first run (organisms, findOrCreateWorkspace, remember,
 *     recall) from first-run.js, over the existing workspace-access, invitation, workspace and memory
 *     routes. Each refusal throws the node's own message.
 *   v1.3.0 — 2026-09-14 — createWorkspace fills a permissive schema only for a MEMORY records space.
 *     A row space has no schema-validated records, and a missing mode reads as 'records', so every
 *     row space created through here left a schema lock standing over a namespace nothing validates.
 *   v1.2.0 — 2026-09-13 — A write or publish into a space the workspace manifest does not declare is
 *     refused by the node (422 UNDECLARED_SPACE, the developer's decision), so writeDraft, publish and
 *     publishRecords THROW it like any refusal: `err.code === 'UNDECLARED_SPACE'`, `err.message` says
 *     what to do, and `err.details` carries `namespace`, `declared_spaces` and `how_to_fix`. Every
 *     thrown refusal now carries `details`. The console line stays for the warnings a successful
 *     write still carries (SHADOWED_BY_OWNER_COPY).
 *   v1.1.0 — 2026-09-13 — writeDraft, publish and publishRecords log the node's warnings
 *     (UNDECLARED_SPACE: stored, and no workspace read lists it) to the console; the value returned is
 *     unchanged.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-organism.ts (SDK-libs migration Phase 1).
 */
import { attach } from '../_core/namespace.js';
import { accountName } from '../_core/account-name.js';
import { workspaceMembers } from './members.js';
import { workspaceShare } from './share.js';
import { firstRun } from './first-run.js';
import { mayWrite } from './may-write.js';

function getSession() {
  if (!window.AIMEAT || !window.AIMEAT.auth) {
    throw new Error('AIMEAT.auth is required. Include aimeat-auth.js before aimeat-organism.js');
  }
  var s = window.AIMEAT.auth.getSession();
  if (!s) throw new Error('Not logged in. Call AIMEAT.auth.login() first.');
  return s;
}
async function authFetch(path, opts) {
  var res = await getSession().fetch(path, opts);
  if (res && typeof res.json === 'function') res = await res.json();
  return res;
}
/**
 * The node's refusal as an Error the app can act on. `code` is the node's code; `details` is what the
 * refusal says in fields, e.g. for UNDECLARED_SPACE (a space the workspace manifest does not declare,
 * refused before anything is written) the `namespace`, the `declared_spaces` and `how_to_fix`.
 */
function fail(res, fallback) {
  var e = /** @type {Error & { code?: string, details?: unknown, envelope?: unknown }} */ (new Error((res && res.error && (res.error.message || res.error.code)) || fallback));
  e.code = res && res.error && res.error.code;
  e.details = res && res.error && res.error.details;
  e.envelope = res;
  return e;
}

/**
 * The answer's data, with any warnings the node attached to a SUCCESSFUL write said out loud in the
 * console (an owner copy that shadows this one, SHADOWED_BY_OWNER_COPY), since an app that only reads
 * the value would never see them. A refusal is not a warning: it throws through fail() above.
 * @param {any} res
 */
function withWarnings(res) {
  var d = res && res.data !== undefined ? res.data : res;
  if (d && Array.isArray(d.warnings)) {
    d.warnings.forEach(function (w) { console.warn('[AIMEAT.organism]', w && w.code, w && w.message); });
  }
  return d;
}

// ── field conventions (mirror the SPA + AIMEAT Pages) ──
var TITLE_FIELDS = ['title', 'name', 'subject', 'label'];
var BODY_FIELDS = ['content', 'body', 'markdown', 'text', 'md', 'description', 'summary'];

function pickField(obj, names) {
  if (!obj || typeof obj !== 'object') return null;
  for (var i = 0; i < names.length; i++) if (typeof obj[names[i]] === 'string') return names[i];
  return null;
}
function isMetaField(k) { return typeof k === 'string' && k.charAt(0) === '_'; }
// Read metadata (_createdAt/_updatedAt/_version) is merged into values by the workspace read;
// it must never be written back, so every write path strips it.
function stripMeta(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  var out = {};
  Object.keys(v).forEach(function (k) { if (!isMetaField(k)) out[k] = v[k]; });
  return out;
}
function slugify(s) {
  return String(s || 'untitled').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'untitled';
}
function titleOf(value, fallbackId) {
  var v = value || {};
  var f = pickField(v, TITLE_FIELDS);
  if (f && v[f]) return v[f];
  if (typeof v.id === 'string' && v.id) return v.id;
  var bf = pickField(v, BODY_FIELDS);
  if (bf && typeof v[bf] === 'string' && v[bf]) return String(v[bf]).replace(/\s+/g, ' ').slice(0, 48);
  return fallbackId || 'Untitled';
}
function bodyFieldOf(value) { return pickField(value, BODY_FIELDS); }
function isDocLike(value) {
  var bf = bodyFieldOf(value);
  if (!bf || !value || typeof value[bf] !== 'string') return false;
  return bf === 'markdown' || bf === 'content' || value[bf].length > 120 || /\n/.test(value[bf]);
}
function valueUpdatedAt(v) {
  if (v && typeof v === 'object' && (v._updatedAt || v._createdAt)) {
    var t = new Date(v._updatedAt || v._createdAt).getTime();
    return isNaN(t) ? 0 : t;
  }
  return 0;
}

// ── key layout: one workspace lives under organism.{orgId}.w.{wsId} ──
function wsRoot(orgId, wsId) {
  return 'organism.' + orgId + (wsId ? '.w.' + wsId : '');
}
function draftKey(orgId, wsId, namespace, id) {
  return wsRoot(orgId, wsId) + '.' + namespace + '.' + id + '.draft';
}

// ── workspace read normalization ──
// data.objects[type] = published values, data.drafts[type] = draft values (separate map!).
// Both are bare values; the instance id lives in value.id. Items without one get a synthetic
// id and hasRealId:false — they cannot be saved or published (the real key id is unknown).
function normalizeWorkspace(data) {
  var manifest = (data && data.manifest) || null;
  var otList = (manifest && (manifest.objectTypes || manifest.object_types || manifest.types)) || [];
  if (!Array.isArray(otList) && otList && typeof otList === 'object') {
    otList = Object.keys(otList).map(function (k) {
      var o = otList[k]; o = (o && typeof o === 'object') ? o : {};
      if (!o.name) o.name = k;
      return o;
    });
  }
  // Type names and record ids are text that members write, so the tables have no prototype: a record
  // called "__proto__" is a record.
  var byName = Object.create(null);
  otList.forEach(function (ot) { var n = ot.name || ot.id || ot.type; if (n) byName[n] = ot; });

  var objects = Object.assign(Object.create(null), data && data.objects);
  var draftsMap = Object.assign(Object.create(null), data && data.drafts);
  var typeNames = [];
  otList.forEach(function (ot) { var n = ot.name || ot.id || ot.type; if (n && typeNames.indexOf(n) < 0) typeNames.push(n); });
  Object.keys(objects).forEach(function (n) { if (typeNames.indexOf(n) < 0) typeNames.push(n); });
  Object.keys(draftsMap).forEach(function (n) { if (typeNames.indexOf(n) < 0) typeNames.push(n); });

  return typeNames.map(function (typeName) {
    var ot = byName[typeName] || {};
    var instances = Object.create(null);
    var order = [];
    var seq = 0;
    function instIdOf(v) {
      if (v && typeof v === 'object' && typeof v.id === 'string' && v.id) return { id: v.id, real: true };
      if (v && typeof v === 'object') {
        var tf = pickField(v, TITLE_FIELDS);
        if (tf && v[tf]) return { id: 't-' + slugify(v[tf]), real: false };
      }
      return { id: 'item-' + (seq++), real: false };
    }
    function add(v, slot) {
      if (v == null) return;
      var m = instIdOf(v);
      if (!instances[m.id]) { instances[m.id] = { id: m.id, hasRealId: m.real, draft: null, latest: null }; order.push(m.id); }
      if (slot === 'draft') instances[m.id].draft = v; else instances[m.id].latest = instances[m.id].latest || v;
    }
    var pub = objects[typeName] || []; if (!Array.isArray(pub)) pub = [pub];
    pub.forEach(function (v) { add(v, 'latest'); });
    var dr = draftsMap[typeName] || []; if (!Array.isArray(dr)) dr = [dr];
    dr.forEach(function (v) { add(v, 'draft'); });

    var items = order.map(function (id) {
      var inst = instances[id];
      var best = inst.draft || inst.latest;
      inst.value = best;
      inst.title = titleOf(best, id);
      inst.updatedAt = Math.max(valueUpdatedAt(inst.draft), valueUpdatedAt(inst.latest));
      inst.status = inst.draft && inst.latest ? 'draft+published' : (inst.draft ? 'draft' : 'published');
      return inst;
    });
    return {
      name: typeName,
      namespace: ot.namespace || ot.ns || typeName,
      kind: ot.kind || ot.type || null,
      schemaRef: ot.schemaRef || null,
      writeRole: ot.writeRole || null,
      items: items,
    };
  });
}
function readmeText(readme) {
  if (readme == null) return '';
  if (typeof readme === 'string') return readme;
  if (typeof readme === 'object') return readme.content || readme.text || readme.markdown || JSON.stringify(readme, null, 2);
  return String(readme);
}

var organism = {
  // List organisms the signed-in owner is a member of.
  async list() {
    var s = getSession();
    var owner = accountName(s.ghii || s.owner || (s.user && s.user.owner));
    var res;
    try { res = await authFetch('/v1/organisms?member=' + encodeURIComponent(owner) + '&per_page=100'); }
    catch { res = null; }
    if (!res || res.ok === false) res = await authFetch('/v1/organisms');
    if (res.ok === false) throw fail(res, 'Failed to list organisms');
    var d = res.data !== undefined ? res.data : res;
    return (d && (d.organisms || d.items)) || (Array.isArray(d) ? d : []);
  },

  async get(orgId) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId));
    if (res.ok === false) throw fail(res, 'Failed to load organism');
    return res.data !== undefined ? res.data : res;
  },

  // Create a NEW organism (the signed-in owner becomes creator/member). Needs the organism:write app
  // scope (declare it in <meta name="aimeat-scopes">). Returns { id, name, ... }. Use this + createWorkspace
  // to let a multi-tenant app provision its own data space for each user on first use.
  async create(name, opts) {
    opts = opts || {};
    var res = await authFetch('/v1/organisms', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, type: opts.type || 'project', visibility: opts.visibility || 'private',
        join_policy: opts.join_policy || 'invite_only', description: opts.description }),
    });
    if (res.ok === false) throw fail(res, 'Failed to create organism');
    // The route envelope is { organism: record } — unwrap so this returns { id, name, ... }
    // as documented (found by the PIPELINE flagship app: createWorkspace got orgId=undefined).
    var d = res.data !== undefined ? res.data : res;
    return (d && d.organism) ? d.organism : d;
  },

  // Create a NEW schema-locked workspace inside an organism from a manifest + per-namespace JSON schemas.
  // manifest = { manifestVersion:'1', name, kind, objectTypes:[{ name, namespace, mode:'records',
  // backing:'memory', writeRole:'member', schemaRef? }] }; schemas = { '<namespace>': <JSON Schema> }.
  // Needs organism:write. Returns { ws, types, schemas_locked }.
  async createWorkspace(orgId, name, manifest, schemas, readme) {
    // The manifest meta-schema REQUIRES a schemaRef on every objectType, but this signature has
    // always documented schemaRef as optional. Honour the documented contract: fill a schemaRef
    // for any objectType missing one, and register a permissive schema for its namespace when the
    // caller supplied none — so a records space provisions even without hand-authored schemas.
    // (Both the PIPELINE flagship and the AEB A/B builders hit the required-schemaRef server rule.)
    var m = manifest && typeof manifest === 'object' ? JSON.parse(JSON.stringify(manifest)) : manifest;
    var sc = schemas && typeof schemas === 'object' ? Object.assign({}, schemas) : {};
    if (m && Array.isArray(m.objectTypes)) {
      for (var oi = 0; oi < m.objectTypes.length; oi++) {
        var ot = m.objectTypes[oi];
        if (ot && !ot.schemaRef) {
          var slug = String(ot.name || ('type' + oi)).replace(/[^a-zA-Z0-9_-]/g, '-');
          ot.schemaRef = 'schema:' + name + '-' + slug + '@1';
        }
        // Only a MEMORY space stores records a schema can validate. A row space's data lives in the
        // row store, where no schema lock is ever consulted, so filling one here would leave a lock
        // record standing over a namespace nothing validates — and a missing mode reads as
        // 'records', so a row space landed in here whether or not its mode was ever set.
        if (ot && ot.namespace && sc[ot.namespace] === undefined
            && (ot.backing || 'memory') === 'memory' && (ot.mode || 'records') === 'records') {
          // A workspace locks every schema strict, and strict closes an object to every property
          // it does not list, so `additionalProperties: true` admitted nothing at all: every record
          // and every intake form into the space was refused. A pattern that matches every name is
          // what strict leaves open.
          sc[ot.namespace] = { type: 'object', patternProperties: { '^.*$': {} } };
        }
      }
    }
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspaces', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name, manifest: m, schemas: sc, readme: readme }),
    });
    if (res.ok === false) throw fail(res, 'Failed to create workspace');
    return res.data !== undefined ? res.data : res;
  },

  /**
   * Name extensions of the signed-in person's own account on one space of an existing workspace:
   * each entry is added to that space's `extensions` in the workspace manifest. It adds only. An
   * entry already in the list is not an error, and nothing is removed.
   *
   * On a memory-backed space (records or documents) the first entry closes the space to agents:
   * an agent's write is then accepted only through an action of a named extension, which is how an
   * app keeps its own checks on what agents write. On a row space an entry lets that extension
   * append and read rows. The app itself, and the person, keep writing the space directly.
   *
   * Needs the organism:write app scope, and the person must be the workspace's creator or a
   * creator or admin of the organism. Each entry is `installer/name` of an extension that the
   * person's own account installed on this node. One entry that is not refuses the whole call
   * (`err.code === 'INVALID_INPUT'`, and `err.message` names the entry), and nothing is written.
   *
   * @param {string} orgId The organism id.
   * @param {string} wsId The workspace id.
   * @param {string} space The space's name or its namespace.
   * @param {string[]} entries 1 to 5 extensions, each written `installer/name`.
   * @returns {Promise<{ ws: string, space: { name: string, namespace: string, backing: string, extensions: string[] },
   *   added: string[], already: string[], fenced: boolean }>} The space with its whole list after the call.
   */
  async nameExtensions(orgId, wsId, space, entries) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace/spaces/' + encodeURIComponent(space)
      + '/extensions?ws=' + encodeURIComponent(wsId), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add: entries }),
    });
    if (res.ok === false) throw fail(res, 'Failed to name the extensions on the space');
    return res.data !== undefined ? res.data : res;
  },

  // List workspaces (access + enrichment counts included).
  async workspaces(orgId) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspaces?include=enrichment');
    if (res.ok === false) throw fail(res, 'Failed to list workspaces');
    var d = res.data !== undefined ? res.data : res;
    return (d && (d.workspaces || d.items)) || (Array.isArray(d) ? d : []);
  },

  // Read one workspace, normalized: { manifest, readme, readmeText, spaces, raw }.
  // spaces[].items[]: { id, hasRealId, draft, latest, value, title, updatedAt, status }.
  // opts.spaces: names or namespaces; the answer then holds those spaces' records alone.
  async read(orgId, wsId, opts) {
    var only = opts && opts.spaces && opts.spaces.length ? '&space=' + encodeURIComponent(opts.spaces.join(',')) : '';
    var q = wsId ? ('?ws=' + encodeURIComponent(wsId) + only) : '';
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace' + q);
    if (res.ok === false) throw fail(res, 'Failed to read workspace');
    var d = res.data !== undefined ? res.data : res;
    return {
      manifest: (d && d.manifest) || null,
      readme: (d && d.readme) || null,
      readmeText: readmeText(d && d.readme),
      spaces: normalizeWorkspace(d),
      raw: d,
    };
  },

  // Write/overwrite an object's draft. Embeds the instance id into the value (SPA convention)
  // unless opts.embedId === false (needed for locked schemas that reject an id property).
  // Throws UNDECLARED_SPACE when the workspace manifest does not declare `namespace` (nothing is
  // written): declare the space in the workspace first, then write.
  async writeDraft(orgId, wsId, namespace, id, value, opts) {
    opts = opts || {};
    var v = stripMeta(value);
    if (opts.embedId !== false && v && typeof v === 'object' && !Array.isArray(v)) {
      v = Object.assign({}, v, { id: id });
    }
    var body = /** @type {Record<string, any>} */ ({ key: draftKey(orgId, wsId, namespace, id), value: v, visibility: opts.visibility || 'private' });
    if (opts.group_id) body.group_id = opts.group_id;
    if (Array.isArray(opts.tags) && opts.tags.length) body.tags = opts.tags;
    var res = await authFetch('/v1/memory', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.ok === false) throw fail(res, 'Failed to save draft');
    return withWarnings(res);
  },

  // Publish a draft -> new .version.N + .latest (or a pending approval when the workspace gates publishes).
  async publish(orgId, wsId, namespace, id) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ws: wsId || undefined, namespace: namespace, id: id }),
    });
    if (res.ok === false) throw fail(res, 'Failed to publish');
    return withWarnings(res);
  },

  // BULK publish MANY records in ONE request (data-access redesign). Two shapes:
  //   • ids: ['id', ...]                → publish each record's existing DRAFT (the edit → publish flow)
  //   • records: [{ id, value }, ...]   → DRAFT-LESS: publish the supplied values directly (imports —
  //     one request for a whole CSV migration, no per-record draft write). optional expectedVersions.
  // Replaces a loop of publish() (each a server-side scan + 2 writes + draft delete). Returns
  // { published, skipped, failed, results }. create_only 409s; a publish review gate refuses the batch.
  async publishRecords(orgId, wsId, namespace, idsOrRecords, expectedVersions) {
    var body = /** @type {Record<string, any>} */ ({ ws: wsId || undefined, namespace: namespace });
    var arr = idsOrRecords || [];
    if (arr.length && typeof arr[0] === 'object') body.records = arr; else body.instances = arr;
    if (expectedVersions && typeof expectedVersions === 'object') body.expected_versions = expectedVersions;
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace/records/publish', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (res.ok === false) throw fail(res, 'Failed to publish records');
    return withWarnings(res);
  },

  // BULK delete MANY record families in ONE request (data-access redesign) — ids: [id,...]. Removes each
  // record's bare/.draft/.latest/.version.N owned by the caller's own identity in one batched call
  // (needs memory:delete scope). Replaces a loop of deleteObject() (a scan + per-key delete each).
  // Returns { deleted:[{id,keys}], failed:[{id,reason}], rows_removed }.
  async deleteRecords(orgId, wsId, namespace, ids) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace/records/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ws: wsId || undefined, namespace: namespace, ids: ids || [] }),
    });
    if (res.ok === false) throw fail(res, 'Failed to delete records');
    return res.data !== undefined ? res.data : res;
  },

  // Reopen a published record for editing (server copies .latest -> .draft; 409 if a draft exists).
  async revertToDraft(orgId, wsId, namespace, id) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/revert', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ws: wsId || undefined, namespace: namespace, id: id }),
    });
    if (res.ok === false) throw fail(res, 'Failed to revert to draft');
    return res.data !== undefined ? res.data : res;
  },

  // Delete one object: bare key + .draft + .latest + all .version.N history (re-run for huge
  // histories). NOTE: needs the memory:delete scope — app-grant tokens don't get it by default,
  // declare it via <meta name="aimeat-scopes" content="memory:read memory:write memory:delete">.
  async deleteObject(orgId, wsId, namespace, id) {
    var base = wsRoot(orgId, wsId) + '.' + namespace + '.' + id;
    var res = await authFetch('/v1/memory?prefix=' + encodeURIComponent(base) + '&limit=200');
    if (res.ok === false) throw fail(res, 'Failed to list object keys');
    var items = (res.data && res.data.items) || [];
    var deleted = 0, attempted = 0, lastErr = null;
    for (var i = 0; i < items.length; i++) {
      var key = items[i].key;
      // prefix match catches sibling ids (…my-doc2); keep only the exact instance's keys
      if (key !== base && key.indexOf(base + '.') !== 0) continue;
      attempted++;
      var dres = await authFetch('/v1/memory/' + encodeURIComponent(key), { method: 'DELETE' });
      if (dres.ok !== false) deleted++; else lastErr = dres;
    }
    if (attempted > 0 && deleted === 0 && lastErr) throw fail(lastErr, 'Failed to delete object keys');
    return { deleted: deleted, attempted: attempted };
  },

  // Save the workspace README (creator/org-admin only — the server enforces it).
  async saveReadme(orgId, wsId, readme) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace?ws=' + encodeURIComponent(wsId), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ readme: readme }),
    });
    if (res.ok === false) throw fail(res, 'Failed to save README');
    return res.data !== undefined ? res.data : res;
  },

  // Organism-wide server-side search.
  async search(orgId, q) {
    var res = await authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/search?q=' + encodeURIComponent(q));
    if (res.ok === false) throw fail(res, 'Search failed');
    var d = res.data !== undefined ? res.data : res;
    return (d && (d.results || d.hits || d.items)) || (Array.isArray(d) ? d : []);
  },

  util: {
    stripMeta: stripMeta,
    isMetaField: isMetaField,
    titleOf: titleOf,
    bodyFieldOf: bodyFieldOf,
    isDocLike: isDocLike,
    updatedAt: valueUpdatedAt,
    wsRoot: wsRoot,
    draftKey: draftKey,
    normalizeWorkspace: normalizeWorkspace,
    readmeText: readmeText,
    TITLE_FIELDS: TITLE_FIELDS.slice(),
    BODY_FIELDS: BODY_FIELDS.slice(),
  },
};

// Workspace members (members.js), the sharing (share.js) and the first run (first-run.js) share this file's session fetch
// and refusal shape, so a refusal reads the same from every method.
var http = { authFetch: authFetch, fail: fail, getSession: getSession };
Object.assign(organism, workspaceMembers(http), workspaceShare(http), firstRun(http, organism), mayWrite(http));

attach('organism', organism);
