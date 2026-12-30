/**
 * @file src/services/agent/sign-in-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two free texts of a device sign-in request (POST /v1/agents/device-authorize):
 *   `display_name` and `description`. Anyone can send such a request naming an account, with no
 *   credential, and the texts are shown to the account holder on Home ("what waits"), on the Agents
 *   page's pending list and the consent page, and to the person's AI through aimeat_home_waiting
 *   (secaudit2026nov26).
 *
 *   HOW LONG. display_name is text of at most DISPLAY_NAME_MAX characters, description text of at most
 *   DESCRIPTION_MAX; anything else is refused 400 INVALID_INPUT before a row is written. The approved
 *   agent record takes the same limits (clipSignInText), so a request stored before the limits does
 *   not carry a longer text into the agent.
 *
 *   WHO WROTE IT. The words come from outside the account, so an AI reading them gets the content risk
 *   marks (services/content/risk-read.ts), read as an outside item (subject kind 'external'), the way a
 *   connection's live read is: a marked row is prepare-only for the AI, with the usual warning.
 *   WHAT IT ASKS FOR. The permission words of a request are a list of at most ASKED_LIST_MAX texts of at
 *   most ASKED_TEXT_MAX characters (askedScopes), for an agent and for an ecosystem app alike.
 * @structure DISPLAY_NAME_MAX · DESCRIPTION_MAX · ASKED_LIST_MAX · askedScopes · signInTextRefusal · clipSignInText · signInRiskItems
 * @usage const refused = signInTextRefusal(req.body ?? {}); if (refused) return res.status(400)…;
 * @version-history
 *   v1.1.1 — 2026-12-30 — A display_name with a character that cannot be seen is refused (isShownName;
 *     security review portion 98, V8-8).
 *   v1.1.0 — 2026-12-30 — askedScopes and its two limits, which services/ecosystem/hello-request.ts had alone
 *     (security review portion 98, V8-7).
 *   v1.0.0 — 2026-11-28 — Initial (secaudit2026nov26).
 */
import type { ReadItem } from '../content/risk-read.js';
import { hiddenCharRefusal, isShownName } from '../../models/input-limits.js';

/** The most characters a sign-in request's shown name may have. */
export const DISPLAY_NAME_MAX = 256;
/** The most characters a sign-in request's description may have. */
export const DESCRIPTION_MAX = 25_000;

/** The most permission words, and the most data areas, one sign-in request may ask for. */
export const ASKED_LIST_MAX = 500;
/** The most characters of one permission word or data area text. */
export const ASKED_TEXT_MAX = 500;

/** Is this a list of at most `max` texts, each of at most ASKED_TEXT_MAX characters? */
export const isAskedTextList = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every(s => typeof s === 'string' && s.length <= ASKED_TEXT_MAX);

/** The 400 sentence for a list of permission words that is too long or holds something else than words. */
export const ASKED_SCOPES_REFUSAL = `scopes must be a list of at most ${ASKED_LIST_MAX} permission words, each a text of at most ${ASKED_TEXT_MAX} characters.`;

/**
 * The permission words a request asks for, each once, in the order given; an entry that is no word is
 * left out. `undefined` when it names none (no list), null when the list is over the limits: that one is
 * refused with ASKED_SCOPES_REFUSAL.
 */
export function askedScopes(raw: unknown): string[] | undefined | null {
  if (!Array.isArray(raw)) return undefined;
  const words = raw.length <= ASKED_LIST_MAX ? raw.filter(s => typeof s === 'string') : null;
  return isAskedTextList(words, ASKED_LIST_MAX) ? [...new Set(words)] : null;
}

/** The 400 sentence for a display_name or description that is not text within its limit, or a name with a character nobody sees, or null. */
export function signInTextRefusal(body: { display_name?: unknown; description?: unknown }): string | null {
  const fields: Array<[string, unknown, number]> = [
    ['display_name', body.display_name, DISPLAY_NAME_MAX],
    ['description', body.description, DESCRIPTION_MAX],
  ];
  for (const [name, value, max] of fields) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') return `${name} must be text.`;
    if (value.length > max) return `${name} is ${value.length} characters; it may have at most ${max}.`;
  }
  // The name the person reads when they decide. A description is free text and may hold any script's marks.
  return typeof body.display_name === 'string' && !isShownName(body.display_name) ? hiddenCharRefusal('display_name') : null;
}

/** A stored sign-in text as the approved agent takes it: text, at most `max` characters, else undefined. */
export function clipSignInText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * The content risk read items of pending sign-in requests, one per request in the order given: the
 * shown name and the description together, as an outside item under the reader's own account.
 */
export function signInRiskItems(
  readerOwnerGhii: string, requests: ReadonlyArray<{ agentName: string; createdAt?: string; displayName?: unknown; description?: unknown }>,
): ReadItem[] {
  return requests.map(r => ({
    subject: { kind: 'external' as const, owner: readerOwnerGhii, ref: `agent-sign-in:${r.agentName}:${r.createdAt ?? ''}` },
    text: [r.displayName, r.description].filter((t): t is string => typeof t === 'string' && t.length > 0).join('\n'),
  }));
}
