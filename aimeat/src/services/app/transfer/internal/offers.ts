/**
 * @file src/services/app/transfer/internal/offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The offers to move an app to another owner: one record per app, in the platform
 *   namespace `app-transfer`, keyed by the app's stable id, so an app has at most one open offer and
 *   the offer survives nothing but its own accept, decline, cancel or expiry (app space phase 3,
 *   Development doc-mxf06bhe66q5 §2).
 *
 *   AN EXPIRED OFFER IS NO OFFER. A read past `expiresAt` answers null and removes the record, so an
 *   offer nobody answered never moves an app weeks later.
 * @structure AppTransferChoices · AppTransferOffer · sameTerms · TRANSFER_DOMAIN_CHOICES · TRANSFER_OPENING_CHOICES ·
 *   TRANSFER_FORMER_OWNER_CHOICES · readOffer · writeOffer · removeOffer · removeOfferAsRead · removeOffersOf ·
 *   listOffersTo · listOffersFrom
 * @usage const offer = await readOffer(storage, appId);
 * @version-history
 *   2026-12-26 — What the erasure, an expiry and an answer remove is the offer that was read: one made or
 *     changed meanwhile is read again and judged again (security review portion 77).
 *   2026-12-26 — An offer is open only for the account it was made to: one made before the account that holds
 *     the recipient's name now is removed when it is read, and removeOffersOf removes the offers that name an
 *     erased account (security review portion 60).
 *   2026-12-17 — `revision` counts the changes of an open offer to the same recipient, and sameTerms says
 *     whether two offers read the same (F-fdcc8dfd91, F-fec0967db1). listOffersTo and listOffersFrom read
 *     the offers that name the account and cap after that filter; they read the first 500 offers of the
 *     whole node and filtered after the cut (F-8d38de4177).
 *   v1.1.0 — 2026-12-08 — `keepOrganism`: an organism's app given to another member (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { Storage, MemoryRecord } from '../../../../storage/interface.js';
import { madeAfter, recordIssuedAt } from '../../../../auth/credential-age.js';
import { CAS_ATTEMPTS } from '../../../record-cas.js';

const NS = 'app-transfer';
const PREFIX = 'apptransfer.';
/** How many open offers one account's listing answers, counted after the filter by account. */
const LIST_CAP = 500;

export const TRANSFER_DOMAIN_CHOICES = ['remove', 'move'] as const;
export const TRANSFER_OPENING_CHOICES = ['end', 'keep'] as const;
export const TRANSFER_FORMER_OWNER_CHOICES = ['none', 'drafter', 'publisher', 'full'] as const;

/** The three choices an offer makes (plan §5); the recipient reads them before accepting. */
export interface AppTransferChoices {
  /** The app's own domains: removed (the new owner adds their own) or moved with the app. */
  domains: typeof TRANSFER_DOMAIN_CHOICES[number];
  /** The operator's internet opening on a closed node: ended (asked again) or kept. */
  opening: typeof TRANSFER_OPENING_CHOICES[number];
  /** The former owner afterwards: no access, or a collaborator at that build level. */
  formerOwner: typeof TRANSFER_FORMER_OWNER_CHOICES[number];
}

export interface AppTransferOffer {
  /** The stable id, `app_<uuidv7>`. */
  appId: string;
  filename: string;
  from: { ownerGhii: string; ownerName: string };
  to: { ownerGhii: string; ownerName: string };
  choices: AppTransferChoices;
  /** The owner's words to the recipient, at most 500 characters. */
  note?: string;
  /** The exact principal that made the offer. */
  offeredBy: string;
  /** True when an operator offered an app in operator custody. */
  fromCustody?: boolean;
  /**
   * The organism the app stays bound to: an organism's app given to another of its members, which
   * keeps its grants (spec §19, rule 5). Absent when the app is personal or moves out of the organism.
   */
  keepOrganism?: string;
  /**
   * How many times the owner changed this offer to the same recipient while it was open: 1 (or absent,
   * on an offer written before 2026-12-17) for an offer never changed. An accept that does not name the
   * offer it read is taken only while this is 1 (service.ts acceptTransfer).
   */
  revision?: number;
  offeredAt: string;
  expiresAt: string;
}

/** The terms the recipient reads: a change of any of them is a changed offer. */
export function sameTerms(a: AppTransferOffer, b: AppTransferOffer): boolean {
  return a.to.ownerGhii === b.to.ownerGhii && a.from.ownerGhii === b.from.ownerGhii
    && a.choices.domains === b.choices.domains && a.choices.opening === b.choices.opening
    && a.choices.formerOwner === b.choices.formerOwner && (a.note ?? '') === (b.note ?? '')
    && (a.keepOrganism ?? '') === (b.keepOrganism ?? '') && !!a.fromCustody === !!b.fromCustody;
}

const keyOf = (appId: string) => `${PREFIX}${appId}`;

function asOffer(rec: MemoryRecord | null): AppTransferOffer | null {
  const v = rec?.value as AppTransferOffer | undefined;
  return v && typeof v === 'object' && typeof v.appId === 'string' ? v : null;
}

