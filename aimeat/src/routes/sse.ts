/**
 * @file sse.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Server-Sent Events transport for live UI updates, and the single-use connection
 *   tickets for every connection that cannot send an Authorization header. Exposes
 *   POST /v1/events/ticket (exchange JWT for a single-use connection ticket, optionally for one app),
 *   POST /v1/events/visitor-ticket (the same without an account: the build, the public counters,
 *   one public app and the public workspaces it follows),
 *   POST /v1/ws/ticket (the same for one WebSocket endpoint, spent at the upgrade in
 *   auth/ws-upgrade.ts) and GET /v1/events?ticket=... (the event stream). Forwards event-bus
 *   changes to connected clients as a `data:` SSE message, COALESCED to at most
 *   one signal per second per client (the browser ignores the payload and just
 *   debounces a re-fetch, so a per-write firehose was wasted bandwidth).
 * @structure sseRouter(config, storage) -> Router
 * @usage app.use(sseRouter(config, storage)); client: EventSource('/v1/events?ticket=...')
 * @version-history
 *   2026-12-22 -- security review portion 32. A client that left while its ticket was read opens no
 *     stream (F-fb8b2f78f7); visitors are counted by ipRateKey, an IPv6 /64 as one address
 *     (F-f10c5f5ebc), and one account holds at most ACCOUNT_STREAMS_MAX streams (F-8ffba4c4e7); the
 *     followed app and an agent's memory:read are asked again while the stream is open (F-45dc2d827c);
 *     the position goes out encrypted (services/live/position-seal.ts, F-f6156a53ce).
 *   2026-12-14 -- A signed-in stream also ends when its token passes its own expiry (`event: expired`),
 *     and its repeated check recomputes which domains a restricted principal hears from what it holds
 *     now, so a permission the owner takes away stops its domain at the next check (F-74bb309119, C-5).
 *     The ticket asks isOwnerInPerson directly instead of the narrow alias of the same name as
 *     auth/account-security.ts isOwnerPrincipal (R7; same answer).
 *   2026-12-11 -- A ticket may follow public workspaces (`workspaces: ["<organismId>/<ws>"]`, at most 8),
 *     on POST /v1/events/ticket and POST /v1/events/visitor-ticket alike: the stream hears the
 *     workspace's domain when a published record or page of it that its share opens to anyone is
 *     written or deleted, live and in a catch-up (services/live/public-workspace-hearing.ts). A page
 *     open without an account kept showing old records until a reload.
 *   2026-12-09 -- A key or a file of an app's own space (`appspace:<appId>/keys:<key>`, `.../files:<path>`)
 *     is told by the same rule as a row space (services/app-space-record/part-live.ts).
 *   2026-12-08 -- A row space of an app's own space (`appspace:<appId>/<space>`) is told only to the
 *     streams whose holder reads it, live and in a catch-up; the ticket keeps who holds the stream
 *     (services/app-space/live.ts).
 *   2026-12-07 -- A ticket for no app names the app as sent, and `owner/name` without `.html` follows the
 *     app (services/app/news.ts; wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   2026-11-21 -- The stream's cleanup listens on the response's close, not the request's.
 *   2026-11-19 --A visitor's stream (no app) carries the public domains, PUBLIC_STREAM_DOMAINS: the
 *     front page's counters (`node-totals`), which it read on a 60-second timer before. A stream for
 *     one app still carries no domain frame (feature audit 2026-11-19, 4.6).
 *   2026-11-10 -- A stream reopened with `since` gets one `catchup` frame with the domains that changed
 *     after it (services/live/change-journal.ts), through the same owner, scope and membership tests,
 *     or null when the journal cannot answer; each domain frame carries its position as `at` in its
 *     data (the frame keeps its one `data:` line), and `hello` the position at open. Before, every reopen made the page reload everything.
 *   2026-11-04 -- The stream and socket tickets are issued into the node's storage, so a ticket from one
 *     process opens the stream on another; the same 30 s, the same answers (codebase analysis
 *     2026-11-03, HA stage 2).
 *   2026-11-04 -- A stop ends the stream at once (services/node-lifecycle.ts endOnDrain), so the
 *     server closes and the process exits 0 (codebase analysis 2026-11-03, HA stage 1).
 *   2026-10-25 -- secaudit2026oct22: the ticket keeps the bearer it was minted with
 *     (auth/stream-credential.ts), and the stream asks again whether the node honours it: before a
 *     change frame when the last answer is over 5 s old, and every 60 s while idle. A revoked
 *     credential gets `event: revoked` and the stream ends, presence included.
 *   2026-10-25 -- The 15 s keepalive is `event: alive` instead of a comment line, so the page sees it:
 *     a tab that holds a browser's shared stream relays it, and a tab that stops hearing it takes the
 *     stream over (public/lib/live-updates.js). Nothing else in the stream changes.
 *   2026-10-21 -- The ticket's audience asks isAnonymousPrincipal, so the minted anonymous token gets no
 *     member-audience events (secaudit 2026-10, anonymous-claim-not-signed).
 *   v1.8.0 -- 2026-10-18 -- A workspace's own domain, `workspace:<organismId>/<ws>`
 *     (services/event-bus.ts emitWorkspaceChange), goes only to the streams of that organism's
 *     members, so an open workspace page re-reads when its workspace changed and not on every memory
 *     write on the node (wish-reaaliaikainen-tapahtuma-kertoo-mink-ty-tilan-tieto-muuttui).
 *   v1.7.0 -- 2026-10-18 -- Every stream opens with `event: hello` carrying the build, so an open SPA
 *     page reloads after a restart on new code without asking /v1/build on a timer. A ticket may
 *     follow one app (`{ app: "owner/filename" }`): the stream then carries that app's `event: app`
 *     (a new version to everyone who may open it, the draft to its builders) and no domain frame.
 *     POST /v1/events/visitor-ticket gives the same to a visitor without an account, within a cap
 *     per node and per address. Jouni's ruling of 2026-10-18: live data is an event, never a poll.
 *   v1.6.0 -- 2026-10-09 -- POST /v1/ws/ticket: a 60-second single-use ticket for one WebSocket
 *     endpoint (realtime, personal-tunnel, connect-tunnel), so a client stops putting its session
 *     token in the upgrade URL (secrets audit 2026-10-09, d3). The SSE ticket map moved to
 *     services/sign-in/single-use-tickets.ts, which both tickets now use; the SSE behaviour is unchanged.
 *   v1.5.2 -- 2026-09-26 -- The change listener runs as this node (runAsNode, utils/gaii.ts). A
 *     listener runs as whoever emitted the event, and in a process that serves more than one node
 *     that can be another node; now the stream matches the owner for the node that opened it. One
 *     node per process in production, so nothing there changes.
 *   v1.5.1 -- 2026-09-26 -- The owner segment an event is matched on comes from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so a visitor's stream never
 *     hears the local namesake's events (secaudit 2026-09, F-1).
 *   v1.5.0 -- 2026-07-25 -- Open the stream immediately (`retry:` + `:open` flushed on connect,
 *     keepalive 30s -> 15s): the first byte used to be the 30s keepalive, which is
 *     indistinguishable from a hung connection and gets streams dropped by proxies with a short
 *     read timeout. Plus two authorization fixes: change domains are now SCOPE-GATED for
 *     restricted principals (an app grant no longer learns that the owner's messages/wallet/
 *     tasks changed - auth/sse-domain-scopes.ts), and only a real owner session may flip the
 *     owner's PRESENCE (an app left open no longer pins them "available").
 *   v1.4.0 -- 2026-06-21 -- Typed + owner-scoped events: accumulate a Set of changed domains
 *     per window and send `data: {"domains":[...]}` (client re-fetches only affected views);
 *     filter owner-private events by the connected owner segment (owner-less = global).
 *   v1.3.0 -- 2026-06-19 -- Mark the owner online/offline in the PresenceTracker on stream
 *     open/close (presence feature); ticket carries the resolved presence GHII.
 *   v1.1.0 -- 2026-05-31 -- Flush after each write; SSE is now excluded from the
 *     global compression middleware (which buffered the stream and silently
 *     dropped all live updates).
 *   v1.2.0 -- 2026-06-11 -- Coalesce change events per client (leading-edge
 *     throttle, <=1/s): a busy node fired tens of changes/sec to every open
 *     browser; the client only debounces a re-fetch, so collapse the burst.
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { verifyJWT } from '../auth/jwt.js';
import { callerOf } from '../middleware/caller.js';
import { isSocketKind, issueSocketTicket, SOCKET_KINDS, SOCKET_TICKET_TTL_SECONDS } from '../auth/ws-upgrade.js';
import { createSingleUseTicketStore } from '../services/sign-in/single-use-tickets.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { onChangeEvent, offChangeEvent, onAppChangeEvent, offAppChangeEvent, WORKSPACE_DOMAIN_PREFIX } from '../services/event-bus.js';
import { hearsPublicWorkspaceChange } from '../services/live/public-workspace-hearing.js';
import type { ChangeEvent, AppChangeEvent } from '../services/event-bus.js';
import { appStreamTopic, type AppStreamTopic, type AppViewerAuth } from '../services/app/news.js';
import { equalAppId } from '../services/app-record/record-keys.js';
import { rateLimit, ipRateKey } from '../middleware/rate-limit.js';
import { streamPlaces, streamClientLeft } from '../services/live/stream-places.js';
import { createPositionSeal } from '../services/live/position-seal.js';
import { cached } from '../services/cache.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { BUILD_ID } from './portal-spa.js';
import { resolveIdentity, localAccountName, runAsNode } from '../utils/gaii.js';
import { presence } from '../services/contact/presence.js';
import { allowedDomains, filterDomains } from '../auth/sse-domain-scopes.js';
import { isOwnerInPerson, withCurrentScopes } from '../auth/effective-scopes.js';
import { isOrganismMember, type AudienceAuth } from '../services/audience.js';
import { streamCredentialOf, streamCredentialEnd, type StreamCredential, type StreamCredentialEnd } from '../auth/stream-credential.js';
import { logger } from '../utils/logger.js';
import { endOnDrain } from '../services/node/lifecycle.js';
import { createChangeJournal } from '../services/live/change-journal.js';
import { NODE_TOTALS_DOMAIN } from '../services/live/node-totals.js';
import { appNotFoundMessage } from '../services/app-record/app-ref.js';
import { appSpaceHearing, type StreamHolder } from '../services/app-space/live.js';

interface Ticket {
  sub: string;
  /** Resolved presence identity (GHII for owner sessions) — marked online while the stream is open. */
  presenceGhii: string;
  /**
   * Domains this stream may report, or null for an owner session (no filtering). Computed at
   * MINT time from the authenticated principal's scopes: the stream itself carries only the
   * ticket, so the authorization decision has to be frozen here where `req.auth` still exists.
   */
  allow: Set<string> | null;
  /**
   * Whether an open stream may mark the owner "available". Only a real owner session may:
   * otherwise any app the owner opens would hold their presence online for as long as it runs.
   */
  presenceEligible: boolean;
  /**
   * The one app this stream follows (services/app/news.ts appStreamTopic), decided at mint time
   * like `allow`. A stream opened for an app carries that app's events and the build, nothing else.
   */
  app?: AppStreamTopic;
  /** Who follows that app, as appStreamTopic asks it, so the answer can be asked again. Absent for a visitor. */
  appViewer?: AppViewerAuth;
  /** What a signed-in stream is counted under: the account, or the address behind the shared anonymous agent. */
  holderKey?: string;
  /** Opened without an account: counted against the visitor caps, carries the public domains only. */
  visitorIp?: string;
  /**
   * Who opened the stream, as services/audience.ts asks it: a workspace's domain goes only to the
   * streams of that organism's members. Frozen at mint time with the rest, from `req.auth`.
   */
  audience?: AudienceAuth;
  /**
   * The bearer the ticket was minted with, asked again while the stream runs (auth/stream-credential.ts):
   * the stream ends when the node stops honouring it. Absent for a visitor's ticket.
   */
  credential?: StreamCredential;
  /**
   * Who holds the stream, for the row spaces of an app's own space (services/app-space/live.ts): a
   * change there goes only to a stream whose holder reads that row space. Frozen at mint time.
   */
  holder?: StreamHolder;
  /**
   * The public workspaces this stream follows, as `<organismId>/<ws>` (the ticket body's `workspaces`).
   * A published record or page of one of them that its share opens to anyone is heard as the
   * workspace's domain, also by a visitor and past the scope map (services/live/public-workspace-hearing.ts).
   */
  workspaces?: string[];
}

