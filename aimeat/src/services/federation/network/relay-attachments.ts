/**
 * @file src/services/federation/network/relay-attachments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bytes of a file attached to a message that came through a network's hub
 *   (federation phase 5.1, decision V6). The receiving node has no direct link with the sender's node,
 *   so it finds that node through the hub (relay-send.ts findMember) and asks it straight for a
 *   download, showing its own membership credential and signing the request with the key it names.
 *
 *   THE ORIGIN'S CHECK (memberGrantRefusal): the asker's credential is of a network this node is in,
 *   signed by that network's hub with the key this node pinned, live, of a role the rules give
 *   messages with this node's role, and the request is signed by the node it names over the network,
 *   the message, the file, its holder and the recipient. Then the same authority a direct peer's grant meets
 *   (services/message/attachment-grant.ts): the sender's own copy of that message, to a recipient on the
 *   asking node, attaches this file, in the version that was sent. This is the one verifier of the
 *   'network-member-grant' credential (auth/credential-strategies-node.ts).
 *
 *   ACROSS AN AGREEMENT (phase 5.2): an asker of a partner network names the agreement. Its credential
 *   is then checked with the partner hub's key from this node's copy of that agreement, against the
 *   partner's withdrawals, and its role is mapped through this network's side of the map before the
 *   rules are read; the agreement id is one of the signed fields.
 * @structure memberGrantRefusal() · memberGrantUrl() · MemberGrantAsker
 * @version-history
 *   2026-12-24 — The request for a file goes through peerFetchNamed, which never opens a private address (code scanning 1936).
 *   2026-12-23 — An asker is held to the key this node knows it by (node-keys.ts), and to the direct link
 *     this node also has with it, as its messages are (security review portion 47).
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.1.0 — 2026-12-15 — An asker of a partner network across an agreement (federation phase 5.2).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, DirectMessageRecord, DirectMessageAttachment } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { directLinkRefusal } from '../../federation-record/peer-gate.js';
import { checkNodeRequest, signNodeRequest } from '../../signed-node-request.js';
import { peerFetchNamed } from '../../../utils/peer-fetch-named.js';
import { stripTrailingSlashes } from '../../../utils/url-validator.js';
import { logger } from '../../../utils/logger.js';
import { MEMBERSHIP_KIND, checkMembership, readSignedDocument, relationBetween, type MembershipCredential } from './documents.js';
import { getMembership, listMemberships, type Membership } from './store.js';
import { partnerCredential, usableAgreements } from './agreement-member.js';
import { hubKeysOf, memberDocuments } from './relations.js';
import { cappedForMembership } from '../anchor/internal/store.js';
import { checkNodeKey, claimOf } from './node-keys.js';
import { findMember } from './relay-send.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The member that asks, as the 'network-member-grant' credential verified it. */
export interface MemberGrantAsker { sourceNode: string; network: string }

const grantFields = (b: { network: string; message_id: string; storage_key: string; owner_ghii: string; recipient_ghii: string; agreement?: string }) =>
  ({ network: b.network, message_id: b.message_id, storage_key: b.storage_key, owner_ghii: b.owner_ghii, recipient_ghii: b.recipient_ghii, ...(b.agreement ? { agreement: b.agreement } : {}) });

/** The asker of a partner network: this node's membership holding agreement `id` with that network, and the asker's credential and mapped role. */
async function acrossAsker(storage: Storage, id: string, network: string, hub: string, signed: unknown): Promise<{ ok: true; m: Membership; credential: MembershipCredential; role: string } | Refusal> {
  for (const m of await listMemberships(storage)) {
    const a = (await usableAgreements(m)).find(x => x.id === id && x.theirs.network === network && x.theirs.hub === hub);
    if (!a) continue;
    const theirs = await partnerCredential(m, a, signed);
    if (!theirs.ok) return theirs;
    return { ok: true, m, credential: theirs.credential, role: theirs.mapped };
  }
  return refuse(403, 'NO_AGREEMENT', 'This node holds no agreement of that id with the asker\'s network.');
}

