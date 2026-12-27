/**
 * @file vc-issuer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description W3C Verifiable Credential issuer service. Issues AIMEATIdentityCredential
 *   as unsigned JSON or signed vc+ld+jwt using the node's Ed25519 keypair.
 * @version-history
 *   v1.0.0 — 2026-03-01 — Initial unsigned JSON implementation
 *   v2.0.0 — 2026-05-02 — Add JWT signing with Ed25519
 *   v2.1.0 — 2026-10-11 — The credential's context is https://aimeat.io/ns/credentials/v1, the node's
 *     own namespace, served at /ns/credentials/v1 (services/credentials/vc-context.ts); it was a host this
 *     project does not serve. verifyIdentityCredential accepts both the new and the old context.
 *   v2.2.0 — 2026-11-24 — Core DISC-03: the default issuer DID is the did:web of the node's public
 *     address (baseUrl), which resolves; it was did:web:<nodeId>.aimeat.example, which does not.
 *     A configured vcIssuerDid still wins. verifyIdentityCredential accepts the old default as the
 *     issuer of credentials this node signed before (decision of 2026-11-24 in Lifecycle Central).
 *   v2.3.0 — 2026-12-03 — issueHybridCredential: the EdDSA JWT and an ML-DSA-65 JWS over the same
 *     payload; verifyIdentityCredential checks the second half when given
 *     (wish-docsign-statements-and-issued-credentials-signed-hybrid-ed25).
 *   v2.4.0 — 2026-12-23 — The credential says what was verified: displayNameVerified, and how, by whom,
 *     when and at which level the person was identified (security review portion 44).
 */

import { SignJWT, importJWK, jwtVerify, type JWK } from 'jose';
import type { AimeatConfig } from '../../config.js';
import type { GHIIRecord, Storage } from '../../storage/interface.js';
import { assuranceOf, latestStrongVerification, type AssuranceLevel } from '../account/verification-history.js';
import { nameOfVerification, nameProven, readVerifiedName } from '../account-facts/verified-name.js';
import { ACCEPTED_CREDENTIALS_CONTEXTS, CREDENTIALS_CONTEXT, W3C_CREDENTIALS_CONTEXT } from './vc-context.js';
import { nodeDidWeb } from '../dataspace/settings.js';
import { deriveNodeMlDsaKey, mlDsaJws, mlDsaJwsVerify } from '../../auth/node-pq-key.js';

/** The default issuer DID before 2026-11-24: a host nobody serves, kept only to verify what it signed. */
export const legacyIssuerDid = (nodeId: string): string => `did:web:${nodeId}.aimeat.example`;

/** The issuer DID: the configured one, else the did:web of the node's public address. */
export function defaultIssuerDid(config: Pick<AimeatConfig, 'vcIssuerDid' | 'baseUrl' | 'nodeId'>): string {
  if (config.vcIssuerDid) return config.vcIssuerDid;
  // A node without a parseable public address keeps the old form rather than failing to start.
  return config.baseUrl && URL.canParse(config.baseUrl) ? nodeDidWeb(config.baseUrl) : legacyIssuerDid(config.nodeId);
}

export interface VerifiableCredential {
  '@context': string[];
  type: string[];
  issuer: string;
  issuanceDate: string;
  credentialSubject: Record<string, unknown>;
}

/**
 * A hybrid signed credential (decision of 2026-12-03, "A post-quantum signature is Ed25519 and
 * ML-DSA-65 side by side, both must verify"): `credential` is the EdDSA vc+ld+jwt as before, and
 * `credentialPq` a compact JWS with alg ML-DSA-65 and kid `#key-pq-1` over the SAME payload segment.
 * A verifier that knows only EdDSA reads `credential`; one that checks both requires the two to carry
 * the same payload bytes and both signatures to verify.
 */
export interface HybridCredential { credential: string; credentialPq: string }

