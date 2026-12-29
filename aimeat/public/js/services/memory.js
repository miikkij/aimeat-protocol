/**
 * @file memory.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT Memory Service — key-value memory CRUD, search, file management.
 * @version-history
 *   2026-12-29 — listDeleted, readDeleted, restoreMemory and undoLine: the deleted entries, what one holds,
 *                putting it back, and what a delete's confirmation says about it (Jouni, 2026-12-29).
 *   2026-12-22 — The three updates and deleteMemory take agentGaii: that agent's entry, never the owner's.
 *   2026-12-22 — createMemory takes expectedVersion (0 = the key must be free).
 *   2026-12-22 — An upload refused for full storage is said in the reader's language (refusal-words.js).
 *   2026-11-10 — listFilesPage: one page of the stored files.
 *   2026-11-10 — listMemoriesMetaPage: one page of a key space (prefix, sort, offset, limit).
 *   v1.1.0 — 2026-06-10 — Add getMemory(key) single-entry read (GET /v1/memory/:key).
 *   v1.2.0 — 2026-06-21 — getMemory(key, { soft }) — optional ?soft=1 read returning 200/null
 *                          for keys that may not exist yet (kills browser-console 404 noise).
 *   v1.3.0 — 2026-06-22 — Scalable Memory tab helpers: listMemoriesMeta (include=meta, values omitted),
 *                          searchMemory prefix arg, exportMemory/importMemory/bulkDeleteMemory.
 *   v1.4.0 — 2026-07-31 — uploadFilePresigned(): mint an upload URL and PUT the raw bytes, so a file
 *                          upload is capped by quota.storage_max_file_size_mb instead of by how much
 *                          base64 fits in a JSON body (~3.7 MB, reported as a bare 413).
 *   v1.5.0 — 2026-10-30 — uploadFilePresigned(…, store): the store a person picks for the file's bytes
 *                          (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 */
import { api, apiGet, apiPost, apiDelete } from '/js/api.js';
import { uploadRefusalText } from '/js/refusal-words.js';
import { swallowed } from '/js/swallowed.js';
import { t, tn } from '/js/i18n.js';
import { authHeaders } from '/js/services/auth.js';

/** List all memory entries. Returns array. Optional agentGaii to view another agent's memory. */
export async function listMemories(agentGaii, opts) {
  const p = new URLSearchParams();
  if (agentGaii) p.set('agent', agentGaii);
  if (opts?.archived === 'only') p.set('archived', 'only');
  else if (opts?.archived === 'include') p.set('include_archived', 'true');
  const url = '/v1/memory' + (p.toString() ? '?' + p.toString() : '');
  const data = await apiGet(url);
  const list = data?.data?.items || data?.data?.entries || [];
  return Array.isArray(list) ? list : [];
}

/**
 * List memory metadata only — keys/tags/visibility/timestamps + per-entry `bytes`, NO values
 * (include=meta). Fast for thousands of keys; values are fetched per-key on expand via getMemory().
 * Returns { items, quota } so the tab can render the storage-usage bar.
 */
export async function listMemoriesMeta(agentGaii, opts) {
  let url = '/v1/memory?include=meta';
  if (agentGaii) url += `&agent=${encodeURIComponent(agentGaii)}`;
  if (opts?.archived === 'only') url += '&archived=only';
  else if (opts?.archived === 'include') url += '&include_archived=true';
  const data = await apiGet(url);
  const list = data?.data?.items || data?.data?.entries || [];
  return { items: Array.isArray(list) ? list : [], quota: data?.data?.quota || null };
}

/**
 * One page of the owner-scope metadata listing: the keys under `prefix` in `sort` order (updated,
 * key, size), `limit` rows from `offset`. Returns the rows and how many match in all.
 * @param {{ prefix?: string, sort?: string, offset?: number, limit?: number }} opts
 */
export async function listMemoriesMetaPage(opts) {
  const q = new URLSearchParams({ include: 'meta' });
  if (opts.prefix) q.set('prefix', opts.prefix);
  if (opts.sort) q.set('sort', opts.sort);
  if (opts.offset) q.set('offset', String(opts.offset));
  if (opts.limit) q.set('limit', String(opts.limit));
  const data = await apiGet('/v1/memory?' + q.toString());
  const list = data?.data?.items || [];
  return { items: Array.isArray(list) ? list : [], total: data?.data?.total ?? 0 };
}

