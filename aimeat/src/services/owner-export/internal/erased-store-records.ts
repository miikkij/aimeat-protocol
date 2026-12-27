/**
 * @file src/services/owner-export/internal/erased-store-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sections of a person's data export that come from records the node keeps for them
 *   in platform namespaces, which an account erasure (services/owner/erasure.ts) deletes as the
 *   person's own and the export did not carry until 2026-12-13 (decision 4 of the M4 security review,
 *   2026-12-13): their apps' design specs, roadmaps, plans and products, what was bought of those
 *   products, the feedback given on their apps and the feedback they gave, their place on app
 *   rosters, their apps' compliance documents and addresses, their own file stores, their exchange
 *   contracts, their package sales and purchases, their line in each operator service, their
 *   classification exceptions and the new content of theirs that waits for their decision. Each is
 *   read by the reader that sits beside the store's erasure step and uses the erasure's own rule, so
 *   the two cannot drift. erasure-map.ts names, for every erasure step, the section or the reason it
 *   stays out.
 *
 *   WHOSE A ROW IS. A record is the person's when they keep it (their app's spec, roadmap, plan,
 *   products and compliance documents, their store, their contracts and sales) or when it is about
 *   their own act (a membership, a request, a purchase, a feedback item they gave). A counterparty is
 *   named as the other export sections name one (a buyer of their product, a customer of their
 *   contract, who gave feedback on their app, with whom they also hold the message thread). Who else
 *   wrote into a record they keep is not named: a roadmap wish or a spec edit by another developer
 *   says `someone else` in its author field, as a row other people wrote in an app space carries no
 *   author (app-spaces.ts).
 *
 *   WHAT STAYS OUT. A credential: a file store's sealed access key, a domain's DNS verification token,
 *   a purchase's card page ids, an operator service line's reservation nonce.
 * @structure recordSections(deps, who) · othersHidden(value, mine)
 * @usage for await (const [key, value] of recordSections(deps, who)) yield [key, value];
 * @version-history
 *   2026-12-26 — package_records carries the versions the person withdrew or put back (security review portion 63).
 *   2026-12-24 — person_log carries the records of the person's home moves, which the erasure now removes
 *     (security review portion 53, F-dadc799af7).
 *   2026-12-23 — signing_requests: the person's document signing requests, which the erasure now removes
 *     when nobody signed them (services/docsign/erasure.ts; security review portion 51, C1).
 *   2026-12-22 — publish_pending_content reads the requests where they are kept now (publish-requests/records.ts).
 *   2026-12-17 — package_records carries the offers of the person's packages, which the erasure now
 *     pseudonymises, and only the records made since the person's account (secaudit portion 28, F-01817b7f39).
 *   2026-12-20 — app_design_spec_history: the kept earlier revisions of their apps' design specs, which
 *     the erasure deletes with the spec (record-keys.ts eraseAppRecordsOfAuthor).
 *   2026-12-16 — publications: the person's publications and follows (federation phase E).
 *   2026-12-16 — outsider_mark: the end of an outsider's stay and the organisms it was for
 *     (services/account/external.ts, federation phase D.1).
 *   2026-12-15 — mandate_book: the person's mandates and the ones shown to them, which the erasure now
 *     removes (security review, mandates).
 *   2026-12-14 — person_log: the person's persistent identifier and its signed log (federation phase 4).
 *   v1.0.0 — 2026-12-13 — Initial (decision 4 of the M4 security review: the export carries every store
 *     the erasure deletes as the person's own).
 */
