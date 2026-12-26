/**
 * @file src/services/app/internal/other-app-now.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether an app's name holds another app than when its publish started, for publishApp
 *   (services/app/publish.ts).
 * @structure otherAppNow(storage, a) → 'left' | 'arrived' | null
 * @usage const moved = await otherAppNow(storage, { ownerGhii, filename, appIdAtStart, firstFromDraft });
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved unchanged from publish.ts, which passed the 800-line limit.
 */
import type { Storage } from '../../../storage/interface.js';

/**
 * Whether the name holds another app than when the publish started, by the stable id, which a move takes
 * with the app; asked under the app's write lock. 'left': the app or draft it started from is gone from this
 * owner. 'arrived': one that had another owner came under a name that was free. Null for a new app, also when
 * its owner saved a draft of it meanwhile, and for a draft older than the stable ids that is still there.
 */
export async function otherAppNow(
  storage: Storage, a: { ownerGhii: string; filename: string; appIdAtStart: string | null; firstFromDraft: boolean },
): Promise<'left' | 'arrived' | null> {
  const now = (await storage.getAppIdentityByApp(a.ownerGhii, a.filename))?.appId ?? null;
  if (a.appIdAtStart) return now === a.appIdAtStart ? null : 'left';
  if (now) return (await storage.listAppFormerNames(now)).length ? 'arrived' : null;
  return a.firstFromDraft && !(await storage.getAppDraft(a.ownerGhii, a.filename)) ? 'left' : null;
}
