/**
 * @file src/services/app/transfer/erasure-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The apps of an account being erased, before the erasure deletes anything
 *   (services/owner/erasure.ts calls it first, because the next step deletes every record the person
 *   holds, the apps' audit logs among them). Plan Development doc-mxf06bhe66q5 §2 and §4; rulings of
 *   2026-12-08.
 *
 *   HANDED ON. An app the person left to the operator, or chose to give to a named account, or that has
 *   other users and no choice, goes to the custody account (service.ts placeInCustody); a `give` also
 *   becomes an offer from custody to the named account, who accepts it later. Every other app is
 *   deleted by the erasure's own steps, as before. An app that belongs to an organism goes to the one
 *   who holds it for the organism (organism-binding/hooks.ts handBoundAppOnErasure), whatever the
 *   person chose (spec §19, rule 1).
 *
 *   RECORDS A LAW ASKS TO KEEP (ruling 3, setting `apps.legal_records`). Of each app the erasure deletes:
 *   its audit log and the log's yearly archives, its compliance documents and the purchases made of
 *   its products. With `keep` (the default) and `operator-holds` they are copied into the node's legal
 *   hold before the erasure deletes them, with the person's name replaced by the erasure's pseudonym,
 *   and the hold names its holder (the node, or the operator). With `export-and-consent` nothing is
 *   held: the erasure refuses unless the person confirmed that they exported the records and take the
 *   duty on, and that confirmation is kept instead.
 * @structure LegalConsent · LegalRecordsConsentRequired · appsMissingLegalConsent · handAppsOnBeforeErasure
 * @usage const log = await handAppsOnBeforeErasure(deps, { name, ghii, pseudonym, choices, consent });
 * @version-history
 *   2026-12-26 — The open offers made to or by the erased account are removed (security review portion 60).
 *   2026-12-24 — The custody account asked for is never the account being erased (security review, item 45.2).
 *   2026-12-24 — appsMissingLegalConsent: the route asks for the missing confirmation before it checks
 *     a password or spends a one-time code.
 *   2026-12-24 — The compliance documents held for an app are its own, not another app's with the same slug
 *     (compliance-record/docs.ts appDocRecords; security review portion 52, F-2a071410e1). The key kept beside a held record names
 *     the pseudonym too (heldKey).
 *   2026-12-23 — The offer's notification is written in the recipient's language (notices.ts).
 *   2026-12-17 — An app planned for a holder who cannot take it (no custody account, the holder already
 *     has an app of that name, an organism with no interim holder) stays with the person and is deleted
 *     with the account: its records a law asks to keep are now held, or counted in the consent, as for
 *     an app planned for deletion, and the log names it (`app_deleted_no_holder`). They were deleted
 *     without a hold (security review portion 25, u007 note).
 *   v1.1.0 — 2026-12-08 — An organism's app goes to its interim holder (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import { createHash } from 'node:crypto';
import { handBoundAppOnErasure, interimHolderOf } from '../organism-binding/hooks.js';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { appKeySegment } from '../../app-record/record-keys.js';
import { appDocRecords } from '../../compliance-record/docs.js';
import { erasurePlanOf, type ErasureChoice } from './erasure-plan.js';
import { placeInCustody, custodyAccountOf } from './service.js';
import { removeOffersOf, writeOffer } from './internal/offers.js';
import { sendTransferNotice } from './internal/notices.js';

const HOLD_PREFIX = 'legalhold.';
const CONSENT_PREFIX = 'legalconsent.';
const PRODUCT_PURCHASE_NS = 'app-product-purchase';
/** How long the hold keeps a record: the longest bookkeeping duty the node is built for. */
const HOLD_YEARS = 10;

/** The person's confirmation, required with `apps.legal_records` = export-and-consent. */
export interface LegalConsent {
  /** True: the person downloaded the export of the records (their account export). */
  exported: boolean;
  /** True: the person takes on the legal duty to keep them, so none stays with the operator. */
  accepts_duty: boolean;
}

