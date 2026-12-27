/**
 * @file src/config/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's federation settings read from the environment: how many hops a relay may
 *   take, how long a de-peered node keeps its grace, and how often the peer key cache is refreshed;
 *   and the releases from which a peer signs what this node asks of it.
 *
 *   Its own file for the same reason config/decide.ts is one: config.ts is at the line ceiling, and
 *   these answer one question, how this node deals with its peers.
 *
 *   `federation.relay_claim` is always `required` and `federation.audience_required` is always on:
 *   the relay claim and the audience proof are checked unconditionally (middleware/relay-gate.ts,
 *   services/signed-node-request.ts), and AIMEAT_FEDERATION_RELAY_CLAIM and
 *   AIMEAT_FEDERATION_AUDIENCE_REQUIRED have no effect. The two rows stay in the config schema, which
 *   refuses the other value.
 * @structure PACKAGE_METADATA_SIGNATURE_PEER_FROM · HOME_SIGN_IN_PEER_FROM ·
 *   PUBLISH_WITHOUT_DIGEST_REMOVED_IN · FederationConfig · federationDefaults()
 * @usage
 *   import { federationDefaults } from './federation.js';
 *   const config = { ...federationDefaults(), ... };
 * @version-history
 *   2026-12-25 — The questions about this node's own version are gone, with their constants and the
 *     answers for an older node: the relay claim, the audience proof, the signed service summary, the
 *     signed package metadata and the closed password relay hold on every node of this release.
 *   2026-12-23 — maxRelayHops is a whole number of 1 or more, else the default 3: text that is no number
 *     gave NaN and with it no maximum (security review portion 48).
 *   2026-12-23 — PUBLISH_WITHOUT_DIGEST_REMOVED_IN (4.11.0): a network's rules are published with the
 *     digest of the difference that was looked at (security review portion 47).
 *   2026-12-20 — PASSWORD_RELAY_REMOVED_IN is 4.9.0, not 4.8.0 (Jouni, 2026-12-20): the E2E suites
 *     still sign visitors in through the relay, and 4.8.0 is released before they move.
 *   2026-12-13 — HOME_SIGN_IN_PEER_FROM (4.7.0), PASSWORD_RELAY_REMOVED_IN (4.8.0) and
 *     passwordRelayAllowed: the window in which a federated sign-in may still carry the password
 *     through the visited node, read by both ends of POST /v1/federation/auth/verify (decision
 *     2026-12-13, P5).
 *   2026-10-31 — PACKAGE_METADATA_SIGNATURE_PEER_FROM (4.2.1), UNSIGNED_PACKAGE_METADATA_REMOVED_IN
 *     (4.3.0) and unsignedPackageMetadataAccepted: the window for a package attestation without the
 *     metadata signature, read by the package pull (decision Jouni 2026-10-31; secaudit 2026-10-31 inv-26).
 *   2026-10-19 — UNSIGNED_SERVICE_SUMMARY_REMOVED_IN is 4.2.0, not 4.0.5: the window closed with no
 *     release inside it when production went from 4.0.3 to 4.1.0 (Jouni, 2026-10-19).
 *   2026-10-16 — unsignedServiceSummaryAccepted: the receiving side of the same window, true through 4.0.4
 *     only for a peer whose signed heartbeat named 4.0.2 or older (decision 2026-10-16).
 *   2026-10-16 — serviceSummaryForm, SIGNED_SERVICE_SUMMARY_PEER_FROM (4.0.3) and
 *     UNSIGNED_SERVICE_SUMMARY_REMOVED_IN (4.0.5): through 4.0.4 a peer on 4.0.2 or older, or of unknown
 *     version, gets the unsigned service summary request; from 4.0.5 every peer gets the signed one
 *     (decision 2026-10-16).
 *   v1.2.0 — 2026-10-12 — The two 4.0.0 removals are version gates (Core 2026-11 FED-09, FED-10,
 *     HTTP-08): from UNPROVEN_FORMAT_REMOVED_IN the audience is required whatever the environment
 *     says, and from RELAY_CLAIM_OPTIONAL_REMOVED_IN (moved here from services/federation/relay-claim-policy.ts,
 *     which re-exports it) `optional` reads as `required`. versionAtLeast comes from utils/version.ts.
 *   v1.1.0 — 2026-10-10 — federationAudienceRequired moved here from config.ts, with its default
 *     following the version (AUDIENCE_REQUIRED_BY_DEFAULT_IN 3.27.0) and the end of the unproven
 *     format named (UNPROVEN_FORMAT_REMOVED_IN 4.0.0); the 3.27.0 flip had been a comment only
 *     (secaudit 2026-10-10 I22).
 *   v1.0.0 — 2026-09-29 — Moved out of config.ts unchanged, except that the relay-claim default is
 *     `required` from 3.20.0 (RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN).
 */

/**
 * The first node release that signs every package attestation's component metadata
 * (`metadata_sha256` + `metadata_signature`, services/packages/peer/internal/package-attestation.ts). A pull
 * is refused when the attestation carries no metadata signature, and the refusal names this release
 * as the one the other node updates to (decision Jouni, 2026-10-31; secaudit 2026-10-31 inv-26).
 */
export const PACKAGE_METADATA_SIGNATURE_PEER_FROM = '4.2.1';

/**
 * The first node release that signs a sign-in attestation for a person who signed in on it
 * (POST /v1/federation/auth/attest) and takes one from a visitor (POST /v1/ghii/login/federated).
 * No peer of any version gets or gives a password (decision 2026-12-13, P5).
 */
export const HOME_SIGN_IN_PEER_FROM = '4.7.0';

/**
 * The release from which a network's rules are published only with the digest of the difference that was
 * looked at (network/operations.ts publishRulesOp). Before it, a publish without one signs what the rows
 * say at that moment, as earlier releases did, and its answer names this release (Jouni, 2026-12-23).
 */
export const PUBLISH_WITHOUT_DIGEST_REMOVED_IN = '4.11.0';

/**
 * Named here rather than picked from AimeatConfig, for the reason config/decide.ts gives: a type
 * import from config-types.ts would close a cycle. The spread in loadConfig is where the compiler
 * checks the two agree.
 */
export interface FederationConfig {
  maxRelayHops: number;
  federationRelayClaim: 'optional' | 'required';
  federationAudienceRequired: boolean;
  depeeringGracePeriodHours: number;
  keyCacheRefreshMinutes: number;
}

/** The hop maximum as a whole number of 1 or more, else the default. parseInt answered NaN for text that
 *  is no number, and a comparison with NaN is never true, so the maximum was gone. */
function wholeHops(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : 3;
}

export function federationDefaults(): FederationConfig {
  return {
    maxRelayHops: wholeHops(process.env.AIMEAT_MAX_RELAY_HOPS),
    // These two are not read from the environment (Core 2026-11 FED-09, FED-10, HTTP-08).
    federationRelayClaim: 'required',
    federationAudienceRequired: true,
    depeeringGracePeriodHours: parseInt(process.env.AIMEAT_DEPEERING_GRACE_HOURS ?? '72', 10),
    keyCacheRefreshMinutes: parseInt(process.env.AIMEAT_KEY_CACHE_REFRESH_MINUTES ?? '5', 10),
  };
}