/** A member of a network this node is in, asking for a download: the checks of the file header. Nothing is written. */
export async function memberGrantRefusal(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'federationUnvouchedNetworkTier' | 'federationTimeoutMs'>, headers: Record<string, string | string[] | undefined>, body: unknown,
  /** This node's direct links: an asker that has one is held to it, as its messages are. */
  peers: Map<string, PeerInfo>,
): Promise<({ ok: true } & MemberGrantAsker) | Refusal> {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof b[k] === 'string' ? b[k] as string : '');
  const fields = { network: str('network'), message_id: str('message_id'), storage_key: str('storage_key'), owner_ghii: str('owner_ghii'), recipient_ghii: str('recipient_ghii') };
  if (Object.values(fields).some(v => !v) || !str('hub')) {
    return refuse(400, 'VALIDATION_ERROR', 'network, hub, credential, message_id, storage_key, owner_ghii and recipient_ghii are required.');
  }
  const agreement = str('agreement');
  let m: Membership;
  let asker: MembershipCredential;
  let askerRole: string;
  if (agreement) {
    const across = await acrossAsker(storage, agreement, fields.network, str('hub'), b.credential);
    if (!across.ok) return across;
    ({ m, credential: asker, role: askerRole } = across);
  } else {
    const own = await getMembership(storage, fields.network, str('hub'));
    if (!own) return refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${fields.network}" of ${str('hub')}.`);
    m = own;
    const docs0 = await memberDocuments(m);
    if ('ok' in docs0) return docs0;
    const cred = await readSignedDocument<MembershipCredential>(b.credential, MEMBERSHIP_KIND, hubKeysOf(m));
    if (!cred.ok) return cred;
    const live = checkMembership(cred.document, { network: m.network, hub: m.hub, rules: docs0.rules, revocations: docs0.revocations });
    if (!live.ok) return live;
    asker = live.credential;
    askerRole = live.credential.role;
  }
  const docs = await memberDocuments(m);
  if ('ok' in docs) return docs;
  if (!(await cappedForMembership(storage, config, m, relationBetween(docs.rules, m.role, askerRole), agreement))?.flags.allowMessaging) {
    return refuse(403, 'POLICY_DENIED', 'The network\'s rules give no messages between the two roles.');
  }
  const signed = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: grantFields({ ...fields, ...(agreement ? { agreement } : {}) }),
    keyOf: (source) => (source === asker.node_id
      ? { publicKey: asker.public_key, pqPublicKey: null }
      : refuse(401, 'UNAUTHORIZED', 'The request is not signed by the node the credential names.')),
    missingMessage: 'A member\'s download request is signed by the member that sends it (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the key the credential names.',
  });
  if (!signed.ok) return signed;
  // The asker is that node only under the key this node knows it by (node-keys.ts): the hub of one
  // network does not fetch what was sent to a member of another.
  const key = await checkNodeKey({ storage, config, peers }, claimOf(asker, m));
  if (!key.ok) return key;
  const linked = directLinkRefusal(peers, asker.node_id, asker.public_key, 'allowMessaging');
  if (linked) return linked;
  return { ok: true, sourceNode: asker.node_id, network: m.network };
}

/**
 * Ask the sender's node of a relayed message for a download of `att`, as a member of a network both
 * are in. Answers the download address, that the file changed after the send, or null (no route, or
 * a refusal that may pass later).
 */
export async function memberGrantUrl(
  ctx: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> },
  message: DirectMessageRecord, att: DirectMessageAttachment,
): Promise<{ url: string } | { changed: true } | null> {
  const found = await findMember(ctx, att.originNodeId);
  if (!found) return null;
  const body = {
    network: found.membership.network, hub: found.membership.hub, credential: found.membership.credential,
    message_id: message.id, storage_key: att.storageKey, owner_ghii: att.ownerGhii, recipient_ghii: message.recipientGhii,
    ...(found.across ? { agreement: found.across.agreement } : {}),
  };
  const headers = await signNodeRequest(ctx.storage, ctx.config, att.originNodeId, grantFields(body));
  const r = await peerFetchNamed(`${stripTrailingSlashes(found.credential.node_url)}/v1/federation/network-storage/grant`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }, { timeoutMs: ctx.config.federationTimeoutMs });
  if (!r.ok) { logger.warn('relay-attachments: the sender\'s node did not answer the grant', { node: att.originNodeId, error: r.message }); return null; }
  if (r.status === 409 && (r.json as { error?: { code?: string } } | undefined)?.error?.code === 'FILE_CHANGED') return { changed: true };
  const url = (r.json as { data?: { download_url?: unknown } } | undefined)?.data?.download_url;
  return r.status === 200 && typeof url === 'string' ? { url } : null;
}
