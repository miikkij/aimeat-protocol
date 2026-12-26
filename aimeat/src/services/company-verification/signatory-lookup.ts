/**
 * @file src/services/company-verification/signatory-lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the confirmed signatories of a company are shown to an obliged organisation that looks
 *   the company up by its business id (view.ts cardView), the owner's switch for it, and the one notice the
 *   owner gets (Jouni, 2026-12-24).
 *
 *   SHOWN when all three hold: the trade register confirms the company with the business id and the name it
 *   has now (register-name.ts), the list has at least one confirmed person, and the owner has not switched
 *   it off. The switch is on until the owner changes it.
 *
 *   THE NOTICE depends on the owner's own acts only: the check, the confirmation, a changed name or business
 *   id. It is sent once for each business id. The marker is written before the notice, on the record's
 *   version, so two acts at the same time send one notice.
 *
 *   A LOOKUP LEAVES NOTHING. Nothing is stored, counted, logged or sent when somebody looks the company up:
 *   a lookup means that a firm opened a customer card, and its time or number could tell the customer of a
 *   suspicion (AMLR art. 73). Keep it so: cardView reads this record and never writes it.
 *
 *   THE RECORD is a service record of the owner (services/service-records.ts), so the account export carries
 *   it and the account erasure removes it. Deleting the company removes its record (routes/companies.ts).
 * @structure signatoryLookup · signatoriesShown · lookupWire · tellSignatoriesShown · switchSignatoryLookup ·
 *   forgetSignatoryLookup · tellSignatoriesShownOnce
 * @usage const shown = signatoriesShown(company, fields, await signatoryLookup(storage, company));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';
import type { CompanyVerificationFields } from '../../models/company-verification-schemas.js';
import { serviceRecords } from '../service-records.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { currentNodeId } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { registerConfirms } from './internal/register-name.js';

export const SIGNATORY_LOOKUP_PREFIX = 'company-signatory-lookup.';
export const TELL_SIGNATORIES_SHOWN_KEY = 'migrations.company-signatories-shown-told.v1';

/** What the owner has said about one company, and whether the owner has been told. */
export interface SignatoryLookup {
  shown: boolean;
  /** When and by whom the switch was last changed; null when it never was. */
  changedAt: string | null;
  changedBy: string | null;
  /** The business id the owner knows the signatories are shown with. */
  toldFor: string | null;
  toldAt: string | null;
}

type Fields = Partial<Pick<CompanyVerificationFields, 'verification' | 'signatories'>> | null | undefined;

const NEVER_SET: SignatoryLookup = { shown: true, changedAt: null, changedBy: null, toldFor: null, toldAt: null };
const word = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** A value of another shape reads as switched off: nobody is named because a record is damaged. */
function parse(value: unknown): SignatoryLookup {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return { shown: v.shown === true, changedAt: word(v.changedAt), changedBy: word(v.changedBy), toldFor: word(v.toldFor), toldAt: word(v.toldAt) };
}

const records = (storage: Storage) =>
  serviceRecords<SignatoryLookup>(storage, SIGNATORY_LOOKUP_PREFIX, { parse, ownNamespaceWithoutServiceOne: currentNodeId() });

/** The owner's switch for one company as it is now. */
export async function signatoryLookup(storage: Storage, company: Pick<CompanyRecord, 'id' | 'ownerGhii'>): Promise<SignatoryLookup> {
  return await records(storage).get(company.ownerGhii, company.id) ?? NEVER_SET;
}

/** What is missing before the signatories can be shown; null when nothing is. */
function waitsFor(company: CompanyRecord, f: Fields): 'register_check' | 'signatories' | null {
  if (!registerConfirms(company, f?.verification?.businessId)) return 'register_check';
  return f?.signatories?.list.length ? null : 'signatories';
}

/** Whether somebody who looks the company up by its business id reads its signatories. */
export function signatoriesShown(company: CompanyRecord, f: Fields, lookup: SignatoryLookup): boolean {
  return lookup.shown && waitsFor(company, f) === null;
}

