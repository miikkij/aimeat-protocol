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
 *     POST /v1/federation/agreements/:agreementId/hand-over  hand this network over to the partner (4.5)
 *     POST /v1/federation/agreements/:agreementId/retire   withdraw the memberships that moved
 *
 *   HUB TO HUB (credential 'network-agreement'):
 *     POST /v1/federation/agreements/proposal    another hub proposes
 *     POST /v1/federation/agreements/answer      the hub proposed to approves (with its signature) or refuses
 *     POST /v1/federation/agreements/end         the other hub ended an agreement
 *     POST /v1/federation/agreements/handover    the other hub handed its network over to ours
 *   MEMBER TO HUB:
 *     POST /v1/federation/networks/:id/handover-join  a member of the handed-over network joins (credential 'network-handover')
 *     POST /v1/federation/networks/:id/moved          a member of ours says it moved (credential 'network-member')
 * @structure registerAgreementRoutes(router, config, storage, peers)
 * @usage registerAgreementRoutes(router, config, storage, peers) inside registerNetworkRoutes
 * @version-history
 *   2026-12-15 — A proposal takes `settlement` { period_days, cap_morsels } (federation phase 5.4).
 *   v1.2.0 — 2026-12-15 — POST /v1/federation/agreements/member-lookup and /relay: the partner hub asks where a member is and
 *     passes an envelope for one ('network-agreement' messages of kind lookup and relay; federation phase 5.2).
 *   v1.1.0 — 2026-12-14 — Merging two networks (4.5): hand-over, retire, handover, handover-join, moved;
 *     the list says which way a handover goes (handed).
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
import { admitByHandover, handOver, receiveHandover, receiveMoved, retireMoved } from '../../services/federation/network/agreement-handover.js';
import { revokeOp } from '../../services/federation/network/operations.js';
import { answerPartnerLookup, relayFromPartner } from '../../services/federation/network/relay-agreement.js';
import { EnvelopeSchema, HubIdSchema, SignedDocumentSchema } from './relay-schemas.js';
import type { PeerInfo } from '../../services/federation.js';

type Out = { ok: true } & Record<string, unknown> | { ok: false; status: number; code: string; message: string };

const RoleId = z.string().min(1).max(63);
const RoleMap = z.record(RoleId, RoleId);
const AgreementId = z.string().min(8).max(80).regex(/^agr-[A-Za-z0-9_-]+$/);
const ProposeBody = z.object({
  partner_url: z.string().min(1).max(500), partner_network: z.string().min(2).max(48), map: RoleMap, valid_days: z.number().int().min(1).max(3650).optional(),
  settlement: z.object({ period_days: z.number().int().min(1).max(366), cap_morsels: z.number().int().min(0).optional() }).strict().optional(),
}).strict();
const ApproveBody = z.object({ map: RoleMap }).strict();
const EmptyBody = z.object({}).strict();
const Signed = { signature: z.string().max(512).optional(), pq_signature: z.string().max(16384).optional() };
const ProposalBody = z.object({
  kind: z.literal('proposal'), agreement_id: AgreementId, network: z.string().min(2).max(48), hub_url: z.string().min(1).max(500),
  partner_network: z.string().min(2).max(48), map: RoleMap, valid_until: z.string().max(40),
  settlement: z.object({ period_days: z.number().int().min(1).max(366), cap_morsels: z.number().int().min(0).optional() }).strict().optional(),
}).strict();
const AnswerBody = z.object({ kind: z.literal('answer'), agreement_id: AgreementId, decision: z.enum(['approve', 'refuse']), text: z.string().max(65536).optional(), ...Signed }).strict();
const HandoverMessageBody = z.object({
  kind: z.literal('handover'), agreement_id: AgreementId, handover: z.object({ text: z.string().max(4096), ...Signed }).strict(),
}).strict();
const HandoverJoinBody = z.object({
  agreement: AgreementId, credential: z.object({ text: z.string().min(1).max(65536), signature: z.string().min(1).max(512), pq_signature: z.string().max(16384).optional() }).strict(),
}).strict();
const MemberLookupBody = z.object({ kind: z.literal('lookup'), agreement_id: AgreementId, node_id: HubIdSchema, asker_credential: SignedDocumentSchema }).strict();
const PartnerRelayBody = z.object({ kind: z.literal('relay'), agreement_id: AgreementId, envelope: EnvelopeSchema }).strict();
const MovedBody = z.object({ network: z.string().min(2).max(48), moved_to: z.string().min(2).max(48) }).strict();
const EndMessageBody = z.object({
  kind: z.literal('end'), agreement_id: AgreementId, end: z.object({ text: z.string().max(4096), ...Signed }).strict(),
}).strict();

/** Which way a stored handover goes, seen from this hub; null without one. Its text was read and verified when stored. */
function handedWay(handover: { text: string } | undefined, nodeId: string): 'out' | 'in' | null {
  if (!handover) return null;
  return (JSON.parse(handover.text) as { from?: { hub?: string } }).from?.hub === nodeId ? 'out' : 'in';
}

