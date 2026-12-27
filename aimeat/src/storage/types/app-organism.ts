/**
 * @file src/storage/types/app-organism.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An organism's app: the organism an app is bound to, on its stable id. A bound app
 *   belongs to the organism; its owner (the identity row's ownerGhii) is the responsible person, who
 *   pays for it and answers for it. The binding request, the builders the organism names and the rules
 *   are services/app/organism-binding/; these are the rows only storage reads in one statement: the
 *   organism of an app, the apps of an organism and what their spaces hold together. App space phase
 *   3b (Development doc-mxf3xy0rqvhc, spec §19).
 * @structure AppOrganismRepository
 * @usage await storage.setAppOrganism(appId, organismId);
 * @version-history
 *   v1.1.0 — 2026-12-09 — sumAppSpaceUsageOfOrganism counts only the spaces' own keys and files (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { AppIdentityRow } from './app-identity.js';

export interface AppOrganismRepository {
  /** Bind the app to an organism, or unbind it (null). Whether the app has a stable id. */
  setAppOrganism(appId: string, organismId: string | null): Promise<boolean>;
  /** The apps bound to one organism, at most `limit` (200 at most), after `after`, in id order. */
  listAppsOfOrganism(organismId: string, opts: { limit: number; after?: string }): Promise<AppIdentityRow[]>;
  /**
   * What every app space of the apps bound to one organism holds together, both sides: the keys under
   * `appspace.`, the files under `appspace/` and the app rows' bytes. One aggregate, as
   * sumAppSpaceUsageOfOwner, which leaves these apps out.
   */
  sumAppSpaceUsageOfOrganism(organismId: string): Promise<{ bytes: number; keys: number }>;
  /**
   * The identity of the app `ownerName/filename` on this node, by the bare account name: for a reader
   * that has the name and not the GHII (services/app-rights/dev-grant.ts effectiveDevLevel).
   */
  getAppIdentityByName(ownerName: string, filename: string): Promise<AppIdentityRow | null>;
}
