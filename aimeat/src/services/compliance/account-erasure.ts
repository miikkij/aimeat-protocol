/**
 * @file src/services/compliance/account-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the node's compliance records. They are records of
 *   system@<node>, which the account cascade does not reach, and an erased name is released for reuse,
 *   so what still holds the name would be read as the next holder's.
 *
 *   WHAT GOES: the documents of the person's apps, and the dates on which the node asked or reminded
 *   the person (ask-makers.ts, ai-act-status.ts). An operator's own address leaves the list that gets the
 *   compliance report by e-mail (compliance-record/report-mail-list.ts). This runs while the account's rows
 *   exist, because that list is compared with them.
 *
 *   WHAT STAYS WITHOUT THE NAME: an entry of the use-case register about the person's use of AI. The
 *   register is the operator's record that the use existed, so the entry keeps its answers and its
 *   class, and names the erasure's pseudonym as its account and in its title. The person's identities
 *   in the rest of the register (who changed an entry, who sent an answer) get the same pseudonym. Only
 *   the operator removes an entry. The other compliance documents of the node, of organisms and of other
 *   people's apps stay too, with the pseudonym where they name the person or their agents as who changed,
 *   answered, prepared, asked for, approved or confirmed something. A confirmation by somebody who has
 *   gone counts as it does when they leave the organism: the place reads as unconfirmed (domain-floor.ts).
 *   The account name in a data subject request stays, as the proof that the erasure was done. The stored
 *   reports stay with their figures, and name the pseudonym wherever they named the person
 *   (stored-reports.ts).
 * @structure eraseAccountFromCompliance()
 * @usage const line = await eraseAccountFromCompliance(storage, nodeId, { name, ghii }, pseudonym);
 * @version-history
 *   v1.2.0 — 2026-12-29 — An operator's address leaves the list of the mailed report (security review portion 90,
 *     C-3; Jouni, 2026-12-29).
 *   v1.1.0 — 2026-12-25 — The stored reports too (security review, item 52.3; Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-52535c6294, F-ff371686bb, F-ffec79c2ee);
 *     the names in the other compliance documents (after the change proof).
 */
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { emitChange } from '../event-bus.js';
import { renamer } from '../incident-record/person-names.js';
import { UNCHANGED, updateMemoryRecord, updateRecord } from '../record-cas.js';
import { forgetOnboardingRemindersOf } from './ai-act-status.js';
import { forgetMakerAsksOf } from './ask-makers.js';
import { removeAppDocsOfOwner, scopeOfKey } from '../compliance-record/docs.js';
import { COMPLIANCE_DOC_KINDS } from '../compliance-record/docs-schemas.js';
import { systemGhiiFor, USECASES_KEY, type ComplianceUseCase } from '../compliance-record/register.js';
import { takeEndedOperatorOffReportMail } from '../compliance-record/report-mail-list.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { forgetInStoredReports } from './stored-reports.js';

type Register = { usecases: ComplianceUseCase[] };
const registerOf = (v: unknown): Register => {
  const list = (v as Partial<Register> | null | undefined)?.usecases;
  return { usecases: Array.isArray(list) ? list : [] };
};

/** The person's entries and identities in the use-case register, under the pseudonym. Answers how many entries changed. */
async function forgetInUseCases(storage: Storage, nodeId: string, person: { name: string; ghii: string }, pseudonym: string): Promise<number> {
  const rename = renamer(person, pseudonym);
  let changed = 0;
  await updateRecord(storage, systemGhiiFor(nodeId), USECASES_KEY, registerOf, (cur) => {
    changed = 0;
    const usecases = cur.usecases.map((uc) => {
      const theirs = !!uc.ownerGhii && rename.names(uc.ownerGhii);
      const next = {
        ...(rename.record(uc, false) as ComplianceUseCase),
        ...(uc.updatedBy && rename.names(uc.updatedBy) ? { updatedBy: pseudonym } : {}),
        ...(theirs ? { ownerGhii: pseudonym, title: `Erased account ${pseudonym}` } : {}),
      };
      if (JSON.stringify(next) === JSON.stringify(uc)) return uc;
      changed++;
      return next;
    });
    return changed ? { usecases } : UNCHANGED;
  }, { tag: 'usecases', tags: ['compliance', 'usecases'] });
  if (changed) emitChange('compliance');
  return changed;
}

