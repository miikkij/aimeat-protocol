/**
 * @file src/services/privacy-proof/proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The privacy proof (NextGen 2026-12 feature 2): the facts of one account for a past
 *   period (./facts.ts), in the name the account holder gives, signed by the node. Made, listed and
 *   read here; REST (routes/privacy-proof.ts) and the MCP tool aimeat_privacy_proof call these.
 *
 *   THE SIGNATURE IS THE NODE'S, AND THE RECORD IS AN ATTESTATION. makeProof hands the payload to
 *   createNodeAttestation (services/attestation/attestation.ts, kind `privacy-proof`): Ed25519 and ML-DSA-65
 *   with the node's own keys, no new signing method. The record is public to whoever holds its id,
 *   at GET /v1/attestations/:id, which answers a browser with the page /v1/attestation-open and a
 *   program with the record and `verified`.
 *
 *   WHAT THE PAYLOAD HOLDS. The facts (totals only, facts.ts), the name, and when it was made. It
 *   does not hold the account's identity: the record is public, and the name is what the account
 *   holder chose to show. The node has not checked the name, and the payload says so
 *   (`name_checked: false`), so the words that read it say so too.
 *
 *   A PROOF NEVER CHANGES. It is of one period and carries its date; a new one is made for a new
 *   period. The attestation service refuses every write after the first.
 *
 *   THE ACCOUNT'S LIST. Which proofs an account made is one service record per account
 *   (`privacy-proof.index` in the account's service namespace, services/service-records.ts): no
 *   memory route writes there, the account's export carries it and the account's erasure removes
 *   it. It keeps the newest INDEX_MAX entries; a proof that left the list still verifies at its
 *   address. The operator's pages read neither the list nor a proof.
 * @structure ProofPayload · ProofListItem · previewName · makeProof · listProofs · readProof · proofAddress
 * @usage const made = await makeProof({ storage, config }, ownerGhii, { from, to, in_name_of: 'Example Ltd' });
 * @version-history
 *   v1.1.0 — 2026-12-27 — makeProof answers `name_note`: the name stays public after the account is deleted
 *     (security review portion 72, item 7).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 feature 2, the privacy proof).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { createNodeAttestation, getAttestation, verifyAttestation } from '../attestation/attestation.js';
import { CommerceError } from '../../commerce/errors.js';
import { serviceRecords } from '../service-records.js';
import { ownerFacts, PrivacyProofError, type PrivacyFacts } from './facts.js';

export const PRIVACY_PROOF_KIND = 'privacy-proof';
/** The word a person's own agent holds to read the facts: the one the usage reports ask. */
export const PRIVACY_PROOF_READ_SCOPE = 'wallet:read';
/** The word a person's own agent holds to make a proof: the one a signed record asks. REST and MCP both ask it. */
export const PRIVACY_PROOF_MAKE_SCOPE = 'memory:write-reserved';
/** What the answer that makes a proof says of the name, for the AI to tell the person (Jouni, 2026-12-27). */
export const PROOF_NAME_STAYS = 'Anyone who has this address sees the name, also after the account is deleted, because a signed proof is not changed or removed. Tell the person.';
const INDEX_MAX = 200;
const NAME_MAX = 120;

/** What the node signs: the facts, the name they are shown under, and when. */
export interface ProofPayload extends PrivacyFacts {
  in_name_of: string;
  /** Always false: the account holder gave the name, and the node did not check it. */
  name_checked: false;
  made_at: string;
}

export interface ProofListItem {
  id: string;
  from: string;
  to: string;
  in_name_of: string;
  made_at: string;
}

interface ProofIndex { proofs: ProofListItem[] }

const index = (storage: Storage) => serviceRecords<ProofIndex>(storage, 'privacy-proof.', {
  parse: v => (v && typeof v === 'object' && Array.isArray((v as ProofIndex).proofs) ? v as ProofIndex : null),
});

/** One account's makes run one after another in this process, so two do not write the list over each other. */
// process-local: orders this process's own writes of one account's list; a second process is not ordered with it.
const writing = new Map<string, Promise<unknown>>();

