/**
 * @file src/routes/federation-peer/agreements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Network agreements over REST (federation phase 4, 4.4; services/federation/network/agreement*.ts).
 *
 *   THE HUB'S DECIDERS (W10): the operator, or an owner of the network's organism, in person or through
 *   their agent holding organism:write (agreementDecider).
 *     GET  /v1/federation/networks/:id/agreements        the network's agreements, the ones that wait first
 *     POST /v1/federation/networks/:id/agreements        propose one to another hub
 *     POST /v1/federation/agreements/:agreementId/approve  approve a proposal with this network's role map
 *     POST /v1/federation/agreements/:agreementId/refuse   refuse it
 *     POST /v1/federation/agreements/:agreementId/end      end an active one
 *
 *   HUB TO HUB (credential 'network-agreement'):
 *     POST /v1/federation/agreements/proposal    another hub proposes
 *     POST /v1/federation/agreements/answer      the hub proposed to approves (with its signature) or refuses
 *     POST /v1/federation/agreements/end         the other hub ended an agreement
 * @structure registerAgreementRoutes(router, config, storage)
 * @usage registerAgreementRoutes(router, config, storage) inside registerNetworkRoutes
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { requireAuth, requireScope } from '../../auth/middleware.js';
import { acceptCredential, credentialOf } from '../../auth/credential-strategies.js';
import { callerOf } from '../../middleware/caller.js';
import { success, error } from '../../middleware/envelope.js';
import { validateBody } from '../../models/schemas.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import {
  agreementDecider, approveAgreement, endAgreement, proposeAgreement, receiveAnswer, receiveEnd, receiveProposal, refuseAgreement,
  type AgreementDeps,
} from '../../services/federation/network/agreement-hub.js';
import { getAgreement, listAgreements } from '../../services/federation/network/agreement.js';

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };

const RoleId = z.string().min(1).max(63);
const RoleMap = z.record(RoleId, RoleId);
const AgreementId = z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/);
const ProposeBody = z.object({
  partner_url: z.string().min(1).max(500), partner_network: z.string().min(2).max(48), map: RoleMap, valid_days: z.number().int().min(1).max(3650).optional(),
}).strict();
const ApproveBody = z.object({ map: RoleMap }).strict();
const EmptyBody = z.object({}).strict();
const Signed = { signature: z.string().max(512).optional(), pq_signature: z.string().max(16384).optional() };
const ProposalBody = z.object({
  kind: z.literal('proposal'), agreement_id: AgreementId, network: z.string().min(2).max(48), hub_url: z.string().min(1).max(500),
  partner_network: z.string().min(2).max(48), map: RoleMap, valid_until: z.string().max(40),
}).strict();
const AnswerBody = z.object({ kind: z.literal('answer'), agreement_id: AgreementId, decision: z.enum(['approve', 'refuse']), text: z.string().max(65536).optional(), ...Signed }).strict();
const EndMessageBody = z.object({
  kind: z.literal('end'), agreement_id: AgreementId, end: z.object({ text: z.string().max(4096), ...Signed }).strict(),
}).strict();

export function registerAgreementRoutes(router: Router, config: AimeatConfig, storage: Storage): void {
  const deps: AgreementDeps = { storage, config };
  const nodeRate = rateLimit(() => ({ max: 60, windowMs: 60_000 }));
  const answer = (res: Response, out: Out): void => {
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    const data: Record<string, unknown> = { ...out };
    delete data.ok;
    res.json(success(config.nodeId, data));
  };
  /** The network's decider, or the refusal sent; `network` is the hub's own network id. */
  const decider = async (req: Request, res: Response, network: string): Promise<string | null> => {
    const caller = callerOf(req, config.nodeId, storage);
    if (!(await agreementDecider(storage, caller, network))) {
      res.status(403).json(error(config.nodeId, 'NOT_THE_DECIDER', 'Only this node\'s operator, or an owner of the network\'s organism, decides its agreements.'));
      return null;
    }
    return caller.principal;
  };

  router.get('/v1/federation/networks/:id/agreements', requireAuth(), requireScope('organism:read'), async (req, res) => {
    const network = String(req.params.id);
    if (!(await decider(req, res, network))) return;
    const list = (await listAgreements(storage, network)).sort((a, b) => Number(b.state === 'asked') - Number(a.state === 'asked') || b.proposed_at.localeCompare(a.proposed_at));
    res.json(success(config.nodeId, { network, agreements: list }));
  });

  router.post('/v1/federation/networks/:id/agreements', requireAuth(), requireScope('organism:write'), validateBody(ProposeBody, config.nodeId), async (req, res) => {
    const network = String(req.params.id);
    const by = await decider(req, res, network);
    if (!by) return;
    const b = req.body as z.infer<typeof ProposeBody>;
    answer(res, await proposeAgreement(deps, { network, partnerUrl: b.partner_url, partnerNetwork: b.partner_network, map: b.map, validDays: b.valid_days ?? 365 }, by));
  });

  const onAgreement = (action: 'approve' | 'refuse' | 'end') => async (req: Request, res: Response) => {
    const rec = await getAgreement(storage, String(req.params.agreementId));
    if (!rec) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such agreement here.')); return; }
    const by = await decider(req, res, rec.network);
    if (!by) return;
    if (action === 'approve') answer(res, await approveAgreement(deps, rec.id, (req.body as z.infer<typeof ApproveBody>).map, by));
    else if (action === 'refuse') answer(res, await refuseAgreement(deps, rec.id, by));
    else answer(res, await endAgreement(deps, rec.id, by));
  };
  router.post('/v1/federation/agreements/:agreementId/approve', requireAuth(), requireScope('organism:write'), validateBody(ApproveBody, config.nodeId), onAgreement('approve'));
  router.post('/v1/federation/agreements/:agreementId/refuse', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('refuse'));
  router.post('/v1/federation/agreements/:agreementId/end', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('end'));

  const signedBy = acceptCredential('network-agreement', { config, storage });
  router.post('/v1/federation/agreements/proposal', nodeRate, signedBy, validateBody(ProposalBody, config.nodeId), async (req, res) => {
    answer(res, await receiveProposal(deps, credentialOf(req, 'network-agreement')));
  });
  router.post('/v1/federation/agreements/answer', nodeRate, signedBy, validateBody(AnswerBody, config.nodeId), async (req, res) => {
    answer(res, await receiveAnswer(deps, credentialOf(req, 'network-agreement')));
  });
  router.post('/v1/federation/agreements/end', nodeRate, signedBy, validateBody(EndMessageBody, config.nodeId), async (req, res) => {
    answer(res, await receiveEnd(deps, credentialOf(req, 'network-agreement')));
  });
}
