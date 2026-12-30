/**
 * @file src/services/kyc/staff-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an operator or a moderator who reads other people's memory records sees of customer due
 *   diligence. The operator is not the firm: of the organisms of other people it gets the number of customer
 *   cards, and neither a record nor its key (Jouni, 2026-12-30). That suspicion reports exist is not told, not
 *   even as a number (AMLR art. 73), as on the operator's own page (overview.ts).
 *
 *   WHAT STAYS VISIBLE is what the caller reaches as a person of the organism (people.ts kycRoleOf): the cards,
 *   the settings and the receipts for every role, for the person and for the agents the organism admits; a
 *   suspicion report for the compliance officer in person alone. The role decides and not the setting
 *   compliance.aml_mode, so a person's own cards do not disappear when the server stops due diligence.
 *
 *   THE NUMBER is the whole server's for the organisms whose cards the caller does not see, whatever the caller
 *   searched for, so a narrow filter tells nothing about one organism or one key. No total, page or search of
 *   the caller changes with a report either.
 *
 *   Everything under `kyc.org.` is left out unless it is named as visible, so an organism that starts due
 *   diligence between two reads is left out too.
 * @structure KycForStaff · kycForStaff(deps, caller)
 * @usage
 *   const kyc = await kycForStaff({ storage, config }, callerOf(req, config.nodeId, storage));
 *   storage.listAllMemoryMeta({ ...filter, leaveOutKeys: kyc.leaveOut }); if (!kyc.shows(owner, key)) return refuse(403);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { MemoryKeysLeftOut } from '../../storage/repositories/memory.repository.js';
import type { CallerContext } from '../caller-context.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { agentBarred } from '../place/agent-access.js';
import type { KycDeps } from './access.js';
import { kycRoleOf } from './internal/people.js';
import { countCards, isKycKey, keys, organismsWithKyc, readSettings } from './store.js';

export interface KycForStaff {
  /** The records to leave out of a cross-owner read, for the storage to apply before its limit and total. */
  leaveOut: MemoryKeysLeftOut;
  /** Whether the caller may see the record of this owner under this key. True for everything that is not a KYC record. */
  shows(ownerGaii: string, key: string): boolean;
  /** How many the caller is not shown, on the whole server. */
  leftOut(): Promise<{ customer_cards: number }>;
}

export async function kycForStaff(deps: KycDeps, caller: CallerContext): Promise<KycForStaff> {
  const { storage, config: { nodeId } } = deps;
  const except: string[] = [];
  const others: string[] = [];
  for (const org of await organismsWithKyc(storage, nodeId)) {
    const role = caller.visitor || agentBarred(await storage.getOrganism(org), caller.principal)
      ? 'none' : await kycRoleOf(storage, org, await readSettings(storage, nodeId, org), caller.ownerGhii);
    if (role === 'none') others.push(org);
    else if (role === 'officer' && caller.isPerson) except.push(keys.org(org));
    else except.push(keys.customers(org), keys.settings(org), `${keys.org(org)}receipt.`);
  }
  const leaveOut = { ownerGaii: systemGhiiFor(nodeId), prefix: 'kyc.org.', except };
  return {
    leaveOut,
    shows: (ownerGaii, key) => ownerGaii !== leaveOut.ownerGaii || !isKycKey(key) || except.some(p => key.startsWith(p)),
    async leftOut() {
      let customer_cards = 0;
      for (const org of others) customer_cards += await countCards(storage, nodeId, org);
      return { customer_cards };
    },
  };
}
