/**
 * @file src/services/federation/network/internal/relay-envelope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The envelope a member sends through its network's hub to another member it has no
 *   direct link with (federation phase 5.1, decisions V1 and V3). The hub reads the envelope's outside
 *   (from, to, network, type, size) and passes it on; it cannot read the inside, and it cannot change
 *   either without the receiver noticing.
 *
 *   WHAT THE RECEIVER CHECKS, ITSELF. The sender's membership credential travels in the envelope,
 *   signed by the hub; the receiver verifies it with the hub key it pinned when it joined, checks it is
 *   live (not expired, not withdrawn, a role the rules still have), and verifies the envelope's
 *   signature with the node key the credential names. So the hub is believed about who is a member, as
 *   it is everywhere in a network, and about nothing else: it cannot make a message from a member it
 *   did not admit, and it cannot read or alter one. The roles of the two must allow messages
 *   (relationBetween, allowMessaging). The send time is within five minutes and the envelope passes once.
 *
 *   THE INSIDE. Sealed for the receiver node (auth/node-enc-key.ts seal) with associated data naming
 *   the envelope's id, type, sender and receiver, so a sealed inside cannot be moved to another envelope.
 * @structure RELAY_KIND · RelayEnvelope · RelayType · relayFlagOf() · buildEnvelope() · openEnvelope() · envelopeText()
 * @version-history
 *   2026-12-23 — An envelope that says it is from this node is refused, and the receiver may ask whose
 *     key the sender's is before the envelope is remembered (security review portion 47).
 *   2026-12-16 — A relay envelope's signature is remembered for the whole hold time, so a hub cannot hand one over twice (federation phase B.4).
 *   2026-12-15 — A relation through a network is held to the ceiling the anchors this node trusts give the network (anchor/store.ts; federation phase 5.5).
 *   v1.2.0 — 2026-12-15 — The type `work`: a step of work between two servers, held to the roles' routed work
 *     (allowRouting) instead of messages (relayFlagOf; federation phase 5.3).
 *   v1.1.0 — 2026-12-15 — An envelope for a member of the partner network of an agreement names it (to_network,
 *     to_hub, agreement), signed; the receiver checks the sender's credential with the partner hub's key from
 *     the agreement, against the partner's withdrawals, and maps its role (federation phase 5.2).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../../../storage/interface.js';
import { sign, verify } from '../../../../auth/keypair.js';
import { deriveNodeEncKeys, open, seal, type EncryptionBundle, type SealedBox } from '../../../../auth/node-enc-key.js';
import { signedMessageRefusalOnNode } from '../../../signed-node-request.js';
import { NONCE_WINDOW_MS } from '../../../request/nonce.js';
import { MEMBERSHIP_KIND, checkMembership, readSignedDocument, relationBetween, type MembershipCredential, type SignedDocument } from '../documents.js';
import { getMembership, type Membership } from '../store.js';
import { HOLD_MS } from '../relay-hold.js';
import { hubKeysOf, memberDocuments } from '../relations.js';
import { partnerCredential, usableAgreements } from '../agreement-member.js';
import { cappedForMembership, type UnvouchedSetting } from '../../anchor/internal/store.js';

export const RELAY_KIND = 'aimeat.relayed/v1';

/** What an envelope carries: a direct message, a read receipt, a reaction to a message, or a step of work between two servers. */
export type RelayType = 'message' | 'receipt' | 'reaction' | 'work';
const TYPES: RelayType[] = ['message', 'receipt', 'reaction', 'work'];

/**
 * The flag of the two roles' relation an envelope of `type` needs: routed work for a work step
 * (federation phase 5.3), messages for everything else. The hub and the receiver both ask it.
 */
export function relayFlagOf(type: unknown): 'allowRouting' | 'allowMessaging' {
  return type === 'work' ? 'allowRouting' : 'allowMessaging';
}