/** The strong identification behind an account now (identityCheckOf). Its name is compared, never written into the credential. */
export interface IdentityCheck { method: string; assurance: AssuranceLevel; at: string; issuer?: string; name: string | null }

/** The account's newest strong identification with the name it proved, or null when there is none that still holds. */
export async function identityCheckOf(storage: Storage, ghii: string): Promise<IdentityCheck | null> {
  const strong = await latestStrongVerification(storage, ghii);
  return strong && {
    method: strong.method, assurance: assuranceOf(strong), at: strong.at, issuer: strong.issuer,
    name: nameOfVerification(await readVerifiedName(storage, ghii), strong),
  };
}

export interface VcIssuerService {
  /** `check`: what identityCheckOf answers; without it the credential says that the display name is not verified. */
  issueIdentityCredential(ghiiRecord: GHIIRecord, check?: IdentityCheck | null): VerifiableCredential;
  issueSignedCredential(ghiiRecord: GHIIRecord, check?: IdentityCheck | null): Promise<string>;
  /** The credential signed both ways: the EdDSA JWT, and the ML-DSA-65 JWS beside it. */
  issueHybridCredential(ghiiRecord: GHIIRecord, check?: IdentityCheck | null): Promise<HybridCredential>;
  /**
   * Check a signed credential this node issued: its signature against the node key, the issuer, the
   * type, and a context this node issues now or issued before (services/credentials/vc-context.ts). With
   * `credentialPq`, also that it carries the same payload as `jwt` and verifies under the node's
   * ML-DSA-65 key. Returns the credential, or throws with the reason.
   */
  verifyIdentityCredential(jwt: string, credentialPq?: string): Promise<VerifiableCredential>;
  getIssuerDid(): string;
  getPublicJwk(): Promise<JWK>;
  setNodeKeyPair(kp: { publicKey: string; privateKey: string }): void;
}

