/**
 * @file src/services/federation/network/agreement-member.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member node's side of a network agreement (federation phase 4, 4.4; agreement.ts has
 *   the document, agreement-hub.ts the hubs' side).
 *
 *   WHAT A MEMBER HOLDS. The agreements its hub gave with the documents (member.ts syncOne keeps them
 *   as given), checked each time they are used: both hubs signed, one side is this member's network
 *   under the hub key it holds (readAgreement), not ended, inside its term.
 *
 *   CONNECTING ACROSS. A member of network A and one of network B connect when A and B have an
 *   agreement: each shows its own credential, and each checks the other's with the partner hub's key
 *   the agreement names, against the partner's revocations, and maps the other's role through its own
 *   side's map to one of its own roles. The relation is then what its own rules give between its role
 *   and the mapped one, so it is never more than a member of its own network with that role gets
 *   (W9). A credential of a third network is refused: only the partner of an agreement of this
 *   member's own network counts, never a partner's partner.
 *
 *   THE PARTNER'S REVOCATIONS (W11). Each round the member fetches the partner network's revocations
 *   from the partner hub, signed by it. A relation whose credential the partner withdrew is dropped.
 *   When the revocations this member holds are older than FREEZE_AFTER_MS (24 h), every relation
 *   across that agreement is frozen (dropped as `frozen`), and it comes back once they are fresh. An
 *   ended or expired agreement drops its relations. Relations inside the member's own network do not
 *   depend on any of this.
 * @structure FREEZE_AFTER_MS · usableAgreements() · crossConnectRefusal() · connectAcrossAgreement() · syncAgreementLinks()
 * @usage
 *   const checked = await crossConnectRefusal(deps, req.headers, req.body);   // the 'network-connect' credential
 *   await connectAcrossAgreement(deps, { network, memberUrl, agreement });
 * @version-history
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.1.0 — 2026-12-15 — partnerCredential is exported for a message across the agreement (relay-envelope.ts,
 *     relay-attachments.ts; federation phase 5.2), unchanged.
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.4).
 */
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { logger } from '../../../utils/logger.js';
import { emitChange } from '../../event-bus.js';
import { readNodeCard } from '../../node/card.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import {
  MEMBERSHIP_KIND, REVOCATIONS_KIND, readSignedDocument, relationBetween,
  type MembershipCredential, type NetworkRevocations,
} from './documents.js';
import { memberDocuments, applyNetworkRelations } from './relations.js';
import { cappedForMembership } from '../anchor/store.js';
import { listMemberships, getMembership, recordConnection, restoreConnections, updateMembershipDocuments, type Membership, type MemberConnection } from './store.js';
import { readAgreement, readAgreementEnd, type AgreementSide, type NetworkAgreement } from './agreement.js';
import { dropNetworkParts, isRefusal, linkPeer, membershipOf, refOf, type ConnectingMember, type MemberDeps } from './member.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** How old the partner's revocations may be before relations across the agreement freeze (W11). */
export const FREEZE_AFTER_MS = 24 * 60 * 60_000;

export interface UsableAgreement { id: string; document: NetworkAgreement; mine: AgreementSide; theirs: AgreementSide }

/** The agreements of membership `m` that hold now: doubly signed, not ended, inside their term. */
export async function usableAgreements(m: Membership, now = Date.now()): Promise<UsableAgreement[]> {
  const out: UsableAgreement[] = [];
  for (const a of m.agreements ?? []) {
    const read = await readAgreement(a.signed, { network: m.network, hub: m.hub, hubKey: m.hubPublicKey });
    if (!read.ok || read.document.id !== a.id) continue;
    if (a.end && (await readAgreementEnd(a.end, read.document)).ok) continue;
    if (Date.parse(read.document.valid_until) <= now) continue;
    out.push({ id: a.id, document: read.document, mine: read.mine, theirs: read.theirs });
  }
  return out;
}

/** The partner's revocations this member holds for agreement `id`, and whether they are fresh enough. */
async function partnerRevocations(m: Membership, a: UsableAgreement, now = Date.now()): Promise<{ serials: Set<string>; fresh: boolean }> {
  const held = m.partnerRevocations?.[a.id];
  if (!held) return { serials: new Set(), fresh: false };
  const read = await readSignedDocument<NetworkRevocations>(held.signed, REVOCATIONS_KIND, { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null });
  if (!read.ok || read.document.network !== a.theirs.network) return { serials: new Set(), fresh: false };
  return { serials: new Set(read.document.serials ?? []), fresh: now - Date.parse(held.at) <= FREEZE_AFTER_MS };
}

