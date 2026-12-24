/**
 * @file src/config/federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's federation settings read from the environment: how many hops a relay may
 *   take, whether a relayed request must carry a signed relay claim, whether a message from another
 *   node must name this node as its audience, how long a de-peered node keeps its grace, and how
 *   often the peer key cache is refreshed.
 *
 *   Its own file for the same reason config/decide.ts is one: config.ts is at the line ceiling, and
 *   these five answer one question, how this node deals with its peers.
 *
 *   `federation.relay_claim` is `required` unless the environment says `optional` (any other value
 *   reads as `required`). An explicit `optional` is taken until RELAY_CLAIM_OPTIONAL_REMOVED_IN and
 *   has no effect from it; until then one peer can keep its own answer (services/relay-claim-policy.ts).
 *
 *   `federation.audience_required` follows the running version when the environment does not set it:
 *   off before AUDIENCE_REQUIRED_BY_DEFAULT_IN, on from it. `true` or `false` in the environment wins
 *   until UNPROVEN_FORMAT_REMOVED_IN, when a message without the proof stops being a format at all
 *   and the setting is on whatever the environment says (services/signed-node-request.ts asks the
 *   version again). A peer that has once sent the proof is held to it whatever this says
 *   (deliveryProofAt on the peer).
 *
 *   A package pulled from a peer must carry the signature over its component metadata when the peer
 *   reported PACKAGE_METADATA_SIGNATURE_PEER_FROM or newer, and from every peer from this node's own
 *   UNSIGNED_PACKAGE_METADATA_REMOVED_IN (unsignedPackageMetadataAccepted).
 *
 *   A federated sign-in carries the person's password through the visited node only with a peer that
 *   reported a release older than HOME_SIGN_IN_PEER_FROM, or of unknown version, and only until this
 *   node's own PASSWORD_RELAY_REMOVED_IN (passwordRelayAllowed). With every other peer the person signs
 *   in on their home node, which hands the visited node a signed attestation
 *   (services/federation/home-attestation.ts).
 * @structure FederationConfig · AUDIENCE_REQUIRED_BY_DEFAULT_IN · UNPROVEN_FORMAT_REMOVED_IN ·
 *   RELAY_CLAIM_OPTIONAL_REMOVED_IN · SIGNED_SERVICE_SUMMARY_PEER_FROM · UNSIGNED_SERVICE_SUMMARY_REMOVED_IN ·
 *   audienceRequiredByDefault(version?) · unprovenFormatLive(version?) · relayClaimOptionalLive(version?) ·
 *   serviceSummaryForm(peerVersion, ownVersion?) · unsignedServiceSummaryAccepted(heartbeatVersion, ownVersion?) ·
 *   PACKAGE_METADATA_SIGNATURE_PEER_FROM · UNSIGNED_PACKAGE_METADATA_REMOVED_IN ·
 *   unsignedPackageMetadataAccepted(peerVersion, ownVersion?) · HOME_SIGN_IN_PEER_FROM ·
 *   PASSWORD_RELAY_REMOVED_IN · passwordRelayAllowed(peerVersion, ownVersion?) · federationDefaults()
 * @usage
 *   import { federationDefaults } from './federation.js';
 *   const config = { ...federationDefaults(), ... };
 * @version-history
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
 *     says, and from RELAY_CLAIM_OPTIONAL_REMOVED_IN (moved here from services/relay-claim-policy.ts,
 *     which re-exports it) `optional` reads as `required`. versionAtLeast comes from utils/version.ts.
 *   v1.1.0 — 2026-10-10 — federationAudienceRequired moved here from config.ts, with its default
 *     following the version (AUDIENCE_REQUIRED_BY_DEFAULT_IN 3.27.0) and the end of the unproven
 *     format named (UNPROVEN_FORMAT_REMOVED_IN 4.0.0); the 3.27.0 flip had been a comment only
 *     (secaudit 2026-10-10 I22).
 *   v1.0.0 — 2026-09-29 — Moved out of config.ts unchanged, except that the relay-claim default is
 *     `required` from 3.20.0 (RELAY_CLAIM_REQUIRED_BY_DEFAULT_IN).
 */