import type { AimeatConfig } from '../../../config.js';
import { remoteLogOf, storedHomeLog } from '../../identity-record/person-store.js';
import { moveRecordsOf } from '../../identity-record/move-store.js';
import { readBook } from '../../mandate/book.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { appDesignSpecRecordsOf, appDesignSpecHistoryOf } from '../../app/design-spec.js';
import { appRoadmapRecordsOf } from '../../app/roadmap.js';
import { appPlanRecordsOf } from '../../app/plan.js';
import { appProductRecordsOf } from '../../app-record/products.js';
import { productPurchasesOf } from '../../../commerce/product-sale.js';
import { appFeedbackRecordsOf, feedbackGivenBy } from '../../app/feedback.js';
import { appMembershipOf } from '../../app/member-erasure.js';
import { appDocsOfOwner } from '../../compliance-record/docs.js';
import { listDomainsOfOwner } from '../../app-domains-record/store.js';
import { approvalOf, readApprovals, readOwnerStores } from '../../file-store/owner-file-store.js';
import { entitlementsOfAccount } from '../../entitlement/erasure.js';
import { packageRecordsOf } from '../../packages/sale/package-erasure.js';
import { ledgerIds, readLine } from '../../operator-services-record/ledger.js';
import { exceptionsOfOwner } from '../../classification/exceptions.js';
import { heldContentOfOwner } from '../../publish-requests/public-update-content.js';
import type { WhoExports } from './erased-store-tables.js';
import { externalMarkOf } from '../../account/external.js';
import { publicationRecordsOf } from '../../federation/publications/store.js';
import { signingRequestsOf } from '../../docsign/erasure.js';

/** The fields that name who wrote a part of a record. */
const AUTHOR_FIELDS = new Set(['by', 'updatedBy', 'updatedByPrincipal', 'author', 'statusBy']);
/** Values of those fields that name a role, not a person (a plan choice is made by `owner` or `ai`). */
const ROLE_WORDS = new Set(['owner', 'ai', 'system', '']);
/** What an author field says when another person wrote that part. */
export const SOMEONE_ELSE = 'someone else';

/**
 * A copy of `value` in which every author field that names somebody other than the person says
 * SOMEONE_ELSE. The person's own identities stay, so they can tell their parts from the rest.
 */
export function othersHidden(value: unknown, mine: Set<string>): unknown {
  if (Array.isArray(value)) return value.map(v => othersHidden(v, mine));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = AUTHOR_FIELDS.has(k) && typeof v === 'string' && !ROLE_WORDS.has(v) && !mine.has(v.toLowerCase())
      ? SOMEONE_ELSE : othersHidden(v, mine);
  }
  return out;
}

/** Every spelling of the person, lowercased, for othersHidden. */
const mineOf = (who: WhoExports): Set<string> => new Set([who.name, who.ghii, ...who.agents].map(s => s.toLowerCase()));

/** A record the person keeps, with the other authors in it hidden. */
const kept = (rows: MemoryRecord[], mine: Set<string>) => rows.map(r => othersHidden(r.value, mine));

/** The person's own file stores, never the sealed access key, and the operator's answer on them. */
async function ownFileStores(deps: { storage: Storage; config: AimeatConfig }, name: string) {
  const rec = await readOwnerStores(deps, name);
  const approval = approvalOf(await readApprovals(deps), name);
  if (!rec && !approval) return null;
  return {
    default: rec?.default ?? null,
    reason: rec?.reason ?? null,
    stores: (rec?.stores ?? []).map(s => ({
      name: s.name, store_id: s.storeId, target: s.target, prefix: s.prefix, connected_at: s.connectedAt,
      connected_by: s.connectedBy, last_check: s.lastCheck ?? null, takes: s.takes ?? null, credential_set: !!s.credential,
    })),
    approval: approval ? { state: approval.state, at: approval.at, note: approval.note ?? null } : null,
  };
}

/** The addresses of the person's apps, without the DNS verification token. */
async function appDomains(deps: { storage: Storage; config: AimeatConfig }, name: string) {
  return (await listDomainsOfOwner(deps, name)).map(d => ({
    domain: d.domain, display: d.display, filename: d.filename, label: d.label, primary: d.primary, others: d.others,
    added_by: d.addedBy, added_at: d.addedAt, verified_at: d.verifiedAt ?? null, approval: d.approval,
  }));
}

/** The person's line in each operator service this node runs, without the reservation nonce. */
async function operatorServiceLines(storage: Storage, nodeId: string, name: string) {
  const out = [];
  for (const id of await ledgerIds(storage, nodeId)) {
    const line = await readLine(storage, nodeId, id, name);
    if (!line) continue;
    const rest: Partial<typeof line> = { ...line };
    delete rest.nonce;
    out.push({ service: id, ...rest });
  }
  return out;
}

