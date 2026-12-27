/**
 * @file src/services/publish-requests/internal/public-update-notice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner sees of a grouped request for new content of public items (kind
 *   `public-update`, public-update.ts): one item on their list and one notice with Approve and
 *   Decline, and both say how many items wait and name them. When another item joins, the same item
 *   and the same notice are rewritten with the new count and list, so the owner never gets one notice
 *   per item.
 *
 *   A leaf module: store.ts calls announcePublicUpdate when it files a request of this kind, and the
 *   filing in public-update.ts calls refreshPublicUpdateNotice; neither of them is imported here.
 * @structure announcePublicUpdate · refreshPublicUpdateNotice · publicUpdateNoticeWords
 * @usage const itemId = await announcePublicUpdate(ctx, ownerGhii, request, who, link, extraActions);
 * @version-history
 *   v1.1.0 — 2026-12-14 — The notice's Approve carries the revision of the list it shows, and a refresh
 *     writes the new revision with the new list, so an approval pressed on an older list is refused and
 *     never applies content the owner was not shown (F-d78d3d2e8f).
 *   v1.0.0 — 2026-12-13 — Initial (finding f-portionm2-public-bytes-replace).
 */
import type { Storage } from '../../../storage/interface.js';
import { addItem, patchItem } from '../../goals/open-items.js';
import { notify, type NotifAction, type NotifText } from '../../notify.js';
import { emitChange } from '../../event-bus.js';
import { listOwnerNotificationRecords } from '../../notifications/sweeps.js';
import { notifWords } from '../../notifications/recipient-words.js';
import { updateMemoryRecord, UNCHANGED } from '../../record-cas.js';
import { logger } from '../../../utils/logger.js';
import { publicUpdateListVar, publicUpdateRevision, type PublicUpdateItem } from './public-update-types.js';

/** The request fields the notice reads. */
interface Grouped { id: string; item_id: string | null; updates?: PublicUpdateItem[]; requested_by: { principal: string } }

/** The notice's words: English for the fallback and a push, and the locale key with its variables. */
export function publicUpdateNoticeWords(who: string, items: readonly PublicUpdateItem[]): { title: string; body: string; i18n: NotifText } {
  const list = publicUpdateListVar(items);
  return {
    // The count after a colon, so no language needs a plural form (locales notiftext.publish_update_request).
    title: `${who} asks to update public items: ${items.length}`,
    body: `Waiting: ${list}. Until you decide, everyone sees the versions that are public now. `
      + 'If you approve, each item that nobody changed in the meantime is updated at once. If you decline, the changes are dropped.',
    i18n: { key: 'publish_update_request', vars: { who, count: items.length, items: list } },
  };
}

/** The ref of a request's notices (store.ts uses the same one to close them). */
const refOf = (id: string) => `publish-request:${id}`;

/**
 * Put a new grouped request in front of the owner: an item on their list and a notice with Approve
 * and Decline. Answers the list item's id, which store.ts stores on the request.
 */
export async function announcePublicUpdate(
  storage: Storage, ownerGhii: string, request: Grouped, who: string, link: string, extra: NotifAction[],
): Promise<string | null> {
  const items = request.updates ?? [];
  const words = publicUpdateNoticeWords(who, items);
  const item = await addItem(storage, ownerGhii, {
    title: words.title.slice(0, 200),
    kind: 'decision',
    origin: request.requested_by.principal,
    object: { type: 'publish-request', id: request.id },
    by: 'ai',
  });
  const door = `/v1/publish-requests/${request.id}/decision`;
  await notify(storage, ownerGhii, {
    type: 'publish_request',
    title: words.title,
    body: words.body,
    link,
    i18n: words.i18n,
    ref: refOf(request.id),
    actions: [
      // The revision of the list this notice shows: the approval applies only that list (decide.ts).
      { id: 'approve', label: 'Approve all', kind: 'api', method: 'POST', endpoint: door, body: { decision: 'approve', revision: publicUpdateRevision(items) }, style: 'primary', i18n: { key: 'publish_update_request.approve' } },
      { id: 'decline', label: 'Decline all', kind: 'api', method: 'POST', endpoint: door, body: { decision: 'decline' }, style: 'default', i18n: { key: 'publish_update_request.decline' } },
      ...extra,
    ],
  });
  emitChange('open-items', ownerGhii);
  emitChange('notifications', ownerGhii);
  return item?.id ?? null;
}

/**
 * Another item joined (or replaced one): the owner's list item and the request's notice say the new
 * count and list. Best-effort: the request itself is already stored, and its list reads the truth.
 */
export async function refreshPublicUpdateNotice(storage: Storage, ownerGhii: string, request: Grouped, who: string): Promise<void> {
  const words = publicUpdateNoticeWords(who, request.updates ?? []);
  try {
    if (request.item_id) await patchItem(storage, ownerGhii, request.item_id, { title: words.title.slice(0, 200) });
    const said = await notifWords(storage, ownerGhii, words.i18n, { title: words.title, body: words.body });
    const revision = publicUpdateRevision(request.updates ?? []);
    type Stored = { ref?: string; answered?: unknown; actions?: NotifAction[] };
    for (const row of await listOwnerNotificationRecords(storage, ownerGhii)) {
      const v = row.value as Stored;
      if (v?.ref !== refOf(request.id) || v.answered) continue;
      await updateMemoryRecord(storage, ownerGhii, row.key, rec => {
        const cur = rec?.value as Stored | undefined;
        if (!rec || cur?.ref !== refOf(request.id) || cur.answered) return UNCHANGED;
        // Approve names the list the notice shows now (announcePublicUpdate).
        const actions = Array.isArray(cur.actions)
          ? cur.actions.map(a => (a.id === 'approve' && a.kind === 'api' ? { ...a, body: { ...(a.body ?? {}), revision } } : a))
          : cur.actions;
        return { value: { ...(cur as object), title: said.title, body: said.body, ...(said.i18n ? { i18n: said.i18n } : {}), ...(actions ? { actions } : {}) } };
      });
    }
    emitChange('open-items', ownerGhii);
    emitChange('notifications', ownerGhii);
  } catch (err) {
    logger.warn('Public update: the owner\'s notice could not be rewritten; the request is stored', { id: request.id, error: String(err) });
  }
}
