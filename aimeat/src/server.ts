/**
 * @file src/server.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Express application factory — createServer() assembles the whole HTTP stack: trust-proxy
 *   config, compression (excluding SSE streams), CORS, auth, rate-limiting and other middleware, then
 *   delegates config/service init, guard setup, and route mounting to the server-bootstrap modules.
 *
 * @structure
 *   - ServerResult: bundle returned by createServer (app + tunnel/realtime/scheduler/storage managers)
 *   - ConfigSources: provenance metadata (env/file/cli keys) passed in for accurate tracking
 *   - createServer: runs buildServer as this node (runAsNode, utils/gaii.ts)
 *   - buildServer: builds and wires the Express app and its background managers
 *
 * @version-history
 *   2026-12-30 — A packed JSON body is unpacked to at most 20 times its size, and parseQuery()
 *     brings a count in the query that no list holds to the largest one (security review portion 98).
 *   2026-12-29 — POST /v1/releases/check is parsed at 128 kB.
 *   2026-12-27 — Mounts the read-only account guard after the usage watch (consumer accounts phase 7).
 *   2026-12-23 — The raw body is kept beside a relay claim too, whose digest covers it (security review portion 46).
 *   2026-12-23 — The raw body is kept for a network member's whole-request signature too (security review portion 47).
 *   2026-12-23 — ConfigSources carries the config files the start could not read (`unreadFiles`), for the
 *     Security page (security review portion 50, F-a16d8ed388).
 *   2026-12-23 — The proxy trust reads the host of the base address (isThisMachineUrl), not its text: a
 *     name that contains "localhost" is a public node (security review portion 50, F-b6f09e1f2b).
 *   2026-12-17 — usageWatchGuard() after the trail recorder: the usage watch's steps that hold now.
 *   2026-12-17 — usageWatchRecorder() after the refusal recorder: the 404 and 429 answers to the usage
 *     watch, nothing while it is off (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 *   2026-12-15 — httpsSignInOnly(): on a node whose base URL is https, a sign-in over plain http is
 *     refused with 403 HTTPS_REQUIRED (middleware/https-sign-in.ts; security audit lead u008).
 *   2026-12-14 — The memory, work, boards, flags, appeals and catalogue limiters are built with their
 *     area, so the MCP tools of each area count against the same limit (mcp/area-rate-limit.ts, C-7).
 *   2026-12-03 — A request carrying an ML-DSA-65 signature header keeps its raw body (req.rawBody),
 *     which the signature covers (auth/pq-request.ts).
 *   2026-12-01 — appDomainRedirect() after subdomainMiddleware: an app's other own addresses redirect
 *     to its primary one (services/app-domains/).
 *   2026-11-15 — POST /v1/ai/transcribe is parsed at the large body limit, so its own 8 MB guard and
 *     its storage advice answer an oversized inline audio instead of express's 413 (E2E audit M069).
 *   2026-11-15 — notFoundHandler takes the config: a browser's navigation to an unknown address gets the not-found page.
 *   2026-11-15 — The comment on openapiBodyGuard(): its refusal runs after the route's own middleware.
 *   2026-11-14 — openapiBodyGuard() is given mode, config.requestBodyCheck (security.request_body_check,
 *     default enforce): every route with a JSON body schema is enforced but the exempt ones.
 *   2026-11-14 — /v1/secret-shares is parsed at the large JSON limit: a secret share carries a file inline.
 *   2026-11-13 — openapiBodyGuard() is given hasSession (auth/middleware.ts): on an enforced route a
 *     caller without a session is passed on to the route's sign-in check. No route is enforced yet.
 *   2026-11-04 — createServer registers the app for its port with services/request-injector.ts, so the
 *     node's requests to itself reach it in process (codebase analysis 2026-11-03, item D-j).
 *   2026-11-04 — createServer marks the process ready (services/node-lifecycle.ts) after the routes are mounted, for GET /v1/health/ready (HA stage 1).
 *   2026-11-04 — The guard and the admin route share services.maintenance, which re-reads storage (codebase analysis 2026-11-03, item A8).
 *   2026-11-04 — openapiBodyGuard() after inputJunkGuard(): the JSON body is compared with openapi.yaml
 *     in observe mode, which logs and counts a mismatch and refuses nothing (codebase analysis
 *     2026-11-03, item B5).
 *   2026-11-01 — trailRecorder() after optionalAuth: every authenticated REST change is a line in the
 *     place's trail ("Rakennamme kanssasi", part C).
 *   2026-10-27 — inputJunkGuard() before idempotency(): a NUL or a lone surrogate in the body, the query
 *     or the path is refused with a 400 that names the field (middleware/input-junk.ts).
 *   2026-10-25 — secaudit2026oct22: POST /v1/mcp/register is parsed at 64 kB, not at the large /v1/mcp limit.
 *   2026-10-25 — secaudit2026oct22: optionalAuth counts refused credentials per address at the global
 *     rate (refusedLimiter), so a stream of forged or dead tokens is answered 429 past that rate.
 *   2026-10-25 — The proxy trust comes from config.trustProxy (security.trust_proxy on the admin Config tab), not process.env.
 *   2026-10-25 — contentAccessGate takes the lazy storage getter the CORS middleware takes: the origin of an app opened to the internet is one keyed read.
 *   2026-10-18 — POST /v1/ai/image is parsed at the large JSON limit: it carries reference pictures.
 *   2026-10-17 — contentAccessGate after appOriginSignIn: a node set to signed-in content access
 *     refuses everyone who is not one of its accounts, outside a short open list (plan doc-mvcn6c7e4e5q V1).
 *   2026-10-16 — ConfigSources carries the settings loadConfig() set aside (`settingFallbacks`), for
 *     the Security page incidents config-init.ts opens (Jouni, decision 2026-10-16).
 *   2026-10-16 — pageHostOnly() after subdomainMiddleware: the page host answers the page frame and
 *     nothing else (HTML pages in workspaces).
 *   2026-10-16 — refusalRecorder() mounted after the request id: every 401 and 403 reaches the refusal
 *     log (QA audit S1-02, E2-07, E2-08).
 *   2026-10-15 — The JSON 404 and the global error handler moved to middleware/fallback-handlers.ts and
 *     are built with the shared error() envelope, so they carry a request id and the support next step
 *     (feature-list audit #194); idempotency() takes the node id for its refusal envelopes (#186).
 *   v1.8.0 — 2026-10-09 — hideInternalErrorText() after systemFaultReporter(): a 500 answer whose code
 *     means the node failed carries a sentence and the request id, and the exception text goes to the
 *     log (secrets audit 2026-10-09, d4).
 *   v1.7.0 — 2026-10-08 — The /ucp/ paths keep the raw request body (req.rawBody) beside the parsed
 *     one, for the Content-Digest of a signed UCP request (routes/ucp-checkout.ts).
 *   v1.6.0 — 2026-10-04 — appOriginSignIn() after CORS: the sign-in and registration routes refuse a
 *     request from an app (middleware/app-origin-sign-in.ts).
 *   v1.6.1 — 2026-10-10 — The same skip for the fixed wallet response addresses
 *     (/v1/docsign/wallet/response and POST /), for an access certificate naming an address.
 *   v1.6.0 — 2026-10-10 — The global form parser skips a wallet's signing response
 *     (/v1/docsign/wallet/:id/response), which carries a signed PDF and is parsed by its route.
 *   v1.5.0 — 2026-10-01 — apexPageRedirect() after robotsHeader(): the node's content pages asked
 *     for on an app or portfolio host answer 301 to the apex instead of a copy.
 *   v1.4.0 — 2026-09-30 — robotsHeader() is mounted here, ahead of the static files, instead of in
 *     routes-loader, so the X-Robots-Tag reaches every response.
 *   v1.3.0 — 2026-09-26 — Everything createServer starts runs as this node: the body is buildServer,
 *     run inside runAsNode(config.nodeId). Its timers, cron jobs, sweeps and the jobs it does not wait
 *     for answer for this node also in a process that serves more than one node, whichever node booted
 *     last. One node per process in production, so no answer there changes.
 *   v1.2.0 — 2026-09-26 — Every request runs as this node (runAsNode, utils/gaii.ts), so an identity
 *     is cut to an account name for the node that serves the request.
 *   v1.1.0 — 2026-09-08 — /v1/mcp is parsed at the large body limit like the file doors it fronts.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import express from 'express';
import compression from 'compression';
import type { AimeatConfig } from './config.js';
import type { StartSettingFallback } from './config/start-check.js';
import type { UnreadConfigFile } from './services/config/loader.js';
import type { Storage } from './storage/interface.js';
import { corsMiddleware } from './middleware/cors.js';
import { hasSession, optionalAuth } from './auth/middleware.js';
import { rateLimit } from './middleware/rate-limit.js';
import { idempotency } from './middleware/idempotency.js';
import { retryAfterHeader } from './middleware/retry-after.js';
import { deprecatedOperations } from './middleware/deprecated-operations.js';
import { inputJunkGuard } from './middleware/input-junk.js';
import { packedBodyLimit } from './middleware/packed-body-limit.js';
import { parseQuery } from './middleware/single-query.js';
import { openapiBodyGuard } from './middleware/openapi-body-guard.js';
import { cookieConsentMiddleware } from './middleware/cookie-consent.js';
import { requestIdMiddleware } from './middleware/request-id.js';
import { trailRecorder } from './middleware/trail-recorder.js';
import { refusalRecorder } from './middleware/refusal-recorder.js';
import { usageWatchRecorder } from './middleware/usage-watch-recorder.js';
import { usageWatchGuard } from './middleware/usage-watch-guard.js';
import { accountReadOnlyGuard } from './middleware/account-read-only-guard.js';
import { httpsSignInOnly } from './middleware/https-sign-in.js';
import { subdomainMiddleware } from './middleware/subdomain.js';
import { appDomainRedirect } from './middleware/app-domain-redirect.js';
import { pageHostOnly } from './middleware/page-host-only.js';
import { robotsHeader } from './middleware/robots-header.js';
import { apexPageRedirect } from './middleware/apex-page-redirect.js';
import { agentMeAliasMiddleware } from './middleware/agent-me-alias.js';
import { appOriginSignIn } from './middleware/app-origin-sign-in.js';
import { contentAccessGate } from './middleware/content-access-gate.js';
import { logger } from './utils/logger.js';
import { runAsNode } from './utils/gaii.js';
import { isThisMachineUrl } from './utils/blocked-ip.js';
import { TunnelManager } from './services/personal-node/personal-tunnel.js';
import { ConnectTunnelManager } from './services/connect-tunnel/manager.js';
import { RealtimeManager } from './services/realtime/manager.js';
import { Scheduler } from './services/scheduler.js';

// Bootstrap modules
import { setupStaticFiles } from './server-bootstrap/static-files.js';
import { initializeConfig } from './server-bootstrap/config-init.js';
import { initializeServices } from './server-bootstrap/service-init.js';
import { setupGuards } from './server-bootstrap/middleware-guards.js';
import { relayGate } from './middleware/relay-gate.js';
import { mountRoutes } from './server-bootstrap/routes-loader.js';
import { systemFaultReporter } from './middleware/system-fault.js';
import { hideInternalErrorText } from './middleware/internal-error-text.js';
import { notFoundHandler, errorHandler } from './middleware/fallback-handlers.js';
import { perfTraceMiddleware } from './services/telemetry/perf-trace.js';
import { markReady } from './services/node/lifecycle.js';
import { registerInProcessApp } from './services/request/injector.js';
import { PQ_SIGNATURE_HEADER } from './auth/pq-request.js';
import { REQUEST_SIGNATURE_HEADER } from './services/federation/network/member-request.js';
import { RELAY_HEADERS } from './services/federation/relay-claim.js';

export interface ServerResult {
  app: express.Express;
  tunnelManager: TunnelManager | null;
  connectTunnelManager: ConnectTunnelManager | null;
  realtimeManager: RealtimeManager | null;
  scheduler: Scheduler;
  storage: Storage;
}

/** Optional metadata from loadConfig() for accurate provenance tracking */
export interface ConfigSources {
  envKeys: string[];
  fileKeys: string[];
  cliKeys: string[];
  fileName: string | null;
  /** The config files the start could not read; given, their Security page entries open and close with them. */
  unreadFiles?: UnreadConfigFile[];
  /**
   * The settings whose value loadConfig() did not accept and ran the default for. Given: their
   * incidents are opened and the incidents of settings accepted now are closed. Absent: incidents
   * are left as they are.
   */
  settingFallbacks?: StartSettingFallback[];
}

