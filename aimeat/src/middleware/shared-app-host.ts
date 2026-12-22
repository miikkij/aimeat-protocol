/**
 * @file src/middleware/shared-app-host.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description No document runs with the shared app host's own origin but the node's page that holds an app
 *   in a frame (security review portion 30).
 *
 *   WHY. The bare app host (`apps.<apex>`, no label) serves every app that has no address of its own. The
 *   page around such an app (src/static/app-frame.js) has that origin: it keeps the app's data, takes the
 *   sign-in window's code and holds the grant. Any other script with that origin would read all of it,
 *   whichever route sent it: a draft through GET /v1/apps/:owner/:filename did.
 *
 *   HOW. One rule for every route, applied when the response's headers are written, so a route that sets a
 *   policy of its own, and a route added later, is held too. A response that a browser could run as a
 *   document gets a Content-Security-Policy `sandbox` directive without allow-same-origin, and nosniff.
 *   Pictures, sound, video, PDF and plain text run no script and go out as they are
 *   (utils/file-download-headers.ts isInlineSafeFileType). The frame page is the one exception, and only
 *   its own sender names it (markFramePage, routes/apps/inline-frame.ts).
 *
 *   A SERVICE WORKER is a script a browser keeps for an address, and it can answer that address with a page
 *   of its own that no server policy covers. No document here may register one now. A worker some page
 *   registered here before gets a script that unregisters it when the browser asks for its update; the
 *   node's own two (server-bootstrap/static-files.ts) are served as before.
 * @structure markFramePage(res) · holdSharedAppHost(req, res) → boolean
 * @usage if (holdSharedAppHost(req, res)) return;   // middleware/subdomain.ts, on the bare app host
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import type { Request, Response } from 'express';
import { APP_FRAME_SANDBOX } from '../utils/app-csp.js';
import { isInlineSafeFileType } from '../utils/file-download-headers.js';

const CSP = 'Content-Security-Policy';
const SANDBOX = `sandbox ${APP_FRAME_SANDBOX.join(' ')}`;

/** The node's own workers on an app origin. */
const NODE_WORKER = /^\/sw(-offline)?\.js$/;

/** A worker that takes the place of the one the browser holds and ends the registration. */
const END_WORKER = "self.addEventListener('install',function(){self.skipWaiting()});"
  + "self.addEventListener('activate',function(e){e.waitUntil(self.registration.unregister())});";

/** This response is the node's page that holds an app in a frame: it keeps the shared host's own origin. */
export function markFramePage(res: Response): void {
  res.locals.sharedFramePage = true;
}

/** A policy that already gives its document an opaque origin. Its own tokens stay: they may allow less. */
function isOpaque(policy: string): boolean {
  const sandbox = policy.split(';').map(d => d.trim().toLowerCase().split(/\s+/)).find(d => d[0] === 'sandbox');
  return !!sandbox && !sandbox.includes('allow-same-origin');
}

/** Put the headers argument of a writeHead call on the response, so there is one place to read and write them. */
function takeHeaders(res: Response, args: unknown[]): unknown[] {
  return args.filter((a) => {
    if (!a || typeof a !== 'object') return true;
    // Node takes an object, or a flat list of names and values.
    const pairs = Array.isArray(a) ? Array.from({ length: a.length / 2 }, (_, i) => [a[i * 2], a[i * 2 + 1]]) : Object.entries(a);
    for (const [name, value] of pairs) res.setHeader(String(name), value as string);
    return false;
  });
}

/**
 * Hold one response of the shared app host to the rule in this file's header. True when the request was
 * answered here (a stale service worker).
 */
export function holdSharedAppHost(req: Request, res: Response): boolean {
  if (req.headers['service-worker'] === 'script' && !NODE_WORKER.test(req.path)) {
    res.setHeader('Cache-Control', 'no-store');
    res.type('application/javascript').send(END_WORKER);
    return true;
  }
  // A 304 carries no type, so a document load asks for the whole answer and its type decides below.
  if (/^(document|iframe|frame)$/i.test(String(req.headers['sec-fetch-dest'] ?? ''))) {
    delete req.headers['if-none-match'];
    delete req.headers['if-modified-since'];
  }
  const writeHead = res.writeHead;
  res.writeHead = function (this: Response, ...args: unknown[]) {
    if (res.headersSent) return (writeHead as (...a: unknown[]) => Response).apply(this, args);
    const rest = takeHeaders(res, args);
    if (!res.locals.sharedFramePage && !isInlineSafeFileType(String(res.getHeader('Content-Type') ?? ''))) {
      const set = res.getHeader(CSP);
      const policies = (Array.isArray(set) ? set : set === undefined ? [] : [String(set)]).map(String);
      // A browser enforces every policy it gets, so the route's own stays as it is.
      if (!policies.some(isOpaque)) res.setHeader(CSP, [SANDBOX, ...policies]);
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
    return (writeHead as (...a: unknown[]) => Response).apply(this, rest);
  } as Response['writeHead'];
  return false;
}
