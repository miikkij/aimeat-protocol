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
 *   level deletes one. Every check runs before the first write.
 *
 *   WHAT GOES WITH IT. Everything the owner's delete removes (services/app/delete-sweep.ts), the
 *   app's own data included: an app that keeps data its replacement needs moves that data first.
 * @structure moveAppFor(storage, config, caller, ref, body)
 * @usage const out = await moveAppFor(storage, config, req.auth!, { owner, filename }, req.body);
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (wish-move-an-app-to-a-new-address-and-a-demo-server-s-privacy-lin).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountName, resolveIdentity } from '../../utils/gaii.js';
import { recordAppAudit } from './audit.js';
import { appNotFoundMessage, findAppFilename } from './app-ref.js';
import { appOriginUrl } from './urls.js';
import { deleteOwnedApp } from './lifecycle.js';
import { organismAppRefusal } from './organism-binding/gate.js';
import { forwardAppLabels, ownAppLabels } from '../held-app-labels.js';
import { done, refuse, type AppOpCaller, type AppOpOutcome } from './op-outcome.js';

const FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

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
