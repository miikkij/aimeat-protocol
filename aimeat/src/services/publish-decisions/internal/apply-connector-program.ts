/**
 * @file src/services/publish-decisions/internal/apply-connector-program.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner answered the question about a program a computer holds for an agent
 *   (services/connector-programs/programs.ts filed it). Allow records the programs under the request's hash as
 *   allowed on that computer; Don't allow records them as declined. Either way the computer is told
 *   over its tunnel and acts on the hash it holds itself (services/connector/program-decision.ts).
 *   A computer that no longer reports that hash ends the request `outdated`.
 * @structure applyConnectorProgram · connectorProgramDetail · declineConnectorProgram
 * @usage registered in appliers.ts under the kind 'connector-program'; decide.ts adds connectorProgramDetail to the request it answers
 * @version-history
 *   v1.1.0 — 2026-12-17 — connectorProgramDetail: the question as the owner reads it lists every agent's
 *     text under its hash, each named, and the agent that asked (decision 2026-12-17, F-9a22ea9dc4).
 *   v1.0.0 — 2026-10-31 — Initial (wish-koneen-ohjelmaluettelo-nodeen-sallitut-ja-hyv-ksynt-odottava).
 */
import { localAccountName } from '../../../utils/gaii.js';
import { recordProgramDecision } from '../../connector/program-decision.js';
import { findConnector } from '../../connector/registry.js';
import { programTextsOf, type ProgramText } from '../../connector/programs-view.js';
import { requesterName, type PublishApplyResult, type PublishRequest, type PublishStoreCtx } from '../../publish-requests/store.js';

function targetOf(ownerGhii: string, request: PublishRequest): { owner: string; connector: string; hash: string } | null {
  const owner = localAccountName(ownerGhii);
  if (String(request.target.owner ?? '') !== owner) return null;
  return { owner, connector: String(request.target.connector ?? ''), hash: String(request.target.hash ?? '') };
}

export async function applyConnectorProgram(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const t = targetOf(ownerGhii, request);
  if (!t) return { ok: false, reason: 'the computer is not on this account' };
  return await recordProgramDecision(ctx, t.owner, t.connector, t.hash, 'allowed')
    ? { ok: true }
    : { ok: false, reason: 'the computer no longer reports this program' };
}

/**
 * What the owner reads with the question beside the words it was filed with: every agent on the
 * computer that reports the request's hash now, each named with its own command text, and the agent
 * whose report filed the question. One decision covers all of them, so the words of the agent that
 * asked are not the only text shown (decision 2026-12-17, F-9a22ea9dc4). Null for a computer that is
 * not this account's or that is gone, and when the request names no hash.
 */
export async function connectorProgramDetail(
  ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest,
): Promise<{ programs: ProgramText[]; asked_by: string } | null> {
  const t = targetOf(ownerGhii, request);
  if (!t || !t.connector || !t.hash) return null;
  const hit = await findConnector(ctx, t.owner, t.connector);
  if (!hit || hit === 'ambiguous' || hit.id !== t.connector) return null;
  return { programs: programTextsOf(hit.programs ?? [], t.hash), asked_by: requesterName(request.requested_by) };
}

export async function declineConnectorProgram(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<void> {
  const t = targetOf(ownerGhii, request);
  if (t) await recordProgramDecision(ctx, t.owner, t.connector, t.hash, 'declined');
}