/** The record-backed sections, in a fixed order. */
export async function* recordSections(
  deps: { storage: Storage; config: AimeatConfig }, who: WhoExports,
): AsyncGenerator<[string, unknown]> {
  const { storage, config } = deps;
  const mine = mineOf(who);

  // The person's apps: what they keep for each, and what was bought of them.
  yield ['app_design_specs', kept(await appDesignSpecRecordsOf(storage, who.name), mine)];
  yield ['app_design_spec_history', (await appDesignSpecHistoryOf(storage, who.name)).map(v => othersHidden(v, mine))];
  yield ['app_roadmaps', kept(await appRoadmapRecordsOf(storage, who.name), mine)];
  yield ['app_plans', kept(await appPlanRecordsOf(storage, who.name), mine)];
  yield ['app_products', kept(await appProductRecordsOf(storage, who.name), mine)];
  yield ['app_product_purchases', (await productPurchasesOf(storage, who.name)).map(({ cardPages: _pages, ...p }) => p)];
  yield ['app_feedback_received', (await appFeedbackRecordsOf(storage, who.name)).map(r => othersHiddenStatus(r, mine))];
  yield ['app_feedback_given', await feedbackGivenBy(storage, who.ghii)];
  // An outsider's stay: its end and the organisms the invitations were for (federation phase D.1).
  yield ['outsider_mark', await externalMarkOf(storage, who.name)];
  // Publications to partners and the ones followed (federation phase E).
  yield ['publications', await publicationRecordsOf(storage, who.name)];
  const roster = await appMembershipOf(storage, who.name);
  yield ['app_roster', {
    members: roster.members, requests: roster.requests, visits: roster.visits, plans: roster.plans,
    blanket_grants: roster.blanketGrants, invites_sent: roster.invitesSent,
  }];
  yield ['app_compliance_docs', await appDocsOfOwner(storage, config.nodeId, who.name)];
  yield ['app_domains', await appDomains(deps, who.name)];

  yield ['own_file_stores', await ownFileStores(deps, who.name)];
  yield ['exchange_contracts', await entitlementsOfAccount(storage, who.name, config.nodeId)];
  const pkg = await packageRecordsOf(storage, { name: who.name, identities: [who.ghii, ...who.agents] });
  yield ['package_records', {
    sales: pkg.sales, purchases: pkg.purchases, seller_list: pkg.sellerList, subscriptions: pkg.subscriptions,
    held_nodes: pkg.heldNodes, requests: pkg.requests, offers: pkg.offers, withdrawals: pkg.withdrawals,
  }];
  yield ['operator_service_lines', await operatorServiceLines(storage, config.nodeId, who.name)];
  yield ['classification_exceptions', await exceptionsOfOwner(storage, config.nodeId, who.ghii)];
  yield ['publish_pending_content', await heldContentOfOwner(deps, who.ghii)];
  // The person's persistent identifier, its signed log and the records of their home moves (federation
  // phase 4): the erasure forgets them.
  const copyId = (await storage.getGHII(who.ghii))?.externalIdentities?.person;
  yield ['person_log', {
    home: await storedHomeLog(storage, who.ghii), copy: copyId ? await remoteLogOf(storage, copyId) : null, moves: await moveRecordsOf(storage, who.ghii),
  }];
  // The person's mandate book: the mandates they gave their agents and the ones other agents showed
  // them, read as the erasure's step removes it (services/mandate/book.ts). Which presentations were
  // counted lately is the node's own bookkeeping, not the person's data.
  const book = await readBook(storage, who.ghii);
  yield ['mandate_book', { mandates: book.mandates.map(({ countedChecks: _counted, ...m }) => m), received: book.received }];
  // The document signing requests the person or their agents made, and the ones they were asked to sign.
  yield ['signing_requests', await signingRequestsOf(storage, who.ghii, (await storage.getOwner(who.name))?.createdAt ?? null)];
}

/**
 * Feedback on the person's app names its giver (the giver wrote to them, and the message thread with
 * the giver is in the export), so only who set an item's status last is hidden when it was another
 * developer of the app.
 */
function othersHiddenStatus<T extends { items: Array<{ statusBy?: string }> }>(rec: T, mine: Set<string>): T {
  return {
    ...rec,
    items: rec.items.map(i => (i.statusBy && !mine.has(i.statusBy.toLowerCase()) ? { ...i, statusBy: SOMEONE_ELSE } : i)),
  };
}
