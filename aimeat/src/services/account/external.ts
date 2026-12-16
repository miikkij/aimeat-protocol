/**
 * @file src/services/account/external.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An outsider's account on a company node (federation phase D.1, decisions P25 and P26;
 *   design Development doc-mxqhbmxbvjru). An email invitation may say that the person it brings in is an
 *   outsider for a number of days. The account accepted from it is then marked here with the day it ends:
 *   the outsider lists only the organisms they are a member of (services/organism-read/list.ts), makes no
 *   organism of their own (services/organism/lifecycle.ts), and the node's hourly round closes the account
 *   on that day with the ordinary deactivation, so what they wrote stays in the workspaces.
 *
 *   WHERE. One record per account under a system identity the account itself cannot write
 *   (EXTERNAL_GAII, `external.<owner>`), so an outsider cannot lift their own mark.
 * @structure EXTERNAL_GAII · ExternalMark · markExternal() · externalMarkOf() · isExternalAccount()
 *   (the closing round is external-round.ts, apart so that a reader of the mark imports no lifecycle)
 * @usage
 *   await markExternal(storage, owner, { days: 30, organismId });
 *   if (await isExternalAccount(storage, owner)) ...
 * @version-history
 *   v1.1.0 — 2026-12-16 — forgetExternalMark for the erasure, and closedAt, so an account the operator
 *     opens again is not closed again by the next round (change-prover run on federation phase D).
 *   v1.0.0 — 2026-12-16 — Initial (federation phase D.1).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord } from '../record-cas.js';

/** The system identity the outsider marks are kept under; no account can write it. */
export const EXTERNAL_GAII = '__external_accounts__';

/**
 * `closedAt`: when the round closed the account. The round passes a closed mark, so an account the
 * operator opens again stays open until a later invitation lengthens the mark (markExternal clears it).
 */
export interface ExternalMark { until: string; organisms: string[]; at: string; closedAt?: string }

const keyOf = (owner: string) => `external.${owner}`;

/** Mark `owner` an outsider until `days` from now, for `organismId`; a later invitation can only lengthen it. */
export async function markExternal(storage: Storage, owner: string, input: { days: number; organismId: string | null }): Promise<ExternalMark> {
  const until = new Date(Date.now() + Math.max(1, Math.min(365, input.days)) * 86_400_000).toISOString();
  return updateRecord<ExternalMark | null>(storage, EXTERNAL_GAII, keyOf(owner), v => v as ExternalMark | null, cur => ({
    until: cur && cur.until > until ? cur.until : until,
    organisms: [...new Set([...(cur?.organisms ?? []), ...(input.organismId ? [input.organismId] : [])])],
    at: new Date().toISOString(),
    // A later end than the one the round closed opens a new period; an earlier one keeps it closed.
    ...(cur?.closedAt && !(until > cur.until) ? { closedAt: cur.closedAt } : {}),
  }), { tag: 'external-account' }) as Promise<ExternalMark>;
}

/** Record that the round closed `owner`'s account. */
export async function markExternalClosed(storage: Storage, owner: string): Promise<void> {
  await updateRecord<ExternalMark | null>(storage, EXTERNAL_GAII, keyOf(owner), v => v as ExternalMark | null,
    cur => (cur ? { ...cur, closedAt: new Date().toISOString() } : null), { tag: 'external-account' });
}

/** Remove `owner`'s mark when the account is erased: the name is free for a new person. True when one was there. */
export async function forgetExternalMark(storage: Storage, owner: string): Promise<boolean> {
  if (!await storage.getMemory(EXTERNAL_GAII, keyOf(owner))) return false;
  await storage.deleteMemory(EXTERNAL_GAII, keyOf(owner));
  return true;
}

/** The outsider mark of `owner`, or null for anyone else. */
export async function externalMarkOf(storage: Storage, owner: string): Promise<ExternalMark | null> {
  const v = (await storage.getMemory(EXTERNAL_GAII, keyOf(owner)))?.value as ExternalMark | null | undefined;
  return v && typeof v.until === 'string' ? v : null;
}

/** True for an account an invitation brought in as an outsider. */
export async function isExternalAccount(storage: Storage, owner: string): Promise<boolean> {
  return !!(await externalMarkOf(storage, owner));
}