import { getSoftwareVersion, versionAtLeast } from '../utils/version.js';

/**
 * The release from which `federation.audience_required` is on unless the environment turns it off:
 * a message from another node that names no audience (and, for replicate, catalogue sync, genesis
 * catalogue ingest and the read receipt, no send time) is refused.
 */
export const AUDIENCE_REQUIRED_BY_DEFAULT_IN = '3.27.0';
/** The release in which a message without the audience and delivery proof stops being accepted at all. */
export const UNPROVEN_FORMAT_REMOVED_IN = '4.0.0';
/**
 * The release in which `optional` stops being a relay-claim setting, the node's and every peer's.
 * Declared here so config can read it without importing a service; services/relay-claim-policy.ts
 * re-exports it under the same name.
 */
export const RELAY_CLAIM_OPTIONAL_REMOVED_IN = '4.0.0';

/**
 * The first node release that signs its service summary request, and the release from which a
 * peer gets the signed form from this node. A peer on 4.0.2 or older sends and expects the older
 * form: `x-source-node` alone (decision 2026-10-16).
 */
export const SIGNED_SERVICE_SUMMARY_PEER_FROM = '4.0.3';
/**
 * The release from which this node sends only the signed service summary request, to every peer.
 * Until then the node sends the older form to a peer on 4.0.2 or older and to a peer whose version
 * it does not know (decision 2026-10-16, Core 2026-11 Appendix B). The receiving side keeps the same
 * window: before this release it also answers the unsigned form from a peer whose signed heartbeat
 * named 4.0.2 or older (unsignedServiceSummaryAccepted). It was 4.0.5, meant as one release after
 * 4.0.4; production went from 4.0.3 to 4.1.0, so the window closed with no release inside it, and
 * Jouni moved it to 4.2.0 on 2026-10-19 so the 4.1.x line carries it.
 */
export const UNSIGNED_SERVICE_SUMMARY_REMOVED_IN = '4.2.0';

/**
 * The first node release that signs every package attestation's component metadata
 * (`metadata_sha256` + `metadata_signature`, services/packages/peer/package-attestation.ts). A pull
 * from a peer whose signed heartbeat named this release or a newer one is refused when the
 * attestation carries no metadata signature (decision Jouni, 2026-10-31; secaudit 2026-10-31 inv-26).
 */
export const PACKAGE_METADATA_SIGNATURE_PEER_FROM = '4.2.1';
/**
 * The release from which this node pulls a package only when its attestation signs the component
 * metadata, from every peer, of any version or of unknown version. Before it, a peer on an older
 * release or of unknown version still pulls as before, so a seller node has the 4.2.x line to update
 * (decision Jouni, 2026-10-31; secaudit 2026-10-31 inv-26).
 */
export const UNSIGNED_PACKAGE_METADATA_REMOVED_IN = '4.3.0';

/** Whether this node pulls a package whose attestation carries no metadata signature, and why. */
export interface UnsignedPackageMetadataAnswer {
  accepted: boolean;
  reason: 'window-closed' | 'peer-new' | 'peer-old' | 'peer-unknown';
}

/**
 * The answer for a pull from a peer that reported `peerVersion` in its signed heartbeat
 * (PeerInfo.softwareVersion; null for a source that is not a peer). From
 * UNSIGNED_PACKAGE_METADATA_REMOVED_IN never. Before it, refused from a peer on
 * PACKAGE_METADATA_SIGNATURE_PEER_FROM or newer, accepted from an older peer or one of unknown version.
 */
