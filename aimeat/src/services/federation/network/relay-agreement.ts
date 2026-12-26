/**
 * @file src/services/federation/network/relay-agreement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A message between members of two networks that hold an agreement: it goes through both
 *   hubs (federation phase 5.2, decision V4). Member A of network N1 hands the envelope to its hub K;
 *   K passes it to the partner hub K2 of the agreement; K2 passes it to member W of N2. Each hub
 *   signs only its own request, and the receiver checks the sender itself.
 *
 *   WHERE A PARTNER MEMBER IS. When K has no member of that id, it asks the partner hub of each active
 *   agreement of N1 (a 'network-agreement' message of kind `lookup`), showing the asker's credential,
 *   which K signs now. K2 checks that credential with K's key from the agreement, maps the asker's
 *   role through its own side's map, and answers the target's credential only when its rules give
 *   messages between the mapped role and the target's role; otherwise the same not-found as a
 *   lookup inside one network.
 *
 *   PASSING ON. K passes an envelope that names the partner network (`to_network`, `to_hub`,
 *   `agreement`) only to that partner hub of an active agreement of N1, as a message of kind
 *   `relay`. K2 checks that the envelope is from a member of the partner network (the credential in it,
 *   with K's key from the agreement), that it is for a live member of its own network, and that the
 *   mapped role is given messages with the target's role; then it posts it to the target as within one
 *   network (relay-hub.ts postToMember). Neither hub keeps it. The receiver checks the credential with
 *   the partner hub's key from the agreement, against the partner's revocations (frozen when they are
 *   more than a day old), and maps the role itself (relay-envelope.ts openEnvelope).
 *
 *   Trust does not pass on: only the partner of an agreement of the sender's own network, never a
 *   partner's partner (W9).
 * @structure activeAgreements() · lookupAcross() · answerPartnerLookup() · relayAcross() · relayFromPartner()
 * @version-history
 *   2026-12-24 — A message to a partner hub goes through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   2026-12-23 — A partner network's envelopes are counted at the receiving hub, for each sending node and
 *     in all (security review portion 47).
 *   2026-12-23 — A lookup says 503 when a partner hub did not answer, not that there is no such member
 *     (security review portion 47).
 *   v1.1.0 — 2026-12-15 — A work step passes to a member when the agreement's role map gives routed work
 *     (allowRouting); a lookup answers for a member the asker may message or send work to (federation phase 5.3).
 *   v1.0.1 — 2026-12-15 — relayAcross passes an envelope only with a credential this hub holds for the sender
 *     now (relay-hub.ts carriesHeldCredential), so a member admitted again with another role cannot send under
 *     its withdrawn one (change-prover run of phase 5.2).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.2).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { signNodeRequest } from '../../signed-node-request.js';
import { peerFetchNamed } from '../../../utils/peer-fetch-named.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { MEMBERSHIP_KIND, readSignedDocument, relationBetween, type MembershipCredential, type SignedDocument } from './documents.js';
import { getHubNetwork, type HubMember, type HubNetwork } from './store.js';
import { agreementHolds, listAgreements, type AgreementRecord } from './agreement.js';
import { carriesHeldCredential, countRelay, credentialOfMember, liveMember, postToMember, rulesOf } from './relay-hub.js';
import { INBOUND_MESSAGE_LIMITS, takeInboundMessage } from '../../message/inbound-limits.js';
import { relayFlagOf } from './internal/relay-envelope.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
type Deps = { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> };

const bodyHash = (b: unknown): string => createHash('sha256').update(JSON.stringify(b ?? {})).digest('hex');

/** The agreements of network `network` that hold now: active, signed by both, not ended, inside their term. */
export async function activeAgreements(storage: Storage, network: string, now = Date.now()): Promise<AgreementRecord[]> {
  return (await listAgreements(storage, network))
    .filter(a => agreementHolds(a, now) && !!a.their_map);
}

