/**
 * @file src/middleware/request-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Express middleware that assigns a request ID to every HTTP request (honoring an
 *   incoming X-Request-Id header of a bounded, safe shape for tracing) and runs the handler chain
 *   inside an AsyncLocalStorage context so all log entries carry the requestId and the caller.
 *
 *   ONE ID PER REQUEST. The same id is the X-Request-Id response header, the `request_id` of every
 *   envelope the request answers with (middleware/envelope.ts reads it through currentRequestId())
 *   and the `requestId` of every log line written while it runs. Until 2026-10-16 the envelope drew
 *   a second random id, so an id a person copied from a 403 body was on no log line (QA audit
 *   E1-05, F5-09).
 *
 *   THE CALLER IS READ WHEN A LINE IS WRITTEN. `gaii` is a getter over `req.auth`, because the
 *   context opens before optionalAuth and requireAuth set it: a value copied here was always
 *   undefined (QA audit E1-05, E3-07).
 *
 * @structure
 *   - Express.Request.requestId augmentation: types the per-request id
 *   - acceptedRequestId(header): the client's id when it has a safe shape, else undefined
 *   - requestIdMiddleware(): sets/generates the id, echoes the header, opens the log context
 *
 * @version-history
 *   2026-12-23 — The context carries appGrant, a getter over req.auth: the app grant of the request
 *     (security review portion 38). And route, the method and route pattern of the request.
 *   2026-12-17 — The context carries client, a getter over the request's address and user agent, which
 *     the usage watch reads when a call made in the request is recorded (services/usage-watch/internal/events.ts).
 *   2026-12-15 — credentialIds carries the MCP OAuth grant id (`mcp_grant`) too (F-fedea8f2e4).
 *   2026-12-13 — The context carries credentialIds, a getter over req.auth like `gaii`: the session,
 *     app grant and personal access token ids a presigned upload URL minted in the request carries
 *     (services/upload/token.ts; f-portionm2-presign-after-revoke).
 *   2026-12-03 — The context carries signedRequest(): the request as a node-to-node check reads it,
 *     for the ML-DSA-65 request signature (services/signed-node-request.ts, auth/pq-request.ts).
 *   2026-11-04 — The context carries the request's scope (utils/request-context.ts RequestScope): open
 *     while the request is answered, closed when the response finishes or the connection closes. The
 *     request memo and the request-path statement limit read it (codebase analysis 2026-11-03, items
 *     C2 and C8).
 *   2026-10-16 — One id for header, envelope and log (generateRequestId when the client sends none
 *     or one of an unsafe shape); the caller is read from req.auth when a line is written (QA audit
 *     E1-05, F5-09, E3-07).
 *   v1.1.0 — 2026-10-12 — The context carries setHeader, so a service that accepts a deprecated form
 *     names it on this response (services/telemetry/deprecation.ts, Core 2026-11 HTTP-07).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { Request, Response, NextFunction } from 'express';
import { requestContext } from '../utils/request-context.js';
import type { RequestContext, RequestScope, SignedRequestView } from '../utils/request-context.js';
import { generateRequestId } from '../utils/tracking-code.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

/**
 * The shape a client-supplied id must have to be used: letters, digits and `. _ : -`, 1 to 128
 * characters, starting with a letter or digit. An empty header, a list of ids or text with spaces
 * or control characters gets a node-made id instead, so a client cannot blank the id its requests
 * are logged under or write arbitrary text into every line.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function acceptedRequestId(header: unknown): string | undefined {
  return typeof header === 'string' && SAFE_REQUEST_ID.test(header) ? header : undefined;
}

/**
 * Assigns one request ID to every HTTP request: the incoming X-Request-Id when it has a safe shape,
 * a node-made `req-…` id otherwise. Wraps the downstream handler chain in an AsyncLocalStorage
 * context so that every Winston log entry includes the requestId and the caller.
 */
export function requestIdMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    const requestId = acceptedRequestId(req.headers['x-request-id']) ?? generateRequestId();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const ctx: RequestContext = {
      requestId,
      // Read per line: req.auth is set after this middleware, by optionalAuth or requireAuth.
      get gaii() { return req.auth?.sub; },
      // Read when a credential is minted in the request, for the same reason (services/upload/token.ts).
      get credentialIds() {
        const a = req.auth;
        return a ? { sessionId: a.sessionId, app_grant: a.app_grant, pat: a.pat, mcp_grant: a.mcp_grant } : undefined;
      },
      // Read when a statement about content is made (services/ai-provenance/provenance-rights.ts).
      get appGrant() {
        const a = req.auth;
        return a?.roles?.includes('app') ? { owner: a.owner, scopes: a.scopes ?? [], ...(a.app ? { app: a.app } : {}) } : undefined;
      },
      // A Link header may already carry other relations (discoveryLinkHeaders), so Link is appended.
      setHeader: (name, value) => {
        if (res.headersSent) return;
        if (name.toLowerCase() === 'link') res.append('Link', value);
        else res.setHeader(name, value);
      },
      // Read when a node-to-node check runs, after the body was parsed (services/signed-node-request.ts).
      signedRequest: () => req as unknown as SignedRequestView,
      // Read when the usage watch is told of a call made in this request (services/usage-watch/internal/events.ts).
      get client() {
        return { ip: req.ip ?? req.socket?.remoteAddress ?? '', ua: String(req.headers['user-agent'] ?? '').slice(0, 200) };
      },
      // Read when an act is noted for the owner's feed (services/ai-standing/use.ts), after routing.
      get route() {
        return `${req.method} ${req.baseUrl ?? ''}${typeof req.route?.path === 'string' ? req.route.path : req.path ?? ''}`;
      },
    };

    // The request's life: open now, closed once the answer is sent or the client went away. The memo
    // goes with it, so work the request left running reads storage itself (services/request/memo.ts).
    const scope: RequestScope = { open: true };
    ctx.scope = scope;
    const close = () => { scope.open = false; scope.memo = undefined; };
    res.once('finish', close);
    res.once('close', close);

    requestContext.run(ctx, () => next());
  };
}