/** The fields of a compliance document's entry that name who did something. */
const NAME_FIELDS = ['updatedBy', 'preparedBy', 'requestedBy', 'approvedBy'];

type Entry = Record<string, unknown>;
const isObject = (v: unknown): v is Entry => !!v && typeof v === 'object' && !Array.isArray(v);

/** One entry of a compliance document, or a document that is one object, without the person. */
function forgetInEntry(entry: Entry, swap: (v: unknown) => unknown, name: string): Entry {
  const next: Entry = { ...entry };
  for (const field of NAME_FIELDS) if (field in next) next[field] = swap(next[field]);
  // Who sent each answer: one name per question, or per framework and question.
  const senders = (v: unknown): unknown => (isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, senders(x)])) : swap(v));
  if (next.answerSentBy) next.answerSentBy = senders(next.answerSentBy);
  if (Array.isArray(next.containers)) {
    next.containers = next.containers.map((c: unknown) => (isObject(c) && isObject(c.confirmed) ? { ...c, confirmed: { ...c.confirmed, by: swap(c.confirmed.by) } } : c));
  }
  // Which contact heard of an approval, as `<account name>:<outcome>`.
  if (isObject(next.contactTold)) {
    next.contactTold = Object.fromEntries(Object.entries(next.contactTold).map(([k, v]) => {
      const at = String(v).indexOf(':');
      return [k, at < 0 ? swap(v) : `${String(swap(String(v).slice(0, at)))}${String(v).slice(at)}`];
    }));
  }
  // An organism's privacy contact is a member's bare name: with the member gone there is none.
  if (next.privacyContact === name) delete next.privacyContact;
  return next;
}

/** The person's names in every other compliance document, under the pseudonym. Answers how many documents changed. */
async function forgetInDocs(storage: Storage, nodeId: string, person: { name: string; ghii: string }, pseudonym: string): Promise<number> {
  const system = systemGhiiFor(nodeId);
  const rename = renamer(person, pseudonym);
  const swap = (v: unknown): unknown => (typeof v !== 'string' ? v : rename.names(v) ? pseudonym : rename.record(v, false));
  const without = (value: unknown): unknown => {
    if (!isObject(value)) return value;
    const items = Array.isArray(value.items) ? { items: value.items.map((x: unknown) => (isObject(x) ? forgetInEntry(x, swap, person.name) : x)) } : {};
    return { ...forgetInEntry(value, swap, person.name), ...items };
  };
  const names = (value: unknown): boolean => JSON.stringify(without(value)) !== JSON.stringify(value);
  let changed = 0;
  for (const kind of COMPLIANCE_DOC_KINDS) {
    const { items } = await listAllMemoryPages(storage, { ownerPrefix: system, prefix: `compliance.${kind}`, excludeVersionRows: true });
    for (const row of items) {
      if (row.ownerGaii !== system || scopeOfKey(row.key)?.kind !== kind || !names(row.value)) continue;
      if (await updateMemoryRecord(storage, system, row.key, rec => (rec && names(rec.value) ? { value: without(rec.value) } : UNCHANGED))) changed++;
    }
  }
  if (changed) emitChange('compliance');
  return changed;
}

/** Take an erased account out of the compliance records. Answers the line for the deletion log, or null when nothing named it. */
export async function eraseAccountFromCompliance(
  storage: Storage, nodeId: string, person: { name: string; ghii: string }, pseudonym: string,
): Promise<string | null> {
  const parts: Array<[string, number]> = [
    ['compliance_docs', await removeAppDocsOfOwner(storage, nodeId, person.name)],
    ['compliance_usecases', await forgetInUseCases(storage, nodeId, person, pseudonym)],
    ['compliance_names', await forgetInDocs(storage, nodeId, person, pseudonym)],
    ['compliance_reports', await forgetInStoredReports(storage, nodeId, person, pseudonym)],
    ['compliance_reminders', await forgetMakerAsksOf(storage, nodeId, person.name) + await forgetOnboardingRemindersOf(storage, nodeId, person.name)],
    ['compliance_report_mail', isOperatorAccount(await storage.getOwner(person.name)) ? await takeEndedOperatorOffReportMail(storage, nodeId, person.name, 'erased') : 0],
  ];
  return parts.filter(([, n]) => n > 0).map(([what, n]) => `${what}:${n}`).join(',') || null;
}
