/**
 * @file src/services/app/transfer/offers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The offers to move an app to another owner: one record per app, in the platform
 *   namespace `app-transfer`, keyed by the app's stable id, so an app has at most one open offer and
 *   the offer survives nothing but its own accept, decline, cancel or expiry (app space phase 3,
 *   Development doc-mxf06bhe66q5 §2).
 *
 *   AN EXPIRED OFFER IS NO OFFER. A read past `expiresAt` answers null and removes the record, so an
 *   offer nobody answered never moves an app weeks later.
 * @structure AppTransferChoices · AppTransferOffer · TRANSFER_DOMAIN_CHOICES · TRANSFER_OPENING_CHOICES ·
 *   TRANSFER_FORMER_OWNER_CHOICES · readOffer · writeOffer · removeOffer · listOffersTo · listOffersFrom
 * @usage const offer = await readOffer(storage, appId);
 * @version-history
 *   v1.1.0 — 2026-12-08 — `keepOrganism`: an organism's app given to another member (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';

const NS = 'app-transfer';
const PREFIX = 'apptransfer.';
/** How many open offers one listing reads; the open offers of a node are few. */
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
  offeredAt: string;
  expiresAt: string;
}

const keyOf = (appId: string) => `${PREFIX}${appId}`;

function asOffer(rec: MemoryRecord | null): AppTransferOffer | null {
  const v = rec?.value as AppTransferOffer | undefined;
  return v && typeof v === 'object' && typeof v.appId === 'string' ? v : null;
}

/** The open offer of one app, or null; an expired one is removed and answers null. */
export async function readOffer(storage: Storage, appId: string, now = Date.now()): Promise<AppTransferOffer | null> {
  const offer = asOffer(await storage.getMemory(NS, keyOf(appId)));
  if (!offer) return null;
  if (Date.parse(offer.expiresAt) <= now) {
    await removeOffer(storage, appId);
    return null;
  }
  return offer;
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

async function allOffers(storage: Storage, now: number): Promise<AppTransferOffer[]> {
  const refs = (await storage.listMemoryKeysByPrefix(PREFIX)).filter(r => r.ownerGaii === NS).slice(0, LIST_CAP);
  const out: AppTransferOffer[] = [];
  for (const r of refs) {
    const offer = await readOffer(storage, r.key.slice(PREFIX.length), now);
    if (offer) out.push(offer);
  }
  return out;
}

/** The open offers made to one owner (their GHII). */
export async function listOffersTo(storage: Storage, ownerGhii: string, now = Date.now()): Promise<AppTransferOffer[]> {
  return (await allOffers(storage, now)).filter(o => o.to.ownerGhii === ownerGhii);
}

/** The open offers one owner made (their GHII). */
export async function listOffersFrom(storage: Storage, ownerGhii: string, now = Date.now()): Promise<AppTransferOffer[]> {
  return (await allOffers(storage, now)).filter(o => o.from.ownerGhii === ownerGhii);
}