export interface RelayEnvelope {
  kind: typeof RELAY_KIND;
  type: RelayType;
  id: string;
  network: string;
  hub: string;
  from_node: string;
  to_node: string;
  /** For a member of the partner network of an agreement (phase 5.2): its network, its hub, the agreement. */
  to_network?: string;
  to_hub?: string;
  agreement?: string;
  sent_at: string;
  /** The sender's membership credential, as the hub signed it. */
  sender_credential: SignedDocument;
  box: SealedBox;
  /** The sender node's Ed25519 signature over envelopeText(). */
  signature: string;
}

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The exact text the sender signs: every field but the signature, in a fixed order. */
export function envelopeText(e: Omit<RelayEnvelope, 'signature'>): string {
  const base = [e.kind, e.type, e.id, e.network, e.hub, e.from_node, e.to_node, e.sent_at, e.sender_credential.text, e.box];
  // The partner network's fields are signed when present, so no hub can move an envelope between networks.
  return JSON.stringify(e.to_network || e.to_hub || e.agreement ? [...base, e.to_network ?? null, e.to_hub ?? null, e.agreement ?? null] : base);
}

const aadOf = (e: Pick<RelayEnvelope, 'id' | 'type' | 'from_node' | 'to_node' | 'network'>) =>
  `aimeat-relay:${e.id}:${e.type}:${e.from_node}:${e.to_node}:${e.network}`;

/** Seal `payload` for `to`, sign the envelope with this node's key, and carry this node's credential. */
export async function buildEnvelope(
  storage: Pick<Storage, 'getNodeKey'>, nodeId: string,
  input: {
    membership: Membership; type: RelayType; toNode: string; toBundle: Pick<EncryptionBundle, 'x25519' | 'ml_kem_768'>; payload: unknown;
    /** A member of the partner network of an agreement of the sender's network (phase 5.2). */
    across?: { network: string; hub: string; agreement: string };
  },
): Promise<RelayEnvelope | null> {
  const key = await storage.getNodeKey();
  if (!key?.privateKey) return null;
  const head = { id: randomUUID(), type: input.type, from_node: nodeId, to_node: input.toNode, network: input.membership.network };
  const unsigned: Omit<RelayEnvelope, 'signature'> = {
    kind: RELAY_KIND, ...head, hub: input.membership.hub,
    ...(input.across ? { to_network: input.across.network, to_hub: input.across.hub, agreement: input.across.agreement } : {}),
    sent_at: new Date().toISOString(),
    sender_credential: input.membership.credential,
    box: seal(input.toBundle, JSON.stringify(input.payload), aadOf(head)),
  };
  return { ...unsigned, signature: await sign(key.privateKey, envelopeText(unsigned)) };
}

const isEnvelope = (e: unknown): e is RelayEnvelope => {
  const v = e as Partial<RelayEnvelope> | null;
  return !!v && v.kind === RELAY_KIND && TYPES.includes(v.type as RelayType)
    && [v.id, v.network, v.hub, v.from_node, v.to_node, v.sent_at, v.signature].every(x => typeof x === 'string' && x.length > 0 && x.length <= 512)
    && !!v.sender_credential && typeof v.sender_credential.text === 'string' && !!v.box && typeof v.box === 'object';
};

/**
 * Open an envelope addressed to this node: the checks of the file header, in that order, before the
 * inside is read. Answers the inside, the sender's credential and this node's membership.
 */