export function unsignedPackageMetadataAccepted(peerVersion: string | null | undefined, ownVersion: string = getSoftwareVersion()): UnsignedPackageMetadataAnswer {
  if (versionAtLeast(ownVersion, UNSIGNED_PACKAGE_METADATA_REMOVED_IN)) return { accepted: false, reason: 'window-closed' };
  const known = typeof peerVersion === 'string' && /^\d+\.\d+\.\d+/.test(peerVersion.trim());
  if (!known) return { accepted: true, reason: 'peer-unknown' };
  return versionAtLeast(peerVersion.trim(), PACKAGE_METADATA_SIGNATURE_PEER_FROM)
    ? { accepted: false, reason: 'peer-new' }
    : { accepted: true, reason: 'peer-old' };
}

/**
 * The first node release that signs a sign-in attestation for a person who signed in on it
 * (POST /v1/federation/auth/attest) and takes one from a visitor (POST /v1/ghii/login/federated).
 * A peer whose signed heartbeat named this release or a newer one never gets or gives a password
 * (decision 2026-12-13, P5).
 */
export const HOME_SIGN_IN_PEER_FROM = '4.7.0';
/**
 * The release from which this node neither sends a visitor's password to a home node nor checks a
 * password a visited node sends it, whatever the peer's version. Before it, a peer on an older
 * release or of unknown version keeps the password relay, so its people can still sign in across
 * while its operator upgrades (decision 2026-12-13, P5; the same shape as the windows above). Moved
 * from 4.8.0 to 4.9.0 (Jouni, 2026-12-20): the suites still sign visitors in through the relay, and
 * they move to the home sign-in before 4.9.0.
 */
export const PASSWORD_RELAY_REMOVED_IN = '4.9.0';

/**
 * The release from which a network's rules are published only with the digest of the difference that was
 * looked at (network/operations.ts publishRulesOp). Before it, a publish without one signs what the rows
 * say at that moment, as earlier releases did, and its answer names this release (Jouni, 2026-12-23).
 */
export const PUBLISH_WITHOUT_DIGEST_REMOVED_IN = '4.11.0';

/** Whether a federated sign-in with `peer` may carry the password through the visited node, and why. */
export interface PasswordRelayAnswer {
  allowed: boolean;
  reason: 'window-closed' | 'peer-new' | 'peer-old' | 'peer-unknown';
}

/**
 * The answer for a peer that reported `peerVersion` in its signed heartbeat (PeerInfo.softwareVersion).
 * From PASSWORD_RELAY_REMOVED_IN never. Before it, refused with a peer on HOME_SIGN_IN_PEER_FROM or
 * newer, which signs attestations itself, and allowed with an older peer or one of unknown version.
 * Both ends ask it: the visited node before it sends a password, the home node before it checks one.
 */
export function passwordRelayAllowed(peerVersion: string | null | undefined, ownVersion: string = getSoftwareVersion()): PasswordRelayAnswer {
  if (versionAtLeast(ownVersion, PASSWORD_RELAY_REMOVED_IN)) return { allowed: false, reason: 'window-closed' };
  const known = typeof peerVersion === 'string' && /^\d+\.\d+\.\d+/.test(peerVersion.trim());
  if (!known) return { allowed: true, reason: 'peer-unknown' };
  return versionAtLeast(peerVersion.trim(), HOME_SIGN_IN_PEER_FROM)
    ? { allowed: false, reason: 'peer-new' }
    : { allowed: true, reason: 'peer-old' };
}

/** Which service summary request this node sends a peer, and why. */
export interface ServiceSummaryForm {
  form: 'signed' | 'unsigned';
  reason: 'window-closed' | 'peer-new' | 'peer-old' | 'peer-unknown';
}

/**
 * The service summary request form for a peer that reported `peerVersion` in its signed heartbeat
 * (PeerInfo.softwareVersion). From UNSIGNED_SERVICE_SUMMARY_REMOVED_IN every peer gets the signed
 * form. Before it, a peer on SIGNED_SERVICE_SUMMARY_PEER_FROM or newer gets the signed form, and a
 * peer on an older version or of unknown version gets the unsigned one.
 */
