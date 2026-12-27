/**
 * @file src/services/app/publish-carry.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a new version of an app keeps from the app as it is, in one list for every code
 *   path that stores a version on top of a live one: publishApp (and the rollback and the draft
 *   publish, which run through it) and the backup restore that appends versions.
 *
 *   TWO KINDS OF STATE. The columns (the operator's hide and search block, and the exposure: access
 *   code, listing, who may open it, forking) are set by their own routes on every version row; the
 *   owner's manifest settings (search switch, marks, the named reviewer, legal pages, protection,
 *   about, the screenshot and tour switches) are written by updateAppMeta on the latest row. Neither
 *   is stated by a publish, so a new version takes both from the row it stacks on.
 *
 *   READ AT THE WRITE. A publish reads the live row long before it stores (the artifact checks,
 *   provenance and the data map run in between). A setting changed in that time is on the live row
 *   and not on the copy the publish read, so publishApp reads the row again inside its transaction
 *   and takes these fields from that read (carriedExposure, carriedOwnerManifest): a change made
 *   meanwhile is kept, and what the publish itself changed (an explicit access code) still wins.
 * @structure carriedState · carriedExposure · carriedOwnerManifest
 * @usage
 *   const latest = await storage.getApp(ownerGhii, filename);
 *   createApp({ ...carriedOperatorState(latest), ...carriedExposure(gated, live, latest), ... });
 * @version-history
 *   2026-12-27 — The mark that holds an app to the data model rule (dataModelOwed) is carried.
 *   2026-12-17 — Initial: carriedState moved here from services/apps-backup/import.ts so publishApp
 *     carries the operator's search block too (F-40d0b32454, coherence C3); carriedExposure and
 *     carriedOwnerManifest take a setting changed while a publish ran (F-34f87f51fd, remark 9).
 */
import type { AppManifest, AppRecord } from '../../storage/interface.js';
import type { PublishExposure } from './publish-exposure.js';

/** The operator's columns: the hide and the search block, with who set them, when and why. */
export function carriedOperatorState(live: AppRecord | null | undefined): Partial<AppRecord> {
  return {
    // Not the hide a closed account or an upheld report gives the row as it is read (AppRecord.withheld):
    // stored, it would outlive the closing or the decision.
    operatorHidden: !!live?.operatorHidden && !live.withheld,
    operatorHiddenBy: live?.operatorHiddenBy,
    operatorHiddenAt: live?.operatorHiddenAt,
    operatorHideReason: live?.operatorHideReason,
    operatorSeoBlocked: !!live?.operatorSeoBlocked,
    operatorSeoBlockedBy: live?.operatorSeoBlockedBy,
    operatorSeoBlockedAt: live?.operatorSeoBlockedAt,
    operatorSeoBlockReason: live?.operatorSeoBlockReason,
  };
}

/** The exposure columns of a row, in the shape a publish stores them. */
function exposureOf(row: AppRecord): PublishExposure {
  return {
    parked: !!row.parked,
    community: !!row.parked && !!row.community,
    forkable: !!row.forkable,
    accessCode: row.accessCode ?? undefined,
    access: row.access ?? undefined,
  };
}

/** The moderation and exposure columns a new version of `live` keeps. */
export function carriedState(live: AppRecord): Partial<AppRecord> {
  return { ...exposureOf(live), ...carriedOperatorState(live) };
}

/**
 * The exposure a republish stores. `wanted` is what the publish decided from `before` (the row it read
 * first); `latest` is the row read again at the write. A field the publish left as it was takes the
 * latest value, so an access code, listing, audience or fork switch the owner set meanwhile stays; a
 * field the publish changed (an explicit access code) keeps the publish's value.
 */
export function carriedExposure(wanted: PublishExposure, before: AppRecord, latest: AppRecord): PublishExposure {
  const was = exposureOf(before);
  const now = exposureOf(latest);
  const pick = <K extends keyof PublishExposure>(k: K): PublishExposure[K] => (wanted[k] === was[k] ? now[k] : wanted[k]);
  // The listing is one choice in two columns: taken together, from whichever side changed it.
  const listingKept = wanted.parked === was.parked && wanted.community === was.community;
  return {
    parked: listingKept ? now.parked : wanted.parked,
    community: listingKept ? now.community : wanted.community,
    forkable: pick('forkable'),
    accessCode: pick('accessCode'),
    access: pick('access'),
  };
}

/**
 * The owner's manifest settings a new version keeps from the latest row (`from`): fields no publish
 * route states, which updateAppMeta writes. `requestedProtection` is the publish's own protection, which
 * wins when it states one. Sets each field on `manifest` and takes off the ones `from` no longer has.
 */
export function carriedOwnerManifest(manifest: AppManifest, from: AppManifest | undefined, requestedProtection?: AppManifest['protection']): void {
  // Search visibility: a PATCH-only field, and the operator's approval in review mode with it (what
  // they approved is the app under this name and description, not one build). The operator's own
  // block is a column, carried by carriedOperatorState.
  setOrDrop(manifest, 'seo', from?.seo);
  // The owner's chrome switches and the named reviewer: withdrawing the reviewer is the person's
  // explicit act, never a side effect of shipping.
  setOrDrop(manifest, 'marks', from?.marks);
  setOrDrop(manifest, 'authorship', from?.authorship);
  setOrDrop(manifest, 'authorshipLog', from?.authorshipLog?.length ? from.authorshipLog : undefined);
  // The app's legal pages are the owner's standing statements about the app, not about one build.
  setOrDrop(manifest, 'legal', from?.legal);
  const protection = requestedProtection ?? from?.protection;
  setOrDrop(manifest, 'protection', protection && Object.values(protection).some(Boolean) ? protection : undefined);
  // The screenshot shown to everyone and the tour's invitation switch: settings, stored only when on.
  setOrDrop(manifest, 'screenshotPublic', from?.screenshotPublic ? true : undefined);
  setOrDrop(manifest, 'tourInviteOff', from?.tourInviteOff ? true : undefined);
  // The owner's text about the app (TARGET-093): a new build does not unsay it.
  setOrDrop(manifest, 'about', from?.about);
  // Whether the app was new when the data model rule came: a fact of its first publish.
  setOrDrop(manifest, 'dataModelOwed', from?.dataModelOwed ? true : undefined);
}

function setOrDrop<K extends keyof AppManifest>(manifest: AppManifest, key: K, value: AppManifest[K] | undefined): void {
  if (value === undefined || value === null) delete manifest[key];
  else manifest[key] = value;
}