export function registerAgreementRoutes(router: Router, config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): void {
  const deps: AgreementDeps = { storage, config };
  const revoke = (network: string, nodeId: string) => revokeOp({ storage, config, peers }, { network, nodeId });
  const nodeRate = rateLimit(() => ({ max: 60, windowMs: 60_000 }));
  // A partner hub passes every message of its members to this hub's: counted per sending member inside.
  const relayRate = rateLimit(() => ({ max: 6000, windowMs: 60_000 }));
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
    // handed: 'out' when this network was handed over to the partner, 'in' when the partner's was handed to it.
    res.json(success(config.nodeId, { network, agreements: list.map(a => ({ ...a, handed: handedWay(a.handover, config.nodeId) })) }));
  });

  router.post('/v1/federation/networks/:id/agreements', requireAuth(), requireScope('organism:write'), validateBody(ProposeBody, config.nodeId), async (req, res) => {
    const network = String(req.params.id);
    const by = await decider(req, res, network);
    if (!by) return;
    const b = req.body as z.infer<typeof ProposeBody>;
    answer(res, await proposeAgreement(deps, { network, partnerUrl: b.partner_url, partnerNetwork: b.partner_network, map: b.map, validDays: b.valid_days ?? 365, ...(b.settlement ? { settlement: b.settlement } : {}) }, by));
  });

  const onAgreement = (action: 'approve' | 'refuse' | 'end' | 'hand-over' | 'retire') => async (req: Request, res: Response) => {
    const rec = await getAgreement(storage, String(req.params.agreementId));
    if (!rec) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such agreement here.')); return; }
    const by = await decider(req, res, rec.network);
    if (!by) return;
    if (action === 'approve') answer(res, await approveAgreement(deps, rec.id, (req.body as z.infer<typeof ApproveBody>).map, by));
    else if (action === 'refuse') answer(res, await refuseAgreement(deps, rec.id, by));
    else if (action === 'hand-over') answer(res, await handOver(deps, rec.id, by));
    else if (action === 'retire') answer(res, await retireMoved(deps, rec.id, revoke));
    else answer(res, await endAgreement(deps, rec.id, by));
  };
  router.post('/v1/federation/agreements/:agreementId/approve', requireAuth(), requireScope('organism:write'), validateBody(ApproveBody, config.nodeId), onAgreement('approve'));
  router.post('/v1/federation/agreements/:agreementId/refuse', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('refuse'));
  router.post('/v1/federation/agreements/:agreementId/end', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('end'));
  // Merging two networks (federation phase 4, 4.5; agreement-handover.ts).
  router.post('/v1/federation/agreements/:agreementId/hand-over', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('hand-over'));
  router.post('/v1/federation/agreements/:agreementId/retire', requireAuth(), requireScope('organism:write'), validateBody(EmptyBody, config.nodeId), onAgreement('retire'));

  router.post('/v1/federation/agreements/proposal', nodeRate, acceptCredential('network-agreement', { config, storage }), validateBody(ProposalBody, config.nodeId), async (req, res) => {
    answer(res, await receiveProposal(deps, credentialOf(req, 'network-agreement')));
  });
  router.post('/v1/federation/agreements/answer', nodeRate, acceptCredential('network-agreement', { config, storage }), validateBody(AnswerBody, config.nodeId), async (req, res) => {
    answer(res, await receiveAnswer(deps, credentialOf(req, 'network-agreement')));
  });
  router.post('/v1/federation/agreements/end', nodeRate, acceptCredential('network-agreement', { config, storage }), validateBody(EndMessageBody, config.nodeId), async (req, res) => {
    answer(res, await receiveEnd(deps, credentialOf(req, 'network-agreement')));
  });
  router.post('/v1/federation/agreements/handover', nodeRate, acceptCredential('network-agreement', { config, storage }), validateBody(HandoverMessageBody, config.nodeId), async (req, res) => {
    answer(res, await receiveHandover(deps, credentialOf(req, 'network-agreement')));
  });
  // A message between members of the two networks (federation phase 5.2, relay-agreement.ts): the partner
  // hub asks where a member is, and passes an envelope for one; both signed as every agreement message is.
  router.post('/v1/federation/agreements/member-lookup', nodeRate, acceptCredential('network-agreement', { config, storage }), validateBody(MemberLookupBody, config.nodeId), async (req, res) => {
    const m = credentialOf(req, 'network-agreement');
    if (m.kind !== 'lookup' || !m.record) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'A member lookup is a lookup message of a known agreement.')); return; }
    const out = await answerPartnerLookup({ storage, config }, m.record, m.body);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.json(success(config.nodeId, { credential: out.credential }));
  });
  router.post('/v1/federation/agreements/relay', relayRate, acceptCredential('network-agreement', { config, storage }), validateBody(PartnerRelayBody, config.nodeId), async (req, res) => {
    const m = credentialOf(req, 'network-agreement');
    if (m.kind !== 'relay' || !m.record) { res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'A relay is a relay message of a known agreement.')); return; }
    const out = await relayFromPartner({ storage, config }, m.record, m.body);
    if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
    res.status(out.status).json(out.json);
  });
  // A member of a handed-over network joins this hub's network; a member of this hub's network says it moved.
  router.post('/v1/federation/networks/:id/handover-join', nodeRate, acceptCredential('network-handover', { config, storage }), validateBody(HandoverJoinBody, config.nodeId), async (req, res) => {
    answer(res, await admitByHandover({ ...deps, peers }, credentialOf(req, 'network-handover')));
  });
  router.post('/v1/federation/networks/:id/moved', nodeRate, acceptCredential('network-member', { storage, config, peers }), validateBody(MovedBody, config.nodeId), async (req, res) => {
    const { network, member } = credentialOf(req, 'network-member');
    answer(res, await receiveMoved(deps, network.id, member.nodeId, (req.body as z.infer<typeof MovedBody>).moved_to));
  });
}