/** How many public workspaces one stream may follow. */
const MAX_FOLLOWED_WORKSPACES = 8;
const FOLLOWED_WORKSPACE = /^[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128}$/;

/**
 * The ticket body's `workspaces`: a list of `<organismId>/<ws>`, at most MAX_FOLLOWED_WORKSPACES, or
 * absent. Anything else is refused with the reason, before a ticket is issued.
 */
function followedWorkspacesOf(body: unknown): { ok: true; list: string[] } | { ok: false; message: string } {
  const raw = (body as { workspaces?: unknown } | undefined)?.workspaces;
  if (raw === undefined) return { ok: true, list: [] };
  if (!Array.isArray(raw) || raw.some(w => typeof w !== 'string' || !FOLLOWED_WORKSPACE.test(w))) {
    return { ok: false, message: 'workspaces must be a list of "<organismId>/<ws>" strings' };
  }
  if (raw.length > MAX_FOLLOWED_WORKSPACES) return { ok: false, message: `workspaces takes at most ${MAX_FOLLOWED_WORKSPACES} entries` };
  return { ok: true, list: [...new Set(raw as string[])] };
}

/**
 * The stream's holder as services/app-space/live.ts reads it, from the request that mints the ticket:
 * what kind of principal it is comes from the caller object (services/caller-context.ts).
 */
