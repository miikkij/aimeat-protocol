/**
 * @file live/index.js
 * @description The aimeat-live library (SDK-libs migration Phase 1, TARGET-012). Exposes AIMEAT.live
 *   — the realtime "subscribe to server-pushed domain changes" helper that wraps the node's SSE
 *   transport (POST /v1/events/ticket → GET /v1/events?ticket=) in ONE shared, multi-tab-elected
 *   EventSource (Web Locks + BroadcastChannel) with debounce, Page-Visibility gating and
 *   exponential-backoff reconnect. Subscribers re-fetch only when the server says their domain
 *   changed. Componentized ESM source esbuild bundles to the IIFE served, unchanged, at
 *   /v1/libs/aimeat-live.js. Ported verbatim from lib-live.ts.
 * @structure imports getSession (session) + attach (namespace); the shared EventSource state machine
 *   (connect/startShared/_open/ingest/flush/dispatch/reconnect/disconnect/subscribe); attach('live', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-live.js"></script>
 *   const off = AIMEAT.live.subscribe(['agent-tasks','organisms'], (domains) => reload());
 *   // A public workspace's records, also for a visitor who is not signed in:
 *   AIMEAT.live.subscribe(['workspace:<organismId>/<ws>'], () => reloadRecords());
 * @version-history
 *   v1.4.0 — 2026-12-29 — keyPrefix sees a record written again in place: the gate compares the count and the newest
 *     updated_at under the prefix (GET /v1/memory?count=true&newest=true), not the count alone, which moved only when
 *     a key was added or removed (appdev pitfall realtime/live-keyprefix-misses-in-place-updates).
 *   v1.3.1 — 2026-12-27 — Changes that keep coming are told while they come, once a second. Each one started
 *     the wait again, so on a busy node a subscriber could hear nothing until the changes stopped.
 *   v1.3.0 — 2026-12-25 — The stream follows the signed-in person: a sign-in opens it at once and replaces
 *     a visitor's stream, and a sign-out closes it. A tab with no ticket gives up the lock instead of
 *     holding it with no stream, and a tab with a visitor's stream hands over to a tab of the address that
 *     is signed in (`signed` on the shared channel). Until then the first change after a sign-in could
 *     come two minutes late, or not at all (security review portion 55).
 *   v1.2.1 — 2026-12-14 — The stream (GET /v1/events) and a visitor's ticket open at the node's
 *     address (NODE_URL: the aimeat-node meta tag, else the page's origin), where aimeat-auth minted
 *     the session's ticket. A path of the page's own origin missed the node for an app served
 *     elsewhere.
 *   v1.2.0 — 2026-12-11 — A subscription to `workspace:<organismId>/<ws>` puts that workspace in the
 *     ticket (`workspaces`, at most 8), and with nobody signed in the stream opens on a visitor's ticket
 *     (POST /v1/events/visitor-ticket): it then hears when a published record or page the workspace's
 *     share opens to anyone is written or deleted. A member still hears every change of the workspace.
 *     Without a session and without a workspace to follow nothing opens, as before. A subscription that
 *     adds a workspace the open stream was not ticketed for opens the stream again. In a browser with
 *     several tabs of one origin each tab tells the leading tab its workspaces over the shared channel
 *     (`follow`; a new leader asks with `follow?`), so the one stream follows what every tab names.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-live.ts (SDK-libs migration Phase 1).
 *   v1.1.0 — 2026-07-25 — subscribe() takes a third options argument: { keyPrefix, agent, ownerScope,
 *     minIntervalMs }. On a multi-agent fleet the 'memory' domain fires continuously, so every
 *     subscriber effectively polled. keyPrefix gates on a cheap server-side COUNT (the change frame
 *     carries no key, so a new key is detected and an in-place update is not). Additive.
 *   v1.1.1 — 2026-09-13 — The gate stops losing changes (appdev pitfall
 *     memory-live-events-are-a-firehose). minIntervalMs dropped an event inside the interval, so the
 *     last change of a burst never reached the view; it is now a throttle with one trailing call. With
 *     keyPrefix, an event that arrived during a count probe was dropped; one more probe now runs when
 *     the current one settles. The SSE frame is unchanged: it still carries a domain name and no key.
 *   v1.1.2 — 2026-09-25 — A page whose origin is opaque (an app in the node's isolated frame, audit
 *     A7-1) is refused the Web Locks election outright, and the refusal was swallowed as an abort, so
 *     the stream never opened there. A refused request now makes the page its own leader.
 */
