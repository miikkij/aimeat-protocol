/**
 * @file src/services/federation/network/documents.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three documents a network's hub node signs, and how two members read them.
 *
 *   A NETWORK is a set of nodes under one hub (decisions P3, P4, P6, P7, P13 of 2026-12-13). The hub
 *   signs three kinds of JSON text with its node key:
 *     - the MEMBERSHIP CREDENTIAL of one member node: its node id, address, key, role, tags, a serial
 *       and an expiry. A member shows it to another member, which checks it with the hub's key and
 *       needs nothing else to know what the first node may do.
 *     - the RULES: the network's roles, each with the tier a relation gets, the ceiling of its flags,
 *       how long a credential holds and which roles it connects to. Versioned.
 *     - the REVOCATIONS: the serials of credentials the hub withdrew before they expired. Versioned.
 *
 *   WHAT IS SIGNED. The exact JSON text the hub wrote, as with the home attestation
 *   (home-attestation.ts): a verifier checks the text as received and only then parses it, so no
 *   re-serialisation changes what the signature covers. `kind` keeps one document from being shown
 *   as another. Each carries an Ed25519 signature and an ML-DSA-65 signature over the same text; a
 *   verifier that holds the hub's ML-DSA key checks that one too (pq-peer.ts pins it).
 *
 *   THE RELATION BETWEEN TWO MEMBERS (relationBetween). Both roles must connect to each other. The
 *   relation gets the lower of the two roles' tiers and the flags both roles allow, and then
 *   clampFlagsToTier, so a role can never give more than its tier and a member can only tighten.
 * @structure MEMBERSHIP_KIND · RULES_KIND · REVOCATIONS_KIND · NetworkRole · NetworkRules ·
 *   MembershipCredential · NetworkRevocations · SignedDocument · signDocument() · readSignedDocument()
 *   · checkMembership() · relationBetween() · defaultRoles() · networkIdProblem() · roleIdProblem()
 * @usage
 *   const signed = await signDocument(storage, credential);
 *   const read = await readSignedDocument<MembershipCredential>(signed, MEMBERSHIP_KIND, hubKeys);
 *   const checked = checkMembership(read.document, { network, hub, rules, revocations, now });
 *   const relation = relationBetween(rules, myRole, checked.credential.role);
 * @version-history
 *   2026-12-30 — Rules, withdrawals and a credential whose fields have another form are refused
 *     (internal/document-forms.ts; security review portion 98, V3-6).
 *   2026-12-23 — A list of withdrawals may be longer than the other documents, and a document that is too
 *     long is refused with a code of its own (security review portion 47).
 *   2026-12-16 — A role may name calls, the only tools its nodes' people may call on other nodes (federation phase D.2).
 *   2026-12-16 — A role may carry own_nodes, and a credential of a person's own node names its owner and own_kind (federation phase C.1).
 *   2026-12-15 — signDocument signs any document with a kind: an anchor's vouches (federation phase 5.5).
 *   v1.1.0 — 2026-12-14 — NetworkStatus, the hub's signed answer to a sync (finding L3 of federation
 *     phase 4), and hubKeyFingerprint, which a one-time code carries (finding L2).
 *   v1.0.1 — 2026-12-13 — The ML-DSA-65 signature is made with the key derived from the node's own key,
 *     the one its card publishes: the process-wide key it used was another node's, or none, when
 *     several nodes run in one process, so no signature was made.
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 1, network membership).
 */
import { createHash } from 'node:crypto';
import type { Storage } from '../../../storage/interface.js';
import { sign, verify } from '../../../auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign, mlDsaVerify } from '../../../auth/node-pq-key.js';
import type { PeerTier, TierFlags } from '../../federation-record/tiers.js';
import { clampFlagsToTier, coerceTier, deriveTierFlags, tierRank } from '../../federation-record/tiers.js';
import { membershipProblem, networkRulesProblem, revocationsProblem } from './internal/document-forms.js';

export const MEMBERSHIP_KIND = 'aimeat.network-membership/v1';
export const RULES_KIND = 'aimeat.network-rules/v1';
export const REVOCATIONS_KIND = 'aimeat.network-revocations/v1';