/**
 * Was the offer made to an earlier account of the recipient's name? An erasure releases the name, and an
 * app is given to a person, so the next holder of the name neither reads nor accepts the offer.
 */
async function madeToAnother(storage: Storage, offer: AppTransferOffer): Promise<boolean> {
  return madeAfter((await storage.getOwner(offer.to.ownerName))?.createdAt, recordIssuedAt(offer.offeredAt));
}

/**
 * Remove the app's offer when `goes` says yes to it, on the version that was read: an offer made or changed
 * meanwhile is read again and judged again. `standing` is the offer that stays, if any. Throws when the
 * offer changed at every try.
 */
async function removeWhen(
  storage: Storage, appId: string, goes: (offer: AppTransferOffer) => boolean | Promise<boolean>,
): Promise<{ removed: boolean; standing: AppTransferOffer | null }> {
  for (let tries = 0; tries < CAS_ATTEMPTS; tries++) {
    const rec = await storage.getMemory(NS, keyOf(appId));
    const offer = asOffer(rec);
    if (!rec || !offer) return { removed: false, standing: null };
    if (!await goes(offer)) return { removed: false, standing: offer };
    // In one transaction: the first delete holds the row, so no new offer gets between it and the second,
    // which takes the row out of the bin.
    const removed = await storage.transaction(async () => {
      if (!await storage.deleteMemoryIfVersion(NS, rec.key, rec.version)) return false;
      await removeOffer(storage, appId);
      return true;
    });
    if (removed) return { removed, standing: null };
  }
  throw new Error(`the offer of ${appId} changed at every try; try again`);
}

/** The open offer of one app, or null; an expired one, or one made to an earlier account, is removed and answers null. */
export async function readOffer(storage: Storage, appId: string, now = Date.now()): Promise<AppTransferOffer | null> {
  return (await removeWhen(storage, appId, async o => Date.parse(o.expiresAt) <= now || await madeToAnother(storage, o))).standing;
}

export async function writeOffer(storage: Storage, offer: AppTransferOffer): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: keyOf(offer.appId), ownerGaii: NS, value: offer, visibility: 'private', tags: ['app-transfer'],
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

/** Remove an offer for good: an answered or withdrawn offer is no record anyone restores. */
export async function removeOffer(storage: Storage, appId: string): Promise<void> {
  await storage.bulkDeleteMemory([{ ownerGaii: NS, key: keyOf(appId) }]);
  await storage.pruneMemoryHistory(NS, keyOf(appId), 0);
}

/** Remove the offer that was read. One made or changed since stays: what the caller decided was not about that one. */
export async function removeOfferAsRead(storage: Storage, read: AppTransferOffer): Promise<void> {
  await removeWhen(storage, read.appId, o => o.offeredAt === read.offeredAt && o.to.ownerGhii === read.to.ownerGhii);
}

/**
 * Remove every offer made to or by an account that is being erased. The offers of its apps that go on are
 * the new holder's own, so they stay.
 */
export async function removeOffersOf(storage: Storage, ownerGhii: string): Promise<number> {
  const rows = await storage.listAllMemoryByKeyShape(PREFIX, '', { valueContains: ownerGhii });
  const names = (o: AppTransferOffer): boolean => o.to.ownerGhii === ownerGhii || o.from.ownerGhii === ownerGhii;
  let removed = 0;
  for (const r of rows) {
    const offer = r.ownerGaii === NS ? asOffer(r) : null;
    if (offer && names(offer) && (await removeWhen(storage, offer.appId, names)).removed) removed++;
  }
  return removed;
}

/**
 * The open offers that name one account, read by that account: the records whose value holds its GHII
 * (a coarse filter in storage that may select a namesake's too, never fewer), then `side` decides. The
 * cap is applied after the filter, so the offers of other accounts never push this account's out of
 * its own list (F-8d38de4177). An offer that readOffer removes is removed on the way.
 */
async function offersNaming(storage: Storage, ownerGhii: string, side: (o: AppTransferOffer) => boolean, now: number): Promise<AppTransferOffer[]> {
  const rows = await storage.listAllMemoryByKeyShape(PREFIX, '', { valueContains: ownerGhii });
  const out: AppTransferOffer[] = [];
  for (const r of rows) {
    if (r.ownerGaii !== NS) continue;
    let offer = asOffer(r);
    if (!offer || !side(offer)) continue;
    // readOffer removes it, and answers a new offer made meanwhile.
    if (Date.parse(offer.expiresAt) <= now || await madeToAnother(storage, offer)) offer = await readOffer(storage, offer.appId, now);
    if (!offer || !side(offer)) continue;
    out.push(offer);
    if (out.length >= LIST_CAP) break;
  }
  return out;
}

/** The open offers made to one owner (their GHII). */
export async function listOffersTo(storage: Storage, ownerGhii: string, now = Date.now()): Promise<AppTransferOffer[]> {
  return offersNaming(storage, ownerGhii, o => o.to.ownerGhii === ownerGhii, now);
}

/** The open offers one owner made (their GHII). */
export async function listOffersFrom(storage: Storage, ownerGhii: string, now = Date.now()): Promise<AppTransferOffer[]> {
  return offersNaming(storage, ownerGhii, o => o.from.ownerGhii === ownerGhii, now);
}
