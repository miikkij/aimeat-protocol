/**
 * @file src/services/account-facts/person-zone.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time zone a person's browser last sent with a chat turn (routes/chat.ts), so the
 *   node can write a time on their clock when they have chosen no zone of their own: the home feed's
 *   rows for their chat (services/home/feed.ts). In this process only and never written anywhere: it
 *   is a fact about the browser in front of them now, not a setting, and the zone they choose in their
 *   settings always wins. A restart forgets it until their next chat turn, which is what asks for it.
 *
 *   On crew72 the chat read the feed's UTC times and gave them as they were ("kello 02 : 10" for a
 *   run at 04.10 Finnish time), although the turn note asked it to convert them (commercial-88, 2.11).
 *
 *   ONE ACCOUNT, NOT ONE NAME. An account name is free again after an erasure, and this is kept by the
 *   name. The erasure forgets it in the process that ran it (services/owner/internal/erasure-sweeps.ts). Another
 *   process of the node still holds its own copy, so each entry also names the account it was made for,
 *   by the time that account was created, and a read answers only while the name is still that account's.
 * @structure notePersonZone(owner, zone, locale, madeAt) · rememberPersonZone(storage, owner, zone, locale) ·
 *   personClock(storage, owner) · forgetPersonZone(owner)
 * @usage await rememberPersonZone(storage, ownerName, opts.timezone, locale); const clock = await personClock(storage, ownerName);
 * @version-history
 *   v1.2.0 — 2026-12-26 — The zone and the language belong to the account and not to its name: the next
 *     holder of an erased person's name gets neither. personClock replaces personZone and personLocale
 *     (security review portion 79, lead 4).
 *   v1.1.0 — 2026-11-02 — The chat page's language is kept with the zone, so a time is written in the
 *     language of the answer (crew73: a Spanish answer quoted "2.11. klo 7.00").
 *   v1.0.0 — 2026-11-02 — Initial.
 */
import { isValidTimeZone } from '../display-prefs.js';
import type { Locale } from '../../i18n.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

/** The most people one process remembers; the oldest goes first. A node has a handful. */
const MAX_PEOPLE = 10_000;

/** `madeAt`: when the account this was sent for was created; null when the account had no record. */
const zones = new Map<string, { zone: string; locale?: Locale; madeAt: string | null }>();

/** When the account that holds the name now was created; null when nobody does. */
async function accountMadeAt(storage: Storage, owner: string): Promise<string | null> {
  return (await storage.getGHIIByOwner(owner))?.createdAt ?? null;
}

/**
 * Remember the zone a person's browser sent, and the language their chat page speaks, which the
 * node writes a time in for that chat. An unknown zone is not remembered. `madeAt` names the account.
 */
export function notePersonZone(owner: string, zone: unknown, locale?: Locale, madeAt: string | null = null): void {
  if (!owner || !isValidTimeZone(zone)) return;
  zones.delete(owner);
  zones.set(owner, { zone, ...(locale ? { locale } : {}), madeAt });
  if (zones.size > MAX_PEOPLE) zones.delete(zones.keys().next().value as string);
}

/**
 * The same from a chat turn, for the account that holds the name now. An account that could not be read
 * leaves the clock as it was and never stops the turn: the feed then shows no local times.
 */
export async function rememberPersonZone(storage: Storage, owner: string, zone: unknown, locale?: Locale): Promise<void> {
  if (!owner || !isValidTimeZone(zone)) return;
  try {
    notePersonZone(owner, zone, locale, await accountMadeAt(storage, owner));
  } catch (err) {
    logger.warn('person-zone: the account could not be read, so its time zone is not remembered', { owner, error: String(err) });
  }
}

/**
 * The zone a person's browser last sent and the language of the chat page that sent it, or null. An
 * entry of an earlier account of the same name answers nothing, whichever process erased that account.
 */
export async function personClock(storage: Storage, owner: string): Promise<{ zone: string; locale: Locale | null } | null> {
  const entry = zones.get(owner);
  if (!entry || entry.madeAt !== await accountMadeAt(storage, owner)) return null;
  return { zone: entry.zone, locale: entry.locale ?? null };
}

/** The account is erased: this process forgets its clock. Another process is held by personClock. */
export function forgetPersonZone(owner: string): void {
  zones.delete(owner);
}