/**
 * Build this node's server, and run everything the build starts as THIS node (runAsNode, utils/gaii.ts).
 *
 * A timer, a cron job, a sweep and a job the build starts and does not wait for each keep the node
 * they were started under, so localAccountName and localAccountOf answer for this node in its
 * watchdog, its scheduler, its retries and its sweeps. That holds also in a process that serves more
 * than one node, as the multi-node E2E suites do, whichever node booted last and was registered last.
 *
 * The node is set once, here, and not where each of those is started. They are started in more than a
 * dozen places across the bootstrap steps and the services, and one started later in a new place
 * would answer for the wrong node without anyone noticing. Three things run outside what this
 * reaches, and they name their node themselves: a request (see the first middleware of buildServer);
 * an event-bus listener, which runs as whoever emitted the event (routes/sse.ts, process-buffers.ts,
 * background-jobs.ts, services/connect-tunnel/manager.ts); and a WebSocket upgrade and each handler of an
 * open socket that reaches storage or an identity (index-start.ts, and the connect-tunnel,
 * personal-tunnel and realtime-manager services).
 *
 * A production process serves one node, and that node is also the one registered at boot, so no
 * answer changes there.
 */
export async function createServer(config: AimeatConfig, configSources?: ConfigSources): Promise<ServerResult> {
  return runAsNode(config.nodeId, () => buildServer(config, configSources));
}

