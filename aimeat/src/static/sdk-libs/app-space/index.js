/**
 * @file app-space/index.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.appSpace: an app's own space, for the content every user of the app shares
 *   (pictures, sounds, game data, configuration). It belongs to the app's owner and is kept apart
 *   from anyone's personal memory: AIMEAT.data is the signed-in PERSON's memory, this is the APP's.
 *   Its row spaces take what the app's users append in their own name: a leaderboard, a guest book.
 *   Served as /v1/libs/aimeat-app-space.js; reads work without a sign-in for the parts the app's data
 *   map declares public, and everything else needs aimeat-auth.js loaded first.
 *
 *   The app's id comes from the page itself (the `#aimeat-app-ref` block the node injects), so the
 *   app never names it. On the app's preview (its draft origin) the node gives the session a draft
 *   token, and every call here works on the draft side by itself; the live app never sees the draft.
 *   Only the owner and the app's collaborators write keys and files; a row space says who appends to
 *   it. A team's data never belongs here: it goes in
 *   the team's organism.
 * @structure id · get · set · remove · list · fileUrl · upload · files · removeFile · onChange · usage ·
 *   rows(space) → append · list · top · remove · onChange
 * @usage
 *   <script src="https://aimeat.io/v1/libs/aimeat-auth.js"></script>
 *   <script src="https://aimeat.io/v1/libs/aimeat-app-space.js"></script>
 *   const level = await AIMEAT.appSpace.get('levels.one');            // null when there is none
 *   img.src = AIMEAT.appSpace.fileUrl('art/ship.png');                // a public part, for anyone
 *   await AIMEAT.appSpace.set('levels.one', { size: 3 });             // the owner or a collaborator
 *   await AIMEAT.appSpace.upload('art/ship.png', fileFromInput);      // the same
 *   const board = AIMEAT.appSpace.rows('scores');                     // a row space of the data map
 *   await board.append({ name: 'Ada', best: 4200 });                   // any signed-in player
 *   const top = await board.top(10);                                   // best first, also signed out
 *   const stop = board.onChange(() => redraw());                       // with aimeat-live.js loaded
 *   AIMEAT.appSpace.onChange(ch => reload(ch), { kind: 'keys', prefix: 'levels.' }); // keys or files
 * @version-history
 *   v1.2.1 — 2026-12-25 — A file path, a key or a row id with a `.` or `..` part is refused with an error
 *     that says so, and nothing is sent (security review portion 55).
 *   v1.2.0 — 2026-12-09 — onChange(fn, { kind, prefix }): hear a key or a file of the space written or
 *     deleted, by its kind, side and key or path (app space phase 5).
 *   v1.1.0 — 2026-12-08 — rows(space): append, list, top, remove and onChange for a row space (app space phase 2).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import { NODE_URL } from '../_core/config.js';
import { namedPath } from '../_core/node-path.js';
import { appRef } from '../_core/app-ref.js';
import { publicFetch } from '../_core/public-fetch.js';
import { attach } from '../_core/namespace.js';

/** The signed-in session, or null: a read of a public part needs none. */
function session() {
  const auth = window.AIMEAT && window.AIMEAT.auth;
  return auth && typeof auth.getSession === 'function' ? auth.getSession() : null;
}

function appId() {
  const ref = appRef();
  if (!ref || !ref.stableId) {
    throw Object.assign(new Error('This page names no app id: AIMEAT.appSpace works in an app served by an AIMEAT node.'), { code: 'NO_APP_ID' });
  }
  return ref.stableId;
}

/** A path of the space. A key, a file path or a row id with a `.` or `..` part is refused with an error (_core/node-path.js). */
const path = (rest) => namedPath('/v1/apps/' + encodeURIComponent(appId()) + '/space' + rest);
const filePath = (p) => namedPath(String(p).split('/').map(encodeURIComponent).join('/'));

function fail(res, fallback) {
  // The node's own sentence and its code: a refusal (DRAFT_ONLY, QUOTA_EXCEEDED, SECRET_IN_VALUE) is
  // one the app shows the person, never swallows.
  throw Object.assign(new Error((res && res.error && res.error.message) || fallback),
    { code: res && res.error ? res.error.code : undefined });
}

/** A call with the session when there is one, and a plain read without. Answers the envelope. */
async function call(rest, opts) {
  const s = session();
  if (s) return s.fetch(path(rest), opts);
  const res = await publicFetch(NODE_URL + path(rest), opts || {});
  return res.json();
}

