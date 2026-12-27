/**
 * @file src/services/attestation/attestation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Dual-signed attestations (TINKI phase 1): an append-only record two to four
 *   principals co-sign with their REGISTERED Ed25519 keys — the trade-deed primitive ("both
 *   agents signed this exact payload"), generic for any co-signed fact (a deed, a contract
 *   acceptance, a handover receipt). The payload is canonicalized (sorted keys) and hashed
 *   (sha256); each party signs `aimeat-attest:{id}:{payloadHash}` client-side with the same key
 *   their auth already uses; the node verifies against the key it has on record. When every party
 *   has signed, the record completes and nothing can be added or changed.
 *
 *   Immutability without a schema change: records live under the reserved `sys:attest` namespace,
 *   which no principal-writable path can ever reach (resolveIdentity yields `owner@node`,
 *   `agent#owner@node` or `eco:app#owner@node`; extensions write `ext:{name}` — none collide with
 *   `sys:`). Only this service writes there, and it refuses everything after completion.
 *
 *   A NODE'S OWN STATEMENT (2026-12-05). createNodeAttestation writes a record of a `kind` that the
 *   node itself signs, complete from the start: the Ed25519 signature with the node key and the
 *   ML-DSA-65 signature with the key derived from it, both over the same `aimeat-attest:{id}:{hash}`
 *   message a party signs (the hybrid form of a document signature's seal, services/docsign/statement.ts).
 *   The node holds no private key of a person, so a fact the node vouches for (the checksum of an
 *   export it wrote) is signed by the node and by nobody else. verifyAttestation checks both halves
 *   against the keys the seal names and the Ed25519 key against the node's own, so GET
 *   /v1/attestations/:id answers `verified` for these records too.
 * @structure AttestationRecord · NodeSeal · canonicalJson · createAttestation · createNodeAttestation ·
 *   signAttestation · getAttestation · attestationSigners · verifyAttestation
 * @usage import { createAttestation, signAttestation } from './attestation.js';
 * @version-history
 *   2026-12-26 — verifyAttestation() is true only for a complete record; attestationSigners() names who
 *     signed and who is missing. A signature is written on the version that was read, so signatures sent
 *     at the same moment are all kept (security review portion 66, F-bf4924ce53, F-86e6e7cb78).
 *   v1.1.0 — 2026-12-05 — createNodeAttestation: a record of a kind, signed by the node with its
 *     Ed25519 and ML-DSA-65 keys (AttestationRecord.kind and .seal); verifyAttestation verifies it.
 *   v1.0.0 — 2026-08-06 — Initial dual-sign service (TINKI phase 1)
 *   v1.0.1 — 2026-09-26 — A party's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { sign, verify } from '../../auth/keypair.js';
import { ML_DSA_65, deriveNodeMlDsaKey, mlDsaSign, mlDsaVerify } from '../../auth/node-pq-key.js';
import { localAccountName } from '../../utils/gaii.js';
import { CommerceError } from '../../commerce/errors.js';
import { updateRecord } from '../record-cas.js';

/** Reserved server-only namespace — see the header for why no principal can write here. */
const ATTEST_NAMESPACE = 'sys:attest';
const attestKey = (id: string) => `attestation.${id}`;

export interface AttestationRecord {
  id: string;
  state: 'open' | 'complete';
  /** The co-signed fact, exactly as created (the canonical form is what the hash covers). */
  payload: unknown;
  /** sha256 hex over the canonical (sorted-keys) JSON of the payload. */
  payloadHash: string;
  /** 2-4 principal identities (GHII or GAII) that must all sign. */
  parties: string[];
  signatures: Record<string, { signature: string; signedAt: string }>;
  reference?: string;
  createdBy: string;
  createdAt: string;
  completedAt?: string;
  /** What the node states, on a record the node signed itself (createNodeAttestation); absent on a co-signed one. */
  kind?: string;
  /** The node's signature on a record of a `kind`. */
  seal?: NodeSeal;
}

/** A node's hybrid signature over `attestMessage(id, payloadHash)`: Ed25519, and ML-DSA-65 beside it. */
export interface NodeSeal {
  alg: 'Ed25519';
  /** The node's public key, base64: the value /.well-known/aimeat publishes. */
  publicKey: string;
  signature: string;
  pq: { alg: typeof ML_DSA_65; publicKey: string; signature: string };
}

/** Deterministic JSON: object keys sorted at every depth, arrays kept in order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** The exact string a party signs. */
export const attestMessage = (id: string, payloadHash: string): string => `aimeat-attest:${id}:${payloadHash}`;

