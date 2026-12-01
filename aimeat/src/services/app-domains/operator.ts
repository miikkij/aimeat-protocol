/**
 * @file src/services/app-domains/operator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operators' side of apps' own addresses: approve or decline a request (before its
 *   DNS is right too, "approve in advance"), suspend an address at once without losing the owner's
 *   settings, and resume it. The routes check that the caller is an operator (requireOperator) and the
 *   MCP tool asks caller().operator(); these functions trust that and record who acted.
 * @structure decideDomain · suspendDomain · resumeDomain
 * @usage await decideDomain(ctx, actor, { domain: 'calendar.example.com', decision: 'approve' });
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { recordOperatorAction } from '../operator/access-audit.js';
import { logger } from '../../utils/logger.js';
import { normalizeDomain } from './names.js';
import { readDomain, updateDomain, UNCHANGED, type DomainCtx } from './store.js';
import { stateOf, isServed, withEvent, cleared, type AppDomainRecord } from './contract.js';
import { tellOwner } from './notify.js';
import { fail, changed, audit, type DomainActor, type DomainResult } from './service.js';

async function target(ctx: DomainCtx, domain: unknown): Promise<AppDomainRecord | null> {
  const name = normalizeDomain(ctx.config, domain, true);
  return name.ok ? readDomain(ctx, name.ascii) : null;
}

function operatorAudit(ctx: DomainCtx, actor: DomainActor, r: AppDomainRecord, action: string): void {
  recordOperatorAction(ctx.storage, ctx.config, {
    operatorGhii: `${actor.owner}@${ctx.config.nodeId}`, actorGaii: actor.principal, ownerOf: `${r.owner}@${ctx.config.nodeId}`,
    area: 'app-domain', action, subject: r.domain,
  }).catch(err => { logger.warn('app-domains: the operator action was not recorded', { domain: r.domain, error: String(err) }); });
}

/** The owner hears that the address went live, when this change made it so. */
async function announceLive(ctx: DomainCtx, before: AppDomainRecord, after: AppDomainRecord): Promise<void> {
  const at = new Date().toISOString();
  if (isServed(stateOf(before, at)) || !isServed(stateOf(after, at))) return;
  await updateDomain(ctx, after.domain, cur => withEvent(cur, { at, kind: 'live', by: 'node' }));
  await tellOwner(ctx, after, 'app_domain_live');
}

export async function decideDomain(
  ctx: DomainCtx, actor: DomainActor, input: { domain: unknown; decision: unknown; note?: unknown },
): Promise<DomainResult<AppDomainRecord>> {
  if (input.decision !== 'approve' && input.decision !== 'decline') return fail(400, 'INVALID_INPUT', 'decision is "approve" or "decline".');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
  if (input.decision === 'decline' && note.length < 3) return fail(400, 'NOTE_REQUIRED', 'Say why the address is declined; the owner reads it.');
  const before = await target(ctx, input.domain);
  if (!before) return fail(404, 'NOT_FOUND', 'Address not found');
  if (!before.approval.required) return fail(409, 'NOT_NEEDED', 'This address needs no approval on this server.');
  if (before.approval.status !== 'waiting') return fail(409, 'ALREADY_DECIDED', `This request was ${before.approval.status} already.`);
  const at = new Date().toISOString();
  const status = input.decision === 'approve' ? 'approved' as const : 'declined' as const;
  const after = await updateDomain(ctx, before.domain, cur => (cur.approval.status !== 'waiting' ? UNCHANGED : withEvent(
    { ...cur, approval: { ...cur.approval, status, under: 'operator', decidedBy: actor.principal, decidedAt: at, ...(note ? { note } : {}) } },
    { at, kind: status, by: actor.principal, ...(note ? { note } : {}) },
  )));
  if (!after) return fail(404, 'NOT_FOUND', 'Address not found');
  audit(ctx, after, actor.principal, 'domain.decided', { decision: status });
  operatorAudit(ctx, actor, after, status === 'approved' ? 'approve' : 'decline');
  await tellOwner(ctx, after, status === 'approved' ? 'app_domain_approved' : 'app_domain_declined', { by: actor.owner, note });
  await announceLive(ctx, before, after);
  await changed(ctx);
  return { ok: true, data: after };
}

export async function suspendDomain(ctx: DomainCtx, actor: DomainActor, input: { domain: unknown; reason?: unknown }): Promise<DomainResult<AppDomainRecord>> {
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  if (reason.length < 3) return fail(400, 'REASON_REQUIRED', 'Say why the address is suspended; the owner reads it.');
  const before = await target(ctx, input.domain);
  if (!before) return fail(404, 'NOT_FOUND', 'Address not found');
  const at = new Date().toISOString();
  const after = await updateDomain(ctx, before.domain, cur => withEvent({ ...cur, suspended: { by: actor.principal, at, reason } }, { at, kind: 'suspended', by: actor.principal, note: reason }));
  if (!after) return fail(404, 'NOT_FOUND', 'Address not found');
  audit(ctx, after, actor.principal, 'domain.suspended');
  operatorAudit(ctx, actor, after, 'suspend');
  await tellOwner(ctx, after, 'app_domain_suspended', { reason });
  await changed(ctx);
  return { ok: true, data: after };
}

export async function resumeDomain(ctx: DomainCtx, actor: DomainActor, input: { domain: unknown }): Promise<DomainResult<AppDomainRecord>> {
  const before = await target(ctx, input.domain);
  if (!before) return fail(404, 'NOT_FOUND', 'Address not found');
  if (!before.suspended) return fail(409, 'NOT_SUSPENDED', 'This address is not suspended.');
  const at = new Date().toISOString();
  const after = await updateDomain(ctx, before.domain, cur => {
    if (!cur.suspended) return UNCHANGED;
    // Resumed by a person, the DNS clock starts again: a failing address is checked anew.
    return withEvent({ ...cleared(cur, true), nextCheckAt: at }, { at, kind: 'resumed', by: actor.principal });
  });
  if (!after) return fail(404, 'NOT_FOUND', 'Address not found');
  audit(ctx, after, actor.principal, 'domain.resumed');
  operatorAudit(ctx, actor, after, 'resume');
  await tellOwner(ctx, after, 'app_domain_resumed', { by: actor.owner });
  await changed(ctx);
  return { ok: true, data: after };
}
