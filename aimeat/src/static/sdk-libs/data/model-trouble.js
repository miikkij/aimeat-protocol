/**
 * @file data/model-trouble.js
 * @description What a failed read or save of the data model means to a person: the connection is gone, the
 *   right is missing, or something else failed. The components say each in its own words and draw the
 *   records that were read before the connection went, with the time they are from.
 * @structure isOffline(error) · troubleOf(error, readAt) · saveError(error)
 * @usage troubleOf(col.error, col.readAt);   // { kind: 'offline', since: 1766652000000 }
 * @version-history
 *   v1.1.0 — 2026-12-26 — isDenied(error).
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { say } from './model-fields.js';
import { StoreWaits } from './model-stores.js';

/** The node's refusals that say the person may not read this, whatever the reason. */
const DENIED = new Set(['ACCESS_DENIED', 'FORBIDDEN', 'SCOPE_DENIED', 'DATA_AREA_DENIED', 'POLICY_DENIED', 'NOT_A_MEMBER', 'NOT_MEMBER',
  'NOT_ORGANISM_MEMBER', 'INSUFFICIENT_ROLE', 'NAMESPACE_DENIED', 'MEMBERS_ONLY', 'AGENT_NOT_ADMITTED', 'CROSS_OWNER_FORBIDDEN', 'CLASSIFIED']);

/** Whether the node refused the person, and not the request. @param {any} e */
export const isDenied = (e) => !!e && DENIED.has(e.code);

/** Whether a request never reached the node: fetch throws a TypeError without a code of the node's. @param {any} e */
export function isOffline(e) {
  if (!e || e.code) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return e instanceof TypeError && /fetch|network|load failed|offline/i.test(e.message);
}

/** @param {any} error  what the last read ended with @param {number|null} readAt @returns {{ kind: 'offline'|'denied'|'failed', since: number|null }|null} */
export function troubleOf(error, readAt) {
  if (!error || error instanceof StoreWaits) return null;
  return { kind: isOffline(error) ? 'offline' : DENIED.has(error.code) ? 'denied' : 'failed', since: readAt };
}

/** A save that never reached the node, in the page's language instead of the browser's; any other error as it is. @param {any} e */
export function saveError(e) {
  return isOffline(e) ? Object.assign(new Error(say('offline'), { cause: e }), { code: 'OFFLINE' }) : e;
}
