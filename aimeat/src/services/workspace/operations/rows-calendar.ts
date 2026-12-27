/**
 * @file src/services/workspace/operations/rows-calendar.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace ROW space as a calendar feed: the rows of one row space written as RFC
 *   5545 by the same writer the records feed uses (services/calendar/calendar-feed.ts). A row is an event when
 *   its body carries the event fields of the served library aimeat-calendar (id, title, start, end,
 *   timeZone and the rest); only those fields are read from a row, so a field that sits beside them
 *   never enters the feed. A booking is such a row (services/company-public/booking.ts), which is how
 *   a company's bookings reach the owner's calendar program.
 *
 *   ONLY A ROW SPACE THE SHARE NAMES. The records feed also opens for a share of the whole workspace.
 *   A row space opens for this feed only when the share lists that space by name (meta.share.spaces)
 *   and that entry has not ended. Until this file no public route read a row at all, so a workspace
 *   shared whole must not start serving its rows because of it. The share's access mode and its feed
 *   key apply as on the records feed (routes/organisms/workspace-ops.ts), and nothing in any other
 *   format reads a row.
 * @structure SharedRowSpace · sharedRowSpace · rowSpaceIcs
 * @usage const open = await sharedRowSpace(deps, orgId, ws, space, share); if (open) … rowSpaceIcs(deps, orgId, ws, open, reader, name)
 * @version-history
 *   2026-12-27 — A share open beyond the organism writes no row of a closed account (consumer accounts phase 5).
 *   2026-12-22 — A row's label is looked up at the space's namespace (classification/row-address.ts).
 *   2026-12-13 — The space opens only for the share's own entry of that name, set to true: a space named
 *     after a key every object inherits (`constructor`) was served with no entry (security audit
 *     2026-12-13, F-2a3ddeb8d8).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-julkinen-agentti-ja-ajanvaraus).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, WorkspaceRowRecord } from '../../../storage/interface.js';
import type { ContentReader } from '../../classification/reader.js';
import { rowTarget } from '../../classification/labels.js';
import { recordsToIcs, MAX_FEED_EVENTS, type IcsFeed } from '../../calendar/calendar-feed.js';
import { isRowBackedSpace, readWorkspaceManifest } from '../../place/meta-read.js';
import { isDocPublicAt } from '../share.js';
import { withoutWithheld } from '../../../storage/withheld.js';
import type { ResolvedShare } from '../../../routes/organisms/share-types.js';

export interface SharedRowSpace {
  name: string;
  namespace: string;
  /** The share admits the organism's members only, who keep the rows of a closed account. */
  membersOnly: boolean;
}

/** The row space `space` names, when the share lists it by name and that entry is open now; else null. */
export async function sharedRowSpace(
  deps: { storage: Storage; config: AimeatConfig }, orgId: string, ws: string, space: string, share: ResolvedShare,
): Promise<SharedRowSpace | null> {
  // The share's own entry for the space, set to true: `in` also finds what every object inherits, so
  // a row space named `constructor` or `toString` was open with no entry in the share (F-2a3ddeb8d8).
  if (!Object.hasOwn(share.spaces, space) || share.spaces[space] !== true || !isDocPublicAt(share, space, '')) return null;
  const manifest = await readWorkspaceManifest(deps.storage, orgId, ws, deps.config.nodeId);
  const types = (manifest?.objectTypes ?? []) as Array<{ name?: unknown; namespace?: unknown; backing?: unknown }>;
  const type = types.find(t => t.name === space && isRowBackedSpace(t));
  return type && typeof type.namespace === 'string' ? { name: space, namespace: type.namespace, membersOnly: share.access === 'organism' } : null;
}

/** The space's rows as an ICS calendar, newest first, at most MAX_FEED_EVENTS, as far as `reader` may see them. */
export async function rowSpaceIcs(
  deps: { storage: Storage; config: AimeatConfig }, orgId: string, ws: string, space: SharedRowSpace, reader: ContentReader, calendarName?: string,
): Promise<IcsFeed> {
  const rows: WorkspaceRowRecord[] = [];
  let cursor: string | undefined;
  while (rows.length < MAX_FEED_EVENTS) {
    const page = await deps.storage.listWorkspaceRows({ organismId: orgId, wsId: ws, namespace: space.namespace, limit: 500, order: 'desc', ...(cursor ? { cursor } : {}) });
    rows.push(...(space.membersOnly ? page.rows : withoutWithheld(page.rows, r => r.createdBy)));
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  const shown = await reader.show(rows, r => rowTarget(orgId, ws, space.namespace, r.rowId));
  return recordsToIcs(shown.map(r => ({ id: r.rowId, value: r.body })), calendarName);
}
