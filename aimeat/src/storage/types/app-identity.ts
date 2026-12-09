/**
 * @file src/storage/types/app-identity.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of an app's stable identity: one `app_<uuidv7>` (utils/app-id.ts) per app,
 *   where an app is its owner and its file name.
 *
 *   A TABLE OF ITS OWN, NOT A COLUMN ON App. "App" holds one row per published version
 *   (types/apps.ts AppRecord), so a column there cannot be unique and two concurrent first publishes
 *   could each make an id. Here (ownerGhii, filename) is unique, the id is the primary key, and an
 *   insert that loses the race reads the winner's row (app space spec §4, Development
 *   doc-mxeh7z642pg1).
 *
 *   The row names the app by its owner and file name as they are now. A move to another owner or a
 *   rename (later phases) changes those two columns and never the id.
 * @structure AppIdentityRow · AppIdentityInput · AppIdentityRepository
 * @usage import type { AppIdentityRow } from '../storage/interface.js';
 * @version-history
 *   v1.4.0 — 2026-12-09 — sumAppSpaceUsageOfOwner counts only the spaces' own keys and files (app space phase 5).
 *   v1.3.0 — 2026-12-08 — `organismId` on a row; sumAppSpaceUsageOfOwner leaves an organism's apps out
 *     (app space phase 3b).
 *   v1.2.0 — 2026-12-08 — `custody` on a row: an app in operator custody (app space phase 3).
 *   v1.1.0 — 2026-12-08 — sumAppSpaceUsageOfOwner and listAppIdsOfOwner (services/app-space/).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */

/** One app's stable identity. */
export interface AppIdentityRow {
  /** `app_<uuidv7>`, the primary key. Never changes. */
  appId: string;
  /** The app owner's GHII, as App.ownerGaii holds it. */
  ownerGhii: string;
  /** The owner's bare account name, as App.ownerName holds it. */
  ownerName: string;
  /** The app's file name, `name.html`. */
  filename: string;
  /** When the id was given (ISO 8601). */
  createdAt: string;
  /**
   * 'operator' while the app is in operator custody (types/app-moves.ts), 'organism' while its
   * organism names a new responsible person (types/app-organism.ts); null or absent otherwise.
   */
  custody?: string | null;
  /** The organism the app is bound to (types/app-organism.ts); null or absent for a personal app. */
  organismId?: string | null;
  /** The last read and write of the app's own space, at most once a day (types/app-space-stats.ts). */
  lastReadAt?: string | null;
  lastWriteAt?: string | null;
  /** When the space was marked as nobody read it in 12 months (spec §13); null otherwise. */
  unusedAt?: string | null;
}

/** What ensureAppIdentity needs: the app, and the id to give it when it has none yet. */
export interface AppIdentityInput {
  ownerGhii: string;
  ownerName: string;
  filename: string;
  /** The id to give when the app has none. Ignored when it already has one. */
  appId: string;
  createdAt: string;
}

export interface AppIdentityRepository {
  /**
   * The app's identity, given now when it has none. Idempotent and safe under a race: the row that
   * was there first is the one answered, whatever id the caller proposed.
   */
  ensureAppIdentity(input: AppIdentityInput): Promise<AppIdentityRow>;
  getAppIdentity(appId: string): Promise<AppIdentityRow | null>;
  getAppIdentityByApp(ownerGhii: string, filename: string): Promise<AppIdentityRow | null>;
  /** Remove one identity (the app was deleted). Whether there was one. */
  deleteAppIdentity(appId: string): Promise<boolean>;
  /** Remove every identity this owner holds (account erasure). The number of rows removed. */
  deleteAppIdentitiesByOwner(ownerGhii: string): Promise<number>;
  /**
   * What every app space of one owner holds together, both sides: the bytes and the live keys under
   * `appspace.`, the bytes of the files under `appspace/` (utils/app-id.ts; a key or a file outside
   * the prefixes counts nowhere) and the app rows' bytes (types/app-rows.ts).
   * One aggregate, never a list of the apps. An app bound to an organism counts against the
   * organism's ceiling instead (types/app-organism.ts sumAppSpaceUsageOfOrganism), so it is left out.
   */
  sumAppSpaceUsageOfOwner(ownerGhii: string): Promise<{ bytes: number; keys: number }>;
  /**
   * The app ids of this owner, at most `limit` (1000 at most), after `after`, in id order: for the
   * account erasure, which removes each app's space before the ids go.
   */
  listAppIdsOfOwner(ownerGhii: string, opts: { limit: number; after?: string }): Promise<string[]>;
}