/** The flags a role may allow. federationAuthScopes stays with each node's own policy. */
export type RoleFlags = Omit<TierFlags, 'federationAuthScopes' | 'peerMode'>;
export const ROLE_FLAG_NAMES: (keyof RoleFlags)[] = [
  'shareCatalogue', 'replicateMemory', 'allowRouting', 'allowMessaging', 'allowBroadcast', 'allowSettlement', 'allowFederatedAuth',
];

/** One role of a network, as the rules carry it. */
export interface NetworkRole {
  id: string;
  name: string;
  /** The tier a relation of this role gets at most. */
  tier: PeerTier;
  /** The ceiling of each flag. A flag left out is off. */
  flags: Partial<RoleFlags>;
  /** How long a credential of this role holds, in days. */
  ttl_days: number;
  /** The roles a member of this role connects to; '*' is every role. */
  connects_to: string[] | '*';
  /**
   * The own nodes a person whose home node holds this role may attach without anyone approving them
   * (federation phase C.1, decisions P10 and P14; own-nodes.ts). Left out: none.
   */
  own_nodes?: OwnNodesRule;
  /**
   * `open`: any node may join in this role with no code, the public "share and join" tier (federation
   * phase C.4, decision P15). Only a contact-tier role may be open.
   */
  join?: 'open';
  /**
   * The tools the people of a node in this role may call on the other nodes of the network, and nothing
   * else, such as a project node's people (federation phase D.2, decision P27; role-calls.ts). Left out:
   * no such limit.
   */
  calls?: string[];
}

/** The kinds of a person's own node (decision P10). */
export const OWN_NODE_KINDS = ['backup', 'trial', 'device', 'work', 'capability'] as const;
export type OwnNodeKind = typeof OWN_NODE_KINDS[number];

/** Which own nodes a person may attach, how many, and the role they are admitted in. */
export interface OwnNodesRule {
  kinds: OwnNodeKind[];
  /** At most this many live own nodes per person in this network, 1 to 20. */
  max: number;
  /** The role of the network an own node is admitted in. */
  as_role: string;
}

export interface NetworkRules {
  kind: typeof RULES_KIND;
  network: string;
  hub: string;
  hub_url: string;
  name: string;
  version: number;
  issued_at: string;
  roles: NetworkRole[];
}

export interface MembershipCredential {
  kind: typeof MEMBERSHIP_KIND;
  network: string;
  hub: string;
  node_id: string;
  node_url: string;
  /** The member's Ed25519 node key: a request signed with it is the member's. */
  public_key: string;
  role: string;
  tags: string[];
  serial: string;
  rules_version: number;
  issued_at: string;
  expires_at: string;
  /** For a person's own node (federation phase C.1): the person, as their home GHII, and the node's kind. */
  owner?: string;
  own_kind?: OwnNodeKind;
}

export interface NetworkRevocations {
  kind: typeof REVOCATIONS_KIND;
  network: string;
  hub: string;
  version: number;
  issued_at: string;
  /** Withdrawn credential serials. A serial past its own expiry may be dropped from the list. */
  serials: string[];
}

/**
 * The hub's answer to a member's sync, signed: which rules and revocations versions are current, and
 * when it said so. A member that holds those versions knows its documents were current at `at`, even
 * when nothing moved (finding L3 of federation phase 4: how fresh a member's revocations are).
 */
export interface NetworkStatus {
  kind: typeof STATUS_KIND;
  network: string;
  hub: string;
  /** The member the answer is for, so one member's status is not replayed to another. */
  member: string;
  rules_version: number;
  revocations_version: number;
  at: string;
}
export const STATUS_KIND = 'aimeat.network-status/v1';

/**
 * The fingerprint of a hub's Ed25519 key a one-time code carries (finding L2 of federation phase 4):
 * the joining node checks the key the hub's card names against it before it trusts the card. The
 * first 128 bits of SHA-256 over the raw key, base64url: 22 characters.
 */
export function hubKeyFingerprint(publicKeyB64: string): string {
  return createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest().subarray(0, 16).toString('base64url');
}

/** A document as it travels: the exact text, and the hub's signatures over it. */
export interface SignedDocument {
  text: string;
  signature: string;
  pq_signature?: string;
}

