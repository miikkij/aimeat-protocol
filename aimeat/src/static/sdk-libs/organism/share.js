/**
 * @file organism/share.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a workspace is shared, for AIMEAT.organism: read the share, change it, and make or end the address a
 *   calendar program follows. The methods call GET and PUT /v1/organisms/:id/workspace/share; a refusal throws the
 *   node's own message.
 *
 *   THE FEED. A calendar program cannot sign in, so its address carries a key that opens the calendar form of the shared
 *   space and nothing else. The space itself must be shared for that, and a workspace has one share for all its spaces,
 *   so makeFeed() locks the share with a password nobody is shown. A workspace that others already read by a link is
 *   not locked, and nothing in it is opened to them, before the caller says so: SHARED_OPENLY.
 * @structure workspaceShare(h) → { shareState, share, makeFeed, stopFeed }
 * @usage Object.assign(organism, workspaceShare({ authFetch, fail, getSession }));
 *   const { url } = await AIMEAT.organism.makeFeed(orgId, wsId, 'event');
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { NODE_URL } from '../_core/config.js';

/**
 * @typedef {Object} OrgHttp
 * @property {(path: string, opts?: RequestInit) => Promise<any>} authFetch  The session fetch; answers the parsed envelope.
 * @property {(res: any, fallback: string) => Error} fail                  The node's refusal as an Error (message, code, details).
 */

/**
 * What a workspace shares, and with whom.
 * @typedef {Object} ShareState
 * @property {boolean} public                      Whether every space is shared.
 * @property {Record<string, boolean>} spaces      The spaces shared (or held back) by name.
 * @property {Record<string, boolean>} docs        Single pages, '<space>/<id>'.
 * @property {'open'|'password'|'account'|'organism'} access  Who reads what is shared.
 * @property {boolean} has_password
 * @property {boolean} has_ics_key                 Whether an address for calendar programs is in use.
 * @property {Record<string, string>} [until]      When the sharing of a target ends.
 */

/** A password of 48 characters that nobody is shown. */
function unseenPassword() {
  var bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

/** The names of what a share opens to its readers. @param {ShareState} state @returns {string[]} */
function sharedTargets(state) {
  var on = function (map) { return Object.keys(map || {}).filter(function (k) { return map[k] === true; }); };
  return (state.public ? ['*'] : []).concat(on(state.spaces), on(state.docs));
}

/** The share methods, bound to the session helpers. @param {OrgHttp} h */
export function workspaceShare(h) {
  function path(orgId, wsId) {
    return '/v1/organisms/' + encodeURIComponent(orgId) + '/workspace/share?ws=' + encodeURIComponent(wsId);
  }
  function dataOf(res) { return res && res.data !== undefined ? res.data : res; }

  async function put(orgId, wsId, change) {
    var res = await h.authFetch(path(orgId, wsId), {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change),
    });
    if (!res || res.ok === false) throw h.fail(res, 'Failed to change the sharing');
    return dataOf(res);
  }

  var api = {
    /**
     * How a workspace is shared now. Any active member of the organism may read it.
     * @param {string} orgId @param {string} wsId
     * @returns {Promise<ShareState>}
     */
    async shareState(orgId, wsId) {
      var res = await h.authFetch(path(orgId, wsId));
      if (!res || res.ok === false) throw h.fail(res, 'Failed to read the sharing');
      var share = (dataOf(res) || {}).share || {};
      return Object.assign({ public: false, spaces: {}, docs: {}, access: 'open', has_password: false, has_ics_key: false }, share);
    },

    /**
     * Change how a workspace is shared. What `change` leaves out stays as it is. The person who made the workspace and
     * the organism's admins may do this.
     * @param {string} orgId @param {string} wsId
     * @param {{ public?: boolean, spaces?: Record<string, boolean>, docs?: Record<string, boolean>,
     *   access?: 'open'|'password'|'account'|'organism', password?: string|null, ics_key?: true|null,
     *   until?: Record<string, string|null> }} change
     * @returns {Promise<ShareState & { viewer_url?: string, waits: boolean, ics_key?: string, ics_url?: string }>}
     *   waits: a part of the change opens something to anyone, and a person must allow it first
     */
    async share(orgId, wsId, change) {
      var d = await put(orgId, wsId, change || {});
      var out = Object.assign({}, d.share, { viewer_url: d.viewer_url, waits: !!d.publish_request });
      if (d.ics_key) { out.ics_key = d.ics_key; out.ics_url = d.ics_url; }
      return out;
    },

    /**
     * Make the address a calendar program follows for one space. It is given once, and a new one ends the one before,
     * for every space of the workspace. The error SHARED_OPENLY (with `details.access` and `details.shared`) says that
     * others read something of this workspace by a link already; `{ lock: true }` goes on, and those links ask for a
     * password from then on.
     * @param {string} orgId @param {string} wsId @param {string} space  The space's name, e.g. 'event'.
     * @param {{ lock?: boolean }} [opts]
     * @returns {Promise<{ url: string, waits: boolean }>}
     */
    async makeFeed(orgId, wsId, space, opts) {
      if (typeof space !== 'string' || !space) throw new Error('makeFeed needs the name of a space');
      var state = await api.shareState(orgId, wsId);
      var others = sharedTargets(state).filter(function (name) { return name !== space; });
      // A share that members of the organism read opens nothing new to them, and one that a feed locked before is locked.
      var members = state.access === 'organism', locked = state.access === 'password' && state.has_ics_key;
      var open = !members && !locked && (others.length > 0 || state.spaces[space] === true);
      if (open && !(opts && opts.lock)) {
        var err = /** @type {any} */ (new Error('This workspace already shares something by a link. Locking it changes who can open that link.'));
        err.code = 'SHARED_OPENLY';
        err.details = { access: state.access, shared: sharedTargets(state) };
        throw err;
      }
      var change = /** @type {Record<string, any>} */ ({ spaces: {}, ics_key: true });
      change.spaces[space] = true;
      if (!members && !locked) { change.access = 'password'; change.password = unseenPassword(); }
      var d = await put(orgId, wsId, change);
      if (!d || !d.ics_url) throw new Error('The node gave no address for the calendar');
      var name = encodeURIComponent(space);
      return { url: NODE_URL + String(d.ics_url).replace(/<space>|%3Cspace%3E/i, function () { return name; }), waits: !!d.publish_request };
    },

    /**
     * End the address, and stop sharing the space.
     * @param {string} orgId @param {string} wsId @param {string} space
     * @returns {Promise<ShareState>}
     */
    async stopFeed(orgId, wsId, space) {
      if (typeof space !== 'string' || !space) throw new Error('stopFeed needs the name of a space');
      var change = /** @type {Record<string, any>} */ ({ ics_key: null, spaces: {} });
      change.spaces[space] = false;
      return (await put(orgId, wsId, change)).share;
    },
  };
  return api;
}
