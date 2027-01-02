/**
 * @file src/services/owner/internal/erasure-app-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an account erasure removes of the person's apps: the apps themselves, the drafts and
 *   the own spaces of apps that were never published, and the records in platform namespaces that are keyed by the app id
 *   `<name>/<filename>`, which the storage cascade never sees and the next holder of the name reuses.
 *   Moved out of services/owner/erasure.ts, which calls them from its apps, app_identities and
 *   app_builder_records steps, when that file passed the 800-line limit (code-files.md); the move changed
 *   nothing.
 * @structure eraseWholeAppsOf(storage, config, who, failed) · eraseAppIdentitiesOf(storage, ghii) ·
 *   eraseAppBuilderRecordsOf(storage, name, ghii)
 * @usage const n = await eraseAppBuilderRecordsOf(storage, name, ghii);
 * @version-history
 *   2027-01-02 — eraseAppSpacesOf ends the rights on an app that has only a draft left, as discarding the draft
 *     does: its sign-in grants and roster were the next holder's of the name.
 *   2026-12-25 — eraseAppSpacesOf removes the drafts of apps that were never published too (security review
 *     portion 60).
 *   2026-12-24 — Moved from services/owner/erasure.ts.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { forgetChargesOf } from '../../../commerce/charge-index.js';
import { eraseProductPurchasesOf } from '../../../commerce/product-sale.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { eraseAppDesignSpecsOf } from '../../app/design-spec.js';
import { eraseAppFeedbackOf } from '../../app/feedback.js';
import { removeAppRights } from '../../app/delete-sweep.js';
import { removeWholeApp } from '../../app/lifecycle.js';
import { eraseAppPlansOf } from '../../app/plan.js';
import { eraseAppProductsOf } from '../../app-record/products.js';
import { eraseAppRoadmapsOf } from '../../app/roadmap.js';
import { removeAppSpace } from '../../app-space-record/remove.js';
import { inSavepoint } from '../../record/tolerant-step.js';

/** Remove each app whole; an app that fails is logged, named in `failed`, and the next one runs. How many. */
export async function eraseWholeAppsOf(
  storage: Storage, config: AimeatConfig, who: { ownerName: string; ownerGhii: string }, failed: string[],
): Promise<number> {
  const done = new Set<string>();
  for (;;) {
    const { apps } = await storage.listApps({ ownerGaii: who.ownerGhii, viewerGhii: who.ownerGhii, limit: 500 });
    const next = [...new Set(apps.map(a => a.filename))].filter(f => !done.has(f));
    if (!next.length) break;
    for (const filename of next) {
      done.add(filename);
      await inSavepoint(storage, () => removeWholeApp(storage, config, { ...who, filename }))
        .catch(err => {
          // What the app's sweep removes outside the namespace is keyed by `<name>/<filename>`: the name stays reserved.
          failed.push('apps');
          logger.warn('eraseOwner: an app was not removed whole; the cascade takes its rows', { filename, error: String(err) });
        });
    }
  }
  return done.size;
}

/**
 * What is left of the apps the apps step never names, the ones with a draft and no published version: the
 * own space of each app that still has an id (services/app-space-record/remove.ts), page by page of ids, then the
 * drafts. A draft left in the store was the next holder's to read, to go on with and to publish. How many
 * drafts went.
 */
async function eraseAppSpacesOf(storage: Storage, ghii: string): Promise<number> {
  for (let after: string | undefined; ;) {
    const ids = await storage.listAppIdsOfOwner(ghii, { limit: 200, ...(after ? { after } : {}) });
    for (const id of ids) await removeAppSpace(storage, id);
    if (ids.length < 200) break;
    after = ids[ids.length - 1];
  }
  const drafts = await storage.listAppDraftFilenames(ghii);
  for (const filename of drafts) {
    await storage.deleteAppDraft(ghii, filename);
    await removeAppRights(storage, { ownerName: localAccountName(ghii), ownerGhii: ghii, filename });
  }
  return drafts.length;
}

/** The spaces and drafts above, then the stable ids of the person's apps (storage AppIdentity). What the deletion log says. */
export async function eraseAppIdentitiesOf(storage: Storage, ghii: string): Promise<string | null> {
  const drafts = await eraseAppSpacesOf(storage, ghii);
  const n = await storage.deleteAppIdentitiesByOwner(ghii);
  return [drafts && `app_drafts:${drafts}`, n && `app_identities:${n}`].filter(Boolean).join(', ') || null;
}

/** Remove them all; the answer is how many records went. */
export async function eraseAppBuilderRecordsOf(storage: Storage, name: string, ghii: string): Promise<number> {
  return await eraseAppDesignSpecsOf(storage, name) + await eraseAppRoadmapsOf(storage, name)
    + await eraseAppPlansOf(storage, name)
    // What this person's apps sold once, and the purchases made of them (commerce/product-sale.ts).
    + await eraseAppProductsOf(storage, name) + await eraseProductPurchasesOf(storage, name)
    // The sellers' notes of the payments this person made for a subscription (commerce/charge-index.ts).
    + await forgetChargesOf(storage, ghii)
    // The feedback people gave on this person's apps (services/app/feedback.ts).
    + await eraseAppFeedbackOf(storage, name);
}
