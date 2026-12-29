/**
 * @file public/js/tours/seen.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which guided tours of the node's own pages a person has walked or declined, kept on
 *   their account so the invitation comes once per page and per tour version, whichever device they
 *   use. It is one memory record of theirs, `profile.tours`: `{ seen: { "<tour id>": <version> } }`,
 *   private, read once per page load and written when a tour starts or its invitation is declined.
 *   A new version of a tour (its words or places changed) is offered again.
 *
 *   Without a session nothing is read or written: the node's own pages tour only a signed-in
 *   person. When the record cannot be read the tour reads as seen, so a failed read never brings an
 *   invitation that was already declined; the Tour button still starts it.
 *
 *   The record is small and bounded (one entry per page tour), so it needs no lifecycle of its own:
 *   it ages with the account, and a person may delete it on the Memory page to be invited again.
 * @structure TOURS_KEY · readSeen() → Promise<map|null> · isSeen(map, def) · markSeen(def) → Promise<void>
 * @usage const seen = await readSeen(); if (seen && !isSeen(seen, def)) showInvite(); … await markSeen(def);
 * @version-history
 *   v1.1.0 — 2026-12-29 — A tour already marked at its version writes nothing; the record had reached
 *     version 42 for seven marks (wish-opastuksen-nelj-korjausta-kielen-vaihto-hidas-lataus-turhat-).
 *   v1.0.0 — 2026-12-13 — Initial (wish-opastettu-kierros-aimeatin-omille-sivuille-asetukset-koti-ch).
 */
import { getMemory, updateMemory, createMemory } from '/js/services/memory.js';
import { hasSession } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';

/** The person's own record of the tours they have seen. */
export const TOURS_KEY = 'profile.tours';

/** @type {Promise<{ seen: Record<string, number>, version: number|null }|null>|null} */
let reading = null;

function load() {
  return getMemory(TOURS_KEY, { soft: true }).then((r) => {
    const d = r?.data;
    const value = d && d.exists !== false && d.value && typeof d.value === 'object' ? d.value : {};
    const seen = value.seen && typeof value.seen === 'object' ? { ...value.seen } : {};
    return { seen, version: d && d.exists !== false && Number.isInteger(d.version) ? d.version : null };
  });
}

/**
 * The person's seen map, read once per page load. Null without a session or when the read failed.
 * @returns {Promise<Record<string, number>|null>}
 */
export function readSeen() {
  if (!hasSession()) return Promise.resolve(null);
  if (!reading) {
    reading = load().catch((err) => { swallowed('tours: read profile.tours', err); reading = null; return null; });
  }
  return reading.then((r) => (r ? r.seen : null));
}

/** @param {Record<string, number>|null} map @param {{ id: string, version?: number }} def */
export function isSeen(map, def) {
  if (!map) return true;
  return Number(map[def.id] || 0) >= (def.version || 1);
}

/** The seen map this page load already read or wrote, or null when it has none. */
async function known() {
  if (!reading) return null;
  const r = await reading;
  return r ? r.seen : null;
}

/**
 * Remember that this tour, at this version, was started or declined. A tour already marked at this
 * version writes nothing: every press of the compass wrote the record again, a version each time,
 * and the person's memory showed the record as its latest change. Read again before writing, so a
 * tour seen in another tab is kept; one retry on a version conflict.
 * @param {{ id: string, version?: number }} def
 */
export async function markSeen(def) {
  if (!hasSession()) return;
  const before = await known();
  if (before && isSeen(before, def)) return;
  const write = async () => {
    const now = await load();
    if (isSeen(now.seen, def)) { reading = Promise.resolve(now); return; }
    const seen = { ...now.seen, [def.id]: Math.max(Number(now.seen[def.id] || 0), def.version || 1) };
    if (now.version == null) await createMemory(TOURS_KEY, { seen }, 'private');
    else await updateMemory(TOURS_KEY, { seen }, now.version);
    reading = Promise.resolve({ seen, version: null });
  };
  try { await write(); } catch (first) {
    try { await write(); } catch (err) { swallowed('tours: write profile.tours', err || first); }
  }
}
