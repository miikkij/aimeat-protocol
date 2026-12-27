/**
 * @file src/services/app/sign-out-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the app that asks to end the browser's session on the node has that person
 *   signed in. An app's Log out reaches the node through the bridge page it frames (app-silent.html,
 *   mode=logout), and any page of the app address families may frame that page. The bridge names the
 *   embedding address (the browser tells it) and passes the token the app holds; the session ends only
 *   when this node signed the token, it still counts, it belongs to the app at that address and its
 *   person is the one the session signs in (security review portion 55, F-04c681c119).
 * @structure ForApp · signOutProofOwner(config, storage, forApp)
 * @usage const owner = await signOutProofOwner(config, storage, req.body.for_app);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { verifyJWT } from '../../auth/jwt.js';
import { credentialRevoked } from '../../auth/credential-revoked.js';
import { isForeignPrincipal, isOwnerInPerson } from '../../utils/gaii.js';
import { resolveAppOriginTarget } from '../app-address/origin-target.js';

/** What the bridge sends: the address that frames it, and the token the app there holds. */
export interface ForApp { origin?: unknown; token?: unknown }

/**
 * The account the app's token is for, or null when the pair proves nothing: an address this node
 * serves no app at, a token that is not this node's, has ended, or belongs to another app. A person's
 * own session token (an app the operator lets sign people in holds one) names no app and counts for
 * its owner.
 */
export async function signOutProofOwner(config: AimeatConfig, storage: Storage, forApp: unknown): Promise<string | null> {
  const { origin, token } = (forApp && typeof forApp === 'object' ? forApp : {}) as ForApp;
  if (typeof origin !== 'string' || typeof token !== 'string' || !token || token.length > 8192) return null;
  const at = await resolveAppOriginTarget(config, storage, origin);
  if (!at.ok) return null;
  const held = await verifyJWT(token);
  if (!held || await credentialRevoked(token, held)) return null;
  // A visitor from another node signs in to an app with a session of its own too.
  if (held.app !== undefined ? held.app !== at.target : !(isOwnerInPerson(held) || isForeignPrincipal(held))) return null;
  return held.owner;
}
