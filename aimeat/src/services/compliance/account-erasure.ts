/**
 * @file src/services/compliance/account-erasure.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The erasure of an account in the node's compliance records. They are records of
 *   system@<node>, which the account cascade does not reach, and an erased name is released for reuse,
 *   so what still holds the name would be read as the next holder's.
 *
 *   WHAT GOES: the documents of the person's apps, and the dates on which the node asked or reminded
 *   the person (ask-makers.ts, ai-act-status.ts).
 *
 *   WHAT STAYS WITHOUT THE NAME: an entry of the use-case register about the person's use of AI. The
 *   register is the operator's record that the use existed, so the entry keeps its answers and its
 *   class, and names the erasure's pseudonym as its account and in its title. The person's identities
 *   in the rest of the register (who changed an entry, who sent an answer) get the same pseudonym. Only
 *   the operator removes an entry.
 * @structure eraseAccountFromCompliance()
 * @usage const line = await eraseAccountFromCompliance(storage, nodeId, { name, ghii }, pseudonym);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-52535c6294, F-ff371686bb, F-ffec79c2ee).
 */
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { renamer } from '../incident/person-names.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { forgetOnboardingRemindersOf } from './ai-act-status.js';
import { forgetMakerAsksOf } from './ask-makers.js';
import { removeAppDocsOfOwner } from './docs.js';
import { systemGhiiFor, USECASES_KEY, type ComplianceUseCase } from './register.js';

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

/** Take an erased account out of the compliance records. Answers the line for the deletion log, or null when nothing named it. */
export async function eraseAccountFromCompliance(
  storage: Storage, nodeId: string, person: { name: string; ghii: string }, pseudonym: string,
): Promise<string | null> {
  const parts: Array<[string, number]> = [
    ['compliance_docs', await removeAppDocsOfOwner(storage, nodeId, person.name)],
    ['compliance_usecases', await forgetInUseCases(storage, nodeId, person, pseudonym)],
    ['compliance_reminders', await forgetMakerAsksOf(storage, nodeId, person.name) + await forgetOnboardingRemindersOf(storage, nodeId, person.name)],
  ];
  return parts.filter(([, n]) => n > 0).map(([what, n]) => `${what}:${n}`).join(',') || null;
}
