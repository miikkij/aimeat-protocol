/**
 * @file connect/index.js
 * @description The aimeat-connect client library. Exposes `AIMEAT.connect` — the browser side of a
 *   principal's own accounts at external services (TARGET-057).
 *
 *   WHAT THIS LIBRARY NEVER HAS. A token. Not the access token, not the refresh token, not the
 *   ciphertext. The node holds the credential and an app receives provider, label and status; when
 *   an app needs to know whether an account can do something, it ASKS, because it cannot know what
 *   a provider's own scope names mean. That is not a limitation of this library, it is the point of
 *   it, and it is the whole difference from pasting a bearer key into a config file.
 *
 *   WHAT IT OWNS instead is the set of things every app would otherwise get wrong: opening the
 *   provider window and noticing when it closes, showing `needs_reauth` as something a person can
 *   act on rather than a red error, telling a Bluesky user where an app password comes from BEFORE
 *   they go looking, and warning an Instagram user about the Business-account requirement BEFORE
 *   the attempt rather than after it fails for a reason nobody can read.
 * @structure list() · providers() · capabilities() · start() · attach() · revoke() · history() ·
 *   measure() · series() · replies() · on()/off() · panel()
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-connect.js"></script>
 *   const accounts = await AIMEAT.connect.list();
 *   const can = await AIMEAT.connect.capabilities(accounts[0]);   // { sendMail, readMail, publish, readReplies, … }
 *   await AIMEAT.connect.start('mastodon', { instance: 'mastodon.social' });
 *   await AIMEAT.connect.publish({ connectionId: accounts[0].id, caption: 'hello' });
 *   const sent = await AIMEAT.connect.history({ limit: 50 });
 *   await AIMEAT.connect.measure(sent[0].id);   // costs a provider request, and money on X
 *   const said = await AIMEAT.connect.replies(sent[0].id, { limit: 50 });   // read now, nothing stored; money on X
 * @version-history
 *   v1.4.4 — 2026-12-26 — start(): the provider's window gets no handle on the app's page (security review
 *     portion 82).
 *   v1.4.2 — 2026-12-25 — publish() takes retryUnconfirmed, for a post whose first outcome is not known
 *     (security review portion 54).
 *   v1.4.1 — 2026-12-14 — setClient() and removeClient() raise the node's refusal with its code
 *     (INVALID_CLIENT, CLIENT_IN_USE, NOT_FOUND, SCOPE_DENIED, ...), as every other writer here does,
 *     and announce a change only when there was one. They resolved as if the call had succeeded.
 *   v1.4.0 — 2026-10-15 — replies(attemptId, opts): what people answered to a published item, read
 *     from the provider now (POST /v1/connections/attempts/:id/replies); NOT_READABLE throws with
 *     permanent: true. capabilities() answers publishImage and readReplies, and publish is true for
 *     publish-image too (Instagram has no publish-post).
 *   v1.3.1 — 2026-10-02 — start() raises the node's refusal with its code, as attach() and revoke()
 *     do, so an app holding no connections:write sees SCOPE_DENIED instead of "no authorization URL".
 *     settingsUrl(): the owner's accounts page on the node, so a page (the kit's connections block)
 *     can send the person there without naming a node path.
 *   v1.3.0 — 2026-10-01 — capabilities(provider | providerEntry | connection): what a provider can
 *     do (read mail, send mail, publish, read metrics, read items) as booleans, from the node's
 *     provider list. An app had matched /mail/ on the provider name, which cannot tell the reading
 *     provider from the sending one.
 *   v1.2.0 — 2026-08-08 — attach() and revoke() were the two WRITERS still exempt from that rule:
 *     both returned a hardcoded success and announced a change on any answer, so a 403 for an app
 *     holding only `connections:use` read back as `{connected: true}`. Found by an app doing exactly
 *     that. publish() now reports an empty externalRef as no url, since '' is what LinkedIn returns
 *     for a successful share and every truthiness check downstream drew it as a link to nothing.
 *   v1.1.0 — 2026-08-02 — Every reader RAISES the node's refusal instead of resolving with a hollow
 *     object. authFetch answers with the envelope either way, so a refused publish came back as
 *     `status: 'unknown'` and an app drew it as "Published" — a post that never went out, reported as
 *     sent. Errors carry `code` and `permanent`, because "this will never work" and "try again" ask
 *     an app to draw different things.
 *   v1.0.0 — 2026-08-02 — Initial (TARGET-057 phase 3).
 */
