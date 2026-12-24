/**
 * @file src/config/types-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The federation role, sign-in, member account, open join, book, audience and
 *   availability settings of AimeatConfig. Mixed into AimeatConfig, which had reached the 800-line
 *   ceiling; the fields moved here verbatim when federationMemberAccounts pushed it over.
 * @structure FederationRole · FederationPeeringConfig
 * @usage export interface AimeatConfig extends FederationPeeringConfig { … }
 * @version-history
 *   2026-12-24 — homeComputersFolders, homeComputersTransferDailyMb and sharedFoldersDir: folders shared from a home computer.
 *   2026-12-24 — homeComputersAccountAccess.
 *   2026-12-24 — homeComputersEnabled and homeComputersMaxPerAccount.
 *   2026-12-23 — federationPartnerTagNetworks (security review portion 47).
 *   v1.1.0 — 2026-12-15 — federationUnvouchedNetworkTier (federation phase 5.5, anchors).
 *   v1.0.0 — 2026-12-13 — Extracted from config-types.ts (max-file-lines), with federationMemberAccounts
 *     (federation phase 2, member accounts).
 */

export type FederationRole = 'operator' | 'contributor' | 'standalone';

export interface FederationPeeringConfig {
  // Federation role
  federationRole: FederationRole;
  genesisUrl: string | null;
  /**
   * The highest tier this node gives a relation through a network no anchor it trusts vouches for
   * (federation phase 5.5, services/federation/anchor/). `member`, the default, keeps every network's
   * own rules as they are; `visiting` or `contact` lets only networks an anchor vouches for give more.
   */
  federationUnvouchedNetworkTier: 'member' | 'visiting' | 'contact';
  /**
   * The partner networks, each `<network>@<hub node id>`, whose tags open a capability here that is
   * limited to a tag (network/visibility-reach.ts). Empty by default: a partner network's hub gives its
   * members any tag it likes, so only the tags this node's own networks give count.
   */
  federationPartnerTagNetworks: string[];
  federationAuthPolicy: 'disabled' | 'all_peers' | 'specific_peers';
  /**
   * A person from a member-tier peer that may carry a sign-in gets a MEMBER ACCOUNT here at their first
   * sign-in through their home node: a local account found by their home GHII, which may join
   * organisms and own data (services/federation/member-account/account.ts). Off: the sign-in is a one-hour
   * visitor session, as before.
   */
  federationMemberAccounts: boolean;
  federationDefaultScopes: string[];
  /** Open federation join: when true, a signed `introduce` self-admits as a low-trust 'visiting' peer (no manual approval). Default off. */
  federationOpenJoin: boolean;
  /** List this node (operators + resources) in the federation book. Default on; off = privacy opt-out. */
  federationBookListed: boolean;
  /** Refuse a federation message in the older format (a message, broadcast, storage grant, ping,
   *  heartbeat, presence, introduction, sign-in verification or memory list) that does not name this
   *  node as its audience (services/signed-node-request.ts audienceRefusal), and a replicate, catalogue
   *  sync, genesis catalogue ingest or read receipt without its delivery proof (deliveryRefusal). The
   *  default follows the version: off before AUDIENCE_REQUIRED_BY_DEFAULT_IN (3.27.0), on from it, and
   *  the unproven format goes in UNPROVEN_FORMAT_REMOVED_IN (4.0.0), both in config/federation.ts. A
   *  message that names an audience is checked either way, and a peer that has once sent a delivery
   *  proof is held to it whatever this says (secaudit 2026-10 follow-up, A7; 2026-10-10 I21, I22). */
  federationAudienceRequired: boolean;
  /** May a person with an account here join their own computer's AIMEAT to this one (services/home-link/)?
   *  Default on. Off: no new joining, and the connections that are open close; the records stay, so
   *  the same computers connect again when it is turned on. */
  homeComputersEnabled: boolean;
  /** Home computers one account may have joined at a time. 0, the default, is no limit. The ones that
   *  are joined stay when it is lowered; it decides only the next one. */
  homeComputersMaxPerAccount: number;
  /** May a person let their home account act in their account here, from a home computer they joined
   *  (services/home-link/account-access.ts)? Default on. Off: no new permission, and the calls stop;
   *  the permissions stay and work again when it is turned on. */
  homeComputersAccountAccess: boolean;
  /** People may share folders of a joined home computer here: the list is kept here, the files stay on the computer. */
  homeComputersFolders: boolean;
  /** Megabytes one account may take from other people's home computers through this node in a day. 0 = no limit. */
  homeComputersTransferDailyMb: number;
  /** Where the Desktop app notes the folders the person picked to share; '' without that app. */
  sharedFoldersDir: string;
  /** Peer availability window (days) over which heartbeat uptime % is computed. */
  federationAvailabilityWindowDays: number;
  /** Uptime % at/above which a peer is labelled 'permanent' (else 'temporary'). */
  federationAvailabilityPermanentThreshold: number;
  /** Minimum heartbeat samples in the window before a real availability label is assigned. */
  federationAvailabilityMinSamples: number;
}
