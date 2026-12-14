/**
 * @file src/services/federation/home-attestation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A federated sign-in in which the person's password never reaches the visited node.
 *   The person signs in on their home node, in whatever way that node signs them in (a password, a
 *   provider, a passkey, a second factor). The home node then signs an attestation that names the
 *   visited node as its audience and holds for five minutes (signHomeAttestation, POST
 *   /v1/federation/auth/attest). The person's browser or client hands it to the visited node, which
 *   checks it against the key it pinned for the home node and spends it once
 *   (homeAttestationRefusal, POST /v1/ghii/login/federated), then mints the same visitor session the
 *   password relay minted (visitorSession).
 *
 *   WHY. Until 2026-12-13 the visited node took the person's home password and second-factor code
 *   and sent them to the home node (routes/ghii/register-login.ts, POST /v1/federation/auth/verify).
 *   The person typed the home node's password into another node's form, and that node held it. The
 *   relay stays only with peers on older releases, inside the window config/federation.ts names
 *   (passwordRelayAllowed), so their people keep signing in while their operators upgrade
 *   (decision 2026-12-13, P5).
 *
 *   WHAT IS SIGNED. The exact JSON text the home node wrote: the visited node verifies the text as
 *   received and only then parses it, so no re-serialisation can change what the signature covers.
 *   `kind` separates it from the attestation the password relay answers with, so the one cannot be
 *   presented as the other.
 * @structure HOME_ATTESTATION_KIND · HOME_ATTESTATION_TTL_MS · HomeAttestation · signHomeAttestation()
 *   · homeAttestationRefusal() · visitorSession()
 * @usage
 *   const signed = await signHomeAttestation(storage, config, { ghiiRecord, audience: peer.nodeId });
 *   const checked = await homeAttestationRefusal(config, peers, body.attestation, body.signature);
 *   if (!checked.ok) return res.status(checked.status).json(error(config.nodeId, checked.code, checked.message));
 *   res.json(success(config.nodeId, await visitorSession(config, checked.peer, checked.attestation)));
 * @version-history
 *   v1.2.0 — 2026-12-14 — `person_id`: the person's persistent identifier, which the visited node finds
 *     their member account by (federation phase 4, 4.1).
 *   v1.1.0 — 2026-12-13 — `ghii_created_at`: when the person's account on the home node was made. A
 *     member account on the visited node compares it, so a new person who took a freed name at home
 *     does not open the account of the person who held that name before (member-account/account.ts).
 *     Absent from an attestation of an older home node, and then nothing is compared.
 *   v1.0.1 — 2026-12-13 — The attestation's owner must be a bare account name: one carrying an '@'
 *     named the visitor as the visited node's own account or a third node's person (change-prover).
 *   v1.0.0 — 2026-12-13 — Initial (decision 2026-12-13, P5).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { GHIIRecord } from '../../storage/types/identity.js';
import type { PeerInfo } from '../federation.js';
import { sign, verify } from '../../auth/keypair.js';
import { issueJWT } from '../../auth/jwt.js';
import { FEDERATED_ROLE, homeIdentityOf, validateOwnerName } from '../../utils/gaii.js';
import { signedMessageRefusalOnNode } from '../signed-node-request.js';
import { coerceTier, tierCeiling } from './tiers.js';

/** Names the attestation a home node signs for a person who signed in on it. */
export const HOME_ATTESTATION_KIND = 'aimeat.home-sign-in/v1';
/** How long an attestation holds: the window of every other signed message between nodes. */
export const HOME_ATTESTATION_TTL_MS = 5 * 60 * 1000;

/** What a home node signs. */
export interface HomeAttestation {
  kind: typeof HOME_ATTESTATION_KIND;
  verified: true;
  ghii: string;
  owner: string;
  display_name: string;
  home_node: string;
  home_url: string;
  /**
   * When the person's account on the home node was made (ISO). An account name freed by an erasure
   * can be registered again by somebody else, and this time tells the two apart. Optional: a home
   * node before 2026-12-13 does not send it.
   */
  ghii_created_at?: string;
  /**
   * The person's persistent identifier (services/identity/person-log.ts, federation phase 4): the
   * visited node finds their member account by it, so it survives a change of address or of home.
   * Optional: a home node before phase 4 does not send it.
   */
  person_id?: string;
  /** The visited node: the only node that takes this attestation. */
  audience: string;
  issued_at: string;
  expires_at: string;
}

