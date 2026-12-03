# AIMEAT Core: the Post-quantum profile (proposal for the next edition)

## Status

This is a proposal, not a normative text. [Core 2026-11](AIMEAT-Core-2026-11.md) §0.2 rule 2 says
that adding an optional profile produces a new edition, and rule 1 says that an edition is never
edited in place. So this profile cannot be added to Core 2026-11. It is written here in its final
form so that it can become a section of the next edition, and so that another implementation can
follow it today.

Until that edition is published, no node claims this profile in discovery, and nothing here changes
a requirement of Core 2026-11. The reference node implements every requirement below, and each one
is additive: a node that follows Core 2026-11 without this profile keeps working with a node that
follows it.

Decisions behind it, recorded in Lifecycle Central on 2026-12-03: "A post-quantum signature is Ed25519
and ML-DSA-65 side by side, both must verify", "Once a peer has published an ML-DSA key, an
Ed25519-only message from it is refused", "The node's own tokens are signed with HMAC-SHA-512, not
with ML-DSA", and "Tokens without a key id are refused from 2027-02-03".

## Why

A large quantum computer could break the public-key methods that Core 2026-11 uses: X25519 for the
key exchange of TLS, and Ed25519 for every signature. Two risks follow, and they need different
answers.

1. **Traffic recorded today could be decrypted later.** The answer is in the transport: the TLS edge
   in front of a node offers the hybrid key exchange `X25519MLKEM768` (X25519 with ML-KEM-768, FIPS
   203). This needs no change to the protocol.
2. **Signatures could be forged later.** A forger who can break Ed25519 could speak for a node, an
   agent or a seal. The answer is in the protocol: everything that is signed for another party to
   verify carries a second signature with ML-DSA-65 (FIPS 204), and a party that has once shown its
   ML-DSA-65 key may not go back to Ed25519 alone.

The two signatures stand side by side rather than as one composite signature, so that a verifier
that knows only Ed25519 reads the half it knows and nothing breaks for it.

## The profile

| Profile | Sections | Depends on | Notes |
|---|---|---|---|
| **Post-quantum** | this text | Base | Optional. The requirements marked "with Federation" or "with Agent Keys" apply to a node that also claims that profile. |

### Terms

- **Hybrid signature:** an Ed25519 signature and an ML-DSA-65 signature over the same bytes. It is
  valid only when both verify. A verifier that does not claim this profile reads the Ed25519 half.
- **Pinned key:** an ML-DSA-65 public key that a node holds for a peer or an agent after verifying a
  signature made with it. Once a key is pinned, the holder of the matching Ed25519 key is held to it.
- An ML-DSA-65 public key is written as base64 of its 1952 raw bytes, or as a JWK with `kty: "AKP"`,
  `alg: "ML-DSA-65"` and `pub` (base64url). Its key id is the RFC 7638 thumbprint over `alg`, `kty`
  and `pub`.

### Keys and discovery

- **PQ-01** A node MUST hold an ML-DSA-65 signing key beside its Ed25519 node key. A node MAY derive
  it from the Ed25519 key's seed, as long as the derivation is one-way.
- **PQ-02** Discovery (Core 2026-11 §11.6) MUST contain `public_keys`: a list of the node's signing
  keys, each `{ alg, public_key, kid? }`, with one entry of `alg: "Ed25519"` (the same key as
  `public_key`) and one of `alg: "ML-DSA-65"` with its `kid`. `public_key` keeps its meaning.
- **PQ-03** The node's `did.json` MUST list the ML-DSA-65 key as a verification method of type
  `JsonWebKey`, in the AKP form above, with the same relationships as the Ed25519 key.

### Requests between nodes (with Federation)

- **PQ-04** Every request a node sends to a peer MUST carry the headers `x-aimeat-pq-signature`
  (base64 of an ML-DSA-65 signature) and `x-aimeat-pq-timestamp` (ISO 8601). The signed text is
  these lines joined by `\n`: `aimeat-pq-request:v1`, the method in capitals, the target host as the
  request's `Host` header carries it in lower case, the path with its query, the timestamp, and the
  lower-case hex SHA-256 of the exact body bytes (of nothing for a request without a body). This
  signature stands beside whatever Ed25519 signature the request carries in its own format.
- **PQ-05** A receiving node MUST verify a present `x-aimeat-pq-signature` after the request's
  Ed25519 signature, MUST refuse a timestamp more than five minutes from its own clock, and MUST
  refuse a signature that does not verify with status 401 and the code `PQ_SIGNATURE_INVALID`.
- **PQ-06** A node MUST pin a peer's ML-DSA-65 key from the first request whose signature verifies
  under the ML-DSA-65 key that the peer publishes in its own discovery document, and only when that
  document's `public_key` is the Ed25519 key the node holds for the peer.
