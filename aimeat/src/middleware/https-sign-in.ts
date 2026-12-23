/**
 * @file src/middleware/https-sign-in.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node whose base URL is https, a sign-in that arrives over plain http is refused with
 *   403 HTTPS_REQUIRED and the https address to use (Jouni, 2026-12-15; security audit lead u008).
 *
 *   WHY. A node whose base URL is https can still answer plain http: a port it listens on for all
 *   interfaces, or a proxy that does not say the request came over https. A sign-in answered there set
 *   the refresh cookie under the old name `aimeat_rt` with a token that carries no `__Host-` mark
 *   (services/owner/session.ts newRefreshToken), and a same-site app origin can write such a cookie
 *   for the node's own name: inside the old name's migration window the node read it, and a signed-out
 *   visitor was signed in to the account of whoever planted it.
 *
 *   PLAIN HTTP is a request that is not https (cookieSecure: the socket's TLS, or X-Forwarded-Proto
 *   https from the proxy), and that did not come from the node's own machine (arrivedFromNodeMachine:
 *   a loopback socket, no forwarding header, a loopback Host). A local node (base URL http) is never
 *   refused, and neither is an https request, a request through a proxy that says https, or loopback.
 *
 *   WHAT IS REFUSED: every route that sets the refresh cookie, listed once in SIGN_IN_PATHS. The
 *   password, federated, two-step, passkey, identity-provider and SAML sign-ins are all under
 *   /v1/ghii/login; the emailed link sets it when it is pressed and after its second-factor code; an
 *   accepted invitation that makes an account sets it; and the refresh sets a new one on every
 *   rotation, which would otherwise turn an https token into an unmarked one. The refusal runs before
 *   the route reads anything, so a password, a code or a link is never checked or spent for an answer
 *   the node refuses. setRefreshCookie asks the same question as a backstop for a route missing here.
 * @structure plainHttpSignInRefusal(req, config) · SIGN_IN_PATHS · isSignInPath(path) · httpsSignInOnly(config)
 * @usage app.use(httpsSignInOnly(config));   // before the routes
 * @version-history
 *   2026-12-23 — Asks arrivedFromNodeMachine, the transport half of fromNodeMachine, which now also
 *     reads which page sent the request; the answer here is unchanged (security review portion 45,
 *     F-08237601af).
 *   2026-12-15 — Initial (security audit lead u008, the old refresh cookie name).
 */
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import { cookieSecure } from '../utils/cookies.js';
import { arrivedFromNodeMachine } from '../auth/loopback-pass.js';
import { error } from './envelope.js';

/** The refusal of a sign-in over plain http. */
export interface HttpsSignInRefusal { status: 403; code: 'HTTPS_REQUIRED'; message: string }

/** The request fields the question reads. */
type SignInRequest = Parameters<typeof cookieSecure>[0] & Parameters<typeof arrivedFromNodeMachine>[0];

/**
 * Why this request may not get a sign-in session here, or null when it may: the base URL is https and
 * the request came over plain http, not through a proxy that says https and not from this machine.
 */
export function plainHttpSignInRefusal(req: SignInRequest, config: Pick<AimeatConfig, 'baseUrl'>): HttpsSignInRefusal | null {
  const base = (config.baseUrl ?? '').trim();
  if (!/^https:\/\//i.test(base)) return null;
  if (cookieSecure(req) || arrivedFromNodeMachine(req)) return null;
  const origin = /^https:\/\/[^/?#]+/i.exec(base)?.[0] ?? base;
  return {
    status: 403, code: 'HTTPS_REQUIRED',
    message: `Sign-in works here only over https. Open ${origin} and sign in there.`,
  };
}

/** The routes that set the refresh cookie, by path. Every method of each is refused over plain http. */
export const SIGN_IN_PATHS: readonly RegExp[] = [
  /^\/v1\/ghii\/login(?:\/|$)/,
  /^\/v1\/ghii\/magic-link\/open\/?$/,
  /^\/v1\/ghii\/magic-link\/second-factor\/?$/,
  /^\/v1\/invitations\/[^/]+\/accept\/?$/,
  /^\/v1\/auth\/refresh\/?$/,
];

/** Whether `path` is one of SIGN_IN_PATHS. */
export function isSignInPath(path: string): boolean {
  return SIGN_IN_PATHS.some(p => p.test(path));
}

/** The middleware: 403 HTTPS_REQUIRED for a sign-in path over plain http on an https node. */
export function httpsSignInOnly(config: Pick<AimeatConfig, 'baseUrl' | 'nodeId'>): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isSignInPath(req.path)) { next(); return; }
    const refusal = plainHttpSignInRefusal(req, config);
    if (!refusal) { next(); return; }
    res.status(refusal.status).json(error(config.nodeId, refusal.code, refusal.message));
  };
}
