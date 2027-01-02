/**
 * @file src/services/notifications/sign-out-devices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The push devices that end when a person signs out. A browser that signed out must stop
 *   showing that account's notifications, so POST /v1/auth/revoke ends the device the sign-out names
 *   and the devices the ended sign-in registered, and the sign-outs of several sign-ins (one other
 *   device, all others, everywhere) end the devices of the sign-ins they end. A sign-in that only
 *   expires ends nothing: a person who comes back finds notifications as they left them. An app's own
 *   device ends with that app's sign-out, and a device an agent or an outside app registered ends with
 *   that principal's credential (push-devices.ts endDevicesRegisteredBy).
 * @structure
 *   - SignedOut: whose sign-out it is: the account, the sign-in and the app
 *   - signedOutBearer(auth): the bearer of a sign-out request as a SignedOut, or null
 *   - endDevicesAtSignOut(storage, signedOut, endpoint?): one sign-out request
 *   - endDevicesOfSessions(storage, ownerName, sessions): the ended sign-ins, 'all', or all but one
 * @usage
 *   const ended = await endDevicesAtSignOut(storage, [{ ownerName: 'alice', sessionId, app: null }], endpoint);
 * @version-history
 *   v1.1.0 — 2027-01-02 — endDevicesOfSessions takes { except }, for a sign-in whose row the nightly removal took.
 *   v1.0.0 — 2026-12-24 — Initial (security review, item 32.1; Jouni, 2026-12-24).
 */
import type { Storage, PushSubscriptionRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { isForeignPrincipal, isOwnerInPerson } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { MAX_PUSH_ENDPOINT_CHARS } from './push-devices.js';

/** Whose sign-out it is. `app` names the hosted app whose own sign-out this is, null for the person's. */
export interface SignedOut { ownerName: string; sessionId: string | null; app: string | null }

/**
 * The bearer of a sign-out request, when a device can be its own: the person in person, a visitor from
 * another node, or a hosted app. An agent and an outside app are null, their devices end elsewhere.
 */
export function signedOutBearer(auth: { owner: string; roles: string[]; federated?: boolean; sessionId?: string; app?: string }): SignedOut | null {
  if (auth.roles.includes('app')) return auth.app ? { ownerName: auth.owner, sessionId: null, app: auth.app } : null;
  if (!isOwnerInPerson(auth) && !isForeignPrincipal(auth)) return null;
  return { ownerName: auth.owner, sessionId: auth.sessionId ?? null, app: null };
}

/** End the devices of this account that `ends` picks; answers the endpoints that ended. */
async function endWhere(storage: Storage, ownerName: string, ends: (s: PushSubscriptionRecord) => boolean): Promise<string[]> {
  const ended: string[] = [];
  for (const s of await storage.listPushSubscriptionsByOwner(ownerName)) {
    if (ends(s) && await storage.deletePushSubscription(ownerName, s.endpoint)) ended.push(s.endpoint);
  }
  if (ended.length) {
    logger.info('Push devices ended with a sign-out', { ownerName, ended: ended.length });
    emitChange('push');
  }
  return ended;
}

/**
 * One sign-out request. The person's sign-out ends the device it names, whichever sign-in registered it,
 * and the devices this sign-in registered; an app's sign-out ends the device it names when that app
 * registered it. Another account's device is never reached, because only the signed-out account's rows
 * are read.
 *
 * `namedEnded` is true or false when the request named a device, and null when it named none, named
 * something that is no push address, or came with no sign-in to judge it by.
 */
export async function endDevicesAtSignOut(
  storage: Storage, signedOut: SignedOut[], endpoint: unknown,
): Promise<{ namedEnded: boolean | null }> {
  const named = typeof endpoint === 'string' && endpoint.length > 0 && endpoint.length <= MAX_PUSH_ENDPOINT_CHARS ? endpoint : null;
  const all: string[] = [];
  for (const who of signedOut) {
    all.push(...await endWhere(storage, who.ownerName, s => {
      if (who.app) return s.endpoint === named && s.appId === who.app;
      return s.endpoint === named || (!!who.sessionId && s.sessionId === who.sessionId);
    }));
  }
  return { namedEnded: named && signedOut.length ? all.includes(named) : null };
}

/** Which sign-ins ended: these, every one, or every one but the sign-in named. */
export type EndedSignIns = readonly string[] | 'all' | { except: string };

/**
 * The devices of the sign-ins that were just ended. 'all' is signing out everywhere: no sign-in of the
 * person is left, so every device a browser of theirs registered on the node's own pages ends, the ones
 * from before the sign-in was recorded too. `except` ends the device of every recorded sign-in but one,
 * read from the device itself: the row of a sign-in that ended long ago is gone (sign-in/session-prune.ts),
 * so a list of rows does not name it. An app's own device stays with the app, whose grant stays.
 */
export async function endDevicesOfSessions(storage: Storage, ownerName: string, sessions: EndedSignIns): Promise<number> {
  if (Array.isArray(sessions) && !sessions.length) return 0;
  const ended = await endWhere(storage, ownerName, s => {
    if (sessions === 'all') return !s.appId && !s.registeredBy;
    if (!s.sessionId) return false;
    return 'except' in sessions ? s.sessionId !== sessions.except : sessions.includes(s.sessionId);
  });
  return ended.length;
}