import { makeSession } from '../_core/session.js';
const { getSession } = makeSession('aimeat-live.js');
import { attach } from '../_core/namespace.js';
import { NODE_URL } from '../_core/config.js';
import { onAccountChange } from '../_core/account-change.js';

var FIRST_RECONNECT_DELAY = 5000;
var es = null;
var subscribers = [];              // { domains: Set<string>|null, fn }  (null = all)
var debounceTimer = null;
var refCount = 0;
var reconnectTimer = null;
var reconnectDelay = FIRST_RECONNECT_DELAY;
var everOpened = false;
var MAX_RECONNECT_DELAY = 120000;
var DEBOUNCE_MS = 1000;            // match server COALESCE_MS
var pendingDomains = new Set();    // null => "everything changed"
var hadHiddenUpdate = false;

// Multi-tab sharing
var started = false;
var isLeader = false;
var inLine = false;                // this tab waits for the lock or holds it
var bc = null;
var leaderRelease = null;
var leaderAbort = null;

// Whose stream it is
var openRun = 0;                   // the newest _open(); an older one that comes back opens nothing
var opening = false;               // that _open() waits for its ticket
var openedAs = null;               // who the ticket was asked for: an identity, or '' for a visitor
var noTicket = false;              // the last ask gave none: nobody signed in and nothing to follow, or a refusal

function connect() {
  refCount++;
  if (started) return;
  started = true;
  startShared();
}

function startShared() {
  var canShare = (typeof BroadcastChannel !== 'undefined') && (typeof navigator !== 'undefined') && navigator.locks;
  if (!canShare) { becomeLeader(); return; }
  bc = new BroadcastChannel('aimeat-live');
  bc.onmessage = function (ev) {
    var m = ev.data;
    if (!m) return;
    if (m.type === 'domains') ingestDomains(m.domains);
    // The leading tab opens the one stream, so it follows the workspaces every tab of the origin names.
    else if (m.type === 'follow' && isLeader && Array.isArray(m.workspaces)) followFromTab(m.workspaces);
    else if (m.type === 'follow?' && !isLeader) { announceFollowed(); announceSigned(); }
    else if (m.type === 'signed' && isLeader && leaderRelease && !signedInSession()) stepAside();
  };
  requestLead();
}

/** Get in line for the lock that makes a tab the one with the stream. A tab in line stays where it is. */
function requestLead() {
  if (inLine) return;
  inLine = true;
  noTicket = false;
  leaderAbort = new AbortController();
  var abort = leaderAbort;
  // Aborted while queued (disconnect) is the ordinary refusal. Any other is a page the browser gives
  // no locks at all, an opaque origin among them: it has no other tab to share with, so it leads for
  // itself rather than waiting for a lock that will never come.
  var refused = function () { if (!abort.signal.aborted) becomeLeader(); };
  try {
    navigator.locks.request('aimeat-live-leader', { mode: 'exclusive', signal: abort.signal }, function () {
      return new Promise(function (release) { leaderRelease = release; becomeLeader(); });
    }).catch(refused);
  } catch { refused(); }
  announceSigned();
}

/** Give the lock back: the next tab in line leads. A tab that shares with no other holds none and goes on. */
function giveUpLead() {
  if (!leaderRelease) return;
  var release = leaderRelease;
  leaderRelease = null;
  isLeader = false;
  inLine = false;
  release();
}

