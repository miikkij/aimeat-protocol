/**
 * @file src/services/kyc/access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may do what with an organism's customer due diligence, decided once for REST and MCP.
 *
 *   WHEN IT IS ON AT ALL. Only on an obliged organism of a node that lets organisms be obliged: the
 *   operator's setting compliance.aml_mode is `owners` or `node`, and the organism has stored its
 *   declaration (the compliance document `aml`, Compliance page section 13). Otherwise every call
 *   answers KYC_NOT_ENABLED and says which of the two is missing.
 *
 *   ONE EXCEPTION, when the operator turns it off and records remain: the compliance officer, in person,
 *   reads the cards, ends them and extends the hold of an ended one, and reads the suspicions, records a
 *   submission and closes a case (`oldRecords`). Nothing is opened, changed, screened, linked, marked or
 *   drafted, and everybody else gets the same refusal with no word of a card or a suspicion.
 *
 *   ROLES, from the organism's KYC settings (store.ts) and its membership, decided by people.ts, which
 *   holds a named role to the membership and the account it was given to:
 *   - officer: the compliance officer and deputy (AMLR art. 11). Everything, and the only readers of a
 *     suspicion report (art. 73: nobody else may learn of it, the customer least of all).
 *   - staff: the members who do the due diligence: read and write cards, mark a suspicion.
 *   - manager: the organism's creator or admin: the settings, and the cards as staff.
 *   An agent acts with its person's role on cards (chat is the first way in), never on a report, and
 *   never on a human decision: approving a high-risk customer, deciding a screening hit, or extending
 *   a hold is made by the person in person. A visitor from another node gets nothing.
 * @structure KycError · KycRole · KycContext · serverDoesKyc() · reachesOldRecords() · kycContext() · requireCards ·
 *   requireOfficer · requireInPerson
 * @version-history
 *   2026-12-25 — A private organism the caller has no relation to answers as a missing one
 *     (place/known-to.ts; consumer accounts phase 1, row 7).
 *   v1.2.0 — 2026-12-24 — After the server stopped customer due diligence, the officer reads and ends the old
 *     cards, extends a hold, and decides the suspicions that remain (Jouni, 2026-12-24).
 *   v1.1.0 — 2026-12-23 — The role comes from people.ts (security review portion 44, F-fe820234d8).
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { OrganismRecord } from '../../storage/types/organisms-federation.js';
import type { CallerContext } from '../caller-context.js';
import { amlMode, readAmlDeclarations } from '../aml-record/gate.js';
import { agentBarred } from '../place/agent-access.js';
import { holdsRecords, readSettings, safeKeyPart } from './store.js';
import type { KycSettings } from './contract.js';
import { kycRoleOf, type KycRole } from './internal/people.js';
import { knownOrganism } from '../place/known-to.js';

export type { KycRole } from './internal/people.js';

export class KycError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/**
 * A day a caller names for something that already happened, as an ISO time: it can be read, and it is not
 * in the future (one day is allowed for a time zone). The day decides when a record is deleted, so a
 * wrong one is refused and never replaced in silence.
 */
export function knownDay(value: string, field: string): string {
  const t = Date.parse(value);
  if (!Number.isFinite(t)) throw new KycError(400, 'INVALID_INPUT', `${field} must be a date (YYYY-MM-DD) or a time (ISO 8601).`);
  if (t > Date.now() + 86_400_000) throw new KycError(400, 'INVALID_INPUT', `${field} is in the future. Record it on the day it happens.`);
  return new Date(t).toISOString();
}

export interface KycDeps { storage: Storage; config: AimeatConfig }

export interface KycContext {
  org: string;
  organism: OrganismRecord;
  settings: KycSettings;
  role: KycRole;
  /** The caller acts as an agent (or app) of its person, not the person in person. */
  agent: boolean;
  /** Who writes, as recorded on a version: the principal (GHII, or the agent's GAII). */
  by: string;
  /** The server has stopped customer due diligence: the officer finishes what is on record, and nothing new is made. */
  closed?: boolean;
}

/** Whether the operator lets organisms do customer due diligence on this server now. */
export function serverDoesKyc(config: AimeatConfig): boolean {
  const mode = amlMode(config);
  return mode === 'owners' || mode === 'node';
}

/**
 * Whether the caller is the compliance officer, in person, of an organism that still holds a customer card or a
 * suspicion; a suspicion may name no card. When the server has stopped customer due diligence, that is the one
 * person who still reads and finishes them (Jouni, 2026-12-24). The role is asked before the records are, and
 * nobody else learns from an answer that any exist (AMLR art. 73).
 */