/** Cheap count of owner-scope memory entries (no values transferred). For stat displays. */
export async function countMemories() {
  const data = await apiGet('/v1/memory?count=true');
  return data?.data?.count ?? 0;
}

/**
 * Read a single memory entry. Returns the envelope ({ data: { key, value, version, ... } }).
 * By default throws/404s if missing. Pass { soft: true } for optional keys (UI prefs, config)
 * that may legitimately not exist yet: the server returns a 200 with { value: null, exists: false }
 * instead of a 404, avoiding browser-console 404 noise.
 */
export async function getMemory(key, opts) {
  const params = new URLSearchParams();
  if (opts && opts.soft) params.set('soft', '1');
  if (opts && opts.agent) params.set('agent', opts.agent);
  const q = params.toString();
  return apiGet(`/v1/memory/${encodeURIComponent(key)}${q ? '?' + q : ''}`);
}

/**
 * Search memory by query string (server-side: matches key, value, and tags). Returns array.
 * @param {string} [agentGaii] Owner-session: restrict to one agent's keyspace.
 * @param {string} [prefix] Scope the search to a namespace/group (keys beginning with prefix).
 */
export async function searchMemory(query, agentGaii, prefix) {
  let url = `/v1/memory/search?q=${encodeURIComponent(query)}`;
  if (agentGaii) url += `&agent=${encodeURIComponent(agentGaii)}`;
  if (prefix) url += `&prefix=${encodeURIComponent(prefix)}`;
  const data = await apiGet(url);
  const list = data?.data?.results || data?.data || [];
  return Array.isArray(list) ? list : [];
}

/**
 * Export all of the caller's memory entries (full values) as a JSON backup object
 * ({ exported_at, node_id, count, entries }). Optional agentGaii / prefix scope.
 */
export async function exportMemory(agentGaii, prefix) {
  const params = new URLSearchParams();
  if (agentGaii) params.set('agent', agentGaii);
  if (prefix) params.set('prefix', prefix);
  const qs = params.toString();
  const data = await apiGet('/v1/memory/export' + (qs ? '?' + qs : ''));
  return data?.data || { entries: [], count: 0 };
}

/**
 * Import (restore/merge) a backup's entries. mode = 'skip' | 'overwrite' | 'rename'.
 * Returns the summary envelope ({ data: { created, updated, skipped, failed } }).
 */
export async function importMemory(entries, mode, agentGaii) {
  const body = { entries, mode: mode || 'skip' };
  if (agentGaii) body.agent = agentGaii;
  return apiPost('/v1/memory/import', body);
}

/**
 * Download a ZIP bundle of selected memory entries + storage files (the "collection cart").
 * @param {Array<{ kind: 'memory'|'file', key: string, owner_gaii?: string }>} items
 * @returns {Promise<Blob>} the ZIP blob (throws on a non-2xx response).
 */
export async function bundleCollection(items) {
  const headers = { 'Content-Type': 'application/json', ...authHeaders() };
  const base = typeof window !== 'undefined' ? window.location.origin : '';
  const resp = await fetch(`${base}/v1/memory/bundle`, { method: 'POST', headers, body: JSON.stringify({ items }) });
  if (!resp.ok) {
    let msg = String(resp.status);
    try { const j = await resp.json(); msg = j?.error?.message || msg; } catch (err) { swallowed('memory: bundleCollection', err); }
    throw new Error(msg);
  }
  return resp.blob();
}

/**
 * Bulk-delete memory entries by prefix and/or an explicit key list. Returns envelope ({ data: { deleted } }).
 * @param {{ prefix?: string, keys?: string[], agentGaii?: string }} [opts]
 */
export async function bulkDeleteMemory({ prefix, keys, agentGaii } = {}) {
  const body = {};
  if (prefix) body.prefix = prefix;
  if (keys && keys.length) body.keys = keys;
  if (agentGaii) body.agent = agentGaii;
  return apiPost('/v1/memory/bulk-delete', body);
}