/** This tab has a visitor's stream and another tab in line is signed in: that tab leads, this one waits. */
function stepAside() {
  closeStream();
  giveUpLead();
  requestLead();
}

/** A tab in line whose person is signed in says so: a leading tab with nobody signed in hands over to it. */
function announceSigned() {
  if (inLine && !isLeader && signedInSession()) postToTabs({ type: 'signed' });
}

function closeStream() {
  openRun++;                       // a ticket under way opens nothing any more
  opening = false;
  if (es) { es.close(); es = null; }
}

/** What may be opened changed (the person, or a first workspace to follow): open now, with the first delay again. */
function openNow() {
  clearTimeout(reconnectTimer);
  reconnectDelay = FIRST_RECONNECT_DELAY;
  closeStream();
  tryOpen();
}

/** Open the stream from the leading tab; any other tab gets in line for the lead. */
function tryOpen() {
  if (refCount === 0) return;
  if (isLeader) _open();
  else requestLead();
}

/** Who a stream would be opened for: the person's identity, or '' for a visitor. */
function whoNow() {
  var s = signedInSession();
  return s ? String(s.ghii || s.owner || 'signed-in') : '';
}

/** A sign-in, a sign-out or another person: the stream is theirs from now on. */
function onPerson() {
  if (refCount === 0) return;
  if ((es || opening) && openedAs === whoNow()) return;
  if (inLine && !isLeader) { announceSigned(); return; }
  openNow();
}
onAccountChange(onPerson);

function becomeLeader() {
  if (isLeader) return;
  isLeader = true;
  _open();
  // The other tabs say which workspaces they follow; the stream opens again when that adds one.
  postToTabs({ type: 'follow?' });
}

/** A tab that does not lead tells the leading tab the workspaces its own subscribers name. */
function announceFollowed() {
  if (!bc || isLeader) return;
  var mine = ownFollowedWorkspaces();
  if (mine.length) postToTabs({ type: 'follow', workspaces: mine });
}

/** The leading tab takes another tab's workspaces and opens the stream again when one is new to it. */
function followFromTab(list) {
  var added = false;
  list.forEach(function (w) { if (typeof w === 'string' && !tabFollowed.has(w)) { tabFollowed.add(w); added = true; } });
  if (added && es && followedWorkspaces().join(',') !== openedFor) { es.close(); es = null; _open(); }
}
/** One message to the origin's other tabs over the shared channel; a closed channel drops it. */
function postToTabs(msg) { if (bc) { try { bc.postMessage(msg); } catch { /* channel closed */ } } }
function relay(domains) { postToTabs({ type: 'domains', domains: domains }); }

var WORKSPACE_PREFIX = 'workspace:';
var MAX_FOLLOWED = 8;                // the node's limit per ticket (routes/sse.ts)
var openedFor = '';                  // the followed workspaces the open stream was ticketed for

var tabFollowed = new Set();         // workspaces the origin's other tabs follow (leading tab only)

/** The workspaces this tab's subscribers name (`workspace:<organism>/<ws>`), as the ticket takes them. */
function ownFollowedWorkspaces() {
  var out = [];
  for (var i = 0; i < subscribers.length; i++) {
    var ds = subscribers[i].domains;
    if (!ds) continue;
    ds.forEach(function (d) {
      if (typeof d === 'string' && d.indexOf(WORKSPACE_PREFIX) === 0) {
        var w = d.slice(WORKSPACE_PREFIX.length);
        if (out.indexOf(w) < 0) out.push(w);
      }
    });
  }
  return out;
}

/** What the stream's ticket follows: this tab's workspaces, then the other tabs', at most MAX_FOLLOWED. */
function followedWorkspaces() {
  var out = ownFollowedWorkspaces();
  tabFollowed.forEach(function (w) { if (out.indexOf(w) < 0) out.push(w); });
  return out.slice(0, MAX_FOLLOWED);
}

