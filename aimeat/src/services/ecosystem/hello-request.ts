/**
 * @file src/services/ecosystem/hello-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a hello of an ecosystem app (POST /v1/ecosystem-apps/hello) may store, and how many
 *   may wait for one account. Anyone may send a hello with no credential, and its owner reads what it
 *   says, so every field is asked for its type and its size before anything is stored.
 *
 *   HOW MANY MAY WAIT. Ten for an account, as before. From ten on, a sender that has not used its own
 *   places still gets in, up to PENDING_CEILING in all: one network address that fills the list stops
 *   itself and not the person's own app. A request of the account itself (the person or their agent)
 *   and an app that proves the key its owner already approved are not counted against it.
 * @structure helloRefusal(body) · helloMayWait(storage, ask) · the limits
 * @usage const refusal = helloRefusal(req.body);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 54, F-7bb79d155f).
 */
import type { Storage } from '../../storage/interface.js';
import { signInTextRefusal } from '../agent/sign-in-text.js';
import { windowCounter } from '../ephemeral-claims.js';

/** An Ed25519 key is 44 characters in base64; the room is for a PEM form. */
export const PUBLIC_KEY_MAX = 1000;
export const BOUND_REF_MAX = 2000;
/** The most permission words, and the most data areas, one hello may ask for. */
export const ASKED_LIST_MAX = 500;
const ASKED_TEXT_MAX = 500;
/** The manifest in bytes: a hundred capabilities with their schemas and a setup guide fit in it. */
export const MANIFEST_MAX_BYTES = 256 * 1024;

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isTextList = (v: unknown, max: number): boolean => Array.isArray(v) && v.length <= max && v.every(s => isText(s, ASKED_TEXT_MAX));

/** Is this one data area as the owner reads it and the access check asks it? */
function isDataArea(v: unknown): boolean {
  const a = v as { area?: unknown; pattern?: unknown; rights?: unknown } | null;
  return !!a && typeof a === 'object' && isText(a.area, ASKED_TEXT_MAX) && isText(a.pattern, ASKED_TEXT_MAX) && isTextList(a.rights, 20);
}

/**
 * The 400 sentence for a field of the hello that is not of its type or is too large, or null. A list
 * that is no list is left out of what is stored, as before, so it is not refused here.
 */
export function helloRefusal(body: Record<string, unknown>): string | null {
  const { public_key, scopes, data_areas, bound_ref, manifest } = body;
  if (!isText(public_key, PUBLIC_KEY_MAX)) return `public_key must be text of at most ${PUBLIC_KEY_MAX} characters: the app's Ed25519 key in base64.`;
  const texts = signInTextRefusal(body);
  if (texts) return texts;
  if (Array.isArray(scopes) && !isTextList(scopes, ASKED_LIST_MAX)) {
    return `scopes must be a list of at most ${ASKED_LIST_MAX} permission words, each a text of at most ${ASKED_TEXT_MAX} characters.`;
  }
  if (Array.isArray(data_areas) && !(data_areas.length <= ASKED_LIST_MAX && data_areas.every(isDataArea))) {
    return `data_areas must be a list of at most ${ASKED_LIST_MAX} entries, each { area, pattern, rights } with texts of at most ${ASKED_TEXT_MAX} characters.`;
  }
  if (bound_ref !== undefined && bound_ref !== null && !isText(bound_ref, BOUND_REF_MAX)) {
    return `bound_ref must be text of at most ${BOUND_REF_MAX} characters.`;
  }
  const bytes = manifest === undefined ? 0 : Buffer.byteLength(JSON.stringify(manifest) ?? '', 'utf8');
  if (bytes > MANIFEST_MAX_BYTES) return `manifest is ${bytes} bytes; it may have at most ${MANIFEST_MAX_BYTES}.`;
  return null;
}

/** How many requests may wait for one account before a sender's own count is asked. */
const PENDING_OPEN = 10;
/** Past PENDING_OPEN, how many requests one sender has made for this account and still gets in. */
const PER_SENDER = 3;
/** The most requests that wait for one account in all. */
export const PENDING_CEILING = 100;
const helloCounter = windowCounter('eco-hello-sender');

/**
 * May one more hello wait for `owner`? `sender` is whom the request counts to in a limit kept per
 * address (middleware/rate-limit.ts limitCallerKey), `windowMs` how long a request waits. Call it and
 * write the request under one lock per account, so that hellos at the same time count one another.
 */
export async function helloMayWait(
  storage: Storage, ask: { owner: string; sender: string; windowMs: number },
): Promise<boolean> {
  const { count } = await helloCounter.bump(`${ask.owner}|${ask.sender}`, { windowMs: ask.windowMs });
  const waiting = await storage.countPendingEcoAuthByOwner(ask.owner);
  if (waiting < PENDING_OPEN) return true;
  return waiting < PENDING_CEILING && count <= PER_SENDER;
}