/** The erasure is refused: the setting asks for the person's confirmation and none came. */
export class LegalRecordsConsentRequired extends Error {
  readonly code = 'LEGAL_RECORDS_CONSENT_REQUIRED';
  readonly status = 409;
  constructor(public readonly apps: string[]) {
    super(`This node keeps the records a law asks to keep only with your confirmation: download your account export, then send legal_records_consent { exported: true, accepts_duty: true } with the erasure. The apps whose records it concerns: ${apps.join(', ')}.`);
  }
}

/** The records a law asks to keep of one app the erasure deletes. */
async function legalRecordsOf(storage: Storage, nodeId: string, name: string, ghii: string, filename: string): Promise<MemoryRecord[]> {
  const out: MemoryRecord[] = [];
  const add = async (owner: string, prefix: string, exact?: string) => {
    for (const r of await storage.listMemoryKeysByPrefix(prefix)) {
      if (r.ownerGaii !== owner) continue;
      if (exact !== undefined && r.key !== exact && !r.key.startsWith(`${exact}.archive.`) && !r.key.startsWith(`${exact}.`)) continue;
      const rec = await storage.getMemory(owner, r.key);
      if (rec) out.push(rec);
    }
  };
  await add(ghii, `audit.apps.${filename}`, `audit.apps.${filename}`);
  out.push(...(await appDocRecords(storage, nodeId, { kind: 'app', ownerName: name, app: filename })).map(d => d.rec));
  await add(PRODUCT_PURCHASE_NS, `appprodpur.${appKeySegment(`${name}/${filename}`)}.`);
  return out;
}

/** The person's name and identity in a held record become the erasure's pseudonym. */
function pseudonymised(value: unknown, name: string, ghii: string, pseudonym: string, nodeId: string): unknown {
  const text = JSON.stringify(value ?? null)
    .split(ghii).join(`${pseudonym}@${nodeId}`)
    .split(`"${name}/`).join(`"${pseudonym}/`)
    .split(`"${name}"`).join(`"${pseudonym}"`);
  return JSON.parse(text) as unknown;
}

/** The key a held record had, with the pseudonym where the key names the person: `.app.<name>.`, or the app's hex segment. */
function heldKey(key: string, input: { name: string; ghii: string; pseudonym: string }, filename: string, nodeId: string): string {
  return String(pseudonymised(key, input.name, input.ghii, input.pseudonym, nodeId))
    .replace(`.app.${input.name}.`, () => `.app.${input.pseudonym}.`)
    .replace(appKeySegment(`${input.name}/${filename}`), () => appKeySegment(`${input.pseudonym}/${filename}`));
}

/** Copy `held` into the node's legal hold, pseudonymised, named for `holder`. The count of records held. */
async function holdRecords(
  deps: { storage: Storage; config: AimeatConfig }, input: { name: string; ghii: string; pseudonym: string },
  held: Array<{ filename: string; records: MemoryRecord[] }>, holder: 'node' | 'operator', now: Date,
): Promise<number> {
  const { storage, config } = deps;
  const system = `system@${config.nodeId}`;
  const retainUntil = new Date(now.getTime() + HOLD_YEARS * 365 * 86_400_000).toISOString();
  let n = 0;
  for (const h of held) {
    for (const rec of h.records) {
      const id = createHash('sha256').update(`${rec.ownerGaii}\u0000${rec.key}`).digest('hex').slice(0, 24);
      await storage.setMemory({
        key: `${HOLD_PREFIX}${input.pseudonym}.${id}`, ownerGaii: system, visibility: 'private', tags: ['legal-hold'], ttlHours: null, version: 1,
        createdAt: now.toISOString(), updatedAt: now.toISOString(),
        value: {
          holder, heldAt: now.toISOString(), retainUntil, app: `${input.pseudonym}/${h.filename}`,
          source: { namespace: rec.ownerGaii === input.ghii ? 'owner' : rec.ownerGaii, key: heldKey(rec.key, input, h.filename, config.nodeId) },
          value: pseudonymised(rec.value, input.name, input.ghii, input.pseudonym, config.nodeId),
        },
      });
      n++;
    }
  }
  return n;
}

