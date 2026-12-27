/**
 * @file access-facts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What decides who may open an app, read from its record: its access setting, its target
 *     and whether it asks for a code or a payment.
 * @structure appAccessOf · appNeedsCodeOrPayment · resolveAppTarget
 * @usage import { appAccessOf } from '../app-record/access-facts.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from app-access/access.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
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

/** What an owner writes, and what the settings answer carries. */
export type AppAccess = 'anyone' | 'signed-in' | 'owner' | `organism:${string}`;