async function buildServer(config: AimeatConfig, configSources?: ConfigSources): Promise<ServerResult> {
  const app = express();
  // A count in the query (limit, offset, page, days) that no list and no date holds is read as the largest one.
  app.set('query parser', parseQuery);
  // The node's requests to itself (aimeat_invoke, the capability invoke, the connector tunnel's
  // forward) reach this app in process, with no socket (services/request/injector.ts).
  registerInProcessApp(config.port, app);

  // Per-request storage profiler (opt-in: config.perfTrace + ?trace=1). Outermost so its wall-clock
  // spans the whole pipeline; a no-op middleware when disabled. See services/telemetry/perf-trace.ts.
  app.use(perfTraceMiddleware(config.perfTrace));

  // Every request runs as THIS node, so localAccountName and localAccountOf (utils/gaii.ts) cut this
  // node's identities and keep every other node's whole, also in a process that serves more than one
  // node. Before everything else the request meets, so that every middleware and route after it, and
  // whatever they schedule, is inside it. createServer's runAsNode does not reach a request: the
  // server listens after createServer returns, so a request arrives as no node until this line.
  app.use((_req, _res, next) => runAsNode(config.nodeId, () => next()));

  // SECURITY: Trust proxy configuration for correct IP detection behind reverse proxies. From the
  // config (security.trust_proxy), which shows it on the admin Config tab; it is a fact about the
  // deployment, so it is set in the environment and read at start.
  const trustProxy = config.trustProxy;
  if (trustProxy === 'true') {
    // SECURITY: `true` trusts the X-Forwarded-For header from ANY upstream, so a
    // direct client can spoof its source IP and defeat per-IP rate limiting. Only
    // safe when every request is guaranteed to pass through a trusted proxy that
    // overwrites XFF. Prefer a hop count (e.g. AIMEAT_TRUST_PROXY=1) or a subnet.
    app.set('trust proxy', true);
    logger.warn('AIMEAT_TRUST_PROXY=true trusts X-Forwarded-For from any upstream — source IPs are spoofable unless a trusted proxy always overwrites XFF. Prefer a hop count (e.g. "1") or a CIDR.');
  } else if (trustProxy) {
    app.set('trust proxy', trustProxy);
  } else if (config.baseUrl && !isThisMachineUrl(config.baseUrl)) {
    app.set('trust proxy', 'loopback');
  }

  // Compress all responses (gzip/deflate based on Accept-Encoding).
  // EXCEPTION: never compress Server-Sent Event streams. The compression
  // middleware buffers the response body, so the per-event `data:` chunks the
  // SSE route writes would be held in the buffer and never flushed to the
  // client — the connection opens but no events ever arrive, silently killing
  // all live updates (memory tab, agent task event logs, etc.). Skipping
  // text/event-stream lets those writes pass straight through.
  app.use(compression({
    // Memory audit 2026-08-17: each compressed response allocates a native zlib context
    // (~256 kB at defaults) that fragments glibc's malloc arenas under sustained traffic
    // and never returns to the OS. Small responses gain nothing from compression, so the
    // threshold skips them entirely, and memLevel 7 halves the per-context window cost
    // for a compression-ratio difference that is noise on JSON.
    threshold: 4096,
    memLevel: 7,
    filter: (req, res) => {
      if (res.getHeader('Content-Type') === 'text/event-stream') return false;
      return compression.filter(req, res);
    },
  }));

  // PSP webhooks need the RAW body: the Stripe signature is an HMAC over the exact bytes,
  // and a parse-then-restringify loses them. express.raw marks the body consumed, so the
  // JSON parser below skips these paths.
  app.use('/v1/commerce/webhooks', express.raw({ type: '*/*', limit: '1mb' }));

  // Global body parsing middleware (skip for presigned upload — it reads raw body)
  app.use((req, res, next) => {
    if (req.path.startsWith('/v1/upload/')) return next();
    // /v1/storage accepts base64-encoded files in JSON; sized at the same envelope
    // as apps/extensions/cortex so it can carry files up to storageMaxFileSizeMb
    // without 413s. (Raw-body and chunked paths are unaffected by this limit.)
    // /v1/memory/files is the SAME file-upload surface as /v1/storage (it is what the profile's
    // Files tab posts to) and was missing from this list, so an inline upload there was capped at
    // jsonBodyLimitMb — 5 MB of JSON, about 3.7 MB of actual file, no matter what the operator set
    // quota.storage_max_file_size_mb to. Prefer `mode: 'presigned'`, which skips parsing entirely.
    // /v1/mcp carries the same inline files (aimeat_app_publish, aimeat_extension_install,
    // aimeat_datapackage_publish with its 8 MB one-call cap) and was parsed at the small limit, so
    // the tools' own caps and the advice they carry were unreachable: express answered 413 first
    // (2026-09-08, e2e-mcp-dm-datapackage and e2e-mcp-extensions-apps).
    // /v1/ai/image takes reference pictures as data: URLs, which the small limit answered with 413 after
    // two or three pages; stored pictures by key are read on the node and count only against
    // IMAGE_INPUT_LIMITS (services/ai-inputs/call-files.ts).
    // /v1/secret-shares carries a secret file inline (up to security.secret_share_max_bytes, 25 MB at most).
    // /v1/ai/transcribe takes inline audio up to its own 8 MB cap (routes/ai.ts), whose 400
    // AUDIO_TOO_LARGE names the storage upload instead; at the small limit express answered 413 first
    // (E2E audit M069, 2026-11-15).
    const needsLargeBody = req.path.startsWith('/v1/secret-shares') || req.path.startsWith('/v1/apps') || req.path.startsWith('/v1/extensions') || req.path.startsWith('/v1/cortex') || req.path.startsWith('/v1/storage') || req.path.startsWith('/v1/memory/files') || req.path.startsWith('/v1/mcp') || req.path === '/v1/ai/image' || req.path === '/v1/ai/transcribe';
    // POST /v1/mcp/register (open client registration) carries a name and a few addresses, and needs
    // no credential: it is parsed at 64 kB, not at the /v1/mcp file-call size (secaudit2026oct22).
    const limit = packedBodyLimit(req.headers, req.path === '/v1/mcp/register' ? 64 * 1024
      // A report names each of AIMEAT's own tools twice at most.
      : req.path === '/v1/releases/check' ? 128 * 1024
      : (needsLargeBody ? config.jsonBodyLimitLargeMb : config.jsonBodyLimitMb) * 1024 * 1024);
    // A UCP request may be signed (RFC 9421), and its Content-Digest is over the exact bytes, so the
    // UCP paths keep the raw body beside the parsed one (routes/ucp-checkout.ts). So does a request
    // from another node that carries an ML-DSA-65 signature, a network member's signature of its whole
    // request, or a relay claim, which cover the exact bytes (auth/pq-request.ts,
    // services/federation/network/member-request.ts, services/federation/relay-claim.ts body_sha256).
    const keepRaw = req.path.startsWith('/ucp/') || typeof req.headers[PQ_SIGNATURE_HEADER] === 'string' || typeof req.headers[REQUEST_SIGNATURE_HEADER] === 'string'
      || typeof req.headers[RELAY_HEADERS.claim] === 'string'
      ? (r: express.Request, _res: express.Response, buf: Buffer) => { (r as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf); }
      : undefined;
    express.json({ limit, ...(keepRaw ? { verify: keepRaw as never } : {}) })(req, res, next);
  });
  app.use((req, res, next) => {
    // A wallet posts the signed PDF as a form, larger than 1 MB; routes/docsign-wallet.ts parses
    // its response paths at the signing size limit. POST / is one of them: a wallet access
    // certificate naming the bare origin makes the wallet answer there, and nothing else posts to /.
    const walletResponse = /^\/v1\/docsign\/wallet\/([^/]+\/)?response$/.test(req.path) || (req.method === 'POST' && req.path === '/');
    if (req.path.startsWith('/v1/upload/') || walletResponse) return next();
    express.urlencoded({ extended: false, limit: '1mb' })(req, res, next);
  });
  app.use(express.text({ limit: '1mb', type: ['text/yaml', 'application/x-yaml'] }));

  // Subdomain resolution — sets req.subdomain / req.appOrigin / req.portfolioOrigin from nginx's
  // X-Subdomain header (hostname fallback for dev). It runs BEFORE static serving because "which
  // host is this?" has to be answerable before anything decides what to send: express.static was
  // serving public/robots.txt on every app origin, so an app's crawl policy was the node's, ending
  // in a Sitemap: line naming a different host. The middleware only sets request properties, so
  // running it earlier changes nothing else. Serving still happens in subdomainServeRouter.
  app.use(subdomainMiddleware(config));
  // An app's other own addresses send the visitor to its primary one, when its owner chose so.
  app.use(appDomainRedirect());
  // The page host answers the page frame (/p/…) and nothing else, before the static files can.
  app.use(pageHostOnly(config));

  // X-Robots-Tag on every response: noindex for what is not a content page, and for everything
  // while discovery is switched off. After subdomainMiddleware, because an app or portfolio origin
  // decides its own pages; before the static files, because llms.txt, AGENTS.md and the stylesheets
  // are served there, and from routes-loader (where it stood until 2026-09-30) it never reached them.
  app.use(robotsHeader(config));

  // One address per content page: the node's own pages asked for on an app or portfolio host go to
  // the apex with a 301, instead of answering there as a copy (2026-10-01). Before the static files
  // and the routes, for the same reason as the header above.
  app.use(apexPageRedirect(config));

  // Static file serving (public, locales, PWA)
  setupStaticFiles(app, config);

  // Cookie consent banner injection (opt-in for service builders)
  app.use(cookieConsentMiddleware(config));

  // CORS — per-entity origin resolution (defaults to config.corsAllowedOrigins)
  // Uses lazy storage getter — storage is initialized later but available before first request
  let storageForCors: Storage | null = null;

  // Request ID — assigns a unique ID to every request (uses X-Request-Id if present)
  app.use(requestIdMiddleware());

  // A 429 RATE_LIMITED says when to try again (Retry-After), whichever service counted the limit, and an
  // operation the contract marks deprecated says so. Before every middleware that can answer.
  app.use(retryAfterHeader());
  app.use(deprecatedOperations());

  // Every 401 and 403 reaches the refusal log, whichever code path answered it (QA audit S1-02,
  // E2-07). Before optionalAuth, so a refusal that middleware answers is seen as well.
  app.use(refusalRecorder());

  // The 404 and 429 answers to the usage watch (services/usage-watch/watch.ts), which no other record
  // keeps. Before optionalAuth and every limiter, so a 429 any of them answers is seen; the caller is
  // read when the response finishes, after optionalAuth set it. Nothing while the watch is off.
  app.use(usageWatchRecorder(config.nodeId));

  // On an https node a sign-in that arrives over plain http is refused before its route reads
  // anything (middleware/https-sign-in.ts). After the refusal recorder, so the refusal is logged.
  app.use(httpsSignInOnly(config));

  // optionalAuth() runs before CORS so req.auth is available for per-entity origin resolution.
  // A credential it refuses is answered there, before the limiters below, so its refusals are
  // counted per address at the global rate a caller without a credential gets (secaudit2026oct22).
  app.use(optionalAuth({
    refusedLimiter: rateLimit(() => ({ ...config.rateLimits.global, keyBy: 'ip' }), config.rateLimits.roleMultipliers),
  }));

  // Every authenticated REST change is a line in the place's trail (middleware/trail-recorder.ts).
  // After optionalAuth, so the line names the caller; it is written when the response finishes.
  app.use(trailRecorder(config, () => storageForCors));

  // The usage watch's steps that hold now (middleware/usage-watch-guard.ts): a blocked network, a
  // slowed caller, an account limited to reading. After optionalAuth, so a signed-in person is told
  // apart from an unsigned request; after the trail recorder, so a refused write is in the trail.
  app.use(usageWatchGuard(config.nodeId));

  // An account the operator keeps read only writes nothing (middleware/account-read-only-guard.ts). After the
  // trail recorder, so a refused write is in the trail.
  app.use(accountReadOnlyGuard(config.nodeId, () => storageForCors));

  // Rewrite /v1/agents/me/... to /v1/agents/{agentName}/... when the caller is an
  // agent. The handbook tells agents to use "/me/" everywhere; this middleware
  // makes that promise true for all routes (handbook itself is excluded).
  app.use(agentMeAliasMiddleware());

  // CORS after auth — can look up GHII-level origins for authenticated requests.
  // OPTIONS preflights bypass rate limiting since CORS responds with 204.
  app.use(corsMiddleware(config, () => storageForCors));

  // An app does not sign people in: the sign-in and registration routes refuse a request from an
  // app host, an app Origin or the isolated frame. After CORS, so the app can read the refusal.
  app.use(appOriginSignIn(config));

  // A node set to show its content to its own signed-in accounts only refuses everybody else here,
  // deny by default (middleware/content-access-gate.ts). After CORS, so a refused app can read why.
  app.use(contentAccessGate(config, () => storageForCors));

  // Rate limiting — global (with role multipliers)
  app.use(rateLimit(config.rateLimits.global, config.rateLimits.roleMultipliers));

  // Per-tier rate limits. A limiter given an area also counts the MCP tools of that area, in the same
  // store and on the same principal (mcp/area-rate-limit.ts): an act counts once against one limit,
  // whichever surface it comes through (coherence C-7).
  app.use('/v1/auth', rateLimit(config.rateLimits.auth, config.rateLimits.roleMultipliers));
  app.use('/v1/work', rateLimit(config.rateLimits.work, config.rateLimits.roleMultipliers, 'work'));
  app.use('/v1/memory', rateLimit(config.rateLimits.memory, config.rateLimits.roleMultipliers, 'memory'));
  app.use('/v1/boards', rateLimit(config.rateLimits.boards, config.rateLimits.roleMultipliers, 'boards'));

  // Per-endpoint rate limits (configurable, fall back to global)
  app.use('/v1/auth/challenge', rateLimit(config.rateLimits.authChallenge, config.rateLimits.roleMultipliers));
  app.use('/v1/owners', rateLimit(config.rateLimits.owners, config.rateLimits.roleMultipliers));
  app.use('/v1/ghii', rateLimit(config.rateLimits.ghii, config.rateLimits.roleMultipliers));
  app.use('/v1/flags', rateLimit(config.rateLimits.flags, config.rateLimits.roleMultipliers, 'flags'));
  app.use('/v1/appeals', rateLimit(config.rateLimits.appeals, config.rateLimits.roleMultipliers, 'appeals'));
  app.use('/v1/admin/setup', rateLimit(config.rateLimits.adminSetup, config.rateLimits.roleMultipliers));
  app.use('/v1/federation/peer/introduce', rateLimit(config.rateLimits.federation, config.rateLimits.roleMultipliers));
  app.use('/v1/catalogue', rateLimit(config.rateLimits.catalogue, config.rateLimits.roleMultipliers, 'catalogue'));

  // A NUL or a lone surrogate anywhere in the body, the query or the path is refused before any route
  // runs: no storage keeps either as sent (middleware/input-junk.ts). After the rate limits, so a
  // flood of junk still counts against them.
  app.use(inputJunkGuard(config.nodeId));

  // The JSON body of a route openapi.yaml gives a body schema is compared with that schema. The
  // setting security.request_body_check, read on every request, decides what a mismatch gets: enforce
  // (the default) answers it 400 on every route but the exempt ones of data/openapi-body-modes.ts;
  // observe logs and counts it and the request goes on unchanged (middleware/openapi-body-guard.ts).
  // After the junk guard, so the body it reads is one the node keeps as sent. After optionalAuth(),
  // whose reading of the session it takes: an enforced route refuses a body only from a caller with
  // a session. The refusal runs just before the route's handler, after the route's own middleware,
  // so a caller the route refuses (sign-in, role, scope, rate limit) gets that answer.
  app.use(openapiBodyGuard(config.nodeId, { hasSession, mode: () => config.requestBodyCheck }));

  // Idempotency-Key support for POST/PUT
  app.use(idempotency(config.nodeId));

  // ── Storage & Config Initialization ──
  const { storage, provenance, consulService } = await initializeConfig(config, configSources);

  // Wire storage into CORS middleware (lazy reference, now populated)
  storageForCors = storage;

  // When a response says the NODE broke, tell whoever runs the node — the user is never asked to
  // describe it. It wraps res.json, so it must be mounted before any route can answer, and it reads
  // the ENVELOPE rather than the status code: a 500 carrying a caller-error code is not a fault, and
  // a fault answered with a 200 still is one. services/schedule/system-fault-report.ts decides what counts.
  app.use(systemFaultReporter(config, storage));
  // Mounted AFTER the fault reporter, so its res.json wrapper runs first: the exception text of a
  // 500 goes to the log, and both the caller and the fault report get the sentence instead.
  app.use(hideInternalErrorText());

  // ── Service Initialization ──
  const services = await initializeServices(config, storage);

  // ── Middleware Guards (maintenance, relay/mirror, first-run wizard) ──
  const invalidateHasOwnersCache = () => { /* no-op initially */ };
  const guards = setupGuards(app, config, storage,
    services.maintenance,
    invalidateHasOwnersCache,
  );

  // ── The receiving half of relay control ──
  // Mounted here, after the peer list exists and before any route: a relayed request targets an
  // arbitrary path, so there is no one route this could hang on. It is after the rate limiter on
  // purpose — a signature verification is work, and work done before the limiter is work an
  // unlimited caller can spend for you. Traffic carrying no relay header is passed on untouched.
  app.use(relayGate(config, storage, services.peers));

  // ── Route Mounting ──
  const { realtimeManager } = await mountRoutes(app, config, storage, {
    rejectForRelay: guards.rejectForRelay,
    mirrorReadOnly: guards.mirrorReadOnly,
    maintenanceState: services.maintenance,
    provenance,
    consulService,
    directoryService: services.directoryService,
    peers: services.peers,
    networkDirectory: services.networkDirectory,
    tunnelManager: services.tunnelManager,
    mailboxNotificationService: services.mailboxNotificationService,
    scheduler: services.scheduler,
    workflowEngine: services.workflowEngine,
    aiJobService: services.aiJobService,
    invalidateHasOwnersCache: guards.invalidateHasOwnersCache,
  });

  // The 404 handler (JSON for a client, the not-found page for a browser's navigation) and the
  // global error handler, both built with the shared error() envelope (middleware/fallback-handlers.ts).
  app.use(notFoundHandler(config));
  app.use(errorHandler(config.nodeId));

  // The boot is done: GET /v1/health/ready answers 200 from here until a stop marks the process draining.
  markReady();

  return {
    app,
    tunnelManager: services.tunnelManager,
    connectTunnelManager: services.connectTunnelManager,
    realtimeManager,
    scheduler: services.scheduler,
    storage,
  };
}