/**
 * Librarian full-text search across all of the caller's content (GET /v1/librarian/search).
 * Returns the ranked hits array (each: { key, title, snippet, score, organismId, workspaceId, ... }).
 */
export async function librarianSearch(query, limit, scope) {
  let url = `/v1/librarian/search?q=${encodeURIComponent(query)}`;
  if (limit) url += `&limit=${encodeURIComponent(limit)}`;
  if (scope) url += `&scope=${encodeURIComponent(scope)}`;
  const data = await apiGet(url);
  const hits = data?.data?.hits || [];
  return Array.isArray(hits) ? hits : [];
}

/**
 * Create a new memory entry.
 * @param {string} [agentGaii] Owner-session only — store the entry under one of
 *   the owner's own agents (the agent's GAII) instead of the owner's GHII.
 * @param {number} [expectedVersion] The version this write replaces; 0 = nothing may be stored under the
 *   key yet. Another version there answers VERSION_CONFLICT. Left out, the write replaces what is there.
 */
export async function createMemory(key, value, visibility, tags, groupId, agentGaii, expectedVersion) {
  const body = { key, value, visibility: visibility || 'private' };
  if (typeof expectedVersion === 'number') body.expected_version = expectedVersion;
  if (tags) body.tags = Array.isArray(tags) ? tags : tags.split(',').map(t => t.trim()).filter(Boolean);
  if (visibility === 'group' && groupId) body.group_id = groupId;
  if (agentGaii) body.agent = agentGaii;
  return api('/v1/memory', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * The address of one entry. With `agentGaii` (the owner's session only) it is that agent's entry and no
 * other; without it the owner's own entry answers first, then an agent's.
 */
function entryUrl(key, agentGaii) {
  return `/v1/memory/${encodeURIComponent(key)}${agentGaii ? `?agent=${encodeURIComponent(agentGaii)}` : ''}`;
}

/** Update (PUT) a memory entry value. */
export async function updateMemory(key, value, version) {
  return api(`/v1/memory/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value, version }),
  });
}

/** Update multiple fields on a memory entry (must include version). `agentGaii`: see entryUrl. */
export async function updateMemoryFull(key, fields, agentGaii) {
  return api(entryUrl(key, agentGaii), {
    method: 'PUT',
    body: JSON.stringify(fields),
  });
}

/** Update visibility on a memory entry. `agentGaii`: see entryUrl. */
export async function updateMemoryVisibility(key, visibility, version, groupId, agentGaii) {
  const body = { visibility, version };
  if (visibility === 'group' && groupId) body.group_id = groupId;
  return api(entryUrl(key, agentGaii), {
    method: 'PUT',
    body: JSON.stringify(body),
  });
}

/** Update tags on a memory entry. `agentGaii`: see entryUrl. */
export async function updateMemoryTags(key, tags, version, agentGaii) {
  return api(entryUrl(key, agentGaii), {
    method: 'PUT',
    body: JSON.stringify({ tags, version }),
  });
}

/** Update tags on a file. */
export async function updateFileTags(key, tags) {
  return api(`/v1/memory/files/${encodeURIComponent(key)}`, {
    method: 'PATCH',
    body: JSON.stringify({ tags }),
  });
}

/** Delete a memory entry. `agentGaii`: see entryUrl. */
export async function deleteMemory(key, agentGaii) {
  return apiDelete(entryUrl(key, agentGaii));
}

/**
 * One page of the owner's deleted entries, their own and their agents', newest first:
 * `{ items: [{ key, owner_gaii, deleted_at, deleted_by, restorable_until }], total, grace_days }`.
 * `q` keeps the keys that contain it; `exclude` is a list of key spaces that are left out.
 * @param {{ q?: string, exclude?: string[], limit?: number, offset?: number }} [opts]
 */
export async function listDeleted({ q, exclude, limit = 50, offset = 0 } = {}) {
  let url = `/v1/memory/deleted?owner_scope=true&limit=${limit}&offset=${offset}`;
  if (q) url += `&q=${encodeURIComponent(q)}`;
  if (exclude?.length) url += `&exclude_prefix=${encodeURIComponent(exclude.map(s => s + '.').join(','))}`;
  const data = (await apiGet(url))?.data;
  return { items: data?.items || [], total: data?.total || 0, graceDays: data?.grace_days ?? 0 };
}

/** What a deleted entry holds: `{ value, visibility, version, … }`. `holderGaii` as listDeleted names it. */
export async function readDeleted(key, holderGaii) {
  return (await apiGet(entryUrl(key, holderGaii).replace('/v1/memory/', '/v1/memory/deleted/')))?.data;
}

/** Put a deleted entry back. `holderGaii` is whose entry it is, as listDeleted names it. */
export async function restoreMemory(key, holderGaii) {
  return apiPost(entryUrl(key, holderGaii).replace(/(\?|$)/, '/restore$1'), {});
}

/** What the confirmation of a delete says about getting it back: for how many days, or that it is final. */
export async function undoLine() {
  try {
    const { graceDays } = await listDeleted({ limit: 1 });
    return graceDays > 0 ? tn('profile.memory.undoDays', graceDays) : t('profile.memory.undoNone');
  } catch (err) { swallowed('memory: undoLine', err); return ''; }
}

/** List files. Returns array. */
export async function listFiles() {
  const data = await apiGet('/v1/memory/files');
  const list = data?.data?.files || data?.data || [];
  return Array.isArray(list) ? list : [];
}

/**
 * One page of the stored files: `limit` from `offset`, the files under `excludePrefix` left out.
 * Returns the page and how many files there are in all.
 * @param {{ limit: number, offset?: number, excludePrefix?: string }} opts
 */
export async function listFilesPage(opts) {
  const q = new URLSearchParams({ limit: String(opts.limit) });
  if (opts.offset) q.set('offset', String(opts.offset));
  if (opts.excludePrefix) q.set('exclude_prefix', opts.excludePrefix);
  const data = await apiGet('/v1/memory/files?' + q.toString());
  const list = data?.data?.files;
  return { files: Array.isArray(list) ? list : [], total: data?.data?.total ?? 0 };
}

/** The node's per-file limit in MB, so the upload form can state the real number instead of a
 *  hardcoded one. Returns null when the node does not report it (older node, keep the old copy). */
export async function fileSizeLimitMb() {
  const data = await apiGet('/v1/memory/files?count=true');
  const bytes = Number(data?.data?.max_file_size_bytes);
  return Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / 1048576) : null;
}

/** Cheap count of files (no metadata transferred). For stat displays. */
export async function countFiles() {
  const data = await apiGet('/v1/memory/files?count=true');
  return data?.data?.count ?? 0;
}

/** The node mints an ABSOLUTE upload URL from its configured base URL. Collapse it to a path when the
 *  origin already matches, so the PUT stays a plain same-origin request instead of a preflighted one. */
function uploadTarget(url) {
  try {
    const u = new URL(url, window.location.origin);
    return u.origin === window.location.origin ? u.pathname + u.search : u.href;
  } catch { return url; }   // an unparseable URL is used verbatim; the PUT below reports the failure
}

/** Upload a File/Blob through the PRESIGNED path: mint a one-shot URL, then PUT the raw bytes.
 *
 *  This is the only path that respects the node's actual file limit. The inline base64 form below
 *  has to fit the whole file, inflated by 4/3, inside a JSON body — and /v1/memory/files parses that
 *  body at security.json_body_limit_mb, so a 4 MB file used to answer a bare 413 on a node whose
 *  quota.storage_max_file_size_mb said 50. /v1/upload/ skips body parsing and streams instead.
 *
 *  `store` names where the bytes go ('own:<name>' or 'node:<name>', one of GET /v1/file-store's
 *  `choices`); without it they go where the person's new files go now. A store the person may not
 *  choose is refused at the mint, before any byte moves, with the server's code on the error.
 *
 *  Returns the upload response payload (key, size, embed_url, store, ...). Throws with a readable reason. */
export async function uploadFilePresigned(file, key, mimeType, visibility, tags, workspaceRefs, store) {
  const mime = mimeType || file.type || 'application/octet-stream';
  const body = { key, mime_type: mime, visibility: visibility || 'private', mode: 'presigned' };
  if (tags && tags.length > 0) body.tags = tags;
  if (workspaceRefs) body.workspace_refs = workspaceRefs;
  if (store) body.store = store;

  const mint = await api('/v1/memory/files', { method: 'POST', body: JSON.stringify(body) });
  const uploadUrl = mint?.data?.upload_url;
  if (!uploadUrl) throw new Error(mint?.error?.message || t('profile.files.uploadNoUrl', { name: file.name }));

  // Check the size against the node's own answer BEFORE spending the token: it is single-use, so an
  // oversized PUT burns it and reports a bare 413 instead of naming the file and the node's limit.
  const maxBytes = Number(mint?.data?.max_size_bytes) || 0;
  if (maxBytes && file.size > maxBytes) {
    throw new Error(t('profile.files.uploadTooLarge', {
      name: file.name, size: (file.size / 1048576).toFixed(1), max: (maxBytes / 1048576).toFixed(0),
    }));
  }

  // Plain fetch, deliberately NOT api(): the presigned token IS the capability (no Authorization
  // header), api() retries 5xx (a retried one-shot token answers 409 TOKEN_USED), and its 30 s
  // timeout would cut a large file on a slow uplink.
  const resp = await fetch(uploadTarget(uploadUrl), {
    method: 'PUT', headers: { 'Content-Type': mime }, body: file,
  });
  if (!resp.ok) throw new Error(await uploadRefusalText(resp, t('profile.files.uploadHttpFailed', { name: file.name, status: resp.status })));
  return resp.json().catch(() => null);   // eslint-disable-line aimeat/no-silent-catch -- a stored file whose answer is not JSON is stored all the same
}

/** Upload a file (base64). Small files only — prefer uploadFilePresigned(). */
export async function uploadFile(key, base64Content, mimeType, visibility, tags) {
  const body = {
    key,
    content: base64Content,
    mime_type: mimeType || 'application/octet-stream',
    visibility: visibility || 'private',
  };
  if (tags && tags.length > 0) body.tags = tags;
  return api('/v1/memory/files', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Update visibility on a file. */
export async function updateFileVisibility(key, visibility) {
  return api(`/v1/memory/files/${encodeURIComponent(key)}/visibility`, {
    method: 'PATCH',
    body: JSON.stringify({ visibility }),
  });
}

/** Delete a file. */
export async function deleteFile(key) {
  return apiDelete(`/v1/memory/files/${encodeURIComponent(key)}`);
}

/** Pull (copy) a memory entry from the home node to this node (federated sessions). */
export async function pullFromHome(key) {
  return apiPost('/v1/memory/pull', { key });
}

/** Push (save) a local memory entry to the home node (federated sessions). */
export async function pushToHome(key) {
  return apiPost('/v1/memory/push-home', { key });
}

/** List memory entries on the home node (federated sessions). */
export async function listHomeMemories() {
  const resp = await apiPost('/v1/memory/list-home', {});
  return resp?.data?.entries || [];
}

/** List memory entries on a remote peer node (home sessions). */
export async function listRemoteMemories(peerNodeId) {
  const resp = await apiPost('/v1/memory/list-remote', { peer_node_id: peerNodeId });
  return resp?.data?.entries || [];
}

/** Pull a memory entry from a remote peer node (home sessions). */
export async function pullFromRemote(peerNodeId, key) {
  return apiPost('/v1/memory/pull-remote', { peer_node_id: peerNodeId, key });
}

/** Discover public memory entries from other users on this node. */
export async function discoverPublicMemories(opts = {}) {
  const params = new URLSearchParams();
  if (opts.prefix) params.set('prefix', opts.prefix);
  if (opts.owner) params.set('owner', opts.owner);
  if (opts.q) params.set('q', opts.q);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const qs = params.toString();
  const data = await apiGet('/v1/memory/discover' + (qs ? '?' + qs : ''));
  return data?.data || { items: [], total: 0 };
}

/** Copy a public memory entry from another user to your own memory. */
export async function copyPublicMemory(sourceGaii, key, visibility) {
  return apiPost('/v1/memory/copy', {
    source_gaii: sourceGaii,
    key,
    visibility: visibility || 'private',
  });
}