import { makeSession } from '../_core/session.js';
import { APEX_URL, NODE_URL } from '../_core/config.js';
import { attach } from '../_core/namespace.js';
import { mountConnectPanel } from './panel.js';
import { providerNotes } from './notes.js';
import { pageLang } from '../_core/lang.js';
import { openConnectWindow } from '../../../../public/js/connect-window.js';

const { authFetch } = makeSession('aimeat-connect.js');

/**
 * The node's answer, or its refusal as a thrown Error.
 *
 * WHY THIS EXISTS. authFetch resolves with the parsed envelope whether or not the call succeeded, so
 * a refusal arrives as a perfectly ordinary object with no `data` — and every reader that pulled a
 * field out of it got `undefined` and carried on. On this surface that produced the worst possible
 * outcome: a publish the provider REFUSED read back as `status: 'unknown'`, which an app then drew
 * as "Published". A post that never went out, reported as sent.
 *
 * `permanent` is carried through because the difference matters to what an app draws. A 409
 * NOT_MEASURABLE is the platform saying it will never tell an author this number — an app that
 * offers a retry there is offering a button that can never work, and on a paid provider a retry loop
 * is a standing bill.
 */
function must(res, fallback) {
  if (res && res.ok === false) {
    const code = res.error && res.error.code;
    const err = /** @type {Error & { code?: string, permanent?: boolean, envelope?: unknown }} */ (
      new Error((res.error && (res.error.message || res.error.code)) || fallback));
    err.code = code;
    // NOT_READABLE is the replies read's 409, the same "the platform will never allow this".
    err.permanent = code === 'NOT_MEASURABLE' || code === 'NOT_READABLE' || code === 'REJECTED';
    err.envelope = res;
    throw err;
  }
  return (res && res.data) || {};
}

/**
 * @typedef {Object} Connection
 * @property {string} id
 * @property {string} provider
 * @property {'personal'|'shared'} mode
 * @property {string} accountLabel  What the provider calls this account. Never app-supplied.
 * @property {'active'|'needs_reauth'|'revoked'} status
 */

/** Listeners for "the set of connections changed". */
const listeners = new Set();

function announce() {
  for (const fn of listeners) {
    try { fn(); } catch (err) {
      // One bad listener must not stop the others, but a swallowed handler error is how a panel
      // silently stops updating, so it is reported.
      console.warn('[aimeat-connect] a change listener threw', err);
    }
  }
}

/** The caller's own connections. Never anyone else's — the node scopes this, not the caller. */
async function list() {
  return must(await authFetch('/v1/connections'), 'could not read your connections').connections ?? [];
}

/**
 * Providers this node can connect to.
 *
 * `nodeConfigured: false` means the NODE holds no application credentials for it. That is not the
 * same as unavailable: a user who registers their own app with setClient() can connect it anyway.
 * Show those rather than hiding them, or an operator's decision not to register an app silently
 * removes a choice from every user.
 */
async function providers() {
  return must(await authFetch('/v1/connections/providers'), 'could not read the providers').providers ?? [];
}

/**
 * What a provider can do, in AIMEAT's vocabulary, as yes-or-no answers.
 * @typedef {Object} ProviderCapabilities
 * @property {string} provider     The provider id the answer is for ('' when none could be named).
 * @property {boolean} readMail    `read-mail`: the connection reads the account's mail.
 * @property {boolean} sendMail    `send-mail`: the connection sends mail as the account.
 * @property {boolean} publish     `publish-post`, `publish-image` or `publish-video`: publish() can post to it.
 * @property {boolean} publishPost `publish-post`.
 * @property {boolean} publishImage `publish-image`: an image post (Instagram, which takes no text-only post).
 * @property {boolean} publishVideo `publish-video`.
 * @property {boolean} readMetrics `read-metrics`: measure() can succeed for it.
 * @property {boolean} readReplies `read-replies`: replies() can return what people answered.
 * @property {boolean} readItems   `read-items`: its items can be read back.
 * @property {string[]} names      The node's own capability names, unchanged.
 */

