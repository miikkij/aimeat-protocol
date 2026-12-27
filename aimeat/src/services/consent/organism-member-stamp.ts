/**
 * @file src/services/consent/organism-member-stamp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-only start step that records, on every consent to an organism given before
 *   2026-12-13, whether its giver gave it as a member (`givenAsMember`, services/consent/internal/organism-member.ts),
 *   so the rule "a consent given as a member ends with the membership" holds for them too (decision 9 of
 *   2026-12-13).
 *
 *   THE EVIDENCE. A consent counts as given by a member when its giver's account is an active member of
 *   the organism now, or is blocked there (only a member is blocked), or when the route that wrote it
 *   asks for an active membership first: a workspace contribution share (purpose
 *   `workspace-contribution`, a pattern under `organism.<id>.`) and a knowledge package shared with the
 *   organism (a pattern under `packages/`). Such a consent is stamped `true` and ends when the
 *   membership ends.
 *
 *   WHAT IT CANNOT DECIDE. A leave deletes the membership row, so a consent given through POST
 *   /v1/consent by an account that is no member now is either from a member who left or from a person
 *   who never joined. It is stamped `false` and keeps opening what it opened before, and the step
 *   names those consents in one Security page incident, nothing else changed. The person who gave one
 *   ends it in the Data Wallet.
 * @structure ORGANISM_CONSENT_STAMP_STEP_KEY · ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE · stampOrganismConsentsOnce(storage, config)
 * @usage await stampOrganismConsentsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 9 of 2026-12-13).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, ConsentRecord } from '../../storage/interface.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { packageNamespaces } from '../knowledge-record/package-copy.js';
import { recordSecurityIncident } from '../security-incident.js';
import { GIVEN_AS_MEMBER_KEY, organismOfRecipient } from './internal/organism-member.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const ORGANISM_CONSENT_STAMP_STEP_KEY = 'migrations.2026-12-13.organism-consent-given-as-member';

/** The Security page incident's type for the consents whose giver's membership could not be told. */
export const ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE = 'organism_consent_giver_unknown';

/** How many identities one consent read asks for. */
const READ_CHUNK = 500;
/** How many consent ids the incident's text names; the count is always whole. */
const NAMED_IN_INCIDENT = 50;

/** Whether the route that wrote `c` asks for an active membership in `orgId` before writing it. */
function writtenByMemberGatedRoute(c: ConsentRecord, orgId: string): boolean {
  return c.purpose === 'workspace-contribution' || c.dataPattern.startsWith(`organism.${orgId}.`) || c.dataPattern.startsWith('packages/');
}

/**
 * Stamp every active organism consent that carries no `givenAsMember` yet, once per node. Throws when a
 * read or a write fails, and then leaves no record, so the next start tries again; a consent stamped by
 * a failed run keeps its stamp.
 */
export async function stampOrganismConsentsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; asMember?: number; unknown?: number }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, ORGANISM_CONSENT_STAMP_STEP_KEY);
  if (!claim) return { ran: false };
  try {
    const identities = await packageNamespaces(storage, config.nodeId);
    const memberships = new Map<string, boolean>();
    const wasMember = async (orgId: string, account: string): Promise<boolean> => {
      const k = `${orgId}\u0000${account}`;
      if (!memberships.has(k)) {
        const m = await storage.getMembership(orgId, account);
        memberships.set(k, !!m && (m.status === 'active' || m.status === 'banned'));
      }
      return memberships.get(k)!;
    };
    let asMember = 0;
    const unknown: string[] = [];
    for (let i = 0; i < identities.length; i += READ_CHUNK) {
      const byHolder = await storage.listConsentsForAgents(identities.slice(i, i + READ_CHUNK), { status: 'active' });
      for (const consents of Object.values(byHolder)) {
        for (const c of consents) {
          const orgId = organismOfRecipient(c.recipient);
          if (!orgId || c.metadata?.[GIVEN_AS_MEMBER_KEY] !== undefined) continue;
          const account = localAccountOf(c.ownerGaii) ?? '';
          const member = writtenByMemberGatedRoute(c, orgId) || (!!account && await wasMember(orgId, account));
          await storage.updateConsent(c.id, { metadata: { ...(c.metadata ?? {}), [GIVEN_AS_MEMBER_KEY]: member } });
          if (member) asMember++; else unknown.push(c.id);
        }
      }
    }
    if (unknown.length) {
      const named = unknown.slice(0, NAMED_IN_INCIDENT).join(', ');
      await recordSecurityIncident(storage, config, {
        type: ORGANISM_CONSENT_GIVER_UNKNOWN_TYPE,
        code: 'ORGANISM_CONSENT_GIVER_UNKNOWN',
        actorGhii: `system@${config.nodeId}`,
        actorName: 'node',
        source: 'boot',
        detail: `${unknown.length} consent(s) to an organism were given by an account that is no member of that organism now. `
          + 'A consent given as a member ends when the membership ends, but leaving deletes the membership, so the node cannot tell a '
          + 'member who left from a person who never joined. These consents were kept as they are and keep opening what they opened before. '
          + `The person who gave one ends it in the Data Wallet (DELETE /v1/consent/{id}). Consents: ${named}`
          + `${unknown.length > NAMED_IN_INCIDENT ? ` and ${unknown.length - NAMED_IN_INCIDENT} more` : ''}.`,
        params: { count: String(unknown.length) },
      });
      logger.warn(`${unknown.length} organism consent(s) whose giver's membership could not be told were kept; see the Security page`);
    }
    await claim.finish({ at: new Date().toISOString(), asMember, unknown: unknown.length });
    return { ran: true, asMember, unknown: unknown.length };
  } catch (err) {
    await claim.release();
    throw err;
  }
}