/**
 * Whether the app planned for a holder can be handed on, asked as the hand-on asks it: the custody
 * account exists and has no app of that name (service.ts placeInCustody), or the organism has an interim
 * holder (organism-binding/hooks.ts handBoundAppOnErasure).
 */
async function handOnPossible(
  deps: { storage: Storage; config: AimeatConfig }, p: { app_id: string; filename: string; will: string }, erasedName: string,
): Promise<boolean> {
  const app = await deps.storage.getAppIdentity(p.app_id);
  if (!app) return false;
  if (p.will === 'organism') {
    const organism = app.organismId ? await deps.storage.getOrganism(app.organismId) : null;
    return !!organism && !!(await interimHolderOf(deps, organism, app.filename, erasedName));
  }
  const holder = await custodyAccountOf(deps, erasedName);
  return !!holder && !(await deps.storage.getAppIdentityByApp(`${holder.name}@${deps.config.nodeId}`, app.filename));
}

/**
 * The apps the erasure deletes: those planned for it, and those planned for a holder who cannot take
 * them (no custody account, or the holder already has an app of that name), which stay with the person
 * and are deleted with the rest. Their records were not held before 2026-12-17 (u007 note).
 */
async function deletedWithAccount(
  deps: { storage: Storage; config: AimeatConfig }, plan: Awaited<ReturnType<typeof erasurePlanOf>>, name: string,
): Promise<Array<{ filename: string }>> {
  const deleting: Array<{ filename: string }> = plan.filter(p => p.will === 'delete');
  for (const p of plan.filter(x => x.will !== 'delete')) {
    if (!(await handOnPossible(deps, p, name))) deleting.push(p);
  }
  return deleting;
}

/**
 * The apps whose records need the person's confirmation that has not come, under
 * `apps.legal_records` = export-and-consent. Asked before a one-time code is spent on an erasure that
 * handAppsOnBeforeErasure would refuse.
 */
export async function appsMissingLegalConsent(
  deps: { storage: Storage; config: AimeatConfig },
  input: { name: string; ghii: string; choices?: Record<string, ErasureChoice>; consent?: LegalConsent | null },
): Promise<string[]> {
  if (deps.config.appLegalRecords !== 'export-and-consent' || (input.consent?.exported && input.consent.accepts_duty)) return [];
  const out: string[] = [];
  for (const p of await deletedWithAccount(deps, await erasurePlanOf(deps, input.ghii, input.choices ?? {}), input.name)) {
    if ((await legalRecordsOf(deps.storage, deps.config.nodeId, input.name, input.ghii, p.filename)).length) out.push(p.filename);
  }
  return out;
}