/** The registered verification key for a party identity, or null when the party is unknown. */
async function publicKeyFor(storage: Storage, identity: string): Promise<string | null> {
  if (identity.includes('#')) {
    const agent = await storage.getAgent(identity);
    return agent?.publicKey ?? null;
  }
  const owner = localAccountName(identity);
  if (!owner) return null;
  const rec = await storage.getOwner(owner);
  return rec?.publicKey ?? null;
}

const notFound = (id: string) => new CommerceError('ATTESTATION_NOT_FOUND', 404, `No attestation ${id}`);

/** Store a new record. Its id is a fresh random one, so a record that is already there is never replaced. */
async function putAttestation(storage: Storage, att: AttestationRecord): Promise<void> {
  const now = new Date().toISOString();
  const stored = await storage.createMemoryIfAbsent({
    key: attestKey(att.id), ownerGaii: ATTEST_NAMESPACE, value: att as unknown as Record<string, unknown>,
    visibility: 'public', tags: ['attestation'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
  if (!stored) throw new Error(`An attestation with the id ${att.id} exists already`);
}

export async function createAttestation(storage: Storage, _config: AimeatConfig, args: {
  payload: unknown;
  parties: string[];
  reference?: string;
  creatorIdentity: string;
}): Promise<AttestationRecord> {
  const parties = [...new Set(args.parties)];
  if (parties.length < 2 || parties.length > 4) {
    throw new CommerceError('INVALID_PARTIES', 422, 'An attestation needs 2-4 distinct parties');
  }
  if (!parties.includes(args.creatorIdentity)) {
    throw new CommerceError('CREATOR_NOT_PARTY', 403, 'The creator must be one of the parties');
  }
  const canonical = canonicalJson(args.payload ?? null);
  if (canonical.length > 64 * 1024) {
    throw new CommerceError('PAYLOAD_TOO_LARGE', 422, 'Attestation payload over 64 KB — store the bulk elsewhere and attest its hash');
  }
  for (const party of parties) {
    if (!(await publicKeyFor(storage, party))) {
      throw new CommerceError('PARTY_NOT_FOUND', 404, `No registered signing key for party: ${party}`);
    }
  }
  const att: AttestationRecord = {
    id: `att-${randomUUID()}`,
    state: 'open',
    payload: args.payload ?? null,
    payloadHash: createHash('sha256').update(canonical).digest('hex'),
    parties,
    signatures: {},
    reference: args.reference,
    createdBy: args.creatorIdentity,
    createdAt: new Date().toISOString(),
  };
  await putAttestation(storage, att);
  return att;
}

/**
 * A statement the node makes and signs itself, complete at once: `kind` says what it states and
 * `payload` is the fact (at most 64 KB; attest a hash of anything larger). The only party, and the
 * record's creator, is the node: the record is public to whoever holds its id, so it does not name
 * who asked for it.
 */
export async function createNodeAttestation(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, args: {
  kind: string;
  payload: unknown;
  reference?: string;
}): Promise<AttestationRecord> {
  const canonical = canonicalJson(args.payload ?? null);
  if (canonical.length > 64 * 1024) {
    throw new CommerceError('PAYLOAD_TOO_LARGE', 422, 'Attestation payload over 64 KB — store the bulk elsewhere and attest its hash');
  }
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) throw new CommerceError('NODE_KEY_MISSING', 500, 'This node has no signing key, so it cannot sign a statement');
  const id = `att-${randomUUID()}`;
  const payloadHash = createHash('sha256').update(canonical).digest('hex');
  const message = attestMessage(id, payloadHash);
  const pq = deriveNodeMlDsaKey(nodeKey.privateKey);
  const now = new Date().toISOString();
  const att: AttestationRecord = {
    id, state: 'complete', kind: args.kind,
    payload: args.payload ?? null, payloadHash,
    parties: [config.nodeId], signatures: {},
    seal: {
      alg: 'Ed25519', publicKey: nodeKey.publicKey, signature: await sign(nodeKey.privateKey, message),
      pq: { alg: ML_DSA_65, publicKey: pq.publicKey, signature: mlDsaSign(pq, message) },
    },
    reference: args.reference,
    createdBy: config.nodeId,
    createdAt: now, completedAt: now,
  };
  await putAttestation(storage, att);
  return att;
}

export async function getAttestation(storage: Storage, id: string): Promise<AttestationRecord> {
  const rec = await storage.getMemory(ATTEST_NAMESPACE, attestKey(id));
  if (!rec) throw notFound(id);
  return rec.value as unknown as AttestationRecord;
}

export async function signAttestation(storage: Storage, _config: AimeatConfig, args: {
  id: string;
  signerIdentity: string;
  signature: string;
}): Promise<AttestationRecord> {
  // Written on the version that was read: a signature another party stored meanwhile stays, and every
  // check below runs again on the record that has it. The checks throw, so a refusal writes nothing.
  const signed = await updateRecord<AttestationRecord | null>(storage, ATTEST_NAMESPACE, attestKey(args.id),
    (v) => (v as AttestationRecord | undefined) ?? null,
    async (att) => {
      if (!att) throw notFound(args.id);
      if (att.state === 'complete') {
        throw new CommerceError('ATTESTATION_COMPLETE', 409, 'This attestation is complete — nothing can be added');
      }
      if (!att.parties.includes(args.signerIdentity)) {
        throw new CommerceError('NOT_A_PARTY', 403, 'Only a listed party may sign');
      }
      if (att.signatures[args.signerIdentity]) {
        throw new CommerceError('ALREADY_SIGNED', 409, 'This party has already signed');
      }
      const publicKey = await publicKeyFor(storage, args.signerIdentity);
      if (!publicKey) {
        throw new CommerceError('PARTY_NOT_FOUND', 404, `No registered signing key for ${args.signerIdentity}`);
      }
      const ok = await verify(publicKey, attestMessage(att.id, att.payloadHash), args.signature);
      if (!ok) {
        throw new CommerceError('BAD_SIGNATURE', 422,
          `Signature does not verify — sign the exact string "${attestMessage(att.id, att.payloadHash)}" with your registered Ed25519 key`);
      }
      const now = new Date().toISOString();
      const signatures = { ...att.signatures, [args.signerIdentity]: { signature: args.signature, signedAt: now } };
      return att.parties.every((p) => signatures[p])
        ? { ...att, signatures, state: 'complete', completedAt: now }
        : { ...att, signatures };
    }, { tag: 'attestation', visibility: 'public' });
  if (!signed) throw notFound(args.id);
  return signed;
}

/** Whether `party`'s stored signature holds against the key this node has for it now. */
async function partySignatureHolds(storage: Storage, att: AttestationRecord, party: string): Promise<boolean> {
  const sig = att.signatures[party];
  if (!sig) return false;
  const publicKey = await publicKeyFor(storage, party);
  return publicKey !== null && verify(publicKey, attestMessage(att.id, att.payloadHash), sig.signature);
}

/**
 * Who has signed a co-signed record and who is missing, in the record's own order. A party is `signed`
 * only when its signature holds now. Null for the node's own statement, which has no signing parties.
 */
export async function attestationSigners(storage: Storage, att: AttestationRecord): Promise<{ signed: string[]; missing: string[] } | null> {
  if (att.kind !== undefined || att.seal !== undefined) return null;
  const signed: string[] = [];
  const missing: string[] = [];
  for (const party of att.parties) (await partySignatureHolds(storage, att, party) ? signed : missing).push(party);
  return { signed, missing };
}

/**
 * Recompute the hash and re-verify every signature: the public "is this deed real" answer. True only
 * for a complete record. An open one is not agreed by every party, so it is false whatever signatures
 * it has; attestationSigners() says who signed.
 */
export async function verifyAttestation(storage: Storage, att: AttestationRecord): Promise<boolean> {
  const canonical = canonicalJson(att.payload ?? null);
  const hash = createHash('sha256').update(canonical).digest('hex');
  if (hash !== att.payloadHash) return false;
  if (att.kind !== undefined || att.seal !== undefined) {
    // The node's own statement: both halves of the seal over the same message, and the Ed25519 key
    // is this node's own. A record of a kind without a seal verifies as nothing.
    const seal = att.seal;
    if (!seal || seal.pq?.alg !== ML_DSA_65) return false;
    const nodeKey = await storage.getNodeKey();
    if (!nodeKey || nodeKey.publicKey !== seal.publicKey) return false;
    const message = attestMessage(att.id, att.payloadHash);
    if (!mlDsaVerify(seal.pq.publicKey, message, seal.pq.signature)) return false;
    return verify(seal.publicKey, message, seal.signature);
  }
  if (att.state !== 'complete') return false;
  for (const party of att.parties) {
    if (!(await partySignatureHolds(storage, att, party))) return false;
  }
  return true;
}
