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
  /** The identities of one owner's apps, by file name. */
  listAppIdentitiesOfOwner(ownerGhii: string): Promise<AppIdentityRow[]>;
  /** Remove one identity (the app was deleted). Whether there was one. */
  deleteAppIdentity(appId: string): Promise<boolean>;
  /** Remove every identity this owner holds (account erasure). The number of rows removed. */
  deleteAppIdentitiesByOwner(ownerGhii: string): Promise<number>;
}
