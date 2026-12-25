/**
 * @file src/storage/types/app-moves.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Moving an app to another owner, in the tables that name the app by its owner: its
 *   versions, its draft slot and download count, its stable id's owner columns, the people
 *   registered to it and its own domains. The memory records and files an app keeps are moved by the
 *   transfer service through the stores' own methods (services/app/transfer/); these are the rows
 *   only storage can re-key. App space phase 3 (Development doc-mxf06bhe66q5).
 *
 *   A FORMER NAME IS KEPT. When an app moves, the owner and file name it had are written beside its
 *   stable id, so what a buyer bought under the old name still opens the app under the new one: a
 *   licence, a membership or a product purchase is looked up under every name the app has had
 *   (ruling 2026-12-08: purchases follow the app through its stable id, the receipts stay with the
 *   seller who sold).
 *
 *   CUSTODY. An app whose owner erased the account without giving it to anyone, and which has users,
 *   moves to an operator account and carries `custody: 'operator'` on its identity until someone is
 *   given it; paid calls, sales and AI use stop while it does.
 * @structure AppFormerName · AppNameTakenError · AppMoveRepository
 * @usage import type { AppFormerName } from '../storage/interface.js';
 * @version-history
 *   2026-12-25 — AppNameTakenError: moveAppOwnership asks whether the new owner has the name (security
 *     review portion 60, F-f324b0eba6).
 *   v1.1.1 — 2026-12-22 — moveAppDomains raises the row's version.
 *   v1.1.0 — 2026-12-08 — Custody 'organism', and listAppsInCustody reads one kind (app space phase 3b).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3).
 */
import type { AppIdentityRow } from './app-identity.js';

/** One name an app had before a move. */
export interface AppFormerName {
  appId: string;
  ownerGhii: string;
  ownerName: string;
  filename: string;
  /** When the app left this name (ISO 8601). */
  movedAt: string;
}

/** The new owner already has an app or a draft of that file name; nothing was moved. */
export class AppNameTakenError extends Error {
  constructor(readonly ownerGhii: string, readonly filename: string) {
    super(`${ownerGhii} already has an app named ${filename}`);
    this.name = 'AppNameTakenError';
  }
}

export interface AppMoveRepository {
  /**
   * Give every version, the draft slot, the download count and the stable id of one app to another
   * owner, in one transaction. The file name stays. Counts what moved; `identity` false when the app
   * has no stable id. Throws AppNameTakenError, with nothing moved, when the new owner has a version, a
   * draft or a stable id under that name: the question is asked under the write locks of both names, so
   * no app arrives between it and the move. A download count left under the free name is replaced.
   */
  moveAppOwnership(
    from: { ownerGhii: string; filename: string },
    to: { ownerGhii: string; ownerName: string },
  ): Promise<{ versions: number; drafts: number; downloads: number; identity: boolean }>;
  /** Re-key the people registered to an app and what they keep in it (appId is `owner/filename`). */
  moveAppParties(fromApp: string, toApp: string, toOwnerGhii: string): Promise<{ parties: number; data: number }>;
  /** Re-key an app's own domains to the new owner and app reference; each row's version goes up by one. */
  moveAppDomains(fromApp: string, toApp: string, toOwnerGhii: string): Promise<number>;
  /**
   * Mark an app as in operator custody (`'operator'`), in its organism's custody (`'organism'`,
   * types/app-organism.ts) or no longer (null). Whether the app has a stable id.
   */
  setAppCustody(appId: string, custody: 'operator' | 'organism' | null): Promise<boolean>;
  /** The apps in custody, of one kind when `custody` names it, at most `limit` (200 at most), after `after`, in id order. */
  listAppsInCustody(opts: { limit: number; after?: string; custody?: 'operator' | 'organism' }): Promise<AppIdentityRow[]>;
  addAppFormerName(row: AppFormerName): Promise<void>;
  /** The names an app had, oldest first, at most 100 (an app moves a handful of times). */
  listAppFormerNames(appId: string): Promise<AppFormerName[]>;
  /** Remove every former name that names this owner (the former owner's account was erased). The count. */
  deleteAppFormerNamesOf(ownerGhii: string): Promise<number>;
}