/** A hub-to-hub message to the partner of `a`, signed as the 'network-agreement' credential takes it. */
async function toPartner(deps: Deps, a: AgreementRecord, path: string, body: Record<string, unknown>): Promise<{ ok: true; status: number; json: unknown } | Refusal> {
  const headers = await signNodeRequest(deps.storage, deps.config, a.partner.hub, { agreement_id: a.id, body_hash: bodyHash(body) });
  if (!headers['x-signature']) return refuse(503, 'NODE_KEY_MISSING', 'This node has no node key yet.');
  const answer = await peerFetchNamed(`${stripTrailingSlashes(a.partner.hub_url)}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'HUB_UNREACHABLE', `The partner hub ${a.partner.hub} did not answer: ${answer.message}.`);
  return { ok: true, status: answer.status, json: answer.json ?? null };
}

/** A credential of the partner network of `a`, checked with the partner hub's key from the agreement. */
async function partnerCredential(a: AgreementRecord, signed: unknown): Promise<{ ok: true; credential: MembershipCredential } | Refusal> {
  const read = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, { publicKey: a.partner.hub_key, pqPublicKey: a.partner.hub_pq_key ?? null });
  if (!read.ok) return read;
  const c = read.document;
  if (c.network !== a.partner.network || c.hub !== a.partner.hub) return refuse(403, 'INVALID_CREDENTIAL', 'The credential is not of the partner network of that agreement.');
  if (Date.parse(c.expires_at) <= Date.now()) return refuse(403, 'CREDENTIAL_EXPIRED', 'The credential has expired.');
  return { ok: true, credential: c };
}

/**
 * Whether the agreement gives the partner role `partnerRole` messages, or with `flag` routed work,
 * with `target` in network `n`; 'reach' is either of the two, which a lookup answers for.
 */
function messagesAcross(n: HubNetwork, a: AgreementRecord, partnerRole: string, target: HubMember, flag: 'allowMessaging' | 'allowRouting' | 'reach' = 'allowMessaging'): boolean {
  const mapped = a.our_map[partnerRole];
  if (!mapped) return false;
  const flags = relationBetween(rulesOf(n), mapped, target.role)?.flags;
  return flag === 'reach' ? flags?.allowMessaging === true || flags?.allowRouting === true : flags?.[flag] === true;
}

/**
 * Hub K: member `asker` of network `n` asks for node `targetNode`, which is not a member here. The
 * partner hub of each active agreement is asked in turn; the first that knows it answers its credential.
 */
export async function lookupAcross(
  deps: Deps, n: HubNetwork, asker: HubMember, targetNode: string,
): Promise<{ ok: true; node_id: string; credential: SignedDocument; via: { network: string; hub: string; agreement: string } } | Refusal> {
  const asks = await credentialOfMember(deps.storage, deps.config, n, asker);
  if (!asks) return refuse(503, 'NODE_KEY_MISSING', 'This node has no signing key yet.');
  let silent = false;
  for (const a of await activeAgreements(deps.storage, n.id)) {
    const out = await toPartner(deps, a, '/v1/federation/agreements/member-lookup', { kind: 'lookup', agreement_id: a.id, node_id: targetNode, asker_credential: asks });
    if (!out.ok || out.status >= 500) silent = true;
    if (!out.ok || out.status !== 200) continue;
    const credential = (out.json as { data?: { credential?: unknown } } | null)?.data?.credential;
    const read = await partnerCredential(a, credential);
    if (read.ok && read.credential.node_id === targetNode) {
      return { ok: true, node_id: targetNode, credential: credential as SignedDocument, via: { network: a.partner.network, hub: a.partner.hub, agreement: a.id } };
    }
  }
  // A partner that did not answer may have the member: "no such member" would let another network's word
  // for its key stand (node-keys.ts).
  if (silent) return refuse(503, 'PARTNER_UNREACHABLE', `No member ${targetNode} in the network "${n.id}", and the hub of a partner network did not answer. Try again later.`);
  return refuse(404, 'MEMBER_NOT_FOUND', `No member ${targetNode} that you may message in the network "${n.id}" or its partners.`);
}

/** Hub K2: the partner hub of agreement `a` asks for node `body.node_id` for one of its members. */
export async function answerPartnerLookup(deps: Deps, a: AgreementRecord, body: Record<string, unknown>): Promise<{ ok: true; credential: SignedDocument } | Refusal> {
  const notFound = refuse(404, 'MEMBER_NOT_FOUND', 'No member of that id that the asker may message.');
  if (a.state !== 'active' || a.end || Date.parse(a.valid_until) <= Date.now()) return refuse(403, 'NO_AGREEMENT', 'The agreement does not hold.');
  const n = await getHubNetwork(deps.storage, a.network);
  if (!n) return refuse(404, 'NETWORK_NOT_FOUND', 'This node runs that network no more.');
  const asker = await partnerCredential(a, body.asker_credential);
  if (!asker.ok) return asker;
  const target = liveMember(n, typeof body.node_id === 'string' ? body.node_id : '', Date.now());
  if (!target || !messagesAcross(n, a, asker.credential.role, target, 'reach')) return notFound;
  const credential = await credentialOfMember(deps.storage, deps.config, n, target);
  if (!credential) return refuse(503, 'NODE_KEY_MISSING', 'This node has no signing key yet.');
  return { ok: true, credential };
}

/**
 * Hub K: member `sender` of network `n` hands an envelope for a member of a partner network. Passed
 * to that partner hub only, as a `relay` message; the answer comes back as it came.
 */
export async function relayAcross(
  deps: Deps, n: HubNetwork, sender: HubMember,
  envelope: { id: string; network?: unknown; hub?: unknown; from_node?: unknown; to_network?: unknown; to_hub?: unknown; agreement?: unknown; sender_credential?: unknown },
): Promise<{ ok: true; status: number; json: unknown } | Refusal> {
  if (envelope.from_node !== sender.nodeId) return refuse(403, 'SENDER_NOT_OF_PEER', 'The envelope names another sender than the member that signed the request.');
  if (envelope.network !== n.id || envelope.hub !== deps.config.nodeId) return refuse(400, 'WRONG_NETWORK', `The envelope is for another network than "${n.id}" of this hub.`);
  // The partner hub maps the role the envelope's credential names, and the receiver may hold this
  // network's withdrawals up to a day old: only a credential this hub holds for the sender now passes.
  if (!await carriesHeldCredential(deps.storage, n, sender, envelope.sender_credential, Date.now())) {
    return refuse(403, 'CREDENTIAL_NOT_HELD', 'The credential in the envelope is not one this hub holds for the sender now.');
  }
  const a = (await activeAgreements(deps.storage, n.id)).find(x => x.id === envelope.agreement);
  if (!a || a.partner.network !== envelope.to_network || a.partner.hub !== envelope.to_hub) {
    return refuse(404, 'MEMBER_NOT_FOUND', 'No active agreement of this network with the network the envelope names.');
  }
  const counted = takeInboundMessage(`relay:${n.id}:${sender.nodeId}`);
  if (!counted.ok) return refuse(429, 'RATE_LIMITED', `${sender.nodeId} may relay ${counted.limit} messages a minute through this hub. Try again in ${counted.retryAfterSec} s.`);
  const passed = await toPartner(deps, a, '/v1/federation/agreements/relay', { kind: 'relay', agreement_id: a.id, envelope });
  await countRelay(deps.storage, n.id, !passed.ok || passed.status >= 400);
  return passed;
}

/** Hub K2: the partner hub of agreement `a` passes an envelope for a member of this hub's network. */
export async function relayFromPartner(deps: Deps, a: AgreementRecord, body: Record<string, unknown>): Promise<{ ok: true; status: number; json: unknown } | Refusal> {
  if (a.state !== 'active' || a.end || Date.parse(a.valid_until) <= Date.now()) return refuse(403, 'NO_AGREEMENT', 'The agreement does not hold.');
  const e = body.envelope as { id?: unknown; type?: unknown; network?: unknown; hub?: unknown; from_node?: unknown; to_node?: unknown; to_network?: unknown; to_hub?: unknown; sender_credential?: unknown } | null;
  if (!e || typeof e.id !== 'string' || typeof e.to_node !== 'string') return refuse(400, 'VALIDATION_ERROR', 'A relay message carries an envelope.');
  if (e.network !== a.partner.network || e.hub !== a.partner.hub || e.to_network !== a.network || e.to_hub !== deps.config.nodeId) {
    return refuse(400, 'WRONG_NETWORK', 'The envelope is not from the partner network to this hub\'s network of that agreement.');
  }
  const sender = await partnerCredential(a, e.sender_credential);
  if (!sender.ok) return sender;
  if (sender.credential.node_id !== e.from_node) return refuse(403, 'SENDER_NOT_OF_CREDENTIAL', 'The credential in the envelope is of another node than the one that sent it.');
  const n = await getHubNetwork(deps.storage, a.network);
  if (!n) return refuse(404, 'NETWORK_NOT_FOUND', 'This node runs that network no more.');
  const target = liveMember(n, e.to_node, Date.now());
  // A work step needs routed work between the mapped role and the target's, everything else messages.
  if (!target || !messagesAcross(n, a, sender.credential.role, target, relayFlagOf(e.type))) {
    return refuse(404, 'MEMBER_NOT_FOUND', `No member ${e.to_node} that a member of ${a.partner.network} may ${e.type === 'work' ? 'send work to' : 'message'} here.`);
  }
  // Counted here as a member of this hub's own network is (relay-hub.ts), and the partner network's
  // members together: each of them is counted at its own hub only as long as that hub counts.
  const one = takeInboundMessage(`relay:${a.id}:${e.from_node}`);
  const counted = one.ok ? takeInboundMessage(`relay-partner:${a.id}`, INBOUND_MESSAGE_LIMITS.perPartnerNetworkPerMinute) : one;
  if (!counted.ok) {
    return refuse(429, 'RATE_LIMITED', `${one.ok ? `The network ${a.partner.network}` : e.from_node} may relay ${counted.limit} messages a minute through this hub. Try again in ${counted.retryAfterSec} s.`);
  }
  return postToMember(deps, n, target, body.envelope);
}
