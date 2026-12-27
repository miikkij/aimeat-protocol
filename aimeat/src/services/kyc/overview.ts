/**
 * @file src/services/kyc/overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three views that are not one organism's cards: the person's own (their
 *   verification history and the organisms they gave it to), the organisms where the person does
 *   customer due diligence, and the operator's counts.
 *
 *   THE OPERATOR COUNTS AND NEVER NAMES. The operator is not the firm: it sees whether the lists are
 *   fresh, how many cards each obliged organism keeps, by status and risk, how many are due and how
 *   many carry an open hit, and nothing that names a customer. Suspicions are not counted at all, not
 *   even as a number (AMLR art. 73: their existence is not disclosed outside the firm).
 * @structure kycMine · kycOrganismsOf · kycOperatorView · kycRefreshLists
 * @version-history
 *   v1.2.0 — 2026-12-24 — The organism list says when only the old records are open (`oldRecordsOnly`) and whether an
 *     officer would read a suspicion marked now (`officerInForce`) (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-23 — The operator's view says which list is missing or too old, a shorter list is accepted by
 *     choice, and the role comes from people.ts (security review portion 44). A person's own view gives
 *     no hash of their identity code (F-6f5e6dafa4) and the level the provider stated.
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import type { CallerContext } from '../caller-context.js';
import { amlMode, readAmlDeclarations } from '../aml-record/gate.js';
import { assuranceOf, readDisclosures, readVerificationHistory, withoutHash } from '../account/verification-history.js';
import { KycError, reachesOldRecords, serverDoesKyc, type KycDeps } from './access.js';
import { DEFAULT_MAX_AGE_DAYS, listGaps, listMetas, sanctionsSources } from './screening/store.js';
import { kycRoleOf, officersNow } from './internal/people.js';
import { runKycLists } from './jobs.js';
import { listHeads, organismsWithKyc, readSettings, reviewIsDue } from './store.js';

export async function kycMine(deps: KycDeps, caller: CallerContext) {
  if (caller.visitor) throw new KycError(403, 'KYC_VISITOR', 'A session from another node has no verification history here.');
  const history = await readVerificationHistory(deps.storage, caller.ownerGhii);
  return {
    verifications: history.map(v => ({ ...withoutHash(v), eidasLevel: assuranceOf(v) })),
    disclosures: await readDisclosures(deps.storage, caller.ownerGhii),
    note: 'A disclosure cannot be taken back from the firm: the anti-money-laundering law keeps its copy for five years after the relationship ends (AMLR art. 77).',
  };
}

/**
 * The obliged organisms the caller belongs to, with the caller's KYC role in each. `oldRecordsOnly`: the server has
 * stopped customer due diligence and this caller finishes what is on record (access.ts reachesOldRecords).
 * `officerInForce`, for a caller with a role: whether anybody would read a suspicion marked now.
 */
export async function kycOrganismsOf(deps: KycDeps, caller: CallerContext) {
  if (caller.visitor) return { mode: amlMode(deps.config), organisms: [] };
  const declared = new Set((await readAmlDeclarations(deps.storage, deps.config.nodeId))
    .filter(d => d.scope.kind === 'organism').map(d => (d.scope as { organismId: string }).organismId));
  const out: Array<{ id: string; name: string; role: string; declared: boolean; oldRecordsOnly?: true; officerInForce?: boolean }> = [];
  const open = serverDoesKyc(deps.config);
  for (const m of await deps.storage.listMembershipsByGhii(caller.owner)) {
    if (m.status !== 'active') continue;
    const org = await deps.storage.getOrganism(m.organismId);
    if (!org) continue;
    const settings = await readSettings(deps.storage, deps.config.nodeId, org.id);
    const role = await kycRoleOf(deps.storage, org.id, settings, caller.ownerGhii);
    if (role === 'none' && !declared.has(org.id)) continue;
    out.push({
      id: org.id, name: org.name, role, declared: declared.has(org.id),
      ...(!open && await reachesOldRecords(deps, caller, org.id, role) ? { oldRecordsOnly: true as const } : {}),
      ...(open && role !== 'none' ? { officerInForce: (await officersNow(deps.storage, org.id, settings)).length > 0 } : {}),
    });
  }
  return { mode: amlMode(deps.config), organisms: out };
}

export async function kycOperatorView(deps: KycDeps, caller: CallerContext) {
  if (!await caller.operator()) throw new KycError(403, 'OPERATOR_ONLY', 'The operator\'s view of customer due diligence.');
  const today = new Date().toISOString().slice(0, 10);
  const organisms: Array<{ id: string; name: string; cards: number; byStatus: Record<string, number>; byRisk: Record<string, number>; due: number; openHits: number; notScreened: number; officers: number }> = [];
  for (const orgId of await organismsWithKyc(deps.storage, deps.config.nodeId)) {
    const org = await deps.storage.getOrganism(orgId);
    const heads = await listHeads(deps.storage, deps.config.nodeId, orgId);
    const settings = await readSettings(deps.storage, deps.config.nodeId, orgId);
    const count = (k: (h: typeof heads[number]) => string | null) => heads.reduce<Record<string, number>>((a, h) => { const v = k(h) ?? 'none'; a[v] = (a[v] ?? 0) + 1; return a; }, {});
    organisms.push({
      id: orgId, name: org?.name ?? orgId, cards: heads.length, byStatus: count(h => h.status), byRisk: count(h => h.risk),
      due: heads.filter(h => reviewIsDue(h, today)).length,
      openHits: heads.filter(h => h.sanctions === 'possible').length,
      notScreened: heads.filter(h => h.status !== 'ended' && h.sanctions === 'not-screened').length,
      officers: (await officersNow(deps.storage, orgId, settings)).length,
    });
  }
  const { urls } = sanctionsSources(deps.config);
  const lists = await listMetas(deps.storage, deps.config.nodeId);
  return {
    mode: amlMode(deps.config),
    ai: deps.config.kycAi,
    sources: Object.keys(urls),
    lists,
    // What is missing from the lists now, and the age after which one counts as too old.
    gaps: listGaps(lists, deps.config),
    maxAgeDays: deps.config.kycListMaxAgeDays ?? DEFAULT_MAX_AGE_DAYS,
    organisms,
  };
}

/**
 * The operator fetches the sanctions lists now (the first time, or after changing the sources), and every
 * open card is screened again. A download much shorter than the stored list is refused; `acceptShorter`
 * takes it, after the operator compared it with the source.
 */
export async function kycRefreshLists(deps: KycDeps, caller: CallerContext, opts: { acceptShorter?: boolean } = {}) {
  if (!await caller.operator()) throw new KycError(403, 'OPERATOR_ONLY', 'Only the operator fetches the sanctions lists.');
  return runKycLists(deps.storage, deps.config, { force: true, acceptShorter: opts.acceptShorter });
}
