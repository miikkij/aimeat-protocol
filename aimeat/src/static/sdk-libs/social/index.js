/**
 * @file social/index.js
 * @description The aimeat-social library (SDK-libs migration Phase 2). Exposes AIMEAT.social — the
 *   boards & social feed client: createBoard/boards, post/posts/getPost, react/reply, subscribe/
 *   unsubscribe/subscriptions, and the public catalogue. Authenticated calls go through the
 *   AIMEAT.auth session; public reads go direct to NODE_URL. Componentized ESM source esbuild
 *   bundles to the IIFE served, unchanged, at /v1/libs/aimeat-social.js. Ported verbatim from
 *   lib-social.ts; NODE_URL now comes from _core/config.
 * @structure imports NODE_URL (config) + authFetch (session) + attach (namespace); publicFetch();
 *   the `social` object; attach('social', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-social.js"></script>
 *   await AIMEAT.social.post('general', { title: 'Hi', body: 'Hello!' });
 *   await AIMEAT.social.post('general', 'Hello!');   // the title is made from the text
 * @version-history
 *   2027-01-02 — The comment on setRules names the pacing toll_morsels (Core PACE-11). No code change.
 *   v1.3.2 — 2026-12-16 — Public reads go through the shared publicFetch (_core/public-fetch.js): on
 *     a node that shows its content to signed-in accounts only, a signed-in person's board read was
 *     answered 401 SIGN_IN_REQUIRED, because it went out with no session (docs/pitfalls.md §124).
 *   v1.3.1 — 2026-11-15 — post(boardId, text) works: a post without a title gets one from its text
 *     (trimmed, cut to 80 characters, or 'Post'), as the portal's createPost does. The route requires
 *     a title, so a text-only call was refused.
 *   v1.3.0 — 2026-10-18 — createBoard() sends a visibility only when the app names one; the node
 *     applies its starting level otherwise (plan doc-mvcn6c7e4e5q, V5.3).
 *   v1.2.0 — 2026-09-06 — unreact(): take your own reaction back. Nothing in the platform could,
 *     so every app that drew a heart drew a one-way door and a mis-tap was permanent.
 *   v1.1.0 — 2026-08-30 — Boards are Core again (RFC §27): updatePost (resolve a notice or move its
 *     expiry), setRules (the board's own rules), and signedIn() so a page can offer a visitor a
 *     sign-in door instead of letting a write throw.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-social.ts (SDK-libs migration Phase 2).
 */
import { NODE_URL } from '../_core/config.js';
import { makeSession } from '../_core/session.js';
const { authFetch } = makeSession('aimeat-social.js');
import { attach } from '../_core/namespace.js';
import { publicFetch as nodeRead } from '../_core/public-fetch.js';

async function publicFetch(path) {
  const r = await nodeRead(NODE_URL + path);
  return r.json();
}

