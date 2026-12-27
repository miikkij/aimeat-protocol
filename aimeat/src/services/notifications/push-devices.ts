/**
 * @file src/services/notifications/push-devices.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which push devices an account holds and which of them receive: the shape and the number
 *   of registrations, one endpoint for one account, and the two reasons a stored device receives
 *   nothing (the account is deactivated, or the agent that registered it is gone or may no longer
 *   manage push). services/notifications/push.ts sends to what receivingDevices() answers.
 * @structure
 *   - MAX_PUSH_DEVICES, MAX_PUSH_ENDPOINT_CHARS, MAX_PUSH_KEY_CHARS
 *   - pushSubscriptionProblem(endpoint, keys): why a registration is refused, or null
 *   - registerDevice(storage, record): store it, take the endpoint from other accounts, keep the number bounded
 *   - DeviceRegistrant: the agent or outside app that registers a device, and its credential's age
 *   - endDevicesRegisteredBy(storage, ownerName, registrant, before?): with its credential or its approval
 *   - receivingDevices(storage, ownerName)
 * @usage
 *   const all = await receivingDevices(storage, ownerName);
 * @version-history
 *   2026-12-25 -- A device is stored only while its account stands, and one registered before the account
 *     that has the name now receives nothing and is removed (security review portion 58, C1).
 *   v1.0.0 -- 2026-12-22 -- Initial (security review portion 32, F-63b2dd0aa4, F-37dd88f612, F-4b7742f766
 *     and the push to a deactivated account's devices).
 */
import type { Storage, PushSubscriptionRecord } from '../../storage/interface.js';
import { accountsNow } from '../account/late-write.js';
import { logger } from '../../utils/logger.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { deactivatedSince } from '../account/deactivated.js';

/**
 * The most devices one account keeps for the node's own notices, and the most it keeps for one app.
 * Counted apart, so an app that registers devices cannot push out the person's own.
 */
export const MAX_PUSH_DEVICES = 50;
/** An endpoint is a push service's address with a registration token; the longest in use is under 1000. */
export const MAX_PUSH_ENDPOINT_CHARS = 2048;
/** A browser's p256dh is 87 or 88 characters and its auth 22 to 24. */
export const MAX_PUSH_KEY_CHARS = 200;

/** Why this registration is refused, as a sentence that names the limit, or null when it is in order. */
export function pushSubscriptionProblem(endpoint: unknown, keys: unknown): string | null {
  if (typeof endpoint !== 'string') return 'endpoint must be a text: the address the browser gave.';
  if (endpoint.length > MAX_PUSH_ENDPOINT_CHARS) {
    return `endpoint may be at most ${MAX_PUSH_ENDPOINT_CHARS} characters. Send the address the browser gave, unchanged.`;
  }
  const { p256dh, auth } = (keys ?? {}) as { p256dh?: unknown; auth?: unknown };
  if (typeof p256dh !== 'string' || typeof auth !== 'string') return 'keys.p256dh and keys.auth must be texts: the keys the browser gave.';
  if (p256dh.length > MAX_PUSH_KEY_CHARS || auth.length > MAX_PUSH_KEY_CHARS) {
    return `keys.p256dh and keys.auth may be at most ${MAX_PUSH_KEY_CHARS} characters each. Send the keys the browser gave, unchanged.`;
  }
  return null;
}

/** Whether a device was registered before the account that has the name now was made (auth/credential-age.ts). */
async function ofEarlierAccount(storage: Storage, ownerName: string): Promise<(s: PushSubscriptionRecord) => boolean> {
  const made = (await storage.getOwner(ownerName))?.createdAt;
  return s => madeAfter(made, recordIssuedAt(s.createdAt));
}

/**
 * Store one registration. The browser that made it belongs to this account from now on, so another
 * account's row for the same registration goes. Past MAX_PUSH_DEVICES the device that is missed least
 * goes: first one that never accepted a notice, oldest first, then the one that accepted one longest ago.
 */