/** The signed-in session, or null when nobody is signed in or aimeat-auth is not on the page. */
function signedInSession() {
  var auth = (typeof window !== 'undefined' && window.AIMEAT && window.AIMEAT.auth) || null;
  return auth && typeof auth.getSession === 'function' && auth.getSession() ? getSession() : null;
}

/**
 * A ticket for the stream: the signed-in one, or, with nobody signed in, a visitor's ticket that
 * follows the public workspaces the subscribers name. Null when there is nothing to open: no session
 * and no workspace to follow, as before.
 */
async function ticketFor(workspaces) {
  var session = signedInSession();
  var body = workspaces.length ? JSON.stringify({ workspaces: workspaces }) : undefined;
  if (session) {
    var r = await session.fetch('/v1/events/ticket', body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body }
      : { method: 'POST' });
    return r && r.ok && r.data && r.data.ticket ? r.data.ticket : null;
  }
  if (!workspaces.length) return null;
  var resp = await fetch(NODE_URL + '/v1/events/visitor-ticket', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, credentials: 'omit',
  });
  // A refused ticket is a failure the caller reconnects on, not an empty answer.
  if (!resp.ok) throw new Error('visitor ticket: HTTP ' + resp.status);
  var j = await resp.json();
  return j && j.data && j.data.ticket ? j.data.ticket : null;
}

async function _open() {
  var run = ++openRun;
  opening = true;
  noTicket = false;
  openedAs = whoNow();
  try {
    var workspaces = followedWorkspaces();
    openedFor = workspaces.join(',');
    var ticket = await ticketFor(workspaces);
    // Another person, another tab's lead or the last subscriber's end came while the ticket was on its way.
    if (run !== openRun) return;
    opening = false;
    // Nothing to open here: another tab of the address may have something, so this one does not hold the lock.
    if (!ticket) { noTicket = true; giveUpLead(); scheduleReconnect(); return; }
    // The node's address, where the session minted the ticket: an app on another origin reaches it too.
    es = new EventSource(NODE_URL + '/v1/events?ticket=' + encodeURIComponent(ticket));
    es.onopen = function () {
      reconnectDelay = FIRST_RECONNECT_DELAY;
      if (everOpened) { ingestDomains(null); relay(null); }   // reconnect catch-up: reconcile all
      everOpened = true;
    };
    es.onmessage = function (event) {
      reconnectDelay = FIRST_RECONNECT_DELAY;
      var domains = null;
      try { var p = JSON.parse(event.data); if (Array.isArray(p.domains)) domains = p.domains; } catch { /* non-JSON keep-alive frame */ }
      ingestDomains(domains); relay(domains);
    };
    es.onerror = function () { if (es) { es.close(); es = null; } scheduleReconnect(); };
  } catch {
    if (run !== openRun) return;
    opening = false;
    scheduleReconnect();
  }
}

function ingestDomains(domains) {
  if (domains === null) pendingDomains = null;
  else if (pendingDomains !== null) domains.forEach(function (d) { pendingDomains.add(d); });
  // The first event starts the wait and the later ones join it: on a busy node a wait that each event
  // starts again never ends.
  if (!debounceTimer) debounceTimer = setTimeout(flushDomains, DEBOUNCE_MS);
}

function flushDomains() {
  clearTimeout(debounceTimer);
  debounceTimer = null;
  if (typeof document !== 'undefined' && document.hidden) { hadHiddenUpdate = true; return; }
  var dset = pendingDomains;
  pendingDomains = new Set();
  dispatch(dset);
}