const appSpace = {
  /** The app's stable id (`app_<uuidv7>`), or null on a page the node did not serve. */
  id() {
    const ref = appRef();
    return ref && ref.stableId ? ref.stableId : null;
  },

  /** One key's value, or null when the space holds none. Throws on any other refusal. */
  async get(key) {
    const res = await call('/keys/' + encodeURIComponent(key));
    if (res && res.ok) return res.data.value;
    if (res && res.error && res.error.code === 'NOT_FOUND') return null;
    return fail(res, 'Failed to read the app space');
  },

  /**
   * Write one key. `opts.expectedVersion` writes only when the key is at that version (0: only when
   * it does not exist yet). Answers `{ version }`.
   */
  async set(key, value, opts) {
    const body = { value: value };
    if (opts && typeof opts.expectedVersion === 'number') body.expected_version = opts.expectedVersion;
    const res = await call('/keys/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify(body) });
    if (!res || !res.ok) fail(res, 'Failed to write the app space');
    return { version: res.data.version };
  },

  async remove(key) {
    const res = await call('/keys/' + encodeURIComponent(key), { method: 'DELETE' });
    if (!res || !res.ok) fail(res, 'Failed to delete from the app space');
    return true;
  },

  /** One page of keys (no values): `{ items: [{ key, size, version, updated_at }], next_cursor }`. */
  async list(opts) {
    const o = opts || {};
    const q = ['prefix', 'limit', 'cursor'].filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '')
      .map(k => k + '=' + encodeURIComponent(o[k])).join('&');
    const res = await call('/keys' + (q ? '?' + q : ''));
    if (!res || !res.ok) fail(res, 'Failed to list the app space');
    return { items: res.data.items, next_cursor: res.data.next_cursor };
  },

  /** The address of one file, for an <img>, an <audio> or a fetch. A public part needs no sign-in. */
  fileUrl(p) {
    return NODE_URL + path('/files/' + filePath(p));
  },

  /**
   * Store one file (a File or a Blob). The node gives an address for the bytes, and they go there
   * in one PUT; the quota and the key check run when they land. Answers `{ path }`.
   */
  async upload(p, blob, opts) {
    const s = session();
    if (!s) throw Object.assign(new Error('Writing in the app space needs a sign-in.'), { code: 'AUTH_REQUIRED' });
    // The path goes in the body here: checked as fileUrl() and removeFile() check it, so no file gets a name they refuse.
    filePath(p);
    const type = (opts && opts.mimeType) || (blob && blob.type) || 'application/octet-stream';
    const res = await s.fetch(path('/upload-url'), { method: 'POST', body: JSON.stringify({ path: p, mime_type: type }) });
    if (!res || !res.ok) fail(res, 'Failed to start the upload');
    const put = await fetch(res.data.upload_url, { method: 'PUT', headers: { 'Content-Type': type }, body: blob });
    if (!put.ok) {
      // A refusal that is not JSON is named by its status alone.
      const body = /json/i.test(put.headers.get('content-type') || '') ? await put.json() : null;
      fail(body, 'The upload was refused (' + put.status + ')');
    }
    return { path: p };
  },

  /** One page of files under `opts.folder`: `{ items: [{ path, size, mime_type, created_at }], next_cursor }`. */
  async files(opts) {
    const o = opts || {};
    const q = ['folder', 'limit', 'cursor'].filter(k => o[k] !== undefined && o[k] !== null && o[k] !== '')
      .map(k => k + '=' + encodeURIComponent(o[k])).join('&');
    const res = await call('/files' + (q ? '?' + q : ''));
    if (!res || !res.ok) fail(res, 'Failed to list the app space files');
    return { items: res.data.items, next_cursor: res.data.next_cursor };
  },

  async removeFile(p) {
    const res = await call('/files/' + filePath(p), { method: 'DELETE' });
    if (!res || !res.ok) fail(res, 'Failed to delete the file');
    return true;
  },

  /**
   * Hear when keys or files of the space were written or deleted, through the node's live stream
   * (AIMEAT.live, /v1/libs/aimeat-live.js). The node tells a stream only the parts its holder reads.
   * `fn(changes)` gets `[{ kind: 'keys' | 'files', path, side: 'live' | 'draft' }]`, never a value: read
   * the key or the file again. `fn(null)` means the stream missed changes: read everything again.
   * `opts.kind` ('keys' or 'files') and `opts.prefix` narrow what is heard. Answers a function that
   * stops. Without the live library it answers a function that does nothing, and never asks on a timer.
   */
  onChange(fn, opts) {
    const live = window.AIMEAT && window.AIMEAT.live;
    const id = appSpace.id();
    if (!live || typeof live.subscribe !== 'function' || !id || typeof fn !== 'function') return function () { /* nothing was subscribed */ };
    const o = opts || {};
    const kinds = o.kind === 'keys' || o.kind === 'files' ? [o.kind] : ['keys', 'files'];
    const prefix = typeof o.prefix === 'string' ? o.prefix : '';
    const heads = [];
    ['live', 'draft'].forEach(function (side) {
      kinds.forEach(function (kind) {
        heads.push({ head: 'appspace:' + id + (side === 'draft' ? '~draft' : '') + '/' + kind + ':', kind: kind, side: side });
      });
    });
    return live.subscribe(null, function (domains) {
      if (domains === null) { fn(null); return; }
      const changes = [];
      domains.forEach(function (d) {
        for (let i = 0; i < heads.length; i++) {
          if (d.indexOf(heads[i].head) !== 0) continue;
          const p = d.slice(heads[i].head.length);
          if (p.indexOf(prefix) === 0) changes.push({ kind: heads[i].kind, path: p, side: heads[i].side });
          break;
        }
      });
      if (changes.length) fn(changes);
    });
  },

  /** What the space holds and may hold, for the owner and the collaborators. */
  async usage() {
    const res = await call('/usage');
    if (!res || !res.ok) fail(res, 'Failed to read the app space use');
    return res.data;
  },

  /**
   * One row space, as the app's data map declares it in `space.rows`: what the app's users append in
   * their own name, such as a leaderboard. Reading works without a sign-in when the space is public;
   * appending needs one.
   */
  rows(space) {
    if (typeof space !== 'string' || !space) throw new Error('rows(space) needs the name of the row space, as the data map declares it');
    const at = (rest) => '/rows/' + encodeURIComponent(space) + (rest || '');
    return {
      /**
       * Append one row (a body object) or several ([body, ...] or [{ body, rowId, occurredAt }, ...]).
       * Answers `{ written, kept, row_ids, dropped }`: in a space that keeps one row per person,
       * `kept` counts the rows that did not beat the person's stored one.
       */
      async append(rowOrRows) {
        const list = Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows];
        const rows = list.map(function (r) {
          if (r && typeof r === 'object' && r.body && typeof r.body === 'object') {
            const out = { body: r.body };
            if (r.rowId) out.row_id = r.rowId;
            if (r.occurredAt) out.occurred_at = r.occurredAt;
            return out;
          }
          return { body: r };
        });
        const s = session();
        if (!s) throw Object.assign(new Error('Appending a row needs a sign-in.'), { code: 'AUTH_REQUIRED' });
        const res = await s.fetch(path(at()), { method: 'POST', body: JSON.stringify({ rows: rows }) });
        if (!res || !res.ok) fail(res, 'Failed to append the row');
        return res.data;
      },

      /**
       * One page: `{ rows: [{ row_id, body, mine, rank?, occurred_at, ... }], cursor }`. Options:
       * order ('desc' newest first, 'asc', 'rank-desc' best first, 'rank-asc'), mine (only your own),
       * where ({ field: value } of the fields the space indexes), since, until, limit, cursor.
       */
      async list(opts) {
        const o = opts || {};
        const parts = [];
        ['order', 'since', 'until', 'limit', 'cursor'].forEach(function (k) {
          if (o[k] !== undefined && o[k] !== null && o[k] !== '') parts.push(k + '=' + encodeURIComponent(o[k]));
        });
        if (o.mine) parts.push('mine=true');
        if (o.where && typeof o.where === 'object') parts.push('where=' + encodeURIComponent(JSON.stringify(o.where)));
        const res = await call(at(parts.length ? '?' + parts.join('&') : ''));
        if (!res || !res.ok) fail(res, 'Failed to read the rows');
        return { rows: res.data.rows, cursor: res.data.cursor };
      },

      /** The best `n` rows of a space that ranks (a leaderboard): list({ order: 'rank-desc', limit: n }). */
      async top(n) {
        return (await this.list({ order: 'rank-desc', limit: n || 10 })).rows;
      },

      /** Remove one row: your own, or any row when you build the app. */
      async remove(rowId) {
        const res = await call(at('/' + encodeURIComponent(rowId)), { method: 'DELETE' });
        if (!res || !res.ok) fail(res, 'Failed to remove the row');
        return true;
      },

      /**
       * Hear when rows of this space were appended or removed, through the node's live stream
       * (AIMEAT.live, /v1/libs/aimeat-live.js, loaded with a sign-in). Answers a function that stops.
       * Without the live library it answers a function that does nothing, and never asks again on a timer.
       */
      onChange(fn) {
        const live = window.AIMEAT && window.AIMEAT.live;
        const id = appSpace.id();
        if (!live || typeof live.subscribe !== 'function' || !id || typeof fn !== 'function') return function () { /* nothing was subscribed */ };
        const domains = ['appspace:' + id + '/' + space, 'appspace:' + id + '~draft/' + space];
        return live.subscribe(domains, function () { fn(); });
      },
    };
  },
};

attach('appSpace', appSpace);
export default appSpace;
