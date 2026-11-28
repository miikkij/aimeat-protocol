/**
 * @file src/services/app/retired-playtest-members.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The accounts the node's playtest left behind, erased at start.
 *
 *   From 2026-11-26 to 2026-11-28 a signed-in playtest scenario ran as a throwaway account the node
 *   made for the run and erased after it, and wrote each name first to a node record
 *   (`playtest.members` in the namespace `app-playtest`) so that the next run erased what a crash
 *   left. The playtest is gone (Jouni, 2026-11-28, after secaudit2026nov26), so there is no next
 *   run: this step is the one that erases what the list still names, and then removes the list.
 *
 *   ONLY ON POSITIVE EVIDENCE. An account is erased when the node's own list names it, its name has
 *   the shape the playtest gave (`playtest` and twelve hex digits) and its display name is the one
 *   the playtest wrote. Anything else in the list is left as it is and logged, and the list stays
 *   for it. A node that never ran a signed-in scenario reads one key and finds nothing.
 * @structure eraseRetiredPlaytestMembers(storage, config)
 * @usage await eraseRetiredPlaytestMembers(storage, config);   // server-bootstrap/once-only-keep-steps.ts
 * @version-history
 *   v1.0.0 — 2026-11-28 — Initial (wish-playtest-pois-noden-omasta-selaimesta).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { eraseOwner } from '../owner/erasure.js';

/** The node namespace and key the playtest listed its throwaway accounts under. */
const NS = 'app-playtest';
const MEMBERS_KEY = 'playtest.members';
/** The name and the display name the playtest gave every account it made. */
const NAME_RE = /^playtest[0-9a-f]{12}$/;
const DISPLAY_NAME = 'Playtest member';

/**
 * Erase every account the list names that the playtest made, then remove the list. Answers the
 * names erased and the entries left alone; with entries left alone the list stays.
 */
export async function eraseRetiredPlaytestMembers(
  storage: Storage, config: AimeatConfig,
): Promise<{ erased: string[]; left: string[] }> {
  const rec = await storage.getMemory(NS, MEMBERS_KEY);
  if (!rec) return { erased: [], left: [] };
  const list: unknown[] = Array.isArray(rec.value) ? rec.value : [];
  const erased: string[] = [];
  const left: string[] = [];
  for (const entry of list) {
    const name = typeof (entry as { name?: unknown })?.name === 'string' ? (entry as { name: string }).name : '';
    if (!NAME_RE.test(name)) { left.push(name || '(no name)'); continue; }
    const owner = await storage.getOwner(name);
    // Already erased by the run that made it: nothing to do for this entry.
    if (!owner) continue;
    if (owner.displayName !== DISPLAY_NAME) { left.push(name); continue; }
    await eraseOwner(storage, config.nodeId, name, config);
    erased.push(name);
  }
  if (left.length === 0) await storage.deleteMemory(NS, MEMBERS_KEY);
  if (erased.length > 0) logger.info('retired playtest: the throwaway accounts a run left were erased', { erased });
  if (left.length > 0) logger.warn('retired playtest: the list names entries that are not playtest accounts; they and the list are left as they are', { left });
  return { erased, left };
}
