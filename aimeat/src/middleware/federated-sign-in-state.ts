/**
 * @file src/middleware/federated-sign-in-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Did this browser start the federated sign-in that comes back to it (security review
 *   portion 55)? The home node's answer is an address anybody who holds it can open, so a browser
 *   that opened it is no proof that the person in front of it asked to sign in, and the session it
 *   opens is the one of whoever signed in at the home node.
 *
 *   THE STATE. GET /v1/ghii/login/federated/start, asked by a page of this node, keeps a random value
 *   in this browser (an httpOnly, SameSite=Lax cookie; over https the `__Host-` one, which a page of
 *   another host cannot write) and puts the same value on the return path as `fed_state`. The home
 *   node hands the return path on as it got it, so a home node on an older release takes part with no
 *   change. The page posts the value, and the cookie is removed when it matches.
 *
 *   THE PRESS. A sign-in that began at the home node, or whose start came from another site, a
 *   message or a bookmark, has no state. The page then names the account and the home node and posts
 *   `confirmed: true` after the person's press (sdk-libs/auth/modal-federated-return.js).
 *
 *   A REQUEST THAT IS NO BROWSER'S. A browser sends Origin on every POST, and page script cannot
 *   change it. An API client that signed in on its home node sends neither Origin nor
 *   Sec-Fetch-Site, holds the attestation itself, and is not asked for either.
 * @structure withSignInState(req, res, back) · signInStartedHere(config)
 * @usage const back = withSignInState(req, res, safeRedirectPath(req.query.back));
 *        router.post('/v1/ghii/login/federated', validateBody(…), signInStartedHere(config), …);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { randomBytes } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import { error } from './envelope.js';
import { browserCanBind, clearRoundBinding, readRoundBinding, setRoundBinding } from './oauth-round-cookie.js';
import { cookieSecure } from '../utils/cookies.js';
import { withQueryParam } from '../utils/same-origin-path.js';

/** The query parameter on the return path that carries the state (read by auth/auth-error.js). */
const STATE_PARAM = 'fed_state';
/** The one route that reads the cookie. */
const COOKIE_PATH = '/v1/ghii/login/federated';
/** Long enough to sign in at the home node with a second factor and to allow this node there. */
const STATE_TTL_MS = 30 * 60 * 1000;
/** The longest return path a home node takes (routes/federation-auth.ts AttestBody). */
const MAX_BACK = 512;

/**
 * The return path with this browser's one-time state on it, the cookie set. `back` unchanged when the
 * start is not a page of this node (the return then asks for the press), or when the state would make
 * the path longer than a home node takes.
 */
export function withSignInState(req: Request, res: Response, back: string): string {
  if (!browserCanBind(req, true)) return back;
  const state = randomBytes(16).toString('base64url');
  const carrying = withQueryParam(back, STATE_PARAM, state);
  if (carrying.length > MAX_BACK) return back;
  setRoundBinding(req, res, state, COOKIE_PATH, STATE_TTL_MS, state, 'lax', cookieSecure(req));
  return carrying;
}

/** True when this browser holds the cookie of `state`; the cookie is removed, so it holds once. */
function takeState(req: Request, res: Response, state: string): boolean {
  const host = cookieSecure(req);
  if (readRoundBinding(req, state, host) !== state) return false;
  clearRoundBinding(req, res, state, COOKIE_PATH, 'lax', host);
  return true;
}

/** Whether a browser made this request: it sets these headers itself, and page script cannot remove them. */
function fromBrowser(req: Request): boolean {
  return typeof req.headers.origin === 'string' || typeof req.headers['sec-fetch-site'] === 'string';
}

/**
 * Refuses a browser's POST of an attestation that this browser did not ask for and the person did not
 * confirm: 409 SIGN_IN_NOT_CONFIRMED. It stands before the attestation is read, so the refusal leaves
 * the attestation unused and the same one goes through after the press. Reads `state` and `confirmed`
 * of the body the route's schema checked.
 */
export function signInStartedHere(config: AimeatConfig): RequestHandler {
  return (req, res, next) => {
    const body = (req.body ?? {}) as { state?: string; confirmed?: boolean };
    if (!fromBrowser(req) || (body.state && takeState(req, res, body.state)) || body.confirmed === true) { next(); return; }
    res.status(409).json(error(config.nodeId, 'SIGN_IN_NOT_CONFIRMED',
      'This browser did not start this sign-in. Show the person which account and which home node it is for, and send it again with confirmed: true when they press to go on.'));
  };
}