function holderOf(req: Request, nodeId: string, storage: Storage): StreamHolder {
  if (isAnonymousPrincipal(req.auth)) return { kind: 'other', principal: '' };
  const caller = callerOf(req, nodeId, storage);
  if (caller.visitor || caller.anonymous) return { kind: 'other', principal: '' };
  if (caller.kind === 'app') return { kind: 'app', principal: caller.principal, ...(typeof req.auth?.app === 'string' ? { appClaim: req.auth.app } : {}) };
  if (caller.kind === 'owner') return { kind: 'owner', principal: caller.principal };
  if (caller.kind === 'agent') return { kind: 'agent', principal: caller.principal, memoryRead: caller.has('memory:read') };
  return { kind: 'other', principal: '' };
}

/** What services/app/news.ts reads of who follows an app, kept in the ticket. */
function appViewerOf(auth: NonNullable<Request['auth']>): AppViewerAuth {
  return {
    sub: auth.sub, owner: auth.owner, roles: auth.roles, anonymous: isAnonymousPrincipal(auth), federated: auth.federated,
    ...(typeof auth.app === 'string' ? { app: auth.app } : {}),
  };
}

/** A change frame waits for a fresh answer to "is the credential still honoured" when the last is this old. */
const RECHECK_BEFORE_FRAME_MS = 5_000;
/** An idle stream asks the same question this often, so a revoked stream also ends with no change to send. */
const RECHECK_IDLE_MS = 60_000;

