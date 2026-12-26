/**
 * @file src/services/memory-versions/left-versions-once.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Once per node, after it answers requests: the earlier versions whose record is gone are
 *   removed (security review portion 59; Jouni, 2026-12-26).
 *
 *   WHY. Before 2026-12-25 a final delete of a record left its kept versions in the database, and a new
 *   record of the same key showed them as its own history. Since that day the delete takes them along.
 *
 *   WHAT GOES. The versions of a key for which the same holder has no record of any state: a live, an
 *   archived, a binned and an expired record all keep their versions. The delete itself tests it, so a
 *   record made meanwhile keeps them too. A record that moves to another holder takes its versions with it.
 *
 *   WHAT STAYS ALTHOUGH IT HAS NO RECORD. The layouts of the node's pages and of apps (keepsVersions):
 *   their restore reads the versions and needs no record, so a version can be the only copy of a layout
 *   that its person can still put back after they returned to the default one.
 *
 *   Two processes that start together: one takes the claim. A failure is logged, stops nothing, and the
 *   next start does the rest.
 * @structure LEFT_VERSIONS_KEY · LeftVersionsResult · keepsVersions() · removeLeftVersionsOnce(storage, config)
 * @usage queueAfterListen('versions without a record', () => removeLeftVersionsOnce(storage, config));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 59, decision D6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { VersionKey } from '../../storage/repositories/memory.repository.js';
import { logger } from '../../utils/logger.js';
import { APP_FILENAME_RE } from '../app/app-ref.js';
import { mosaicKey } from '../app-ui/service.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { SITE_OWNER_GAII } from '../site.js';
import { layoutKey } from '../surface-layout/keys.js';
import { SURFACE_IDS } from '../surface-layout/types.js';

/** The record under `system@<nodeId>` that says this node has run the step. */
export const LEFT_VERSIONS_KEY = 'migrations.2026-12-26.versions-without-record';

/** Keys read, and at most deleted, in one step; requests run between two. */
const PAGE = 200;

export interface LeftVersionsResult {
  /** Keys whose versions went. */
  keys: number;
  /** Versions removed. */
  removed: number;
}

const PAGE_LAYOUTS: ReadonlySet<string> = new Set(SURFACE_IDS.map(layoutKey));
const APP_LAYOUT_PREFIX = mosaicKey('');

/**
 * Whether the versions of this key can be put back without a record: a page layout of the node
 * (SurfaceLayoutService.restore) or the layout of an app file (AppUiService.restore).
 */
function keepsVersions({ ownerGaii, key }: VersionKey): boolean {
  if (ownerGaii === SITE_OWNER_GAII) return PAGE_LAYOUTS.has(key);
  return key.startsWith(APP_LAYOUT_PREFIX) && APP_FILENAME_RE.test(key.slice(APP_LAYOUT_PREFIX.length));
}

async function removeAll(storage: Storage): Promise<LeftVersionsResult> {
  const result: LeftVersionsResult = { keys: 0, removed: 0 };
  for (let after: VersionKey | undefined; ;) {
    const page = await storage.listVersionKeysWithoutRecord({ after, limit: PAGE });
    const going = page.keys.filter(k => !keepsVersions(k));
    if (going.length) {
      result.removed += await storage.deleteVersionsWithoutRecord(going);
      result.keys += going.length;
    }
    if (!page.next) return result;
    after = page.next;
    // SQLite answers in this process, so the event loop gets a turn between two pages.
    await new Promise(resolve => setImmediate(resolve));
  }
}

/** Remove the versions whose record is gone. Null when the step ran before, runs in another process, or failed. */
export async function removeLeftVersionsOnce(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>): Promise<LeftVersionsResult | null> {
  try {
    const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, LEFT_VERSIONS_KEY);
    if (!claim) return null;
    try {
      const result = await removeAll(storage);
      await claim.finish({ state: 'done', at: new Date().toISOString(), ...result });
      logger.info(`Removed ${result.removed} earlier version(s) of ${result.keys} deleted record(s)`);
      return result;
    } catch (err) {
      await claim.release();
      throw err;
    }
  } catch (err) {
    logger.error('The earlier versions of deleted records were not all removed; the next start goes on', { error: String(err) });
    return null;
  }
}