/** A partner member's credential: signed by the partner hub, of the partner network, live, not withdrawn. */
export async function partnerCredential(m: Membership, a: UsableAgreement, signed: unknown): Promise<{ ok: true; credential: MembershipCredential; mapped: string } | Refusal> {
  const cred = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null });
  if (!cred.ok) return cred;
  const c = cred.document;
  if (c.network !== a.theirs.network || c.hub !== a.theirs.hub) return refuse(403, 'INVALID_CREDENTIAL', 'The credential is not of the partner network of that agreement.');
  if (Date.parse(c.expires_at) <= Date.now()) return refuse(403, 'CREDENTIAL_EXPIRED', 'The credential has expired.');
  const rev = await partnerRevocations(m, a);
  if (!rev.fresh) return refuse(409, 'AGREEMENT_FROZEN', 'This node holds no fresh revocations of the partner network, so relations across the agreement wait.');
  if (rev.serials.has(c.serial)) return refuse(403, 'CREDENTIAL_REVOKED', 'The partner hub withdrew that credential.');
  const mapped = a.mine.map[c.role];
  if (!mapped) return refuse(403, 'ROLE_NOT_IN_AGREEMENT', `The agreement gives the role ${c.role} of ${a.theirs.network} nothing here.`);
  return { ok: true, credential: c, mapped };
}

/** Find this node's membership whose usable agreement `id` has the partner network `network` of `hub`. */
async function agreementFor(deps: MemberDeps, id: string, partner?: { network: string; hub: string }): Promise<{ m: Membership; a: UsableAgreement } | Refusal> {
  for (const m of await listMemberships(deps.storage)) {
    const a = (await usableAgreements(m)).find(x => x.id === id);
    if (a && (!partner || (a.theirs.network === partner.network && a.theirs.hub === partner.hub))) return { m, a };
  }
  return refuse(403, 'NO_AGREEMENT', 'This node holds no agreement of that id with that network.');
}

/**
 * The 'network-connect' credential across an agreement: `body.credential` is the partner hub's, live,
 * of the partner network of agreement `body.agreement`, and the request is signed with the key it
 * names. Answers what acceptConnection takes, with the role mapped into this node's network.
 */
export async function crossConnectRefusal(
  deps: MemberDeps, headers: Record<string, string | string[] | undefined>,
  body: { network?: unknown; hub?: unknown; credential?: unknown; agreement?: unknown },
): Promise<({ ok: true } & ConnectingMember) | Refusal> {
  const id = typeof body.agreement === 'string' ? body.agreement : '';
  const found = await agreementFor(deps, id, { network: String(body.network ?? ''), hub: String(body.hub ?? '') });
  if ('ok' in found) return found;
  const { m, a } = found;
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  const theirs = await partnerCredential(m, a, body.credential);
  if (!theirs.ok) return theirs;
  const c = theirs.credential;
  if (c.node_id === deps.config.nodeId) return refuse(400, 'VALIDATION_ERROR', 'A node does not connect to itself.');
  const signedBy = await checkNodeRequest(headers, {
    thisNodeId: deps.config.nodeId,
    fields: { network: c.network, serial: c.serial, hub: c.hub },
    keyOf: (source) => (source === c.node_id
      ? { publicKey: c.public_key, pqPublicKey: deps.peers.get(source)?.pqPublicKey ?? null }
      : refuse(401, 'UNAUTHORIZED', 'The request is not signed by the node the credential names.')),
    missingMessage: 'A connect request is signed by the member that sends it (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the credential names.',
  });
  if (!signedBy.ok) return signedBy;
  return { ok: true, membership: m, rules: docs.rules, credential: { ...c, role: theirs.mapped }, agreement: { id: a.id, partnerRole: c.role } };
}

/** Connect to the member at `memberUrl` of the partner network of `agreement`. */
export async function connectAcrossAgreement(
  deps: MemberDeps, input: { network: string; hub?: string; memberUrl: string; agreement: string },
): Promise<{ ok: true; nodeId: string; tier: string; madeByNetwork: boolean } | Refusal> {
  const m0 = await membershipOf(deps, input.network, input.hub);
  if (isRefusal(m0)) return m0;
  const a = (await usableAgreements(m0)).find(x => x.id === input.agreement);
  if (!a) return refuse(404, 'NO_AGREEMENT', 'This network has no usable agreement of that id.');
  const docs = await memberDocuments(m0);
  if ('ok' in docs) return docs;
  const url = stripTrailingSlashes(input.memberUrl.trim());
  const urlCheck = await validateOutboundUrl(url);
  if (!urlCheck.valid) return refuse(400, 'INVALID_URL', `The member's address is not allowed: ${urlCheck.reason ?? 'blocked'}.`);
  const card = await readNodeCard(url, deps.config.federationTimeoutMs);
  if (!card.ok) return refuse(502, 'MEMBER_UNREACHABLE', `The member did not answer with its card: ${card.detail}`);
  const headers = await signNodeRequest(deps.storage, deps.config, card.nodeId, { network: m0.network, serial: m0.serial, hub: m0.hub });
  const answer = await peerFetch(`${url}/v1/federation/network/connect`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ network: m0.network, hub: m0.hub, credential: m0.credential, agreement: a.id }),
  }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
  if (!answer.ok) return refuse(502, 'MEMBER_UNREACHABLE', answer.message);
  const data = answer.json as { data?: { credential?: unknown }; error?: { code?: string; message?: string } } | undefined;
  if (answer.status !== 200) return refuse(answer.status, data?.error?.code ?? 'CONNECT_REFUSED', data?.error?.message ?? 'The member refused the connection.');
  const theirs = await partnerCredential(m0, a, data?.data?.credential);
  if (!theirs.ok) return theirs;
  const c = theirs.credential;
  if (c.node_id !== card.nodeId || c.public_key !== card.publicKey) return refuse(502, 'INVALID_CREDENTIAL', 'The member answered a credential that is not its own.');
  const relation = await cappedForMembership(deps.storage, deps.config, m0, relationBetween(docs.rules, m0.role, theirs.mapped), a.id);
  if (!relation) return refuse(403, 'ROLES_DO_NOT_CONNECT', `This network's rules do not connect the role ${theirs.mapped} to ${m0.role}.`);
  const prior = m0.connections?.find(x => x.nodeId === c.node_id);
  const linked = await linkPeer(deps, { nodeId: c.node_id, url, publicKey: c.public_key, tier: relation.tier, flags: relation.flags }, prior, { ref: refOf(m0), role: theirs.mapped, agreement: a.id });
  if (!linked.ok) return linked;
  await recordConnection(deps.storage, refOf(m0), {
    nodeId: c.node_id, nodeUrl: url, role: theirs.mapped, partnerRole: c.role, agreement: a.id, serial: c.serial, expiresAt: c.expires_at,
    at: new Date().toISOString(), madeByNetwork: linked.madeByNetwork, ...(linked.applied ? { applied: linked.applied } : {}),
  });
  return { ok: true, nodeId: c.node_id, tier: relation.tier, madeByNetwork: linked.madeByNetwork };
}