/** The address a person gives their customer: a browser gets the page, a program the record. */
export function proofAddress(config: Pick<AimeatConfig, 'baseUrl'>, id: string): string {
  return `${config.baseUrl.replace(/\/+$/, '')}/v1/attestations/${encodeURIComponent(id)}`;
}

function nameOf(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!name) throw new PrivacyProofError('INVALID_INPUT', 400, 'in_name_of is the name the proof is shown under: your company or your own name.');
  if (name.length > NAME_MAX) throw new PrivacyProofError('INVALID_INPUT', 400, `in_name_of is at most ${NAME_MAX} characters.`);
  return name;
}

/** The name a preview is shown under: the given one cut to the proof's length, or '' when none was given. */
export function previewName(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : '';
}

/** Make and sign a proof of the account's facts for a past period. */
export async function makeProof(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, input: { from?: unknown; to?: unknown; in_name_of?: unknown },
): Promise<{ proof: ProofListItem; payload: ProofPayload; url: string; verified: boolean; name_note: string }> {
  const { storage, config } = deps;
  const in_name_of = nameOf(input.in_name_of);
  if (typeof input.from !== 'string' || typeof input.to !== 'string' || !input.from || !input.to) {
    throw new PrivacyProofError('INVALID_INPUT', 400, 'A proof is of one period: give from and to as YYYY-MM-DD.');
  }
  const facts = await ownerFacts(deps, ownerGhii, { from: input.from, to: input.to });
  const payload: ProofPayload = { ...facts, in_name_of, name_checked: false, made_at: facts.as_of };
  const att = await createNodeAttestation(storage, config, { kind: PRIVACY_PROOF_KIND, payload });
  const item: ProofListItem = { id: att.id, from: facts.period.from, to: facts.period.to, in_name_of, made_at: payload.made_at };

  const records = index(storage);
  const add = async (): Promise<void> => {
    const cur = (await records.get(ownerGhii, 'index'))?.proofs ?? [];
    await records.put(ownerGhii, 'index', { proofs: [item, ...cur].slice(0, INDEX_MAX) });
  };
  // After the write before it, whether that one succeeded or failed: its failure is its own caller's.
  const write = (writing.get(ownerGhii) ?? Promise.resolve()).then(add, add);
  writing.set(ownerGhii, write);
  try { await write; } finally { if (writing.get(ownerGhii) === write) writing.delete(ownerGhii); }

  return { proof: item, payload, url: proofAddress(config, att.id), verified: await verifyAttestation(storage, att), name_note: PROOF_NAME_STAYS };
}

/** The proofs an account made, newest first. */
export async function listProofs(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string,
): Promise<Array<ProofListItem & { url: string }>> {
  const cur = (await index(deps.storage).get(ownerGhii, 'index'))?.proofs ?? [];
  return cur.map(p => ({ ...p, url: proofAddress(deps.config, p.id) }));
}

/** One of the account's own proofs, with whether its signature holds now. */
export async function readProof(
  deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, id: string,
): Promise<{ proof: ProofListItem; payload: ProofPayload; url: string; verified: boolean }> {
  const item = ((await index(deps.storage).get(ownerGhii, 'index'))?.proofs ?? []).find(p => p.id === id);
  // A proof of another account is public at its address to whoever holds it; this list is the account's own.
  if (!item) throw new PrivacyProofError('NOT_FOUND', 404, 'No such proof in your list. aimeat_privacy_proof with action "list" names the ones you made.');
  try {
    const att = await getAttestation(deps.storage, id);
    return { proof: item, payload: att.payload as ProofPayload, url: proofAddress(deps.config, id), verified: await verifyAttestation(deps.storage, att) };
  } catch (err) {
    if (err instanceof CommerceError && err.code === 'ATTESTATION_NOT_FOUND') throw new PrivacyProofError('NOT_FOUND', 404, 'The proof\'s record is gone from this server.');
    throw err;
  }
}
