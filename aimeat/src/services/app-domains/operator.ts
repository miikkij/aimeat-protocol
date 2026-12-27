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
 *   v1.1.0 — 2026-12-22 — A decision reaches the request the operator read; a decision another operator made
 *     first is answered ALREADY_DECIDED; resume also lifts a suspension kept for a name without a row
 *     (security review portion 30, F-bea5fe2e01, F-b9b1be5f52).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { recordOperatorAction } from '../operator-record/access-audit.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { normalizeDomain } from './names.js';
import { dropSuspension, KEPT_BY } from '../app-domains-record/suspensions.js';
import { readDomain, updateDomain, UNCHANGED, type DomainCtx } from '../app-domains-record/store.js';
import { stateOf, isServed, withEvent, cleared, requestIdOf, type AppDomainRecord } from '../app-domains-record/contract.js';
import { tellOwner } from './internal/notify.js';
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
  ctx: DomainCtx, actor: DomainActor, input: { domain: unknown; decision: unknown; note?: unknown; requestId?: unknown },
): Promise<DomainResult<AppDomainRecord>> {
  const changedSince = fail(409, 'REQUEST_CHANGED', 'The owner made a new request for this domain after the one you read: another app, reason or end date may stand in it. Read the list again and decide on that request.');
  if (input.decision !== 'approve' && input.decision !== 'decline') return fail(400, 'INVALID_INPUT', 'decision is "approve" or "decline".');
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : '';
  if (input.decision === 'decline' && note.length < 3) return fail(400, 'NOTE_REQUIRED', 'Say why the domain is declined; the owner reads it.');
  const before = await target(ctx, input.domain);
  if (!before) return fail(404, 'NOT_FOUND', 'Domain not found');
  if (!before.approval.required) return fail(409, 'NOT_NEEDED', 'This domain needs no approval on this server.');
  if (before.approval.status !== 'waiting') return fail(409, 'ALREADY_DECIDED', `This request was ${before.approval.status} already.`);
  // The request the operator read, or without a name for it the one that stands now: a decision never
  // reaches one the owner made after that (F-bea5fe2e01).
  const request = typeof input.requestId === 'string' && input.requestId ? input.requestId : requestIdOf(before);
  if (request !== requestIdOf(before)) return changedSince;
  const at = new Date().toISOString();
  const status = input.decision === 'approve' ? 'approved' as const : 'declined' as const;
  let decided = false;
  const after = await updateDomain(ctx, before.domain, cur => {
    decided = cur.approval.status === 'waiting' && requestIdOf(cur) === request;
    return decided ? withEvent(
      { ...cur, approval: { ...cur.approval, status, under: 'operator', decidedBy: actor.principal, decidedAt: at, ...(note ? { note } : {}) } },
      { at, kind: status, by: actor.principal, ...(note ? { note } : {}) },
    ) : UNCHANGED;
  });
  if (!after) return fail(404, 'NOT_FOUND', 'Domain not found');
  // Another operator decided it, or the owner asked anew, between the read and the write: nobody is told.
  if (!decided) return requestIdOf(after) === request ? fail(409, 'ALREADY_DECIDED', `This request was ${after.approval.status} already.`) : changedSince;
  audit(ctx, after, actor.principal, 'domain.decided', { decision: status });
  operatorAudit(ctx, actor, after, status === 'approved' ? 'approve' : 'decline');
  await tellOwner(ctx, after, status === 'approved' ? 'app_domain_approved' : 'app_domain_declined', { by: actor.owner, note });
  await announceLive(ctx, before, after);
  await changed(ctx);
  return { ok: true, data: after };
}

export async function suspendDomain(ctx: DomainCtx, actor: DomainActor, input: { domain: unknown; reason?: unknown }): Promise<DomainResult<AppDomainRecord>> {
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  if (reason.length < 3) return fail(400, 'REASON_REQUIRED', 'Say why the domain is suspended; the owner reads it.');
  const before = await target(ctx, input.domain);
  if (!before) return fail(404, 'NOT_FOUND', 'Domain not found');
  const at = new Date().toISOString();
  const after = await updateDomain(ctx, before.domain, cur => withEvent({ ...cur, suspended: { by: actor.principal, at, reason } }, { at, kind: 'suspended', by: actor.principal, note: reason }));
  if (!after) return fail(404, 'NOT_FOUND', 'Domain not found');
  audit(ctx, after, actor.principal, 'domain.suspended');
  operatorAudit(ctx, actor, after, 'suspend');
  await tellOwner(ctx, after, 'app_domain_suspended', { reason });
  await changed(ctx);
  return { ok: true, data: after };
}

/**
 * Lift a suspension. A name whose row is gone may still have one kept (suspensions.ts): it is lifted
 * too, and the answer is then `released`, since there is no address to show.
 */
export async function resumeDomain(ctx: DomainCtx, actor: DomainActor, input: { domain: unknown }): Promise<DomainResult<AppDomainRecord | { released: string }>> {
  const name = normalizeDomain(ctx.config, input.domain, true);
  if (!name.ok) return fail(404, 'NOT_FOUND', 'Domain not found');
  const before = await readDomain(ctx, name.ascii);
  const at = new Date().toISOString();
  const after = before?.suspended ? await updateDomain(ctx, name.ascii, cur => {
    if (!cur.suspended) return UNCHANGED;
    // Resumed by a person, the DNS clock starts again: a failing address is checked anew.
    return withEvent({ ...cleared(cur, true), nextCheckAt: at }, { at, kind: 'resumed', by: actor.principal });
  }) : before;
  const dropped = await dropSuspension(ctx, name.ascii);
  if (!after) {
    if (!dropped) return fail(404, 'NOT_FOUND', 'Domain not found');
    // Added again from the kept suspension while it was lifted: that row is resumed as any other.
    if ((await readDomain(ctx, name.ascii))?.suspended?.by === KEPT_BY) return resumeDomain(ctx, actor, input);
    // No account holds the name now, so there is no account to record the act on.
    logger.info('app-domains: an operator lifted a suspension kept for a name without an address', { domain: name.ascii, by: actor.principal });
    emitChange('app-domains');
    return { ok: true, data: { released: name.ascii } };
  }
  if (!before?.suspended) return dropped ? { ok: true, data: after } : fail(409, 'NOT_SUSPENDED', 'This domain is not suspended.');
  audit(ctx, after, actor.principal, 'domain.resumed');
  operatorAudit(ctx, actor, after, 'resume');
  await tellOwner(ctx, after, 'app_domain_resumed', { by: actor.owner });
  await changed(ctx);
  return { ok: true, data: after };
}