/** A refusal in the envelope's terms. */
export interface AttestationRefusal { ok: false; status: number; code: string; message: string }

/**
 * Sign the attestation for `ghiiRecord`, a person of this node, naming `audience` as the node that
 * may take it. The caller has decided that the person may sign in there (routes/federation-auth.ts).
 */
export async function signHomeAttestation(
  storage: Pick<Storage, 'getNodeKey'>, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  input: { ghiiRecord: Pick<GHIIRecord, 'ghii' | 'ownerName' | 'displayName' | 'createdAt'>; audience: string; personId?: string; now?: number },
): Promise<{ attestation: string; signature: string; expires_at: string } | null> {
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) return null;
  const now = input.now ?? Date.now();
  const body: HomeAttestation = {
    kind: HOME_ATTESTATION_KIND,
    verified: true,
    ghii: input.ghiiRecord.ghii,
    owner: input.ghiiRecord.ownerName,
    display_name: input.ghiiRecord.displayName ?? input.ghiiRecord.ownerName,
    home_node: config.nodeId,
    home_url: config.baseUrl,
    ...(input.ghiiRecord.createdAt ? { ghii_created_at: input.ghiiRecord.createdAt } : {}),
    ...(input.personId ? { person_id: input.personId } : {}),
    audience: input.audience,
    issued_at: new Date(now).toISOString(),
    expires_at: new Date(now + HOME_ATTESTATION_TTL_MS).toISOString(),
  };
  const attestation = JSON.stringify(body);
  return { attestation, signature: await sign(nodeKey.privateKey, attestation), expires_at: body.expires_at };
}

function refuse(status: number, code: string, message: string): AttestationRefusal {
  return { ok: false, status, code, message };
}

/**
 * Check an attestation a visitor brings to this node. Every check is made before anything is minted,
 * and the single use is spent only after the signature verified, so a forged attestation cannot use
 * up a real one. The node-wide sign-in policy and the peer's own switch are asked as the password
 * relay asks them (routes/ghii/register-login.ts).
 */