function dispatch(dset) {
  // window event first (family convention: apps may listen instead of subscribe)
  try { window.dispatchEvent(new CustomEvent('aimeat-live-update', { detail: { domains: dset } })); } catch { /* no window */ }
  var list = subscribers.slice();
  for (var i = 0; i < list.length; i++) {
    var s = list[i];
    if (dset === null || s.domains === null) { try { s.fn(dset); } catch { /* subscriber threw */ } continue; }
    var it = dset.values ? dset.values() : dset[Symbol.iterator]();
    var hit = false, n;
    while (!(n = it.next()).done) { if (s.domains.has(n.value)) { hit = true; break; } }
    if (hit) { try { s.fn(dset); } catch { /* subscriber threw */ } }
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  if (refCount > 0 && (isLeader || !inLine)) {
    reconnectTimer = setTimeout(tryOpen, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && hadHiddenUpdate) { hadHiddenUpdate = false; pendingDomains = null; flushDomains(); }
  });
}

function disconnect() {
  refCount = Math.max(0, refCount - 1);
  if (refCount === 0) {
    started = false;
    closeStream();
    if (leaderAbort) { try { leaderAbort.abort(); } catch { /* already aborted */ } leaderAbort = null; }
    if (leaderRelease) { try { leaderRelease(); } catch { /* already released */ } leaderRelease = null; }
    isLeader = false; inLine = false; noTicket = false;
    if (bc) { try { bc.close(); } catch { /* already closed */ } bc = null; }
    clearTimeout(debounceTimer); debounceTimer = null; clearTimeout(reconnectTimer);
    reconnectDelay = FIRST_RECONNECT_DELAY; everOpened = false; pendingDomains = new Set(); hadHiddenUpdate = false;
    tabFollowed = new Set(); openedFor = '';
  }
}

/**
 * Subscribe to specific domains (or null = all). Auto-connects on first subscribe.
 * Returns an unsubscribe function.
 *
 * opts (all optional, all additive — a two-argument call behaves exactly as before):
 *   keyPrefix    — string | string[]. Only fire when the caller's memory keys under one of
 *                  these prefixes CHANGED since the last check: a key added or removed, or a
 *                  record written again in place. The server's change frame carries a domain
 *                  name only (see services/event-bus.ts), never the key that changed, so this is
 *                  a client-side gate: on each 'memory' event the lib asks for a cheap
 *                  server-side signature (`?count=true&newest=true`: the count and the newest
 *                  updated_at under the prefix, no values, its cache invalidated by any write)
 *                  and stays quiet when neither moved. A node older than this asks the count
 *                  only, and there an in-place update is not seen.
 *   agent        — GAII to scope the count to one agent's namespace.
 *   ownerScope   — count across the owner's GHII + agents (an app-grant token needs this).
 *   minIntervalMs— never invoke the callback more often than this. A change that arrives inside the
 *                  interval is HELD, not dropped: one trailing call delivers it (and everything else
 *                  that arrived meanwhile) when the interval has passed, so the last change of a
 *                  burst always reaches the view. On a fleet with many agents the 'memory' domain is
 *                  a firehose; this is the blunt version of the gate.
 *
 * With keyPrefix, a change that arrives while a count probe is in flight is held too, and one more
 * probe runs when the current one settles. Without that, a key written during the probe was missed
 * until some unrelated write happened to come along.
 *
 * Why this exists: a multi-agent owner writes memory constantly, so `subscribe(['memory'], reload)`
 * fires more or less continuously, and every subscriber that re-fetched a full listing on each
 * event turned one agent's activity into a permanent poll.
 */