/** The ticket as stored: `allow` is a Set in memory and a list in the node's storage. */
const tickets = createSingleUseTicketStore<Ticket>('sse-ticket', {
  encode: t => ({ ...t, allow: t.allow ? [...t.allow] : null }),
  decode: raw => {
    const t = raw as Omit<Ticket, 'allow'> & { allow: string[] | null };
    return { ...t, allow: t.allow ? new Set(t.allow) : null };
  },
});

/**
 * Streams opened without an account, across the node and from one address. A visitor's stream is
 * cheap (keepalives, the build, one app's versions), and these are the ceiling on how many of them
 * one machine, or everyone together, may hold open at once.
 */
const VISITOR_STREAMS_MAX = 5000;
const VISITOR_STREAMS_PER_IP = 24;
// process-local: the streams this process holds open; a second process counts its own.
const visitorPlaces = streamPlaces({ total: VISITOR_STREAMS_MAX, perHolder: VISITOR_STREAMS_PER_IP });

/**
 * Streams of one account together: its tabs on every device, its apps and its agents. A tab shares its
 * browser's one stream (public/lib/live-updates.js), so this is some hundreds of programs at once.
 */
const ACCOUNT_STREAMS_MAX = 500;
// process-local: as visitorPlaces.
const accountPlaces = streamPlaces({ perHolder: ACCOUNT_STREAMS_MAX });

/**
 * The domains a visitor's stream carries: data anyone may read, so its timing tells a visitor
 * nothing the page would not show. Only the public counters of the front page (services/live/
 * node-totals.ts), which the page read on a 60-second timer before (feature audit 2026-11-19, 4.6).
 */
const PUBLIC_STREAM_DOMAINS: readonly string[] = [NODE_TOTALS_DOMAIN];

/** A draft written in many small saves is told at most once a second, like the domain frames. */
const DRAFT_COALESCE_MS = 1000;

/** How long one stream trusts its answer to "is this account a member of that organism". */
const MEMBERSHIP_TTL_MS = 30_000;