/** The provider list, read once per page: what a provider can do is node configuration. */
let providersOnce = null;

/**
 * What a provider can do, so an app never decides it from the provider's name.
 *
 * Takes a provider id ('google-mail-send'), an entry of providers() (no request is made), or a
 * connection from list() (its `provider` is looked up). Read from GET /v1/connections/providers,
 * whose entries carry `capabilities`; a provider the node does not list answers all false. A mail
 * provider is split in two at the node (google-mail reads, google-mail-send sends), which is the
 * case a name match gets wrong.
 * @param {string | { id?: string, provider?: string, capabilities?: string[] }} provider
 * @returns {Promise<ProviderCapabilities>}
 */
async function capabilities(provider) {
  let id = '';
  let names = null;
  if (typeof provider === 'string') id = provider;
  else if (provider && Array.isArray(provider.capabilities)) { id = provider.id || ''; names = provider.capabilities; }
  else if (provider) id = provider.provider || provider.id || '';
  if (!names) {
    if (!providersOnce) {
      providersOnce = providers().catch((err) => { providersOnce = null; throw err; });
    }
    const all = await providersOnce;
    const hit = all.find((p) => p.id === id);
    names = (hit && Array.isArray(hit.capabilities)) ? hit.capabilities : [];
  }
  const has = (n) => names.includes(n);
  return {
    provider: id,
    readMail: has('read-mail'),
    sendMail: has('send-mail'),
    publish: has('publish-post') || has('publish-image') || has('publish-video'),
    publishPost: has('publish-post'),
    publishImage: has('publish-image'),
    publishVideo: has('publish-video'),
    readMetrics: has('read-metrics'),
    readReplies: has('read-replies'),
    readItems: has('read-items'),
    names: names.slice(),
  };
}

/**
 * Publish to an account the CALLER connected.
 *
 * The whole point of the capability, from an app's side: one call, one post, and the credential
 * never comes near the page.
 *
 * IDEMPOTENT BY CONTENT. The node keys an attempt on publisher + connection + file + caption and
 * records it BEFORE anything leaves. Calling twice with the same arguments returns the FIRST
 * outcome with `replay: true` and posts nothing further, which is why a failed network call is safe
 * to retry. On a provider that charges per post, that is a billing control and not only a nicety.
 *
 * A SEND THAT FAILED IS NOT A REPLAY. The guard prevents a double POST, so an attempt that reached
 * nobody — refused by the provider, or abandoned when the node stopped — is reopened and sent for
 * real. Do not build a "you already sent this" state out of `replay` alone without showing the
 * original `status`: an app that did exactly that told a user their post had gone out when it never
 * left the node.
 *
 * NOBODY KNOWS IS A THIRD OUTCOME. When the provider may have published and the node did not hear
 * the answer, or a thread stopped half way, the call throws with code PUBLISH_UNCONFIRMED, and the
 * same arguments again answer `replay: true` with `status: 'unconfirmed'` and send nothing. Show the
 * person where to look (`url`, or their account), and pass `retryUnconfirmed: true` when they ask to
 * send it again: it may then be there twice.
 *
 * TWO SUCCESSFUL ANSWERS ARE NOT PUBLICATIONS. `status: 'held'` is awaiting moderation and
 * `status: 'queued'` is a spent provider allowance. Neither is an error, because reporting them as
 * one teaches a caller to retry, and retrying makes both worse. Read `status`, not the absence of
 * a throw.
 *
 * @param {{connectionId: string, storageKey?: string, caption?: string,
 *          params?: Record<string, unknown>, retryUnconfirmed?: boolean}} input
 * @returns {Promise<{url?: string, replay: boolean, status: string, attemptId: string, error?: string}>}
 */
