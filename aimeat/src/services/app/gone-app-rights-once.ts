/**
 * @file src/services/app/gone-app-rights-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The once-per-node start step that ends the rights on apps that are gone. An app deleted
 *   before the delete sweep (delete-sweep.ts, 2026-11-19), or by the number of its last version before
 *   2026-12-30, left its members, build rights, invitations, scope allowance, internet opening, sign-in
 *   grants and registered people. A later app of the same name would have them all, and its owner sees no
 *   list of them while the app is not there. The move of the registered people to their tables
 *   (services/app-parties/move-to-tables.ts) brought along the ones of deleted apps too.
 *
 *   ONLY REMOVES, AND ONLY FROM APPS THAT ARE GONE. An app with a version, with a draft or in custody
 *   keeps everything (services/app-record/app-stands.ts), and each app is asked again right before its
 *   records go. The owner's own records of a gone app stay (delete-sweep.ts removeAppRights), and so do a
 *   right on all of an owner's apps and a grant whose target is not an app file.
 *
 *   ONE EXCEPTION. An app of a name that an erased person had keeps nothing that people gave the erased person's
 *   app before the erasure (app-rename/ended-permissions.ts endPermissionsOfEarlierApp): a shared channel was open
 *   to whoever took the name and published the same file name.
 *
 *   AFTER THE MOVE. The step waits for the people to be in their tables, because the move would else bring
 *   some of a gone app's after it. While the move is not done the step is not done either.
 * @structure GONE_APP_RIGHTS_KEY · removeRightsOfGoneAppsOnce(storage, config)
 * @usage await removeRightsOfGoneAppsOnce(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.1.0 — 2027-01-02 — Also the permissions that name the app (services/app-rename/ended-permissions.ts). The key
 *     is new, so a node that ran the step before runs it once more.
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { logger } from '../../utils/logger.js';
import { APP_PARTIES_PREFIX } from '../app-parties/contract.js';
import { APP_PARTIES_MOVED_KEY } from '../app-parties/move-to-tables.js';
import { appsOnceThere, endPermissionsOfEarlierApp } from '../app-rename/ended-permissions.js';
import { appStands } from '../app-record/app-stands.js';
import { splitAppRef } from '../app-record/app-ref.js';
import { listAppRecords } from '../app-record/record-keys.js';
import { listOpenings } from '../internet-opening/opening-store.js';
import { claimOnceOnlyStep, onceOnlyStepState } from '../once-only-step.js';
import { removeAppRights } from './delete-sweep.js';
import { APP_RIGHT_RECORDS } from './internal/platform-records.js';
import { INVITE_PREFIX, NS_INVITE } from './member-invites.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const GONE_APP_RIGHTS_KEY = 'migrations.2027-01-02.rights-of-gone-apps';

const appIdOf = (value: unknown): string => String((value as { appId?: unknown } | null)?.appId ?? '');

/** Every app id (`owner/filename`) some right names, as it is written there. */
async function appsWithRights(storage: Storage, nodeId: string): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const { ns, prefix } of [...APP_RIGHT_RECORDS, { ns: NS_INVITE, prefix: INVITE_PREFIX }]) {
    for (const r of (await listAppRecords(storage, ns, prefix)).items) ids.add(appIdOf(r.value));
  }
  // An app's registration setting is in its owner's own memory; the people are in their table.
  for (const r of (await listAllMemoryPages(storage, { prefix: APP_PARTIES_PREFIX })).items) ids.add(appIdOf(r.value));
  for (const appId of Object.keys(await storage.countAppPartiesByApp())) ids.add(appId);
  for (const o of await listOpenings({ storage, config: { nodeId } })) ids.add(o.id);
  for (const g of await storage.listAppGrants()) if (!g.revoked) ids.add(g.app);
  for (const id of await appsOnceThere(storage, nodeId)) ids.add(id);
  return ids;
}

/** `owner/filename` of an app of this node, or null: a target with a colon or without a file is something else. */
function localApp(appId: string): { ownerName: string; filename: string } | null {
  const { owner, name } = splitAppRef(appId);
  return owner && name && !/[:@#]/.test(owner) && !name.includes(':') ? { ownerName: owner, filename: name } : null;
}

/** End the rights on every app that is gone, once per node. Null when the step ran before or is not its turn. */
export async function removeRightsOfGoneAppsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ apps: number } | null> {
  const system = `system@${config.nodeId}`;
  if (await onceOnlyStepState(storage, system, APP_PARTIES_MOVED_KEY) !== 'done') return null;
  const claim = await claimOnceOnlyStep(storage, system, GONE_APP_RIGHTS_KEY);
  if (!claim) return null;
  let apps = 0;
  try {
    const failed: string[] = [];
    for (const id of await appsWithRights(storage, config.nodeId)) {
      const app = localApp(id);
      if (!app) continue;
      if (await appStands(storage, app.ownerName, app.filename)) { await endPermissionsOfEarlierApp(storage, config.nodeId, id); continue; }
      const out = await removeAppRights(storage, { ...app, ownerGhii: `${app.ownerName}@${config.nodeId}` });
      if (out.failed.length) failed.push(`${id} (${out.failed.join(', ')})`);
      else apps++;
    }
    if (failed.length) throw new Error(`the rights on ${failed.length} app(s) that are gone could not be ended: ${failed.slice(0, 20).join('; ')}`);
    await claim.finish({ at: new Date().toISOString(), apps });
  } catch (err) {
    await claim.release();
    throw err;
  }
  if (apps) logger.info(`app rights: ended what ${apps} app(s) that are gone had left`);
  return { apps };
}
