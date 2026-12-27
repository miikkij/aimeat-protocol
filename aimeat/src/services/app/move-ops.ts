/**
 * @file src/services/app/move-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Move an app to another of its owner's apps in one call: POST
 *   /v1/apps/:owner/:filename/move { to } and aimeat_app_manage { action: "move" } both call
 *   moveAppFor(). The app's own addresses become permanent forwards (301) to the other app, and the
 *   app itself is deleted, as its owner's delete deletes it.
 *
 *   WHY. An app's address travels: links in messages, a bookmark, an icon installed on a phone's home
 *   screen. When an app is replaced by another, the old address has to keep working and the old app
 *   must not stay listed as an app. On 2026-12-16 seventeen replaced apps on one node were kept only
 *   as small forwarding pages, each a listed app with its own compliance gaps; the operator turned
 *   their addresses into forwards with the operator's subdomain tool, which an owner cannot use
 *   (wish-move-an-app-to-a-new-address-and-a-demo-server-s-privacy-lin).
 *
 *   NO NEW ADDRESS. The forward is made of the rows that already serve the app
 *   (held-app-labels.ts forwardAppLabels): an app leaves at most the addresses it had, so moving apps
 *   cannot fill the address space. An app with no address of its own is refused: there is nothing to
 *   forward, and deleting it is the owner's ordinary delete. The target must be another app of the
 *   same owner that is published here, so a forward never points off the node or at someone else.
 *
 *   WHO. The app's owner, and for an organism's app its owners and admins (the delete's own rule,
 *   organism-binding/gate.ts). A builder of another account does not move an app: no development
 *   level deletes one. Every check runs before the first write, and one owner's moves run one at a
 *   time (moveLock): two moves at once onto each other would each find its target and delete its app.
 *
 *   WHEN THE TARGET GOES LATER. Its delete holds the forwards that point at it as its own held labels
 *   (held-app-labels.ts holdForwardsTo), so a released label never receives the old address's visitors.
 *
 *   WHAT GOES WITH IT. Everything the owner's delete removes (services/app/delete-sweep.ts), the
 *   app's own data included: an app that keeps data its replacement needs moves that data first.
 * @structure moveLock · moveAppFor(storage, config, caller, ref, body) · moveLocked
 * @usage const out = await moveAppFor(storage, config, req.auth!, { owner, filename }, req.body);
 * @version-history
 *   2026-12-22 — The move lock's key is exported for the account erasure (security review portion 31).
 *   2026-12-16 — The filename rule is app-ref.ts APP_FILENAME_RE, not a copy (security review portion 23, remark 2).
 *   v1.0.0 — 2026-12-16 — Initial (wish-move-an-app-to-a-new-address-and-a-demo-server-s-privacy-lin).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName, resolveIdentity } from '../../utils/gaii.js';
import { recordAppAudit } from '../app-audit/audit.js';
import { APP_FILENAME_RE as FILENAME_RE, appNotFoundMessage, findAppFilename } from '../app-record/app-ref.js';
import { appOriginUrl } from '../app-address/urls.js';
import { deleteOwnedApp } from './lifecycle.js';
import { organismAppRefusal } from '../app-rights/organism-gate.js';
import { forwardAppLabels, ownAppLabels } from '../subdomain/held-app-labels.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome } from '../app-record/op-outcome.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';

/** How long one owner's move holds the owner's move lock at most, should a move never finish. */
const MOVE_LOCK_MS = 2 * 60 * 1000;
/** The record's key names the owner, so the account erasure deletes it (services/owner/internal/erasure-shared-records.ts). */
export const moveLockKey = (owner: string): string => `apps.move-lock.${owner}`;

/**
 * One move at a time per owner. Two moves at once onto each other (a to b and b to a) each found its
 * target still there and deleted its own app, so both apps went (change-prover, 2026-12-16). The lock
 * is one record per owner under the node's system identity, taken on its version (record-cas.ts), so
 * it holds across processes; a move that never finished frees it after MOVE_LOCK_MS.
 */
async function moveLock(storage: Storage, nodeId: string, owner: string, take: boolean): Promise<boolean> {
  let took = false;
  await updateRecord(storage, `system@${nodeId}`, moveLockKey(owner),
    v => (v && typeof v === 'object' ? v as { until?: number } : {}),
    (cur) => {
      // Set on every attempt: a retry after a lost race must not keep the first attempt's answer.
      took = false;
      if (!take) return { until: 0 };
      if ((cur.until ?? 0) > Date.now()) return UNCHANGED;
      took = true;
      return { until: Date.now() + MOVE_LOCK_MS };
    }, { tag: 'app-move-lock' });
  return took;
}