export function createVcIssuerService(
  config: AimeatConfig,
  initialNodeKeyPair: { publicKey: string; privateKey: string } | null = null,
): VcIssuerService {
  const issuerDid = defaultIssuerDid(config);
  // What this node accepts as its own issuer: today's, and the old default it signed under before.
  const acceptedIssuers = [...new Set([issuerDid, legacyIssuerDid(config.nodeId)])];
  let nodeKeyPair = initialNodeKeyPair;

  function buildCredentialPayload(ghiiRecord: GHIIRecord, check: IdentityCheck | null = null): VerifiableCredential {
    return {
      '@context': [W3C_CREDENTIALS_CONTEXT, CREDENTIALS_CONTEXT],
      type: ['VerifiableCredential', 'AIMEATIdentityCredential'],
      issuer: issuerDid,
      issuanceDate: new Date().toISOString(),
      credentialSubject: {
        id: `did:aimeat:${ghiiRecord.ghii}`,
        type: 'AIMEATUser',
        verificationLevel: ghiiRecord.verificationLevel,
        memberSince: ghiiRecord.createdAt.split('T')[0],
        displayName: ghiiRecord.displayName,
        // The account holder edits the display name, so the credential says whether it is a proven one.
        displayNameVerified: !!check?.name && nameProven(check.name, ghiiRecord.displayName ?? ''),
        ...(check ? {
          identityCheckMethod: check.method, identityAssurance: check.assurance, identityCheckedAt: check.at,
          ...(check.issuer ? { identityCheckIssuer: check.issuer } : {}),
        } : {}),
      },
    };
  }

  async function getPrivateKey() {
    if (!nodeKeyPair) throw new Error('Node keypair not available for VC signing');
    const privateKeyBytes = Buffer.from(nodeKeyPair.privateKey, 'base64');
    const publicKeyBytes = Buffer.from(nodeKeyPair.publicKey, 'base64');
    const jwk = {
      kty: 'OKP' as const,
      crv: 'Ed25519' as const,
      x: Buffer.from(publicKeyBytes).toString('base64url'),
      d: Buffer.from(privateKeyBytes).toString('base64url'),
    };
    return importJWK(jwk, 'EdDSA');
  }

  async function signCredential(ghiiRecord: GHIIRecord, check: IdentityCheck | null = null): Promise<string> {
    const credential = buildCredentialPayload(ghiiRecord, check);
    const privateKey = await getPrivateKey();

    const now = Math.floor(Date.now() / 1000);
    const validityDays = 365;

    return new SignJWT({ vc: credential })
      .setProtectedHeader({
        alg: 'EdDSA',
        typ: 'vc+ld+jwt',
        kid: `${issuerDid}#key-1`,
      })
      .setIssuer(issuerDid)
      .setSubject(`did:aimeat:${ghiiRecord.ghii}`)
      .setNotBefore(now)
      .setExpirationTime(now + validityDays * 86400)
      .setIssuedAt(now)
      .sign(privateKey);
  }

  return {
    issueIdentityCredential(ghiiRecord: GHIIRecord, check?: IdentityCheck | null): VerifiableCredential {
      return buildCredentialPayload(ghiiRecord, check);
    },

    issueSignedCredential: signCredential,

    async issueHybridCredential(ghiiRecord: GHIIRecord, check?: IdentityCheck | null): Promise<HybridCredential> {
      if (!nodeKeyPair) throw new Error('Node keypair not available for VC signing');
      const credential = await signCredential(ghiiRecord, check);
      const payloadSegment = credential.split('.')[1];
      const credentialPq = mlDsaJws(deriveNodeMlDsaKey(nodeKeyPair.privateKey), { typ: 'vc+ld+jwt', kid: `${issuerDid}#key-pq-1` }, payloadSegment);
      return { credential, credentialPq };
    },

    async verifyIdentityCredential(jwt: string, credentialPq?: string): Promise<VerifiableCredential> {
      if (!nodeKeyPair) throw new Error('Node keypair not available for VC verification');
      if (credentialPq !== undefined) {
        const pq = mlDsaJwsVerify(deriveNodeMlDsaKey(nodeKeyPair.privateKey).publicKey, credentialPq);
        if (!pq) throw new Error('The ML-DSA-65 half of the credential does not verify under this node\'s key');
        if (pq.payloadSegment !== jwt.split('.')[1]) throw new Error('The two halves of the credential carry different payloads');
        if (pq.header.typ !== 'vc+ld+jwt') throw new Error('The ML-DSA-65 half is not a vc+ld+jwt');
      }
      const publicKey = await importJWK({
        kty: 'OKP', crv: 'Ed25519', x: Buffer.from(nodeKeyPair.publicKey, 'base64').toString('base64url'),
      }, 'EdDSA');
      const { payload } = await jwtVerify(jwt, publicKey, { issuer: acceptedIssuers, typ: 'vc+ld+jwt', algorithms: ['EdDSA'] });
      const vc = payload.vc as VerifiableCredential | undefined;
      const context = Array.isArray(vc?.['@context']) ? vc['@context'] : [];
      if (context[0] !== W3C_CREDENTIALS_CONTEXT || context.length !== 2 || !ACCEPTED_CREDENTIALS_CONTEXTS.includes(context[1] as string)) {
        throw new Error(`Credential context is not one this node issues: ${JSON.stringify(context)}`);
      }
      if (!vc!.type?.includes('AIMEATIdentityCredential')) throw new Error('Not an AIMEAT identity credential');
      return vc!;
    },

    getIssuerDid(): string {
      return issuerDid;
    },

    async getPublicJwk(): Promise<JWK> {
      if (!nodeKeyPair) throw new Error('Node keypair not available');
      const publicKeyBytes = Buffer.from(nodeKeyPair.publicKey, 'base64');
      return {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(publicKeyBytes).toString('base64url'),
      };
    },

    setNodeKeyPair(kp: { publicKey: string; privateKey: string }): void {
      nodeKeyPair = kp;
    },
  };
}
