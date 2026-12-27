/**
 * @file test/unit/pqc-hybrid-seals.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Hybrid Ed25519 + ML-DSA-65 signatures on the two kinds of proof that must still prove
 *   something in ten years: the docsign seal (services/docsign/statement.ts) and the identity
 *   credential (services/credentials/vc-issuer.ts).
 *
 *   WHAT THIS PINS (decision of 2026-12-03, "A post-quantum signature is Ed25519 and ML-DSA-65 side
 *   by side, both must verify").
 *   - A new seal carries both halves and verifies; a pq half that does not verify makes the seal
 *     false although its Ed25519 half is good; a seal from before (no pq half) still verifies.
 *   - A seal whose pq half verifies under ANOTHER key is not this node's seal, so it is not valid.
 *   - A credential comes with an ML-DSA-65 JWS over the same payload; the pair verifies, a pq half
 *     over another payload or under another key is refused, and the EdDSA JWT alone still verifies.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pqc-hybrid-seals.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-03 — Initial (wish-docsign-statements-and-issued-credentials-signed-hybrid-ed25).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaJws, mlDsaSign } from '../../src/auth/node-pq-key.js';
import { canonicalJson, sealStatement, verifySeal, type SealedStatement } from '../../src/services/docsign/statement.js';
import { verifyRecordSignatures } from '../../src/services/docsign/internal/verify-signatures.js';
import { createVcIssuerService } from '../../src/services/credentials/vc-issuer.js';
import type { AimeatConfig } from '../../src/config.js';
import type { GHIIRecord } from '../../src/storage/interface.js';

let node: { publicKey: string; privateKey: string };
let other: { publicKey: string; privateKey: string };

const statement: SealedStatement = {
  type: 'aimeat-docsign/v1', node: 'aimeat-unit-001', request: 'req-1', title: 'Contract',
  document: { sha256: 'a'.repeat(64), name: 'contract.pdf', size: 1 },
  signer: 'alice@aimeat-unit-001', signerName: 'Alice', signedAt: '2026-12-03T12:00:00.000Z',
  method: 'session', assurance: 'basic' as never, evidence: null,
};

beforeAll(async () => {
  node = await generateKeyPair();
  other = await generateKeyPair();
});

describe('the docsign seal is hybrid', () => {
  it('a new seal carries both halves, and both verify', async () => {
    const seal = await sealStatement(statement, node);
    expect(seal.pq).toMatchObject({ alg: 'ML-DSA-65', publicKey: deriveNodeMlDsaKey(node.privateKey).publicKey });
    expect(await verifySeal(statement, seal)).toBe(true);
  });

  it('a pq half that does not verify makes the seal false, although the Ed25519 half is good', async () => {
    const seal = await sealStatement(statement, node);
    const bent = Buffer.from(seal.pq!.signature, 'base64'); bent[10] ^= 1;
    expect(await verifySeal(statement, { ...seal, pq: { ...seal.pq!, signature: bent.toString('base64') } })).toBe(false);
    expect(await verifySeal(statement, { ...seal, pq: { ...seal.pq!, alg: 'Ed25519' as never } })).toBe(false);
    expect(await verifySeal({ ...statement, title: 'Another' }, seal)).toBe(false);
  });

  it('a seal from before (Ed25519 only) still verifies', async () => {
    const legacy = { ...(await sealStatement(statement, node)), pq: undefined };
    expect(await verifySeal(statement, legacy)).toBe(true);
  });

  it('a seal whose pq half verifies under another key is not this node\'s seal', async () => {
    const seal = await sealStatement(statement, node);
    const foreign = deriveNodeMlDsaKey(other.privateKey);
    const swapped = { ...seal, pq: { alg: 'ML-DSA-65' as const, publicKey: foreign.publicKey, signature: mlDsaSign(foreign, canonicalJson(statement)) } };
    expect(await verifySeal(statement, swapped)).toBe(true); // it verifies under the key it names
    const ctx = { storage: { getNodeKey: async () => node }, config: {} as AimeatConfig } as never;
    const rec = (s: typeof seal) => ({ id: 'req-1', document: { sha256: 'a'.repeat(64) }, signatures: { 'alice@aimeat-unit-001': { statement, seal: s } } });
    const [mine] = await verifyRecordSignatures(ctx, rec(seal));
    expect(mine).toMatchObject({ sealValid: true, sealByThisNode: true, sealPostQuantum: true, valid: true });
    const [theirs] = await verifyRecordSignatures(ctx, rec(swapped));
    expect(theirs).toMatchObject({ sealByThisNode: false, valid: false });
    const [old] = await verifyRecordSignatures(ctx, rec({ ...seal, pq: undefined }));
    expect(old).toMatchObject({ sealValid: true, sealByThisNode: true, sealPostQuantum: false, valid: true });
  });
});

describe('the identity credential is hybrid', () => {
  const config = { nodeId: 'aimeat-unit-001', vcIssuerDid: 'did:web:example.org' } as AimeatConfig;
  const ghii = { ghii: 'alice@aimeat-unit-001', ownerName: 'alice', displayName: 'Alice', verificationLevel: 2, createdAt: '2026-01-15T10:00:00Z' } as GHIIRecord;

  it('the ML-DSA-65 JWS carries the same payload, and the pair verifies', async () => {
    const vc = createVcIssuerService(config, node);
    const { credential, credentialPq } = await vc.issueHybridCredential(ghii);
    expect(credentialPq.split('.')[1]).toBe(credential.split('.')[1]);
    expect(JSON.parse(Buffer.from(credentialPq.split('.')[0], 'base64url').toString())).toEqual({ typ: 'vc+ld+jwt', kid: 'did:web:example.org#key-pq-1', alg: 'ML-DSA-65' });
    await expect(vc.verifyIdentityCredential(credential, credentialPq)).resolves.toMatchObject({ type: ['VerifiableCredential', 'AIMEATIdentityCredential'] });
    await expect(vc.verifyIdentityCredential(credential)).resolves.toBeTruthy();
  });

  it('a pq half over another payload, or under another key, is refused', async () => {
    const vc = createVcIssuerService(config, node);
    const a = await vc.issueHybridCredential(ghii);
    const b = await vc.issueHybridCredential({ ...ghii, displayName: 'Mallory' } as GHIIRecord);
    await expect(vc.verifyIdentityCredential(a.credential, b.credentialPq)).rejects.toThrow(/different payloads/);
    const forged = mlDsaJws(deriveNodeMlDsaKey(other.privateKey), { typ: 'vc+ld+jwt' }, a.credential.split('.')[1]);
    await expect(vc.verifyIdentityCredential(a.credential, forged)).rejects.toThrow(/does not verify/);
  });
});