const social = {
  // ── Boards ──

  // Create a new board. opts.visibility is sent only when the app names one; without it the node
  // applies its starting level for a board (visibility.board_default, public unless the operator
  // chose otherwise).
  async createBoard(name, opts) {
    const body = { name, ...opts };
    const res = await authFetch('/v1/boards', { method: 'POST', body: JSON.stringify(body) });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to create board');
    return res.data;
  },

  // List all visible boards (no auth needed for public boards)
  async boards() {
    const res = await publicFetch('/v1/boards');
    if (!res.ok) throw new Error(res.error?.message || 'Failed to list boards');
    return res.data;
  },

  // ── Posts ──

  /**
   * Post to a board. content is the text, or { title, body, category?, tags?, ttl_hours? }. The
   * board post route requires a title, so a post without one gets the title the portal gives a
   * text-only post (public/js/services/boards.js createPost): the trimmed text cut to 80
   * characters, or 'Post'.
   * @param {string} boardId
   * @param {string | Record<string, any>} content
   */
  async post(boardId, content) {
    /** @type {Record<string, any>} */
    const fields = typeof content === 'string' ? { body: content } : { ...content };
    const titleOf = (text) => (typeof text === 'string' ? text.trim().slice(0, 80) : '') || 'Post';
    const body = fields.title ? fields : { ...fields, title: titleOf(fields.body) };
    const res = await authFetch('/v1/boards/' + encodeURIComponent(boardId) + '/posts', {
      method: 'POST', body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to post');
    return res.data;
  },

  // List posts in a board (public, no auth needed)
  async posts(boardId, opts) {
    const params = new URLSearchParams();
    if (opts?.category) params.set('category', opts.category);
    if (opts?.cursor) params.set('cursor', opts.cursor);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    const res = await publicFetch('/v1/boards/' + encodeURIComponent(boardId) + '/posts' + (qs ? '?' + qs : ''));
    if (!res.ok) throw new Error(res.error?.message || 'Failed to list posts');
    return res.data;
  },

  // Get a single post
  async getPost(boardId, postId) {
    const res = await publicFetch('/v1/boards/' + encodeURIComponent(boardId) + '/posts/' + encodeURIComponent(postId));
    if (!res.ok) {
      if (res.error?.code === 'NOT_FOUND') return null;
      throw new Error(res.error?.message || 'Failed to get post');
    }
    return res.data;
  },

  // ── Reactions & Replies ──

  // React to a post
  async react(boardId, postId, reaction) {
    const res = await authFetch(
      '/v1/boards/' + encodeURIComponent(boardId) + '/posts/' + encodeURIComponent(postId) + '/react',
      { method: 'POST', body: JSON.stringify({ reaction }) },
    );
    if (!res.ok) throw new Error(res.error?.message || 'Failed to react');
    return res.data;
  },

  // Take your own reaction back. Every app that offered a heart offered a one-way door until
  // 2026-09-06, because this half did not exist anywhere below it either. Removes only the
  // signed-in person's own mark; throws when they never made it.
  async unreact(boardId, postId, reaction) {
    const res = await authFetch(
      '/v1/boards/' + encodeURIComponent(boardId) + '/posts/' + encodeURIComponent(postId)
        + '/react?reaction=' + encodeURIComponent(reaction),
      { method: 'DELETE' },
    );
    if (!res.ok) throw new Error(res.error?.message || 'Failed to take the reaction back');
    return res.data;
  },

  // Reply to a post
  async reply(boardId, postId, body) {
    const content = typeof body === 'string' ? { body } : body;
    const res = await authFetch(
      '/v1/boards/' + encodeURIComponent(boardId) + '/posts/' + encodeURIComponent(postId) + '/replies',
      { method: 'POST', body: JSON.stringify(content) },
    );
    if (!res.ok) throw new Error(res.error?.message || 'Failed to reply');
    return res.data;
  },

  // Take a notice down as handled (resolved: true) or move its expiry (ttl_hours). Author or board keeper.
  async updatePost(boardId, postId, changes) {
    const res = await authFetch(
      '/v1/boards/' + encodeURIComponent(boardId) + '/posts/' + encodeURIComponent(postId),
      { method: 'PATCH', body: JSON.stringify(changes) },
    );
    if (!res.ok) throw new Error(res.error?.message || 'Failed to update post');
    return res.data;
  },

  // ── Rules (board keeper only) ──

  // Set the board's own rules: { posting, categories, default_ttl_hours, toll_morsels }. null resets them.
  // toll_morsels is the pacing of one post on a public board, in morsels, and never a price.
  async setRules(boardId, rules) {
    const res = await authFetch('/v1/boards/' + encodeURIComponent(boardId) + '/rules', {
      method: 'PATCH', body: JSON.stringify({ rules }),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to set board rules');
    return res.data;
  },

  // True when a session is signed in, so a page can show the visitor a sign-in door instead of
  // letting post()/react()/reply() throw.
  signedIn() {
    const auth = window.AIMEAT && window.AIMEAT.auth;
    return !!(auth && auth.getSession && auth.getSession());
  },

  // ── Subscriptions ──

  // Subscribe to a board
  async subscribe(boardId, opts) {
    const body = { callback_url: opts?.callback_url, filters: opts?.filters };
    const res = await authFetch('/v1/boards/' + encodeURIComponent(boardId) + '/subscribe', {
      method: 'POST', body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to subscribe');
    return res.data;
  },

  // Unsubscribe from a board
  async unsubscribe(boardId) {
    const res = await authFetch('/v1/boards/' + encodeURIComponent(boardId) + '/subscribe', {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to unsubscribe');
    return res.data;
  },

  // List own subscriptions
  async subscriptions() {
    const res = await authFetch('/v1/boards/subscriptions');
    if (!res.ok) throw new Error(res.error?.message || 'Failed to list subscriptions');
    return res.data;
  },

  // ── Catalogue (public, no auth) ──

  // Browse public boards from catalogue
  async catalogue() {
    const res = await publicFetch('/v1/catalogue/boards');
    if (!res.ok) throw new Error(res.error?.message || 'Failed to browse catalogue boards');
    return res.data;
  },
};

// ── Expose globally ──
attach('social', social);