/** The hub's keys, as a member holds them. */
export interface HubKeys { publicKey: string; pqPublicKey?: string | null }

export type DocumentRefusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): DocumentRefusal => ({ ok: false, status, code, message });

/** Sign `document` with this node's keys. Null when the node has no key yet. */
export async function signDocument(
  storage: Pick<Storage, 'getNodeKey'>, document: NetworkRules | MembershipCredential | NetworkRevocations | NetworkStatus | { kind: string },
): Promise<SignedDocument | null> {
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) return null;
  const text = JSON.stringify(document);
  // The ML-DSA-65 key derived from this node's own key, the one its card publishes (routes/wellknown.ts),
  // so a member that read the card checks this signature too.
  return { text, signature: await sign(nodeKey.privateKey, text), pq_signature: mlDsaSign(deriveNodeMlDsaKey(nodeKey.privateKey), text) };
}

/** The longest text of a signed document a node reads; versions before 2026-12-23 hold every kind to it. */
export const SIGNED_TEXT_MAX = 65_536;
/**
 * A network's withdrawals grow with its members, and a member that refuses the list learns of no
 * withdrawal at all, so this kind may be longer: about 40,000 serials.
 */
export const REVOCATIONS_TEXT_MAX = 1_000_000;

/**
 * The form of the kinds read here field by field. A kind that is not in the list (a hub's status, an
 * anchor's vouch, a publication's document) is checked by the one that reads it.
 */
const FORMS: Readonly<Record<string, (doc: Record<string, unknown>) => string | null>> = {
  [RULES_KIND]: networkRulesProblem, [REVOCATIONS_KIND]: revocationsProblem, [MEMBERSHIP_KIND]: membershipProblem,
};

/**
 * Verify a signed document against the hub's keys and parse it. The text is verified as received,
 * before anything in it is read; `kind` must be the one asked for, and its fields must have its form.
 */
export async function readSignedDocument<T extends { kind: string }>(
  signed: unknown, kind: T['kind'], hub: HubKeys,
): Promise<{ ok: true; document: T; signed: SignedDocument } | DocumentRefusal> {
  const s = signed as Partial<SignedDocument> | null;
  const max = kind === REVOCATIONS_KIND ? REVOCATIONS_TEXT_MAX : SIGNED_TEXT_MAX;
  if (typeof s?.text === 'string' && s.text.length > max) return refuse(413, 'DOCUMENT_TOO_LONG', `The ${kind} document has ${s.text.length} characters, more than the ${max} this node reads.`);
  if (!s || typeof s.text !== 'string' || !s.text || typeof s.signature !== 'string' || !s.signature || s.signature.length > 512) {
    return refuse(400, 'VALIDATION_ERROR', `A signed ${kind} document is { text, signature, pq_signature? }.`);
  }
  if (!hub.publicKey) return refuse(401, 'PEER_KEY_MISSING', 'This node holds no key for the network\'s hub.');
  if (!await verify(hub.publicKey, s.text, s.signature)) {
    return refuse(401, 'INVALID_SIGNATURE', `The ${kind} document is not signed by the network's hub.`);
  }
  if (hub.pqPublicKey) {
    if (typeof s.pq_signature !== 'string' || !mlDsaVerify(hub.pqPublicKey, s.text, s.pq_signature)) {
      return refuse(401, 'INVALID_SIGNATURE', `The ${kind} document lacks the hub's post-quantum signature.`);
    }
  }
  let document: T;
  try {
    document = JSON.parse(s.text) as T;
  } catch (e) {
    return refuse(400, 'VALIDATION_ERROR', `The ${kind} document is not JSON (${(e as Error).message}).`);
  }
  if (!document || document.kind !== kind) return refuse(400, 'VALIDATION_ERROR', `This is not a ${kind} document.`);
  const problem = FORMS[kind]?.(document as unknown as Record<string, unknown>);
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  return { ok: true, document, signed: { text: s.text, signature: s.signature, ...(s.pq_signature ? { pq_signature: s.pq_signature } : {}) } };
}