export async function handAppsOnBeforeErasure(
  deps: { storage: Storage; config: AimeatConfig },
  input: { name: string; ghii: string; pseudonym: string; choices?: Record<string, ErasureChoice>; consent?: LegalConsent | null; by: string },
): Promise<string[]> {
  const { storage, config } = deps;
  const log: string[] = [];
  const plan = await erasurePlanOf(deps, input.ghii, input.choices ?? {});
  const deleting = await deletedWithAccount(deps, plan, input.name);

  // Records a law asks to keep, of the apps the erasure deletes.
  const held: Array<{ filename: string; records: MemoryRecord[] }> = [];
  for (const p of deleting) {
    const records = await legalRecordsOf(storage, config.nodeId, input.name, input.ghii, p.filename);
    if (records.length) held.push({ filename: p.filename, records });
  }
  const now = new Date();
  if (held.length && config.appLegalRecords === 'export-and-consent') {
    if (!input.consent?.exported || !input.consent.accepts_duty) throw new LegalRecordsConsentRequired(held.map(h => h.filename));
    const text = 'I downloaded the export of these records and take on the legal duty to keep them; none stays with the operator.';
    await storage.setMemory({
      key: `${CONSENT_PREFIX}${input.pseudonym}`, ownerGaii: `system@${config.nodeId}`, visibility: 'private', tags: ['legal-consent'], ttlHours: null, version: 1,
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
      value: { by: input.pseudonym, at: now.toISOString(), text, apps: held.map(h => h.filename), records: held.reduce((n, h) => n + h.records.length, 0) },
    });
    log.push(`legal_records_consent:${held.length}`);
  } else if (held.length) {
    log.push(`legal_records_held:${await holdRecords(deps, input, held, config.appLegalRecords === 'operator-holds' ? 'operator' : 'node', now)}`);
  }
  // What stays with the person, and so is deleted with the account, though planned for a holder.
  const staying = new Set(deleting.map(p => p.filename));
  for (const p of plan) if (p.will !== 'delete' && staying.has(p.filename)) log.push(`app_deleted_no_holder:${p.filename}`);

  /**
   * A hand-on refused although it looked possible above (another app took the holder's name in
   * between): the app is deleted with the account, so its records are held now, by the node under
   * export-and-consent too, because the person confirmed nothing for this app.
   */
  const refusedLate = async (filename: string) => {
    if (staying.has(filename)) return;
    log.push(`app_deleted_no_holder:${filename}`);
    const records = await legalRecordsOf(storage, config.nodeId, input.name, input.ghii, filename);
    if (records.length) {
      log.push(`legal_records_held:${await holdRecords(deps, input, [{ filename, records }], config.appLegalRecords === 'operator-holds' ? 'operator' : 'node', now)}`);
    }
  };

  // An organism's apps: to the one who holds them until the organism names a new responsible person.
  let organismApps = 0;
  for (const p of plan.filter(x => x.will === 'organism')) {
    const app = await storage.getAppIdentity(p.app_id);
    if (app && await handBoundAppOnErasure(deps, app, input.name, input.by)) organismApps++;
    else { log.push(`app_organism_refused:${p.filename}`); await refusedLate(p.filename); }
  }
  if (organismApps) log.push(`apps_to_organism:${organismApps}`);

  // Apps handed on: to the custody account, and an offer from there for a named recipient.
  let custody = 0;
  for (const p of plan.filter(x => x.will === 'operator' || x.will === 'give')) {
    const app = await storage.getAppIdentity(p.app_id);
    if (!app) continue;
    const placed = await placeInCustody(deps, app, input.by);
    if (!placed) { log.push(`app_custody_refused:${p.filename}`); await refusedLate(p.filename); continue; }
    custody++;
    if (p.will === 'give' && p.give_to) {
      const to = await storage.getOwner(p.give_to);
      const moved = await storage.getAppIdentity(app.appId);
      if (to && moved) {
        await writeOffer(storage, {
          appId: moved.appId, filename: moved.filename, from: { ownerGhii: moved.ownerGhii, ownerName: moved.ownerName },
          to: { ownerGhii: `${to.name}@${config.nodeId}`, ownerName: to.name }, choices: { domains: 'remove', opening: 'end', formerOwner: 'none' },
          offeredBy: input.by, fromCustody: true, offeredAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + config.appTransferOfferDays * 86_400_000).toISOString(),
        });
        await sendTransferNotice(storage, `${to.name}@${config.nodeId}`, 'offered_after_erasure', { app: moved.filename });
      }
    }
  }
  if (custody) log.push(`apps_to_custody:${custody}`);
  // The offers that name the person: made to them, or by them of an app that is deleted with the account.
  const offers = await removeOffersOf(storage, input.ghii);
  if (offers) log.push(`app_offers_removed:${offers}`);
  return log;
}