/** The state as the company's owner reads it. */
export function lookupWire(company: CompanyRecord, f: Fields, lookup: SignatoryLookup): Record<string, unknown> {
  return {
    on: lookup.shown, visible_now: signatoriesShown(company, f, lookup),
    waits_for: lookup.shown ? waitsFor(company, f) : null,
    changed_at: lookup.changedAt, changed_by: lookup.changedBy,
  };
}

/**
 * Tell the owner once that the signatories are now shown to an organisation that knows the business id, and
 * where to stop it. Call it after an act of the owner that can start it. True when the notice was sent.
 */
export async function tellSignatoriesShown(storage: Storage, company: CompanyRecord): Promise<boolean> {
  const fields = await storage.getCompanyVerification(company.id);
  const id = company.businessId?.trim() ?? '';
  const due = (l: SignatoryLookup) => signatoriesShown(company, fields, l) && l.toldFor !== id;
  if (!due(await signatoryLookup(storage, company))) return false;
  let tell = false;
  const at = new Date().toISOString();
  await records(storage).update(company.ownerGhii, company.id, (live) => {
    const now = live ?? NEVER_SET;
    tell = due(now);
    return tell ? { ...now, toldFor: id, toldAt: at } : now;
  });
  if (!tell) return false;
  await notify(storage, company.ownerGhii, {
    type: 'company.signatories_visible', title: `The signatories of ${company.name} can now be looked up`,
    body: `The trade register confirms ${company.name}. From now on an organisation on this server that must by law identify the companies it deals with, and that knows the business ID, sees the names of the signatories, their roles and how they sign. You can stop this on the Companies page, in the section Signatories.`,
    link: `/v1/profile?tab=companies&open=${encodeURIComponent(company.id)}`,
    i18n: { key: 'company_signatories_visible', vars: { company: company.name } },
  });
  emitChange('notifications', company.ownerGhii);
  return true;
}

/** Write the switch. The caller has checked that the company is the owner's (signatories.ts setSignatoriesShown). */
export async function switchSignatoryLookup(storage: Storage, company: CompanyRecord, by: string, shown: boolean): Promise<void> {
  const fields = await storage.getCompanyVerification(company.id);
  const at = new Date().toISOString();
  await records(storage).update(company.ownerGhii, company.id, (live) => {
    const now = live ?? NEVER_SET;
    if (live && now.shown === shown) return now;
    const next: SignatoryLookup = { ...now, shown, changedAt: at, changedBy: by };
    // The owner who switches it on while the signatories can be shown knows it already.
    return signatoriesShown(company, fields, next) ? { ...next, toldFor: company.businessId?.trim() ?? null, toldAt: at } : next;
  });
}

/** The company is deleted: its record goes with it. */
export async function forgetSignatoryLookup(storage: Storage, company: Pick<CompanyRecord, 'id' | 'ownerGhii'>): Promise<void> {
  await records(storage).delete(company.ownerGhii, company.id);
}

const PAGE = 200;

/**
 * Start step, once on a node: the owners of the companies whose signatories were shown already get the same
 * notice. The marker on each record keeps a step that is run again from telling anybody twice. Answers how
 * many were told, or null when the step has run.
 */
export async function tellSignatoriesShownOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<number | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, TELL_SIGNATORIES_SHOWN_KEY);
  if (!claim) return null;
  try {
    let told = 0;
    for (let offset = 0; ; offset += PAGE) {
      const page = await storage.listCompanies({ status: 'active', limit: PAGE, offset });
      for (const company of page) if (await tellSignatoriesShown(storage, company)) told++;
      if (page.length < PAGE) break;
    }
    if (told) logger.info('[companies] owners told that their signatories can be looked up by the business id', { told });
    await claim.finish({ at: new Date().toISOString(), told });
    return told;
  } catch (err) {
    await claim.release();
    throw err;
  }
}