/** Fetch the partner network's revocations from its hub, signed by it; keep them when they hold. */
async function fetchPartnerRevocations(deps: MemberDeps, m: Membership, a: UsableAgreement): Promise<void> {
  const answer = await peerFetch(`${stripTrailingSlashes(a.theirs.hub_url)}/v1/federation/networks/${encodeURIComponent(a.theirs.network)}/revocations`, {}, { timeoutMs: deps.config.federationTimeoutMs });
  if (!answer.ok || answer.status !== 200) return;
  const signed = (answer.json as { data?: { revocations?: unknown } } | undefined)?.data?.revocations;
  const read = await readSignedDocument<NetworkRevocations>(signed, REVOCATIONS_KIND, { publicKey: a.theirs.hub_key, pqPublicKey: a.theirs.hub_pq_key ?? null });
  if (!read.ok || read.document.network !== a.theirs.network) return;
  await updateMembershipDocuments(deps.storage, refOf(m), { partnerRevocations: { id: a.id, signed: read.signed, version: read.document.version, at: new Date().toISOString() } });
}

/**
 * The round for the relations across agreements: fetch each partner's revocations, drop what the
 * partner withdrew, freeze what waits on stale revocations, bring back what is fresh again, and drop
 * the relations of an agreement that ended or ran out.
 */
export async function syncAgreementLinks(deps: MemberDeps): Promise<void> {
  for (const m0 of await listMemberships(deps.storage)) {
    try {
      const usable = await usableAgreements(m0);
      for (const a of usable) await fetchPartnerRevocations(deps, m0, a);
      const m = (await getMembership(deps.storage, m0.network, m0.hub)) ?? m0;
      const across = (m.connections ?? []).filter(c => c.agreement);
      const byAgreement = new Map(usable.map(a => [a.id, a]));
      const drop = { revoked: [] as string[], agreement: [] as string[], frozen: [] as string[] };
      const thaw: MemberConnection[] = [];
      for (const c of across) {
        const a = byAgreement.get(c.agreement!);
        if (!a) { if (!c.droppedAt || c.droppedWhy === 'frozen') drop.agreement.push(c.nodeId); continue; }
        const rev = await partnerRevocations(m, a);
        if (rev.serials.has(c.serial)) { if (!c.droppedAt || c.droppedWhy === 'frozen') drop.revoked.push(c.nodeId); continue; }
        if (!rev.fresh) { if (!c.droppedAt) drop.frozen.push(c.nodeId); continue; }
        if (c.droppedWhy === 'frozen') thaw.push(c);
      }
      // A frozen relation is already dropped: it moves to its final reason first.
      const unfreeze = [...drop.revoked, ...drop.agreement].filter(id => across.some(c => c.nodeId === id && c.droppedWhy === 'frozen'));
      if (unfreeze.length) await restoreConnections(deps.storage, refOf(m), unfreeze);
      await dropNetworkParts(deps, (await getMembership(deps.storage, m.network, m.hub)) ?? m, drop.revoked, 'revoked');
      await dropNetworkParts(deps, (await getMembership(deps.storage, m.network, m.hub)) ?? m, drop.agreement, 'agreement');
      await dropNetworkParts(deps, (await getMembership(deps.storage, m.network, m.hub)) ?? m, drop.frozen, 'frozen');
      if (thaw.length) {
        await restoreConnections(deps.storage, refOf(m), thaw.map(c => c.nodeId));
        for (const c of thaw) await applyNetworkRelations(deps, c.nodeId, { prior: c.applied });
        emitChange('federation');
      }
    } catch (err) {
      logger.warn('The agreement round failed for one network', { network: m0.network, error: (err as Error).message });
    }
  }
}