async function publish(input) {
  if (!input?.connectionId) throw new Error('publish needs a connectionId');
  const res = await authFetch('/v1/connections/publish', {
    method: 'POST',
    body: JSON.stringify({
      connection_id: input.connectionId,
      storage_key: input.storageKey,
      caption: input.caption ?? '',
      params: input.params ?? {},
      ...(input.retryUnconfirmed ? { retry_unconfirmed: true } : {}),
    }),
  });
  const d = must(res, 'the publish was refused');
  return {
    url: d.url,
    replay: Boolean(d.replay),
    status: d.attempt?.status ?? 'unknown',
    attemptId: d.attempt?.id ?? '',
    error: d.attempt?.error ?? undefined,
  };
}

/**
 * What this caller has published through the node, newest first.
 *
 * The same ledger that stops a double post is what makes a history possible at all: every attempt
 * was written down before anything left, so this is a record of what was TRIED, not a list of
 * successes. `status` distinguishes them, and an item that was held or queued belongs on the page
 * as much as one that went out.
 *
 * `latest` is the most recent reading of how it is doing, or null when nobody has asked yet. Null
 * means unmeasured, never zero.
 *
 * @param {{limit?: number}} [opts]
 */
async function history(opts = {}) {
  const q = opts.limit ? `?limit=${encodeURIComponent(opts.limit)}` : '';
  return must(await authFetch(`/v1/connections/attempts${q}`), 'could not read your history').attempts ?? [];
}

/**
 * Ask the platform how one published item is doing, right now, and keep the answer.
 *
 * THIS HAS EFFECTS AND ONE OF THEM IS MONEY. It spends a request at the provider, and on X it
 * spends actual credit. Nothing in the node schedules it: a reading happens because a person asked
 * for one. Do not put this on a timer, and do not call it on render.
 *
 * A platform that will not report a number to its author is not a failure to retry: the node
 * answers 409 with the reason, which is a fact to display rather than an error to hide.
 */
async function measure(attemptId) {
  // A refusal THROWS, carrying `permanent`. Returning undefined here is what made an app unable to
  // tell "nobody has asked yet" from "this platform will never say", and both drew as "not read".
  const res = await authFetch(`/v1/connections/attempts/${encodeURIComponent(attemptId)}/metrics`, {
    method: 'POST',
  });
  return must(res, 'the numbers could not be read').sample;
}

/**
 * Every reading taken for one item, oldest first.
 *
 * A curve rather than a number: 40 likes means something different in an hour than in a month, and
 * that difference is the part worth acting on.
 */
async function series(attemptId) {
  const res = await authFetch(`/v1/connections/attempts/${encodeURIComponent(attemptId)}/metrics`);
  return must(res, 'could not read the series').samples ?? [];
}

/**
 * What people answered to one published item, read from the provider now.
 *
 * NOTHING IS STORED, AND EVERY CALL SPENDS A REQUEST. The node reads the provider at the moment of
 * the call and keeps nothing, so a second call is a second request against the account's rate
 * limit, and on X every read costs money and search reaches back only seven days. Call it when a
 * person asks, never on a timer or on render.
 *
 * A refusal THROWS, as measure() does. `permanent: true` (code NOT_READABLE) is the platform saying
 * it will never allow this read: LinkedIn, comments turned off, a deleted post. Show it as a fact and
 * offer no retry. REPLIES_UNAVAILABLE is not permanent and may pass later.
 *
 * Each reply is { id, author, authorHandle, text, createdAt, url, parentId, likes }; the nullable
 * fields are null when the network does not report them.
 *
 * @param {string} attemptId  An item's id from history().
 * @param {{limit?: number}} [opts]  At most this many, default 100, max 200.
 * @returns {Promise<{attemptId: string, provider: string, url: string, replies: Array<Object>,
 *   truncated: boolean, note?: string, fetchedAt: string}>}
 */