export async function openEnvelope(
  deps: {
    storage: Storage; nodeId: string; now?: number; config: UnvouchedSetting;
    senderRefusal?: (sender: MembershipCredential, membership: Membership) => Promise<Refusal | null>;
  }, envelope: unknown,
): Promise<{ ok: true; envelope: RelayEnvelope; payload: unknown; sender: MembershipCredential; membership: Membership } | Refusal> {
  if (!isEnvelope(envelope)) return refuse(400, 'VALIDATION_ERROR', `A relayed envelope is an ${RELAY_KIND} document with its credential, sealed box and signature.`);
  const e = envelope;
  if (e.to_node !== deps.nodeId) return refuse(400, 'WRONG_AUDIENCE', `The envelope is for ${e.to_node}, not this node.`);
  if (e.from_node === deps.nodeId) return refuse(400, 'OWN_NODE_ID', 'The envelope says it is from this node itself.');
  const now = deps.now ?? Date.now();
  const at = Date.parse(e.sent_at);
  if (!Number.isFinite(at) || Math.abs(now - at) > NONCE_WINDOW_MS) return refuse(400, 'STALE_TIMESTAMP', 'The envelope was sent more than five minutes from this node\'s clock.');
  const across = !!(e.to_network || e.to_hub || e.agreement);
  const myNetwork = across ? e.to_network ?? '' : e.network;
  const myHub = across ? e.to_hub ?? '' : e.hub;
  const membership = await getMembership(deps.storage, myNetwork, myHub);
  if (!membership) return refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${myNetwork}" of ${myHub}.`);
  const docs = await memberDocuments(membership);
  if ('ok' in docs) return docs;
  // The sender's credential: of this node's own network, checked with its hub key; or, across an
  // agreement, of the partner network, checked with the partner hub's key from the agreement, against
  // the partner's withdrawals, its role mapped through this network's side of the map (phase 5.2).
  let sender: MembershipCredential;
  let senderRole: string;
  if (across) {
    const a = (await usableAgreements(membership, now)).find(x => x.id === e.agreement);
    if (!a || a.theirs.network !== e.network || a.theirs.hub !== e.hub) return refuse(403, 'NO_AGREEMENT', 'This node holds no agreement of that id with the sender\'s network.');
    const theirs = await partnerCredential(membership, a, e.sender_credential);
    if (!theirs.ok) return theirs;
    sender = theirs.credential;
    senderRole = theirs.mapped;
  } else {
    const cred = await readSignedDocument<MembershipCredential>(e.sender_credential, MEMBERSHIP_KIND, hubKeysOf(membership));
    if (!cred.ok) return cred;
    const live = checkMembership(cred.document, { network: e.network, hub: e.hub, rules: docs.rules, revocations: docs.revocations, now });
    if (!live.ok) return live;
    sender = live.credential;
    senderRole = live.credential.role;
  }
  if (sender.node_id !== e.from_node) return refuse(403, 'SENDER_NOT_OF_CREDENTIAL', 'The credential in the envelope is of another node than the one that sent it.');
  if (!await verify(sender.public_key, envelopeText(e), e.signature)) {
    return refuse(401, 'INVALID_SIGNATURE', 'The envelope is not signed with the key the sender\'s credential names.');
  }
  const relation = await cappedForMembership(deps.storage, deps.config, membership, relationBetween(docs.rules, membership.role, senderRole), across ? e.agreement : undefined);
  const flag = relayFlagOf(e.type);
  if (!relation?.flags[flag]) {
    return refuse(403, 'POLICY_DENIED', `The network's rules give no ${flag === 'allowRouting' ? 'routed work' : 'messages'} between the roles ${membership.role} and ${senderRole}.`);
  }
  // The receiver's own question about the sender (relay-receive.ts: whose key this is). Asked before the
  // envelope is remembered, so one that is refused for the moment can be handed over again.
  const more = await deps.senderRefusal?.(sender, membership);
  if (more) return more;
  // Remembered for as long as a hub may hand the envelope over, live or kept: a hub that saw it cannot
  // hand it over a second time by claiming it kept it (federation phase B.4, relay-hold.ts).
  const replay = await signedMessageRefusalOnNode(e.from_node, e.sent_at, e.signature, now, at + HOLD_MS + NONCE_WINDOW_MS);
  if (replay) return replay;
  const key = await deps.storage.getNodeKey();
  if (!key?.privateKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key to open the envelope with.');
  const inside = open(deriveNodeEncKeys(key.privateKey), e.box, aadOf(e));
  if (inside === null) return refuse(400, 'SEALED_BOX_REFUSED', 'The envelope\'s inside does not open with this node\'s key in this envelope.');
  let payload: unknown;
  try {
    payload = JSON.parse(inside);
  } catch (err) {
    return refuse(400, 'VALIDATION_ERROR', `The envelope's inside is not JSON (${(err as Error).message}).`);
  }
  return { ok: true, envelope: e, payload, sender, membership };
}
