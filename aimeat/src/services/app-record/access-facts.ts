/**
 * @file access-facts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What decides who may open an app, read from its record: its access setting, its target
 *     whether it asks for a code or a payment, and whether only its owner's closed account hides it.
 * @structure appAccessOf · appNeedsCodeOrPayment · resolveAppTarget · hiddenByClosureOnly · keptByOrganism
 * @usage import { appAccessOf } from '../app-record/access-facts.js';
 * @version-history
 *   2026-12-28 — keptByOrganism (security review portion 85, C-4).
 *   2026-12-28 — hiddenByClosureOnly moved here unchanged from app/bought-app.ts, so the internet openings
 *     ask it too (security review portion 85, B-1).
 *   v1.0.0 — 2026-12-27 — Moved from app-access/access.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { appKeptFor, targetWithheld } from '../../storage/withheld-state.js';
import { appIsPaced } from './pacing.js';
import { parseAudience } from '../audience.js';
import { localAccountName } from '../../utils/gaii.js';

/** The app's own setting, as the owner sees it. */
export function appAccessOf(app: Pick<AppRecord, 'access'> | null | undefined): AppAccess {
  const v = app?.access;
  if (v === 'signed-in' || v === 'owner') return v;
  if (typeof v === 'string' && parseAudience(v)?.level === 'organism') return v as AppAccess;
  return 'anyone';
}

/** True when the app needs a code or a payment before it is served (what a custom address may not hold). */
export function appNeedsCodeOrPayment(config: AimeatConfig, app: Pick<AppRecord, 'accessCode' | 'manifest'>): boolean {
  return !!app.accessCode || appIsPaced(config, app.manifest);
}

/** Resolve an "owner/filename" app target to its latest published record. */
export async function resolveAppTarget(storage: Storage, target: string): Promise<AppRecord | null> {
  const slash = target.indexOf('/');
  if (slash <= 0 || slash === target.length - 1) return null;
  const owner = target.slice(0, slash);
  const filename = target.slice(slash + 1);
  let app = await storage.getAppByOwnerName(owner, filename);
  // Backward-compat: target may carry the full GHII as the owner segment
  const bare = localAccountName(owner);
  if (!app && bare !== owner) {
    app = await storage.getAppByOwnerName(bare, filename);
  }
  return app;
}

/** The fields of an app row that say whether its owner's closed account hides it. */
export type HiddenApp = Pick<AppRecord, 'ownerName' | 'filename'> & Partial<Pick<AppRecord, 'withheld'>>;

/** Is the app hidden for no other reason than its owner's closed account? `withheld` is only on a row whose hide is not stored. */
export function hiddenByClosureOnly(app: HiddenApp): boolean {
  return app.withheld === true && !targetWithheld('app', `${app.ownerName}/${app.filename}`);
}

/**
 * Does one organism keep this hidden app? True for an app opened to an organism that nothing but its owner's
 * closed account hides. Its members go on using it; who is one is for the app's sign-in gate (its audience,
 * mayOpenApp) or access.ts keptForCaller to say, and a caller of this function asks one of them.
 */
export function keptByOrganism(app: HiddenApp & Pick<AppRecord, 'access'>): boolean {
  return app.withheld === true && appKeptFor(app) !== undefined;
}

/** What an owner writes, and what the settings answer carries. */
export type AppAccess = 'anyone' | 'signed-in' | 'owner' | `organism:${string}`;