async function replies(attemptId, opts = {}) {
  const res = await authFetch(`/v1/connections/attempts/${encodeURIComponent(attemptId)}/replies`, {
    method: 'POST',
    body: JSON.stringify(opts.limit ? { limit: opts.limit } : {}),
  });
  const d = must(res, 'the replies could not be read');
  return {
    attemptId: d.attemptId ?? attemptId,
    provider: d.provider ?? '',
    url: d.url ?? '',
    replies: d.replies ?? [],
    truncated: Boolean(d.truncated),
    ...(d.note ? { note: d.note } : {}),
    fetchedAt: d.fetchedAt ?? '',
  };
}

/**
 * The apps the CALLER registered themselves, one per provider at most.
 *
 * WHY ANYONE WOULD. Without their own, every user of a node reaches a provider through one
 * registration: the node's. To the provider they are one application, sharing its rate limit, its
 * reputation and — where publishing is charged per call — its bill. Their own app spends their own.
 *
 * `connectionCount` is how many of their accounts were made with it. It is not decoration: a token
 * can only be renewed by the client that issued it, so that is also how many would stop renewing if
 * the app went away, which is why removeClient() refuses while it is above zero.
 */
async function clients() {
  return must(await authFetch('/v1/connections/clients'), 'could not read your apps').clients ?? [];
}

/**
 * Register the caller's own app at a provider. Replaces any previous one of theirs.
 *
 * The secret is write-only: it is encrypted by the node and no endpoint ever returns it, including
 * this one.
 *
 * EXISTING CONNECTIONS ARE NOT MOVED ONTO IT. Each keeps the app that minted its token, because
 * that is the only client that can renew it. Reconnect an account to move it.
 */
async function setClient(provider, clientId, clientSecret) {
  const data = must(await authFetch('/v1/connections/clients', {
    method: 'PUT',
    body: JSON.stringify({ provider, client_id: clientId, client_secret: clientSecret }),
  }), 'could not register your app');
  announce();
  return data.client;
}

/**
 * Remove the caller's own app registration.
 *
 * Refused while any of their connected accounts still depends on it, with the count in the message.
 * Those accounts could only be renewed by this client; removing it would leave them working until
 * their tokens expire and then failing with an error nobody could trace back to this moment.
 */
async function removeClient(provider) {
  must(await authFetch(`/v1/connections/clients/${encodeURIComponent(provider)}`, { method: 'DELETE' }),
    'could not remove your app');
  announce();
  return { removed: true };
}

/**
 * Begin connecting an account, and resolve when the round has finished.
 *
 * The consent happens at the PROVIDER in a window this opens; nothing about the user's credentials
 * passes through the page. Resolution is detected by the window closing plus a re-read of the list,
 * because a cross-origin child window cannot be asked what happened to it — and a promise that
 * resolved on the window opening would report success for a cancelled connection.
 *
 * @param {string} provider
 * @param {{instance?: string, mode?: 'personal'|'shared', signal?: AbortSignal}} [opts]
 * @returns {Promise<{connected: boolean, connection?: Connection}>}
 */
async function start(provider, opts = {}) {
  const before = await list();
  const res = await authFetch('/v1/connections/start', {
    method: 'POST',
    body: JSON.stringify({
      provider,
      instance: opts.instance,
      mode: opts.mode ?? 'personal',
      // The callback returns the browser here; a same-origin path only, which the node enforces.
      // A static page whose only job is to close the pop-up, because the backend renders no HTML.
      return_url: '/connection-done.html',
    }),
  });
  const url = must(res, 'the connection could not be started').authorize_url;
  if (!url) throw new Error('the server did not return an authorization URL');

  const win = openConnectWindow(url);
  if (!win) throw new Error('the connect window was blocked; allow pop-ups for this site');

  await waitForRound(before.length, opts.signal);

  const after = await list();
  const known = new Set(before.map((c) => c.id));
  const added = after.find((c) => !known.has(c.id));
  // A re-authorisation repairs an existing row rather than adding one, so "nothing new appeared"
  // is not the same as "nothing happened" — a status that moved off needs_reauth counts too.
  const repaired = after.find((c) => {
    const prev = before.find((p) => p.id === c.id);
    return prev && prev.status !== 'active' && c.status === 'active';
  });
  announce();
  const connection = added ?? repaired;
  return { connected: Boolean(connection), connection };
}