export function sseRouter(config: AimeatConfig, storage: Storage): Router {
  // The numbered recent changes of this process, for a reopened stream's catch-up.
  const journal = createChangeJournal();
  onChangeEvent(evt => journal.record(evt));
  const seal = createPositionSeal();
  const positionNow = (): string => seal.seal(journal.position());
  const router = Router();

  // Ticket endpoint — exchange JWT for a single-use SSE connection ticket
  // With `{ app: "owner/filename" }` in the body the stream follows that one app instead (its new
  // versions, and its draft when the caller builds it): what an open app page listens to.
  router.post('/v1/events/ticket', requireAuth(), async (req, res) => {
    // The account holder in person hears every domain of the account; everything else is restricted.
    const owner = isOwnerInPerson(req.auth!);
    const followed = followedWorkspacesOf(req.body);
    if (!followed.ok) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', followed.message)); return; }
    const asked = (req.body as { app?: unknown } | undefined)?.app;
    let app: AppStreamTopic | undefined;
    if (asked !== undefined) {
      const topic = await appStreamTopic(storage, config, req.auth!, asked);
      if (!topic) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', appNotFoundMessage(String(asked))));
        return;
      }
      app = topic;
    }
    const header = req.headers.authorization;
    const credential = await streamCredentialOf(typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null);
    const ticket = await tickets.issue({
      ...(credential ? { credential } : {}),
      sub: req.auth!.sub,
      presenceGhii: resolveIdentity(req.auth!, config.nodeId),
      allow: owner ? null : allowedDomains(req.auth!.scopes),
      presenceEligible: owner && !app,
      audience: { sub: req.auth!.sub, owner: req.auth!.owner, anonymous: isAnonymousPrincipal(req.auth), federated: req.auth!.federated },
      holder: holderOf(req, config.nodeId, storage),
      holderKey: isAnonymousPrincipal(req.auth) ? `address:${ipRateKey(req.ip)}` : `account:${localAccountName(resolveIdentity(req.auth!, config.nodeId))}`,
      ...(app ? { app, appViewer: appViewerOf(req.auth!) } : {}),
      ...(followed.list.length ? { workspaces: followed.list } : {}),
    }, 30_000);
    res.json(success(config.nodeId, { ticket, expires: 30 }));
  });

  // The same ticket for a visitor without an account: a stream that carries the build (an open page
  // reloads after the node restarts on new code) and, with `{ app }`, one app's new versions, when
  // anyone may open that app. Never a draft; without `{ app }`, the public domains and no other.
  router.post('/v1/events/visitor-ticket', rateLimit({ windowMs: 60_000, max: 60 }), async (req, res) => {
    const followed = followedWorkspacesOf(req.body);
    if (!followed.ok) { res.status(400).json(error(config.nodeId, 'INVALID_INPUT', followed.message)); return; }
    const asked = (req.body as { app?: unknown } | undefined)?.app;
    let app: AppStreamTopic | undefined;
    if (asked !== undefined) {
      const topic = await appStreamTopic(storage, config, null, asked);
      if (!topic) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', appNotFoundMessage(String(asked))));
        return;
      }
      app = topic;
    }
    const ticket = await tickets.issue({
      sub: '',
      presenceGhii: '',
      // The public domains only: an event with an owner or an organism never matches a visitor.
      allow: new Set<string>(PUBLIC_STREAM_DOMAINS),
      presenceEligible: false,
      visitorIp: ipRateKey(req.ip),
      holder: { kind: 'visitor', principal: '' },
      ...(app ? { app } : {}),
      // A public workspace's published records are anyone's to read, so the stream may follow them.
      ...(followed.list.length ? { workspaces: followed.list } : {}),
    }, 30_000);
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, { ticket, expires: 30 }));
  });

  // The same exchange for a WebSocket: a browser WebSocket cannot send an Authorization header, and
  // the session token in the upgrade URL ended up in reverse-proxy access logs (secrets audit
  // 2026-10-09, d3). The ticket names one socket kind; the upgrade (auth/ws-upgrade.ts) re-verifies
  // the token it was minted with and applies that endpoint's own rules, so it opens exactly what the
  // token would have opened. Minted from a session JWT only: the upgrade has never taken an access
  // token (aimeat_pat_…), and a ticket must not widen what opens a socket.
  router.post('/v1/ws/ticket', requireAuth(), async (req, res) => {
    const socket = (req.body as { socket?: unknown } | undefined)?.socket;
    if (!isSocketKind(socket)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `socket must be one of: ${SOCKET_KINDS.join(', ')}`));
      return;
    }
    const header = req.headers.authorization;
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
    const verified = token ? await verifyJWT(token) : null;
    if (!verified || verified.sub !== req.auth!.sub) {
      res.status(401).json(error(config.nodeId, 'JWT_REQUIRED', 'Ask for this ticket while signed in, with your sign-in token in the Authorization header. An access token cannot open a live connection.'));
      return;
    }
    const ticket = await issueSocketTicket(socket, token, verified.sub);
    res.set('Cache-Control', 'no-store');
    res.json(success(config.nodeId, { ticket, socket, expires: SOCKET_TICKET_TTL_SECONDS }));
  });

  // SSE stream — validates ticket, streams change events
  router.get('/v1/events', async (req, res) => {
    const ticketId = req.query.ticket as string;
    if (!ticketId) {
      res.status(400).json(error(config.nodeId, 'MISSING_TICKET', 'ticket query parameter required'));
      return;
    }

    // Consumed on this read (single-use), whether or not it is still valid.
    const t = await tickets.take(ticketId);
    if (!t) {
      res.status(401).json(error(config.nodeId, 'INVALID_TICKET', 'Ticket is invalid or expired'));
      return;
    }

    // The client may have left while the ticket was read. Nothing is awaited from here to the cleanup's
    // registration at the end, so a stream that takes a place gives it back.
    if (streamClientLeft(res)) return;
    const release = t.visitorIp !== undefined ? visitorPlaces.take(t.visitorIp) : accountPlaces.take(t.holderKey ?? `account:${localAccountName(t.presenceGhii)}`);
    if (!release) {
      res.status(503).json(error(config.nodeId, 'TOO_MANY_STREAMS', t.visitorIp !== undefined
        ? 'Too many open live streams; the page keeps working without one.'
        : `This account has ${ACCOUNT_STREAMS_MAX} live streams open, which is the most one account holds. Close some of them; the page keeps working without one.`));
      return;
    }

    // Presence: an open PORTAL stream means this owner is reachable. An app-grant stream
    // resolves to the same GHII but must NOT speak for the human: otherwise any app they
    // leave open would pin them "available" (see presenceEligible at mint time).
    if (t.presenceEligible) presence.markOnline(t.presenceGhii);

    // SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    // A stop ends this stream at once, so the server can close; the page reconnects by itself.
    endOnDrain(res);

    // res.flush() is added by the compression middleware; SSE is excluded from
    // compression (see server.ts), but we still flush defensively so no proxy
    // or residual buffer can hold an event back. Optional-chained for the case
    // where flush is not present.
    const flush = () => { (res as unknown as { flush?: () => void }).flush?.(); };

    // OPEN IMMEDIATELY. Without this the first byte is the 30s keepalive, so for half a minute
    // the stream is indistinguishable from a hung connection: the client cannot tell it is
    // connected, an intermediary with a short read timeout can drop it before anything arrives,
    // and anyone debugging concludes SSE is broken. A comment line carries no data. `retry`
    // gives the browser an explicit reconnect backoff instead of its 3s default guess.
    res.write('retry: 3000\n\n');
    res.write(':open\n\n');
    // Which build answers. A node restarted on new code drops every stream; the reconnect reads a
    // different build here, and an open SPA page reloads on it instead of asking /v1/build on a timer.
    // `at` is where the change journal stands: the page sends it back as `since` when it reopens.
    res.write(`event: hello\ndata: ${JSON.stringify({ build: BUILD_ID, at: positionNow() })}\n\n`);
    flush();

    // Keepalive. 15s keeps the connection under the read timeout of common proxies (which is where a
    // silent 30s gap gets a stream killed) at negligible cost. It is a named event, not a comment,
    // because the page has to SEE it: the tab holding a browser's shared stream relays it to the
    // other tabs, and a tab that stops hearing it takes the stream over (public/lib/live-updates.js).
    // An EventSource with no 'alive' listener ignores it.
    const keepalive = setInterval(() => {
      res.write('event: alive\ndata: {}\n\n');
      flush();
    }, 15_000);

    // Forward change events to this client — COALESCED + SCOPED + TYPED. The node fires a
    // change event on virtually every write (~400 emit sites); a busy node (a many-agent
    // fleet) is tens/sec. Two reductions:
    //  1. OWNER SCOPE — an event carrying `ownerGaii` is forwarded ONLY to streams owned by
    //     that owner (compared on the owner SEGMENT, uniform across GHII `owner@node` and
    //     GAII `agent#owner@node`). Owner-less events stay global (shared data: organisms,
    //     boards, public activity, …). So owner B's agent churn no longer wakes owner A.
    //  2. TYPED COALESCE — accumulate the SET of changed domains during the window and flush
    //     `data: {"domains":[...]}`, so the client re-fetches only the affected views instead
    //     of everything. Leading-edge: the first change in a quiet window goes immediately.
    const ownerKey = localAccountName(t.presenceGhii);
    const COALESCE_MS = 1000;
    let lastSent = 0;
    let trailingTimer: ReturnType<typeof setTimeout> | null = null;
    const pending = new Set<string>();

    // 4. STILL HONOURED — the credential was verified once, at ticket mint. The stream asks again
    //    before a change frame when its last answer is older than RECHECK_BEFORE_FRAME_MS, and every
    //    RECHECK_IDLE_MS while idle; when the node no longer honours it (signed out, agent or app grant
    //    removed, account deactivated) the stream sends `event: revoked` and ends, and an owner's
    //    presence goes with it (secaudit2026oct22).
    //    The same check ends a stream whose token is past its own expiry (`event: expired`; the page
    //    reopens with its current token), and recomputes which domains a restricted principal hears
    //    from what it holds now (auth/effective-scopes.ts withCurrentScopes), as every REST and MCP
    //    request does: a word the owner took away stops its domain at the next check (F-74bb309119, C-5).
    const credential = t.credential;
    let allow = t.allow;
    let holder: StreamHolder = t.holder ?? { kind: 'other', principal: '' };
    const restricted = !!credential?.verified && !isOwnerInPerson(credential.verified);
    let lastChecked = Date.now();
    /** The last check an app space change started: the changes that come while it runs wait for its answer. */
    let checking: Promise<StreamCredentialEnd | null> = Promise.resolve(null);
    let ended = false;
    const recheck = async (): Promise<StreamCredentialEnd | null> => {
      if (!credential) return null;
      lastChecked = Date.now();
      return streamCredentialEnd(storage, credential).then(async (end) => {
        if (!end && restricted) {
          const { scopes } = await withCurrentScopes(storage, credential.verified!);
          allow = allowedDomains(scopes);
          // An agent reads an app's rows with memory:read; the hearing keeps its answers, so a changed
          // word starts a new one.
          const reads = scopeIsCovered(scopes, 'memory:read');
          if (holder.kind === 'agent' && holder.memoryRead !== reads) {
            holder = { ...holder, memoryRead: reads };
            hearsAppSpace = appSpaceHearing(storage, holder);
          }
        }
        return end;
      }).catch((err: unknown) => {
        logger.warn('sse: credential check failed, the stream stays open until the next check', { error: String(err) });
        return null;
      });
    };
    const endStream = (why: StreamCredentialEnd): void => {
      if (ended) return;
      res.write(`event: ${why}\ndata: {}\n\n`);
      flush();
      cleanup();
      res.end();
    };
    const flushChange = (): void => {
      lastSent = Date.now();
      const domains = [...pending];
      pending.clear();
      if (!domains.length) return; // everything in this window was filtered out
      const before = allow;
      const send = (): void => {
        if (ended) return;
        // A domain the allow-set admitted when it was queued and no longer admits after the check.
        const out = before === allow ? domains : domains.filter(d => !(filterDomains([d], before).length && !filterDomains([d], allow).length));
        if (!out.length) return;
        // `at` is the journal's position after the frame, which a reopened stream asks from. It rides in
        // the data, so the frame keeps its one `data:` line for every client that reads it by hand.
        res.write(`data: ${JSON.stringify({ domains: out, at: positionNow() })}\n\n`);
        flush();
      };
      if (credential && Date.now() - lastChecked >= RECHECK_BEFORE_FRAME_MS) {
        void recheck().then(end => runAsNode(config.nodeId, () => { if (end) endStream(end); else send(); }));
        return;
      }
      send();
    };
    const idleCheck = credential
      ? setInterval(() => { void recheck().then(end => { if (end) runAsNode(config.nodeId, () => endStream(end)); }); }, RECHECK_IDLE_MS)
      : null;
    // The bus calls this as whoever emitted the event, which in a process that serves more than one
    // node can be another node. So it runs as THIS node, and matches the owner for the node that
    // opened the stream. A production process serves one node, so nothing there changes.
    const queue = (domain: string): void => {
      pending.add(domain);
      if (trailingTimer) return; // a flush is already scheduled; it covers this event
      const since = Date.now() - lastSent;
      if (since >= COALESCE_MS) {
        flushChange(); // leading edge — first change in a quiet window goes now
      } else {
        trailingTimer = setTimeout(() => { trailingTimer = null; flushChange(); }, COALESCE_MS - since);
      }
    };
    // 3. MEMBERS ONLY — a workspace's domain names the workspace, so it goes to the streams of the
    //    organism's members alone. The answer is kept for a short while per organism: a busy
    //    workspace changes many times a second and the membership does not.
    const membership = new Map<string, { member: boolean; at: number }>();
    const isMember = async (organismId: string): Promise<boolean> => {
      const known = membership.get(organismId);
      if (known && Date.now() - known.at < MEMBERSHIP_TTL_MS) return known.member;
      // An unreadable membership tells this stream nothing about the workspace, and says so in the log.
      const member = await isOrganismMember(storage, organismId, t.audience).catch((err: unknown) => {
        logger.warn('sse: organism membership unread, the workspace event is not sent to this stream', { organismId, error: String(err) });
        return false;
      });
      membership.set(organismId, { member, at: Date.now() });
      return member;
    };
    // 5. AN APP SPACE'S ROWS, KEYS AND FILES — a row space's, a key's or a file's domain goes only to
    //    the streams whose holder reads it (services/app-space/live.ts): its audience decides, not the
    //    scope map, which knows no app.
    let hearsAppSpace = appSpaceHearing(storage, holder);
    // The scope map does not drop such a domain at the flush, so a restricted holder's words are asked
    // here, before the first change it would be told, when the last answer is old.
    const hearsAppSpaceNow = async (space: NonNullable<ChangeEvent['appSpace']>): Promise<boolean> => {
      if (!(await hearsAppSpace(space))) return false;
      if (!restricted) return true;
      if (Date.now() - lastChecked >= RECHECK_BEFORE_FRAME_MS) checking = recheck();
      const end = await checking;
      if (end) { runAsNode(config.nodeId, () => endStream(end)); return false; }
      return hearsAppSpace(space);
    };
    // 6. A PUBLIC WORKSPACE THE STREAM FOLLOWS — a published record or page of it that its share opens
    //    to anyone is heard as the workspace's domain, by a member and a visitor alike, past the scope
    //    map: anyone may read it already (services/live/public-workspace-hearing.ts).
    const followed = new Set(t.workspaces ?? []);
    const hearsPublic = async (evt: { domain: string; organismId?: string; publishedKey?: string }): Promise<boolean> => {
      if (!evt.organismId || !evt.publishedKey || followed.size === 0) return false;
      if (!evt.domain.startsWith(WORKSPACE_DOMAIN_PREFIX)) return false;
      const wsRef = evt.domain.slice(WORKSPACE_DOMAIN_PREFIX.length);
      if (!followed.has(wsRef)) return false;
      const ws = wsRef.slice(wsRef.indexOf('/') + 1);
      return hearsPublicWorkspaceChange(storage, config, evt.organismId, ws, evt.publishedKey).catch((err: unknown) => {
        logger.warn('sse: public workspace share unread, the change is not sent to this stream', { workspace: wsRef, error: String(err) });
        return false;
      });
    };
    const handler = (evt: ChangeEvent): void => runAsNode(config.nodeId, () => {
      if (evt.appSpace) {
        const domain = evt.domain;
        void hearsAppSpaceNow(evt.appSpace).then(ok => { if (ok) runAsNode(config.nodeId, () => queue(domain)); });
        return;
      }
      // Owner-private events for a different owner are not this client's business.
      if (evt.ownerGaii && localAccountName(evt.ownerGaii) !== ownerKey) return;
      // Scope gate: a restricted principal (app grant, agent, eco app) is told only about the
      // domains its granted scopes cover. The payload is just a domain name, but the name plus
      // its timing is metadata the owner never consented to hand this app.
      if (!filterDomains([evt.domain], allow).length) {
        void hearsPublic(evt).then(ok => { if (ok) runAsNode(config.nodeId, () => queue(evt.domain)); });
        return;
      }
      if (evt.organismId) {
        const organismId = evt.organismId;
        void (async () => (await isMember(organismId)) || (await hearsPublic(evt)))()
          .then(ok => { if (ok) runAsNode(config.nodeId, () => queue(evt.domain)); });
        return;
      }
      queue(evt.domain);
    });
    // A stream opened for one app carries no domain frame: the page that holds it listens for its app
    // and the build. A visitor's stream carries the public domains only (PUBLIC_STREAM_DOMAINS, its
    // ticket's `allow`), so a front page open without an account hears its counters change.
    const domainFrames = !t.app;
    if (domainFrames) onChangeEvent(handler);

    // A page reopening its stream after a gap sends the last position it heard (`since`). The changes
    // after it go out as one `catchup` frame, through the tests a live frame passes; a position the
    // journal cannot answer for, or a stream without domain frames, says null: reload everything,
    // which is what every reopen said before (services/live/change-journal.ts).
    const sincePos = typeof req.query.since === 'string' ? req.query.since : '';
    if (sincePos) {
      const heardTo = seal.open(sincePos);
      const missed = domainFrames && heardTo ? journal.since(heardTo) : null;
      void (async (): Promise<void> => {
        let domains: string[] | null = null;
        if (missed) {
          const out = new Set<string>();
          for (const e of missed) {
            if (e.appSpace) {
              if (await hearsAppSpace(e.appSpace)) out.add(e.domain);
              continue;
            }
            if (e.ownerGaii && localAccountName(e.ownerGaii) !== ownerKey) continue;
            if (!filterDomains([e.domain], allow).length) {
              if (await hearsPublic(e)) out.add(e.domain);
              continue;
            }
            if (e.organismId && !(await isMember(e.organismId)) && !(await hearsPublic(e))) continue;
            out.add(e.domain);
          }
          domains = [...out];
        }
        if (ended) return;
        res.write(`event: catchup\ndata: ${JSON.stringify({ domains })}\n\n`);
        flush();
      })().catch((err: unknown) => logger.warn('sse: catch-up not sent, the page reloads everything after its wait', { error: String(err) }));
    }

    // The followed app's own events, as a named `app` event so a client listening for domain frames
    // never mistakes one for "everything changed". A new version goes at once; a draft is told only
    // to a builder's stream and at most once a second, since an agent writes a draft in many pieces.
    const topic = t.app;
    let draftTimer: ReturnType<typeof setTimeout> | null = null;
    const sendApp = (body: { kind: 'version' | 'draft'; version?: number }): void => {
      res.write(`event: app\ndata: ${JSON.stringify(body)}\n\n`);
      flush();
    };
    // Whether this stream may still follow the app, and still builds it, is asked before a frame goes
    // out: an app may be hidden or narrowed, and a right to build it taken away, while the stream is
    // open. A stream that may not hear the app stays open and is told nothing about it.
    const standingNow = (): Promise<AppStreamTopic | null> => {
      if (!topic) return Promise.resolve(null);
      const ask = (): Promise<AppStreamTopic | null> => appStreamTopic(storage, config, t.appViewer ?? null, topic.id);
      // Every visitor has the same standing, so the visitors of one app share one answer.
      return t.visitorIp !== undefined ? cached(`sse:app-visitor:${config.nodeId}:${topic.id}`, RECHECK_BEFORE_FRAME_MS, ask) : ask();
    };
    const sendAppIfHeard = (body: { kind: 'version' | 'draft'; version?: number }): void => {
      standingNow().then(now => {
        if (ended || !now || (body.kind === 'draft' && !now.builder)) return;
        sendApp(body);
      }).catch((err: unknown) => logger.warn('sse: the standing on a followed app was unread, its change is not sent', { app: topic?.id, error: String(err) }));
    };
    const appHandler = (evt: AppChangeEvent): void => runAsNode(config.nodeId, () => {
      if (!topic || !equalAppId(evt.appId, topic.id)) return;
      if (evt.kind === 'version') {
        // Version 0 is an app whose last version was deleted (services/app/lifecycle.ts). It has no
        // standing left to ask for, and the page that has it open reloads onto its absence, as before.
        if (!evt.version) { sendApp({ kind: 'version', version: 0 }); return; }
        sendAppIfHeard({ kind: 'version', version: evt.version });
        return;
      }
      if (!topic.builder || draftTimer) return;
      draftTimer = setTimeout(() => { draftTimer = null; runAsNode(config.nodeId, () => sendAppIfHeard({ kind: 'draft' })); }, DRAFT_COALESCE_MS);
    });
    if (topic) onAppChangeEvent(appHandler);

    // Cleanup on disconnect, or when the stream ends itself on a revoked credential. Once only.
    const cleanup = (): void => {
      if (ended) return;
      ended = true;
      clearInterval(keepalive);
      if (idleCheck) clearInterval(idleCheck);
      if (trailingTimer) clearTimeout(trailingTimer);
      if (draftTimer) clearTimeout(draftTimer);
      if (domainFrames) offChangeEvent(handler);
      if (topic) offAppChangeEvent(appHandler);
      if (t.presenceEligible) presence.markOffline(t.presenceGhii);
      release();
    };
    // The response's close: it fires when the client leaves and when the stream ends itself, while
    // the request's close on Express 5 belongs to its body (eslint.config.js refuses req.on('close')).
    res.on('close', cleanup);
  });

  return router;
}