export async function homeAttestationRefusal(
  config: Pick<AimeatConfig, 'nodeId' | 'federationAuthPolicy'>,
  peers: Map<string, PeerInfo> | undefined,
  attestationText: unknown, signature: unknown, now: number = Date.now(),
): Promise<{ ok: true; peer: PeerInfo; attestation: HomeAttestation } | AttestationRefusal> {
  if (typeof attestationText !== 'string' || attestationText.length === 0 || attestationText.length > 8192) {
    return refuse(400, 'VALIDATION_ERROR', 'attestation is required: the JSON text your home node signed, as it gave it.');
  }
  if (typeof signature !== 'string' || signature.length === 0 || signature.length > 512) {
    return refuse(400, 'VALIDATION_ERROR', 'signature is required: the signature your home node gave with the attestation.');
  }
  let parsed: Partial<HomeAttestation>;
  try {
    parsed = JSON.parse(attestationText) as Partial<HomeAttestation>;
  } catch (e) {
    return refuse(400, 'VALIDATION_ERROR', `attestation is not the JSON text your home node signed (${(e as Error).message}).`);
  }
  const homeNodeId = typeof parsed.home_node === 'string' ? parsed.home_node : '';
  if (config.federationAuthPolicy === 'disabled') {
    return refuse(403, 'FEDERATION_AUTH_DISABLED', 'This node does not accept sign-ins from other nodes.');
  }
  const peer = peers?.get(homeNodeId);
  if (!peer || peer.status !== 'active') {
    return refuse(400, 'FEDERATION_UNREACHABLE', `This node has no active link to ${homeNodeId || 'the node that signed this'}. Sign in on your home node instead.`);
  }
  if ((config.federationAuthPolicy === 'specific_peers' && !peer.allowFederatedAuth)
      || !tierCeiling(coerceTier(peer.tier)).allowFederatedAuth) {
    return refuse(403, 'FEDERATION_AUTH_NOT_ALLOWED', 'This node does not accept sign-ins from there. Sign in on your home node instead.');
  }
  if (!peer.publicKey) {
    return refuse(401, 'PEER_KEY_MISSING', 'This node holds no verification key for your home node, so it cannot check that the attestation came from it. Your operator can run key exchange with that node.');
  }
  // The text as received, before anything in it is trusted.
  if (!await verify(peer.publicKey, attestationText, signature)) {
    return refuse(401, 'INVALID_ATTESTATION', 'The attestation is not signed by the key this node holds for your home node.');
  }
  if (parsed.kind !== HOME_ATTESTATION_KIND || parsed.verified !== true) {
    return refuse(401, 'INVALID_ATTESTATION', 'This is not a sign-in attestation from your home node.');
  }
  if (parsed.audience !== config.nodeId) {
    return refuse(401, 'WRONG_AUDIENCE', 'This attestation was signed for another node.');
  }
  const ghii = typeof parsed.ghii === 'string' ? parsed.ghii : '';
  const owner = typeof parsed.owner === 'string' ? parsed.owner : '';
  // The owner is a bare account name of the signing node, in the grammar every node registers by
  // (Core ID-05). An owner that already carries an '@' passed the comparison below as
  // `bob@this-node@peer` and named the visitor as this node's own account, or as a person of a third
  // node (change-prover run on P5, 2026-12-13).
  if (!owner || validateOwnerName(owner) !== null || ghii !== `${owner}@${peer.nodeId}`) {
    return refuse(401, 'INVALID_ATTESTATION', 'The attestation names a person who is not of the node that signed it.');
  }
  if (parsed.ghii_created_at !== undefined
      && (typeof parsed.ghii_created_at !== 'string' || !Number.isFinite(Date.parse(parsed.ghii_created_at)))) {
    return refuse(401, 'INVALID_ATTESTATION', 'The attestation gives no readable time for when your home account was made.');
  }
  if (parsed.person_id !== undefined && (typeof parsed.person_id !== 'string' || !/^ap1-[A-Za-z0-9_-]{22}$/.test(parsed.person_id))) {
    return refuse(401, 'INVALID_ATTESTATION', 'The attestation names a persistent identifier in no known form.');
  }
  const expires = Date.parse(String(parsed.expires_at ?? ''));
  if (!Number.isFinite(expires) || expires <= now) {
    return refuse(401, 'ATTESTATION_EXPIRED', 'The attestation has expired. Sign in on your home node again.');
  }
  // The five-minute window and the single use, spent in the node's storage so another process
  // refuses a second presentation too. Only after the signature verified.
  const once = await signedMessageRefusalOnNode(peer.nodeId, parsed.issued_at, signature, now);
  if (once) return refuse(once.status, once.code === 'REPLAYED' ? 'ATTESTATION_USED' : once.code,
    once.code === 'REPLAYED' ? 'This attestation was already used. Sign in on your home node again.' : once.message);
  return { ok: true, peer, attestation: parsed as HomeAttestation };
}

/**
 * The visitor session for a person another node vouched for: role `federated`, the home GHII as
 * `sub` and `owner`, the scopes THIS node's policy gives that peer, at most one hour. One shape for
 * the password relay and the home attestation, so the two cannot mint different visitors.
 */
export async function visitorSession(
  config: Pick<AimeatConfig, 'nodeId' | 'jwtTtlSeconds' | 'federationDefaultScopes'>,
  homePeer: Pick<PeerInfo, 'nodeId' | 'url' | 'federationAuthScopes'>,
  vouched: { owner: string; ghii: string; display_name?: string; home_url?: string },
): Promise<Record<string, unknown>> {
  const scopes = (homePeer.federationAuthScopes?.length ?? 0) > 0
    ? homePeer.federationAuthScopes
    : config.federationDefaultScopes;
  const ttl = Math.min(config.jwtTtlSeconds, 3600);
  const homeNode = homePeer.nodeId;
  const visitor = homeIdentityOf({ owner: vouched.owner, homeNode });
  const homeUrl = vouched.home_url ?? homePeer.url;
  const token = await issueJWT({
    sub: visitor, owner: visitor, node: config.nodeId, roles: [FEDERATED_ROLE], scopes,
    federated: true, homeNode, homeUrl,
  }, ttl);
  return {
    ghii: { ghii: vouched.ghii, username: vouched.owner, display_name: vouched.display_name },
    owner: { name: vouched.owner },
    token,
    expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
    federated: true,
    home_node: homeNode,
    home_url: homeUrl,
  };
}