/**
 * Whether `credential` is a live membership of `network` under `hub`: the same network and hub, not
 * expired, not revoked, of a role the rules still have. The signature was checked by
 * readSignedDocument; who presents it is the caller's check (the request is signed with
 * credential.public_key).
 */
export function checkMembership(
  credential: MembershipCredential,
  ctx: { network: string; hub: string; rules: NetworkRules; revocations?: NetworkRevocations | null; now?: number },
): { ok: true; credential: MembershipCredential; role: NetworkRole } | DocumentRefusal {
  const now = ctx.now ?? Date.now();
  if (credential.network !== ctx.network || credential.hub !== ctx.hub) {
    return refuse(403, 'NOT_A_MEMBER', 'The credential is of another network.');
  }
  const expires = Date.parse(credential.expires_at);
  if (!Number.isFinite(expires) || expires <= now) {
    return refuse(403, 'MEMBERSHIP_EXPIRED', 'The membership credential has expired. The member renews it at the hub.');
  }
  if (ctx.revocations?.serials.includes(credential.serial)) {
    return refuse(403, 'MEMBERSHIP_REVOKED', 'The hub withdrew this membership.');
  }
  const role = ctx.rules.roles.find(r => r.id === credential.role);
  if (!role) return refuse(403, 'ROLE_UNKNOWN', `The network has no role "${credential.role}" any more.`);
  return { ok: true, credential, role };
}

const connects = (from: NetworkRole, to: NetworkRole): boolean =>
  from.connects_to === '*' || from.connects_to.includes(to.id);

/**
 * The relation two members of the network get: the lower tier of the two roles and the flags both
 * allow, held to that tier. Null when either role does not connect to the other.
 */
export function relationBetween(
  rules: NetworkRules, roleA: string, roleB: string,
): { tier: PeerTier; flags: TierFlags } | null {
  const a = rules.roles.find(r => r.id === roleA);
  const b = rules.roles.find(r => r.id === roleB);
  if (!a || !b || !connects(a, b) || !connects(b, a)) return null;
  const tierA = coerceTier(a.tier);
  const tierB = coerceTier(b.tier);
  const tier = tierRank(tierA) <= tierRank(tierB) ? tierA : tierB;
  const base = deriveTierFlags(tier);
  const requested: TierFlags = { ...base, federationAuthScopes: [] };
  for (const name of ROLE_FLAG_NAMES) requested[name] = a.flags[name] === true && b.flags[name] === true;
  return { tier, flags: clampFlagsToTier(tier, requested) };
}

const ID_RE = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const networkIdProblem = (id: unknown): string | null =>
  typeof id === 'string' && ID_RE.test(id) ? null : 'A network id is 2 to 48 characters: lowercase letters, digits and hyphens, starting with a letter or digit.';
export const roleIdProblem = (id: unknown): string | null =>
  typeof id === 'string' && ID_RE.test(id) ? null : 'A role id is 2 to 48 characters: lowercase letters, digits and hyphens, starting with a letter or digit.';

const all = (on: boolean): Partial<RoleFlags> => Object.fromEntries(ROLE_FLAG_NAMES.map(n => [n, on])) as Partial<RoleFlags>;

/** The roles a new network starts with (decision P7: templates, not a fixed set). */
export function defaultRoles(): NetworkRole[] {
  return [
    { id: 'sisainen', name: 'Internal', tier: 'member', flags: { ...all(true), allowFederatedAuth: false }, ttl_days: 30, connects_to: '*' },
    { id: 'kumppani', name: 'Partner', tier: 'member', flags: { shareCatalogue: true, allowMessaging: true, allowSettlement: true, allowRouting: true }, ttl_days: 30, connects_to: ['sisainen'] },
    { id: 'asiakas', name: 'Customer', tier: 'member', flags: { shareCatalogue: true, allowMessaging: true, allowSettlement: true }, ttl_days: 30, connects_to: ['sisainen'] },
    { id: 'ulkopuolinen', name: 'Outside', tier: 'visiting', flags: { shareCatalogue: true, allowMessaging: true }, ttl_days: 14, connects_to: ['sisainen'] },
    { id: 'lahettilas', name: 'Ambassador', tier: 'contact', flags: { allowMessaging: true }, ttl_days: 7, connects_to: ['sisainen'] },
  ];
}
