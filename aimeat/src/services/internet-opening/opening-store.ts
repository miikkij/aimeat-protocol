/**
 * @file src/services/internet-opening/opening-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading and writing the opening records and the trusted-openers record
 *   (opening-types.ts). Every change goes through updateRecord (services/record-cas.ts), so two
 *   requests changing one opening at once both land: an operator's approval and the owner's new
 *   version can arrive in the same second.
 * @structure OpeningCtx · parseOpening · readOpening · updateOpening · listOpenings · readOpeners · updateOpeners ·
 *   withEvent · openersInForce · mayOpenOnTheirOwn · forgetOpener
 * @usage const o = await updateOpening(ctx, 'alice', 'page.html', cur => ({ ...cur!, state: 'closed' }));
 * @version-history
 *   2026-12-30 — OpeningReads: reading the list needs the node id alone.
 *   2026-12-26 — The list of openings is every record of the node's own, read to its end; an opening's id is
 *     its owner and filename now; the right to open without an operator counts only for the account that got
 *     it, and forgetOpener removes it at the erasure (security review portion 72, F-ca569e37a0,
 *     F-8820449fa7, F-f94ca0f520).
 *   v1.0.0 — 2026-10-25 — Initial (wish-corp-moodissa-julkaistu-app-ulosp-in-vahdittuna-ja-listattun).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { nameHeldSince } from '../account/instance.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import {
  openingOwner, openingKey, OPENING_PREFIX, OPENERS_KEY, OPENING_TAG, HISTORY_MAX,
  type InternetOpening, type OpeningEvent, type OpenersRecord, type TrustedOpener,
} from './opening-types.js';

export interface OpeningCtx { storage: Storage; config: AimeatConfig }
/** What reading the openings needs of it. */
export interface OpeningReads { storage: Storage; config: Pick<AimeatConfig, 'nodeId'> }

/**
 * The stored opening, or null. Its id is made from the owner and the filename it has now: an opening kept
 * when its app moved to another account was stored with the former owner's id, and the registry and the
 * notices name the app by the id.
 */
export function parseOpening(v: unknown): InternetOpening | null {
  const o = v as InternetOpening | null | undefined;
  return o && o.spec === 'aimeat.internet-opening/v1' && typeof o.id === 'string' ? { ...o, id: `${o.owner}/${o.filename}` } : null;
}

export async function readOpening(ctx: OpeningCtx, owner: string, filename: string): Promise<InternetOpening | null> {
  const rec = await ctx.storage.getMemory(openingOwner(ctx.config.nodeId), openingKey(owner, filename));
  return parseOpening(rec?.value);
}

/**
 * Change one app's opening. `mutate` gets the stored opening (null when there is none) and answers
 * the new one, or UNCHANGED to write nothing. It may run more than once, so it reads only its argument.
 */
export async function updateOpening(
  ctx: OpeningCtx, owner: string, filename: string,
  mutate: (cur: InternetOpening | null) => InternetOpening | typeof UNCHANGED,
): Promise<InternetOpening | null> {
  return updateRecord<InternetOpening | null>(ctx.storage, openingOwner(ctx.config.nodeId), openingKey(owner, filename),
    parseOpening, mutate, { tag: OPENING_TAG });
}

/**
 * Every opening on this node, newest change first. One record per app that was ever opened. Any account may
 * store records under the same key prefix, so the query asks for the node's own and reads to the end.
 */
export async function listOpenings(ctx: OpeningReads): Promise<InternetOpening[]> {
  const owner = openingOwner(ctx.config.nodeId);
  const { items } = await listAllMemoryPages(ctx.storage, { prefix: OPENING_PREFIX, ownerPrefix: owner });
  return items
    .filter(r => r.ownerGaii === owner)
    .map(r => parseOpening(r.value))
    .filter((o): o is InternetOpening => o !== null)
    .sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
}

function lastAt(o: InternetOpening): string {
  return o.history[o.history.length - 1]?.at ?? o.requestedAt;
}

/** The opening with one more event, the oldest dropped past HISTORY_MAX. */
export function withEvent(o: InternetOpening, ev: OpeningEvent): InternetOpening {
  const history = [...o.history, ev];
  return { ...o, history: history.length > HISTORY_MAX ? history.slice(history.length - HISTORY_MAX) : history };
}

function parseOpeners(v: unknown): OpenersRecord {
  const r = v as OpenersRecord | null | undefined;
  return r && r.spec === 'aimeat.internet-openers/v1' && Array.isArray(r.openers)
    ? r : { spec: 'aimeat.internet-openers/v1', openers: [] };
}

export async function readOpeners(ctx: OpeningCtx): Promise<OpenersRecord> {
  const rec = await ctx.storage.getMemory(openingOwner(ctx.config.nodeId), OPENERS_KEY);
  return parseOpeners(rec?.value);
}

export async function updateOpeners(
  ctx: OpeningCtx, mutate: (cur: OpenersRecord) => OpenersRecord | typeof UNCHANGED,
): Promise<OpenersRecord> {
  return updateRecord<OpenersRecord>(ctx.storage, openingOwner(ctx.config.nodeId), OPENERS_KEY,
    parseOpeners, mutate, { tag: OPENING_TAG });
}

/**
 * The openers whose trust counts at `now`: it has not ended, and the account that has the name is the one
 * an operator trusted. The name of an erased account is free for a new person, and an erasure before
 * 2026-12-26 left the entry (services/account/instance.ts).
 */
export async function openersInForce(ctx: Pick<OpeningCtx, 'storage'>, rec: OpenersRecord, now: Date = new Date()): Promise<TrustedOpener[]> {
  const t = now.toISOString();
  const open = rec.openers.filter(o => o.until === null || o.until > t);
  const held = await Promise.all(open.map(o => nameHeldSince(ctx.storage, o.owner, o.grantedAt)));
  return open.filter((_, i) => held[i]);
}

/** True when an operator trusts the account that has the name `owner` now to open apps, and to add domains, without asking. */
export async function mayOpenOnTheirOwn(ctx: OpeningCtx, owner: string): Promise<boolean> {
  const { spec, openers } = await readOpeners(ctx);
  return (await openersInForce(ctx, { spec, openers: openers.filter(o => o.owner === owner) })).length > 0;
}

/** Remove the entry of an account that is erased: its name is free for a new person. True when there was one. */
export async function forgetOpener(ctx: OpeningCtx, owner: string): Promise<boolean> {
  let had = false;
  await updateOpeners(ctx, (cur) => {
    const openers = cur.openers.filter(o => o.owner !== owner);
    had = openers.length < cur.openers.length;
    return had ? { ...cur, openers } : UNCHANGED;
  });
  return had;
}

export { UNCHANGED };