function subscribe(domains, fn, opts) {
  if (typeof domains === 'function') { opts = fn; fn = domains; domains = null; }
  opts = opts || {};
  var prefixes = opts.keyPrefix
    ? (Array.isArray(opts.keyPrefix) ? opts.keyPrefix.slice() : [opts.keyPrefix])
    : null;
  var minInterval = opts.minIntervalMs > 0 ? opts.minIntervalMs : 0;
  var counts = Object.create(null);   // prefix -> last seen signature ("count|newest updated_at")
  var lastCall = 0;
  var probing = false;
  var primed = !prefixes;             // with keyPrefix, the first event only records a baseline
  var held;                           // domains not yet delivered: a Set, null (= everything), or undefined (nothing)
  var trailingTimer = null;
  var active = true;

  function pass(dset) { lastCall = Date.now(); try { fn(dset); } catch { /* subscriber threw */ } }

  /** Fold an event's domains into what is being held for the next delivery. */
  function hold(dset) {
    if (held === null) return;
    if (dset === null) { held = null; return; }
    if (held === undefined) held = new Set();
    dset.forEach(function (d) { held.add(d); });
  }

  function take() { var d = held; held = undefined; return d; }

  function gate(dset) {
    if (!active) return;
    hold(dset);
    schedule();
  }

  /** Run now, or once the interval since the last delivery has passed. */
  function schedule() {
    if (!active || held === undefined) return;
    var wait = minInterval ? minInterval - (Date.now() - lastCall) : 0;
    if (wait > 0) {
      if (!trailingTimer) {
        trailingTimer = setTimeout(function () {
          trailingTimer = null;
          // A hidden tab defers like the stream does: the visibility flush redelivers everything.
          if (typeof document !== 'undefined' && document.hidden) { held = undefined; hadHiddenUpdate = true; return; }
          schedule();
        }, wait);
      }
      return;
    }
    run();
  }

  function run() {
    if (!prefixes) { pass(take()); return; }
    if (probing) return;              // held; probed again when this probe settles
    var dset = take();
    probing = true;
    Promise.all(prefixes.map(function (p) {
      var qs = 'count=true&newest=true&prefix=' + encodeURIComponent(p) +
        (opts.agent ? '&agent=' + encodeURIComponent(opts.agent)
          : (opts.ownerScope ? '&owner_scope=true' : ''));
      return getSession().fetch('/v1/memory?' + qs)
        .then(function (r) {
          var c = r && r.data && typeof r.data.count === 'number' ? r.data.count : null;
          // The signature: the count and the newest change under the prefix. A node that does not
          // answer newest_updated_at gives the count alone, and the gate works as it did before.
          var at = c != null && typeof r.data.newest_updated_at === 'string' ? r.data.newest_updated_at : '';
          return { prefix: p, count: c, sig: c == null ? null : c + '|' + at };
        })
        .catch(function () { return { prefix: p, count: null, sig: null }; });
    })).then(function (res) {
      probing = false;
      var changed = false;
      res.forEach(function (r) {
        if (r.sig == null) return;                   // probe failed: do not claim a change
        if (counts[r.prefix] !== r.sig) { changed = true; counts[r.prefix] = r.sig; }
      });
      // A failed/unavailable probe must not silence a real update forever: if we could not
      // establish any baseline, fall through and let the subscriber decide.
      if (!primed) { primed = true; if (res.every(function (r) { return r.count != null; })) { schedule(); return; } }
      if (changed) pass(dset);
      schedule();                     // an event that arrived during the probe gets its own probe
    }).catch(function () { probing = false; schedule(); });
  }

  var entry = { domains: domains ? new Set(domains) : null, fn: gate };
  subscribers.push(entry);
  connect();
  // A workspace the stream did not follow yet needs a ticket that names it: the leading tab opens the
  // stream again, and any other tab tells the leading one.
  if (isLeader && es && followedWorkspaces().join(',') !== openedFor) { es.close(); es = null; _open(); }
  // The first workspace to follow gives a visitor something to open.
  else if (noTicket && ownFollowedWorkspaces().length) openNow();
  else if (!isLeader) announceFollowed();
  return function () {
    active = false;
    clearTimeout(trailingTimer);
    trailingTimer = null;
    held = undefined;
    var i = subscribers.indexOf(entry);
    if (i >= 0) { subscribers.splice(i, 1); disconnect(); }
  };
}

attach('live', {
  connect: connect,
  disconnect: disconnect,
  subscribe: subscribe,
  onUpdate: function (fn) { return subscribe(null, fn); },
});