/**
 * Wait for the round to finish, WITHOUT touching the pop-up window.
 *
 * A provider's page may cut the relationship between the two windows (Cross-Origin-Opener-Policy), and
 * `win.closed` is then unreadable — the first version of this polled it and logged ten errors per
 * connection. The window gets no handle on this page either (public/js/connect-window.js).
 *
 * Two signals instead, and neither goes near the window:
 *   - the done page announces on a same-origin BroadcastChannel, which needs no handle
 *   - the connection list is polled, which is what ACTUALLY decides success and also covers the
 *     user who closes the pop-up before it ever reaches the done page
 *
 * Resolves either way; gives up after the timeout rather than waiting forever on a cancelled round.
 */
async function waitForRound(countBefore, signal) {
  const DEADLINE = Date.now() + 180_000;
  let channel = null;
  let announced = false;
  let aborted = false;
  try {
    channel = new BroadcastChannel('aimeat-connect');
    channel.onmessage = () => { announced = true; };
  } catch (err) {
    console.warn('[aimeat-connect] BroadcastChannel unavailable; falling back to polling', err);
  }
  if (signal) signal.addEventListener('abort', () => { aborted = true; }, { once: true });
  try {
    while (Date.now() < DEADLINE && !aborted) {
      await new Promise((r) => setTimeout(r, 1200));
      if (announced) return true;
      const now = await list();
      if (now.length > countBefore) return true;
    }
    return false;
  } finally {
    if (channel) channel.close();
  }
}

/**
 * Connect an account by SUPPLYING a credential, for a provider with no authorization round.
 *
 * Separate from start() because the two must never overlap: attaching a provider that HAS a consent
 * screen would be a way to skip it, and the node refuses that in both directions. A provider's
 * `attachFields` (from providers()) is what tells them apart.
 *
 * @param {string} provider
 * @param {Record<string,string>} fields
 */
async function attachAccount(provider, fields) {
  const res = await authFetch('/v1/connections/attach', {
    method: 'POST',
    body: JSON.stringify({ provider, mode: 'personal', fields }),
  });
  // `must` FIRST, and this line is the whole fix. Without it the two statements below ran on any
  // answer at all: a refused credential, an expired session, a 403 for an app holding only
  // `connections:use` — every one of them returned `{connected: true}` and announced a change that
  // had not happened. Found by an app calling this with the wrong scope and being told it worked.
  const d = must(res, 'the account could not be attached');
  announce();
  return { connected: true, connection: d.connection };
}

/**
 * Disconnect an account. The node tells the provider first where it can, and removes the credential
 * either way — so this always ends with the account disconnected here.
 */
async function revoke(connectionId) {
  const res = await authFetch(`/v1/connections/${encodeURIComponent(connectionId)}`, { method: 'DELETE' });
  // Same fix as attach(): a refusal used to resolve as `{revoked: true}`, so a panel removed the row
  // and the account stayed connected. "This always ends with the account disconnected here" was only
  // true when the call succeeded.
  const d = must(res, 'the account could not be disconnected');
  announce();
  return { revoked: true, toldProvider: Boolean(d.told_provider) };
}

/** Subscribe to "the set of connections changed". Returns an unsubscribe function. */
function on(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function off(fn) { listeners.delete(fn); }

/**
 * The owner's own accounts page on the node (the profile's access tab). An app is never granted
 * connections:write, so inside an app this is where the person connects and disconnects. The apex
 * is the node itself; on an app origin NODE_URL is the app's own host, so it is the fallback only.
 */
function settingsUrl() {
  return String(APEX_URL || NODE_URL || '').replace(/\/+$/, '') + '/v1/profile?tab=access';
}

const connect = {
  list, providers, capabilities, start, attach: attachAccount, revoke, publish, on, off, settingsUrl,
  clients, setClient, removeClient,
  history, measure, series, replies,
  /** Per-provider things a user must be told BEFORE they try, in the page's language. See notes.js. */
  get notes() { return providerNotes(pageLang()); },
  /** Mount the ready-made panel. See panel.js. */
  panel: (opts) => mountConnectPanel(connect, opts),
};

attach('connect', connect);

export default connect;
