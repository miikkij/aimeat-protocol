/**
 * @file src/services/docsign/internal/validate-reasons.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every reason a signature report can give: the code the app, the MCP tool and a test
 *   read, and the sentence an AI repeats. Their order is the order a report lists them in, worst first.
 *   Moved out of validate.ts on 2026-12-23 so that the files that judge a certificate path and a
 *   timestamp (certificate-path.ts, timestamp-authority.ts) can name a reason without importing it.
 * @structure REASONS · Reason · byWeight
 * @usage reasons.sort(byWeight);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from validate.ts; CERT_LIMIT_NOT_READ is new (security review portion
 *     51, F-b0da9f35dd), and so are the ISSUER_ reasons, TIMESTAMP_AUTHORITY_REVOKED and
 *     TIMESTAMP_REVOCATION_UNKNOWN (F-6ff1293737), SERVICE_NOT_GRANTED_NO_PROOF (F-94875b2270),
 *     QUALIFICATION_UNDECIDED (F-206ca0e4f7) and TIMESTAMP_WEAK_DIGEST (F-9bc6f69cd7), and
 *     SIGNER_CERT_UNREADABLE and TIMESTAMP_CERT_UNREADABLE.
 */

export const REASONS = {
  BYTE_RANGE_MALFORMED: 'The signature field names byte ranges that do not fit the file, so it cannot be checked.',
  CMS_UNPARSABLE: 'The signature data could not be read.',
  NO_SIGNER: 'The signature data names no signer, so there is no signature to check.',
  NO_MESSAGE_DIGEST: 'The signature does not state the digest of the content it signs, so it is not bound to the document.',
  DIGEST_MISMATCH: 'The signed content has changed since it was signed.',
  SIGNATURE_INVALID: 'The signature does not verify with the key in the signer certificate.',
  SIGNER_CERT_MISSING: 'The signature does not contain the signer certificate.',
  SIGNER_CERT_UNREADABLE: 'The signer certificate, or the key in it, could not be read, so who signed and whether the certificate is trusted could not be decided.',
  SIGNING_CERT_ATTR_MISMATCH: 'The signature names a different certificate than the one it contains.',
  ALGORITHM_UNSUPPORTED: 'The signature uses an algorithm this node cannot check.',
  WEAK_DIGEST: 'The signature uses SHA-1, which is no longer considered secure.',
  KEY_USAGE: 'The signer certificate is not meant for signing.',
  CERT_NOT_YET_VALID: 'The signer certificate was not yet in force at the signing time.',
  CERT_EXPIRED_AT_SIGNING: 'The signer certificate had expired at the proven signing time.',
  CERT_EXPIRED_NO_PROOF: 'The signer certificate has expired, and no timestamp proves the signature was made before that.',
  REVOKED_BEFORE_SIGNING: 'The signer certificate was revoked before the signing time.',
  REVOKED_NO_PROOF_OF_TIME: 'The signer certificate has been revoked, and no timestamp proves the signature was made before that.',
  REVOKED_AFTER_SIGNING: 'The signer certificate was revoked after the proven signing time; the signature stays valid.',
  REVOCATION_UNKNOWN: 'Whether the signer certificate was revoked could not be established.',
  NO_TRUSTED_ANCHOR: 'The certificate chain does not reach a trusted certification authority.',
  ISSUER_REVOKED: 'A certification authority in the signer certificate\'s chain has been revoked, and nothing proves the signature was made before that.',
  ISSUER_NOT_IN_FORCE: 'A certification authority in the signer certificate\'s chain was not in force at the signing time, or has expired since and no timestamp proves that time.',
  ISSUER_REVOCATION_UNKNOWN: 'Whether a certification authority in the signer certificate\'s chain was revoked could not be established.',
  CERT_LIMIT_NOT_READ: 'A certificate in the chain carries a critical limit this node cannot read, so what it allows could not be decided.',
  TRUST_LIST_UNAVAILABLE: 'The EU trusted list could not be read, so trust was not decided.',
  SERVICE_NOT_GRANTED_AT_SIGNING: 'The certification service was not in a granted status on the EU trusted list at the signing time.',
  SERVICE_NOT_GRANTED_NO_PROOF: 'The certification service is no longer in a granted status on the EU trusted list, and no timestamp proves the signature was made while it was.',
  TIMESTAMP_INVALID: 'The timestamp on the signature does not verify.',
  // Before TIMESTAMP_UNTRUSTED, which stands beside it: the cause is said first.
  TIMESTAMP_CERT_UNREADABLE: 'The certificate of the timestamp\'s authority, or the key in it, could not be read, so the timestamp does not prove the time.',
  TIMESTAMP_UNTRUSTED: 'The timestamp verifies, but its authority is not on a trusted list.',
  TIMESTAMP_NOT_TSA: 'The timestamp verifies, but its signer is not a time-stamping authority in force at that time, so it does not prove the time.',
  TIMESTAMP_AUTHORITY_REVOKED: 'The timestamp verifies, but its authority has been revoked, so it does not prove the time.',
  TIMESTAMP_REVOCATION_UNKNOWN: 'The timestamp verifies, but whether its authority was revoked could not be established, so it does not prove the time.',
  TIMESTAMP_WEAK_DIGEST: 'The timestamp uses SHA-1, which is no longer considered secure, so it does not prove the time.',
  CONTENT_ADDED_AFTER_SIGNING:'Content other than signatures was added to the file after this signature. The signed version is intact, but what you see is not exactly what was signed.',
  NOT_WHOLE_FILE: 'Later signatures or validation data were added after this signature, which is normal.',
  ONLINE_CHECKS_OFF: 'This node does not reach the network for validation, so trust and revocation were not checked.',
  MULTIPLE_SIGNERS: 'The signature data holds more than one signer. Each of them is checked and has an entry of its own.',
  QUALIFICATION_UNDECIDED: 'The EU trusted list limits what this certificate counts as with a rule this node cannot evaluate, so the level of the signature is not known.',
  TEST_TRUST_ANCHOR: 'The certificate comes from a test authority of the EU reference wallet. The signature is a test and has no legal effect.',
} as const;
export type Reason = keyof typeof REASONS;

const ORDER = Object.keys(REASONS) as Reason[];
export const byWeight = (a: Reason, b: Reason): number => ORDER.indexOf(a) - ORDER.indexOf(b);