export function serviceSummaryForm(peerVersion: string | null | undefined, ownVersion: string = getSoftwareVersion()): ServiceSummaryForm {
  if (versionAtLeast(ownVersion, UNSIGNED_SERVICE_SUMMARY_REMOVED_IN)) return { form: 'signed', reason: 'window-closed' };
  const known = typeof peerVersion === 'string' && /^\d+\.\d+\.\d+/.test(peerVersion.trim());
  if (!known) return { form: 'unsigned', reason: 'peer-unknown' };
  return versionAtLeast(peerVersion.trim(), SIGNED_SERVICE_SUMMARY_PEER_FROM)
    ? { form: 'signed', reason: 'peer-new' }
    : { form: 'unsigned', reason: 'peer-old' };
}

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

/** Whether a node on `version` requires the audience when the environment does not say. */
export function audienceRequiredByDefault(version: string = getSoftwareVersion()): boolean {
  return versionAtLeast(version, AUDIENCE_REQUIRED_BY_DEFAULT_IN);
}

/** Whether a node on `version` may still take a message without the audience and delivery proof at all. */
export function unprovenFormatLive(version: string = getSoftwareVersion()): boolean {
  return !versionAtLeast(version, UNPROVEN_FORMAT_REMOVED_IN);
}

/** Whether a node on `version` may still take `optional` as a relay-claim setting, the node's or a peer's. */
export function relayClaimOptionalLive(version: string = getSoftwareVersion()): boolean {
  return !versionAtLeast(version, RELAY_CLAIM_OPTIONAL_REMOVED_IN);
}

/**
 * Whether this node answers an UNSIGNED service summary request from a peer whose own signed
 * heartbeat named `heartbeatVersion` (PeerInfo.softwareVersion, written only by the ping route after
 * the signature verified). True only before UNSIGNED_SERVICE_SUMMARY_REMOVED_IN and only for a known
 * version older than SIGNED_SERVICE_SUMMARY_PEER_FROM: never for a peer of unknown or newer version,
 * and never on what the request itself says (decision 2026-10-16, the same window as the sending side).
 */
export function unsignedServiceSummaryAccepted(heartbeatVersion: string | null | undefined, ownVersion: string = getSoftwareVersion()): boolean {
  return serviceSummaryForm(heartbeatVersion, ownVersion).reason === 'peer-old';
}

/** The hop maximum as a whole number of 1 or more, else the default. parseInt answered NaN for text that
 *  is no number, and a comparison with NaN is never true, so the maximum was gone. */
function wholeHops(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isInteger(n) && n >= 1 ? n : 3;
}

export function federationDefaults(): FederationConfig {
  const audience = process.env.AIMEAT_FEDERATION_AUDIENCE_REQUIRED;
  // From UNPROVEN_FORMAT_REMOVED_IN and RELAY_CLAIM_OPTIONAL_REMOVED_IN the environment cannot turn
  // either back on (Core 2026-11 HTTP-08): the value it sets has no effect from that release.
  const optionalTaken = process.env.AIMEAT_FEDERATION_RELAY_CLAIM === 'optional' && relayClaimOptionalLive();
  return {
    maxRelayHops: wholeHops(process.env.AIMEAT_MAX_RELAY_HOPS),
    federationRelayClaim: optionalTaken ? 'optional' : 'required',
    federationAudienceRequired: !unprovenFormatLive() ? true
      : audience === 'true' ? true : audience === 'false' ? false : audienceRequiredByDefault(),
    depeeringGracePeriodHours: parseInt(process.env.AIMEAT_DEPEERING_GRACE_HOURS ?? '72', 10),
    keyCacheRefreshMinutes: parseInt(process.env.AIMEAT_KEY_CACHE_REFRESH_MINUTES ?? '5', 10),
  };
}