interface MoveRef { owner: string; filename: string }

/** POST .../move { to }: the app's addresses forward to the owner's app `to`, and the app is deleted. */
export async function moveAppFor(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, ref: MoveRef, body: unknown,
): Promise<AppOpOutcome> {
  if (!FILENAME_RE.test(ref.filename)) return refuse(400, 'INVALID_INPUT', 'Invalid filename.');
  const to = typeof (body as { to?: unknown } | null)?.to === 'string' ? String((body as { to: string }).to).trim() : '';
  if (!to) return refuse(400, 'INVALID_INPUT', 'to names the app the addresses forward to: another of your apps, such as family-home.');

  const callerOwner = localAccountName(caller.owner);
  const requested = ref.owner === 'me' || !ref.owner ? callerOwner : localAccountName(ref.owner);
  if (requested !== callerOwner) {
    return refuse(403, 'FORBIDDEN', 'Only the app\'s owner moves it: a move deletes the app, which no development right allows.');
  }
  if (!(await moveLock(storage, config.nodeId, callerOwner, true))) {
    return refuse(409, 'MOVE_IN_PROGRESS', 'Another move of one of your apps is running. Try again when it has finished.');
  }
  try {
    return await moveLocked(storage, config, caller, callerOwner, ref, to);
  } finally {
    await moveLock(storage, config.nodeId, callerOwner, false);
  }
}

/** The move itself, with the owner's move lock held: every check, then the writes. */
async function moveLocked(
  storage: Storage, config: AimeatConfig, caller: AppOpCaller, callerOwner: string, ref: MoveRef, to: string,
): Promise<AppOpOutcome> {
  const owner = { ownerName: callerOwner };
  const from = await findAppFilename(storage, owner, ref.filename);
  if (!from.filename) return refuse(404, 'NOT_FOUND', appNotFoundMessage(ref.filename));
  const target = await findAppFilename(storage, owner, to);
  if (!target.filename) return refuse(404, 'TARGET_NOT_FOUND', `${appNotFoundMessage(to)} The addresses forward only to another app of yours that is published here.`);
  if (target.filename === from.filename) return refuse(400, 'INVALID_INPUT', 'An app cannot forward to itself: name the app that replaces it.');
  if (!config.appHost) return refuse(409, 'NO_APP_ADDRESSES', 'This server gives apps no addresses of their own, so there is nothing to forward. Delete the app instead.');

  const principal = resolveIdentity(caller, config.nodeId);
  const ownerGhii = `${callerOwner}@${config.nodeId}`;
  const organismNo = await organismAppRefusal(storage, { ownerGhii, filename: from.filename, principal, act: 'move it' });
  if (organismNo) return refuse(organismNo.status, organismNo.code, organismNo.message);
  const fromRef = `${callerOwner}/${from.filename}`;
  if ((await ownAppLabels(storage, fromRef)).length === 0) {
    return refuse(409, 'NO_APP_ADDRESS', `${from.filename} has no address of its own to forward. Delete it instead.`);
  }

  // The writes: the address of the app that stays (made when it has none yet), the forwards, the
  // record on both apps' logs, then the owner's delete of the app that goes.
  const toUrl = await appOriginUrl(config, storage, callerOwner, target.filename);
  const { forwarded, repointed } = await forwardAppLabels(storage, fromRef, toUrl, config.appHost);
  await recordAppAudit(storage, { ownerGhii, filename: from.filename, by: principal, action: 'app.moved', detail: { to: target.filename, url: toUrl, forwarded: forwarded.join(', ') } });
  await recordAppAudit(storage, { ownerGhii, filename: target.filename, by: principal, action: 'app.moved', detail: { from: from.filename, forwarded: forwarded.join(', ') } });
  const gone = await deleteOwnedApp(storage, { ownerName: callerOwner, ownerGhii, callerGaii: principal, filename: from.filename, config });
  if ('refusal' in gone) return refuse(gone.refusal.status, gone.refusal.code, gone.refusal.message);

  return done({
    filename: from.filename,
    moved_to: target.filename,
    url: toUrl,
    forwarded: forwarded.map(label => `${label}.${config.appHost}`),
    ...(repointed.length ? { repointed: repointed.map(label => `${label}.${config.appHost}`) } : {}),
    deleted: true,
    note: `${from.filename} is deleted, and its addresses forward to ${toUrl} for good.`,
  });
}
