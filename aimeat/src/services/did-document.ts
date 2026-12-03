/**
 * @file did-document.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description DID Document generation for the node's did:web identifier.
 *   Serves at /.well-known/did.json per the did:web specification. `#key-1` is the node's Ed25519
 *   key; `#key-pq-1`, when given, is its ML-DSA-65 key (auth/node-pq-key.ts), listed for
 *   authentication and assertion too, so a verifier of a hybrid signature finds both halves' keys
 *   in one document. A verifier that knows only Ed25519 reads `#key-1` as before.
 * @version-history
 *   v1.1.0 — 2026-12-03 — The ML-DSA-65 key as `#key-pq-1` (post-quantum decision of 2026-12-03).
 *   v1.0.0 — 2026-05-02 — Initial implementation
 */

import type { JWK } from 'jose';

export interface DidDocument {
  '@context': string[];
  id: string;
  verificationMethod: Array<{
    id: string;
    type: string;
    controller: string;
    publicKeyJwk: JWK | Record<string, string>;
  }>;
  authentication: string[];
  assertionMethod: string[];
}

export interface DidDocumentService {
  getDocument(): DidDocument;
}

export function createDidDocumentService(
  issuerDid: string,
  publicJwk: JWK,
  pqPublicJwk?: { kty: 'AKP'; alg: string; pub: string },
): DidDocumentService {
  const keyId = `${issuerDid}#key-1`;
  const pqKeyId = `${issuerDid}#key-pq-1`;
  const methods: DidDocument['verificationMethod'] = [{
    id: keyId,
    type: 'JsonWebKey',
    controller: issuerDid,
    publicKeyJwk: publicJwk,
  }];
  if (pqPublicJwk) methods.push({ id: pqKeyId, type: 'JsonWebKey', controller: issuerDid, publicKeyJwk: pqPublicJwk });
  const ids = methods.map((m) => m.id);

  const document: DidDocument = {
    '@context': [
      'https://www.w3.org/ns/did/v1',
      'https://w3id.org/security/jwk/v1',
    ],
    id: issuerDid,
    verificationMethod: methods,
    authentication: ids,
    assertionMethod: ids,
  };

  return {
    getDocument(): DidDocument {
      return document;
    },
  };
}