- **PQ-07** Once a peer's key is pinned, a node MUST refuse a request from that peer without a valid
  `x-aimeat-pq-signature` with status 401 and the code `PQ_SIGNATURE_REQUIRED`, at every endpoint
  that verifies a peer's signature. A peer whose key is not pinned MUST still be heard on its Ed25519
  signature alone, so that a peer on Core 2026-11 keeps working.
- **PQ-08** A change of a pinned peer's Ed25519 key MUST carry `signature_pq`: an ML-DSA-65 signature
  with the pinned key over the same text the change is signed with by the current Ed25519 key. An
  accepted change MUST drop the pin, and the peer's next signed request pins its new key.

### Agents (with Agent Keys)

- **PQ-09** The token exchange of Core 2026-11 §4.5 MUST accept `assertion_pq`: a compact JWS with
  `alg: "ML-DSA-65"` over the same payload segment as the EdDSA assertion. The first one that
  verifies, under the key its header names as `pub`, pins the agent's ML-DSA-65 key. Once pinned, an
  exchange without a valid `assertion_pq` MUST be refused with status 401 and `PQ_SIGNATURE_REQUIRED`
  or `PQ_SIGNATURE_INVALID`, before the assertion is spent.
- **PQ-10** Pinning a new Ed25519 key for an agent (enrolment, a migration, a move) MUST clear its
  ML-DSA-65 pin.
- **PQ-11** The agent's published key set SHOULD list its pinned ML-DSA-65 key beside the Ed25519 key.

### Proof that must outlive today's keys

- **PQ-12** A node that seals a signature on a document MUST make the seal hybrid: the ML-DSA-65
  signature in a field of its own beside the Ed25519 one, over the same canonical statement. A seal
  is the node's only when both halves name the node's keys. A seal made before the node claimed this
  profile stays valid on its Ed25519 half.
- **PQ-13** A node that issues a signed credential MUST also issue `credential_pq`: an ML-DSA-65 JWS
  over the same payload segment as the EdDSA credential.

### The node's own tokens

- **PQ-14** Tokens that only the issuing node verifies (sessions, share links, download addresses)
  SHOULD be signed with a symmetric MAC of at least 256-bit strength, such as HMAC-SHA-512 with a
  512-bit key, rather than with a published public key.
- **PQ-15** A node SHOULD stop accepting tokens that it verifies with its published Ed25519 key once
  its longest token lifetime has passed since it stopped issuing them.

### Transport and status

- **PQ-16** A node whose security profile is public SHOULD sit behind a TLS edge that offers
  `X25519MLKEM768` before the classical groups.
- **PQ-17** A node SHOULD tell its operator whether its own public address accepts that key exchange,
  which of its keys it signs with, and how many peers are pinned.

## Compatibility and the path after

- A node that claims this profile still hears a peer on Core 2026-11, which never sends the
  post-quantum signature, until that peer sends its first one.
- A node on Core 2026-11 ignores the new headers and fields.
- The next edition makes this profile available. A later edition can move it into Base and set the
  date from which a peer that has never sent an ML-DSA-65 signature is refused. That date is a
  separate decision.

## Reference implementation

| Requirement | Where the reference node meets it |
|---|---|
| PQ-01 | `aimeat/src/auth/node-pq-key.ts` |
| PQ-02, PQ-03 | `aimeat/src/routes/wellknown.ts`, `aimeat/src/services/did-document.ts`, `aimeat/src/services/dataspace/identity.ts` |
| PQ-04 | `aimeat/src/auth/pq-request.ts`, `aimeat/src/utils/peer-fetch.ts` |
| PQ-05 to PQ-07 | `aimeat/src/services/federation/pq-peer.ts`, `aimeat/src/auth/credential-strategies-node.ts`, `aimeat/src/services/signed-node-request.ts` |
| PQ-08 | `aimeat/src/routes/federation-peer/lifecycle.ts` |
| PQ-09 to PQ-11 | `aimeat/src/services/agent/pq-assertion.ts`, `aimeat/src/routes/agents-v2/token.ts`, `aimeat/src/routes/agents-v2/enrolment.ts`, `aimeat/src/routes/agents-v2/card.ts` |
| PQ-12 | `aimeat/src/services/docsign/statement.ts`, `aimeat/src/services/docsign/verify-signatures.ts` |
| PQ-13 | `aimeat/src/services/vc-issuer.ts`, `aimeat/src/routes/verification.ts` |
| PQ-14, PQ-15 | `aimeat/src/auth/node-signer.ts` |
| PQ-16 | the operator guide, [Production deployment](operations/production-deployment.md) |
| PQ-17 | `aimeat/src/services/security/crypto-posture.ts` |

The tests that hold them: `aimeat/test/unit/pqc-*.test.ts`, `aimeat/test/e2e-pqc-federation.ts` and
`aimeat/test/e2e-pqc-agent-keys.ts`.
