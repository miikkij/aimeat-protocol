/**
 * @file src/config/types-packages.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The packages and templates settings, mixed into AimeatConfig. Moved out of
 *   config-types.ts unchanged when that file reached the 800-line ceiling, in the change that added
 *   the install set read at start-up.
 * @structure PackagesConfig
 * @usage import type { PackagesConfig } from './types-packages.js';
 * @version-history
 *   v1.4.0 — 2026-12-04 — seedExamplePackages: a node may stop publishing the example packages.
 *   v1.3.0 — 2026-12-03 — packageRepositoryUrl, packageRepositoryNodeId, packageRepositoryPublicKey:
 *     the default package repository of the Apps view.
 *   v1.2.1 — 2026-10-16 — packageFederationAutoAccept removed: no code read it (QA audit D8-05).
 *   v1.2.0 — 2026-10-02 — packagePeerCap: the most packages-only peers a repository registers.
 *   v1.1.0 — 2026-09-28 — installSetPath and installSetSecretsPath: the install set a new node
 *     applies at start-up (services/install-set-startup.ts).
 *   v1.0.0 — 2026-09-28 — Moved from config-types.ts (a pure move).
 */

/**
 * The package repository a node knows without being told: AIMEAT's own, its node id, and the
 * Ed25519 key on its node card (/.well-known/aimeat, read 2026-12-03). The operator replaces all
 * three, or sets the URL empty to have none.
 */
export const DEFAULT_PACKAGE_REPOSITORY = {
  url: 'https://repository.aimeat.io',
  nodeId: 'aimeat-finland-002-repository',
  publicKey: 'ThUSoltYFy7plnut0a/ptCicukGZ/D/7Pb+fRQth9Xo=',
} as const;

export interface PackagesConfig {
  // Packages & Templates
  packagesEnabled: boolean;
  packageCreateRole: 'operator' | 'owner';
  packageMaxSizeMb: number;
  packageMaxComponents: number;
  packageMaxPerAuthor: number;
  templatesEnabled: boolean;
  templateReviewsEnabled: boolean;
  templateDiscussionsEnabled: boolean;
  packageFederationEnabled: boolean;
  /** Package repository role: a private package also reaches entitled peer nodes (package-entitlements.ts). */
  packageRepository: boolean;
  /**
   * The most packages-only peers a repository registers (package-peer-limits.ts): a grant, a sale or a
   * named seller beyond it is refused, and the operator is told once. Finding F of the package sale design.
   */
  packagePeerCap: number;
  /**
   * The package repository whose catalogue the Apps view lists and whose public packages anyone here
   * installs (services/packages/catalogue/default-repository.ts). An empty URL is no repository. The
   * key is the repository's Ed25519 node key, which every package pulled from it must be signed with.
   */
  packageRepositoryUrl: string;
  packageRepositoryNodeId: string;
  packageRepositoryPublicKey: string;
  /**
   * Whether this node publishes the bundled example packages (company-brain, digital-signage, …) as
   * `system` at every start (compose/package-seeder.ts). Off: none is published, and the ones already
   * published are withdrawn, not deleted, so a package repository does not offer them.
   */
  seedExamplePackages: boolean;
  /**
   * A JSON file holding an install set this node applies at start-up (install-set-startup.ts), or
   * null. Applying again creates nothing twice, so the file may stay in place across restarts.
   */
  installSetPath: string | null;
  /** A JSON file of the secret config values for that set, `{ <group id>: { <component id>: { <field>: value } } }`, or null. */
  installSetSecretsPath: string | null;
}