export async function registerDevice(storage: Storage, record: PushSubscriptionRecord): Promise<PushSubscriptionRecord> {
  const account = await accountsNow(storage, record.ownerName);
  const earlier = await ofEarlierAccount(storage, record.ownerName);
  const stored = await account.write(async () => {
    // A row an earlier holder of the name left keeps its first time when the same browser registers
    // again, and would then be taken for theirs.
    const left = (await storage.listPushSubscriptionsByOwner(record.ownerName)).find(s => s.endpoint === record.endpoint);
    if (left && earlier(left)) await storage.deletePushSubscription(left.ownerName, left.endpoint);
    return storage.createPushSubscription(record);
  });
  const taken = await storage.releasePushEndpoint(record.endpoint, record.keys.p256dh, record.ownerName);
  if (taken > 0) logger.info('Push device moved to the account that registered it now', { ownerName: record.ownerName, taken });
  const beside = (await storage.listPushSubscriptionsByOwner(record.ownerName))
    .filter(s => (s.appId ?? null) === (record.appId ?? null) && s.endpoint !== record.endpoint);
  const excess = beside.length + 1 - MAX_PUSH_DEVICES;
  if (excess > 0) {
    const least = [...beside].sort((a, b) =>
      (a.lastUsedAt ?? '').localeCompare(b.lastUsedAt ?? '') || a.createdAt.localeCompare(b.createdAt));
    for (const s of least.slice(0, excess)) await storage.deletePushSubscription(s.ownerName, s.endpoint);
    logger.info('Push device limit reached, the least used devices removed', { ownerName: record.ownerName, removed: excess });
  }
  return stored;
}

/** The agent or outside app that registers a device, and when the credential it did so with was issued. */
export type DeviceRegistrant = Required<Pick<PushSubscriptionRecord, 'registeredBy' | 'registeredCredentialIssuedAt'>>;

/** When the credential that registered this device was issued; a row without it counts from its own creation. */
const registeredWith = (s: PushSubscriptionRecord) => recordIssuedAt(s.registeredCredentialIssuedAt ?? s.createdAt);

/**
 * End the devices `registrant` registered for this account: whoever held it chose their address and
 * keys. With `before`, only the ones registered with a credential issued before that moment.
 */
export async function endDevicesRegisteredBy(
  storage: Storage, ownerName: string, registrant: string, before?: string,
): Promise<number> {
  let ended = 0;
  for (const s of await storage.listPushSubscriptionsByOwner(ownerName)) {
    if (s.registeredBy !== registrant || (before && !madeAfter(before, registeredWith(s)))) continue;
    if (await storage.deletePushSubscription(ownerName, s.endpoint)) ended++;
  }
  if (ended) logger.info('Push devices ended with the credential that registered them', { ownerName, registrant, ended });
  return ended;
}

type Standing = { may: boolean; since: string | null };

/** Whether the agent or outside app of this name may manage push, and since when it exists. Null when there is none. */
async function registrantStanding(storage: Storage, registrant: string): Promise<Standing | null> {
  if (registrant.startsWith('eco:')) {
    const app = await storage.getEcosystemApp(registrant);
    if (!app || app.status === 'revoked') return null;
    return { may: scopeIsCovered(app.scopes, 'push:manage'), since: app.createdAt ?? null };
  }
  const agent = await storage.getAgent(registrant);
  if (!agent) return null;
  return { may: !agent.stoppedAt && scopeIsCovered(agent.defaultScopes ?? [], 'push:manage'), since: agent.createdAt ?? null };
}

/**
 * The owner's devices that receive a notice now. None while the account is deactivated: the rows stay
 * and receive again when it is opened. A device an agent registered receives while that agent may
 * manage push, and its row goes with the agent: one made later under the same name does not get it.
 */
export async function receivingDevices(storage: Storage, ownerName: string): Promise<PushSubscriptionRecord[]> {
  const all = await storage.listPushSubscriptionsByOwner(ownerName);
  if (!all.length) return [];
  const since = await deactivatedSince(storage, ownerName);
  if (since) {
    logger.info('Push skipped: the account is deactivated', { ownerName, since });
    return [];
  }
  const standing = new Map<string, Standing | null>();
  const earlier = await ofEarlierAccount(storage, ownerName);
  const out: PushSubscriptionRecord[] = [];
  for (const s of all) {
    if (!s.registeredBy) {
      if (!earlier(s)) { out.push(s); continue; }
      await storage.deletePushSubscription(ownerName, s.endpoint);
      logger.info('Push device removed: it was registered for an earlier account of this name', { ownerName });
      continue;
    }
    if (!standing.has(s.registeredBy)) standing.set(s.registeredBy, await registrantStanding(storage, s.registeredBy));
    const now = standing.get(s.registeredBy) ?? null;
    if (now && !madeAfter(now.since, registeredWith(s))) {
      if (now.may) out.push(s);
    } else {
      await storage.deletePushSubscription(ownerName, s.endpoint);
      logger.info('Push device removed with the agent that registered it', { ownerName, registeredBy: s.registeredBy });
    }
  }
  return out;
}
