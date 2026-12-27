/**
 * @file src/routes/ecosystem-apps-capability-approvals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answer to another account's capability that asks the owner's outside (ecosystem)
 *   app to run one of its actions (services/ecosystem/eco-capability-approvals.ts). A refused call names the
 *   page /v1/eco-capability-allow?app=&capability= (views/eco-capability-allow.js) and the bell
 *   notice carries Allow; both reach the routes below. The owner answers, or an agent of theirs that
 *   holds account:security, the word that governs outside apps; the service decides it, for these
 *   routes and for aimeat_ecosystem_app_revoke alike.
 * @structure registerEcoCapabilityApprovalRoutes(router, config, storage)
 *   - GET    /v1/ecosystem-apps/:app/capability-approval?capability=   — read the question
 *   - POST   /v1/ecosystem-apps/:app/capability-approvals              — allow it
 *   - POST   /v1/ecosystem-apps/:app/capability-approvals/decline      — say no
 *   - DELETE /v1/ecosystem-apps/:app/capability-approvals?capability=  — withdraw
 * @usage registerEcoCapabilityApprovalRoutes(router, config, storage) from ecosystemAppsRouter().
 * @version-history
 *   2026-12-25 — An answer names the action and the registrant the person read, and one for a question that
 *     changed answers 409 APPROVAL_CHANGED with the new question (security review portion 54, F-3c167e2873).
 *   2026-12-25 — An agent of the owner holding account:security reads, answers and withdraws; the
 *     in-person test moved into the service (security review, item E2.3).
 *   2026-10-25 — Allow and Don't allow tell the one whose call asked (secaudit2026oct22, the approval standard).
 *   v1.0.0 — 2026-10-22 — Initial (secaudit 2026-10, capability-invoke.ts ecosystem source, r45).
 */
import type { Router, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRoleOrScope } from '../auth/middleware.js';
import { ACCOUNT_SECURITY_SCOPE } from '../utils/scope-coverage.js';
import { success, error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import {
  readEcoCapabilityApproval, approveEcoCapabilityUse, declineEcoCapabilityUse, withdrawEcoCapabilityApproval,
  type EcoQuestion, type EcoApprovalRefusal,
} from '../services/ecosystem/eco-capability-approvals.js';

export function registerEcoCapabilityApprovalRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const gate = [requireAuth(), requireRoleOrScope('owner', ACCOUNT_SECURITY_SCOPE)];
  const deps = { storage, config };

  const capabilityOf = (src: unknown): string => {
    const v = (src as Record<string, unknown> | undefined)?.capability;
    return typeof v === 'string' ? v : '';
  };
  /** The question an answer names: the capability, and the action and the registrant the person read. */
  const questionOf = (src: unknown): EcoQuestion => {
    const b = (src ?? {}) as Record<string, unknown>;
    return {
      capability: capabilityOf(src),
      ...(typeof b.action === 'string' ? { action: b.action } : {}),
      ...(typeof b.registrant === 'string' ? { registrant: b.registrant } : {}),
    };
  };
  const missing = (res: Response) => res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
    'Name the capability: { "capability": "<capability id>" }.'));
  const refuse = (res: Response, r: EcoApprovalRefusal) => res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details));

  router.get('/v1/ecosystem-apps/:app/capability-approval', ...gate, async (req, res) => {
    const capability = capabilityOf(req.query);
    if (!capability) { missing(res); return; }
    const r = await readEcoCapabilityApproval(deps, callerOf(req, config.nodeId, storage), req.params.app as string, capability);
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, r.view));
  });

  router.post('/v1/ecosystem-apps/:app/capability-approvals', ...gate, async (req, res) => {
    const q = questionOf(req.body);
    if (!q.capability) { missing(res); return; }
    const r = await approveEcoCapabilityUse(deps, callerOf(req, config.nodeId, storage), req.params.app as string, q);
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, { approval: r.approval }));
  });

  router.post('/v1/ecosystem-apps/:app/capability-approvals/decline', ...gate, async (req, res) => {
    const q = questionOf(req.body);
    if (!q.capability) { missing(res); return; }
    const r = await declineEcoCapabilityUse(deps, callerOf(req, config.nodeId, storage), req.params.app as string, q);
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, { declined: r.declined }));
  });

  router.delete('/v1/ecosystem-apps/:app/capability-approvals', ...gate, async (req, res) => {
    const capability = capabilityOf(req.query);
    if (!capability) { missing(res); return; }
    const r = await withdrawEcoCapabilityApproval(deps, callerOf(req, config.nodeId, storage), req.params.app as string, capability);
    if (!r.ok) { refuse(res, r); return; }
    res.json(success(config.nodeId, { withdrawn: true }));
  });
}