export async function reachesOldRecords(deps: KycDeps, caller: CallerContext, org: string, role: KycRole): Promise<boolean> {
  return caller.isPerson && !caller.visitor && role === 'officer' && holdsRecords(deps.storage, deps.config.nodeId, org);
}

/**
 * The organism's KYC context for this caller; refuses when KYC is not on for it. `oldRecords` is for the reads
 * of a card and a suspicion and for what finishes them (the end, a longer hold, a decision): they stay open to
 * reachesOldRecords() after the server has stopped, with `closed` set on the context.
 */
export async function kycContext(deps: KycDeps, caller: CallerContext, org: string, opts: { oldRecords?: boolean } = {}): Promise<KycContext> {
  if (!safeKeyPart(org)) throw new KycError(400, 'INVALID_ORGANISM', 'Not an organism id.');
  if (caller.visitor) throw new KycError(403, 'KYC_VISITOR', 'A session from another node does not reach customer due diligence here.');
  // A private organism the caller has no relation to answers as a missing one.
  const organism = await knownOrganism(deps.storage, org, { principal: caller.principal, owner: caller.owner, auth: caller.auth });
  if (!organism) throw new KycError(404, 'ORGANISM_NOT_FOUND', 'No such organism.');
  if (!serverDoesKyc(deps.config)) {
    if (opts.oldRecords) {
      const settings = await readSettings(deps.storage, deps.config.nodeId, org);
      const role = await kycRoleOf(deps.storage, org, settings, caller.ownerGhii);
      if (await reachesOldRecords(deps, caller, org, role)) return { org, organism, settings, role, agent: false, by: caller.principal, closed: true };
    }
    throw new KycError(403, 'KYC_NOT_ENABLED',
      'Customer due diligence is off on this server: its operator has not let organisms be obliged entities (setting compliance.aml_mode). '
      + 'Ask the operator (support@operators) to set it to "owners" if this organism does obliged work here.');
  }
  const declared = (await readAmlDeclarations(deps.storage, deps.config.nodeId))
    .some(d => d.scope.kind === 'organism' && d.scope.organismId === org);
  if (!declared) {
    throw new KycError(403, 'KYC_NOT_ENABLED',
      'This organism has not declared itself an obliged entity. Record its declaration first (aimeat_compliance_register_write, part "aml", '
      + 'or PUT /v1/compliance/docs/aml with the organism scope): the legal person, its business id, sector and compliance officer.');
  }
  if (agentBarred(organism, caller.principal)) throw new KycError(403, 'AGENT_NOT_ADMITTED', 'This organism admits only the agents it lists, and this agent is not on the list.');
  const settings = await readSettings(deps.storage, deps.config.nodeId, org);
  const role = await kycRoleOf(deps.storage, org, settings, caller.ownerGhii);
  return { org, organism, settings, role, agent: !caller.isPerson, by: caller.principal };
}

/** Cards: read and write. Officers, staff and managers, and their agents. */
export function requireCards(ctx: KycContext): void {
  if (ctx.role === 'none') {
    throw new KycError(403, 'KYC_NOT_STAFF',
      'Only active members of the organism who are its compliance officers, its due diligence staff or its admins reach its customer cards. An admin adds the person as a member first, then names them in the KYC settings.');
  }
}

/** Suspicion reports: the officers in person, never an agent (AMLR art. 73). */
export function requireOfficer(ctx: KycContext): void {
  if (ctx.role !== 'officer') throw new KycError(403, 'KYC_NOT_OFFICER', 'Only the compliance officer and the deputy read and write suspicion reports.');
  if (ctx.agent) throw new KycError(403, 'KYC_OFFICER_IN_PERSON', 'A suspicion report is read and written by the officer in person, never by an agent or an app.');
}

/** A decision a person makes in person: an agent may prepare it, not make it. */
export function requireInPerson(ctx: KycContext, what: string): void {
  if (ctx.agent) throw new KycError(403, 'KYC_DECISION_IN_PERSON', `${what} is a person's decision: the person makes it signed in themselves, on the Knowing the customer page, or you ask them to.`);
}

/** The settings: an admin of the organism, or an officer, in person. */
export function requireSettings(ctx: KycContext): void {
  if (ctx.role !== 'manager' && ctx.role !== 'officer') throw new KycError(403, 'KYC_NOT_MANAGER', 'Only an admin of the organism or its compliance officer changes the KYC settings.');
  requireInPerson(ctx, 'Changing who does customer due diligence');
}
