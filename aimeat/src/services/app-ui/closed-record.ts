/**
 * @file src/services/app-ui/closed-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The visibility of the memory record that holds an app's page layout: public for an app that is
 *   open to anyone, private for a closed one, as its data map's is (services/data-map/data-map-store.ts
 *   mapIsClosed). Who reads the layout of a closed app is services/app/closed-layout.ts, which does not ask the visibility:
 *   a record that is still private after its app opened changes nothing for the app. An unlisted app's record is
 *   private too, as its map is, because a public record names the app in the public searches; the address of
 *   its layout still answers everybody who has it.
 * @structure layoutVisibility(app) · closeLayoutWithApp(storage, app)
 * @usage if (after) await closeLayoutWithApp(storage, after);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review U4, decision 8; Jouni, 2026-12-26).
 */
import type { AppRecord, Storage } from '../../storage/interface.js';
import { mapIsClosed, type AppExposure } from '../data-map/data-map-store.js';
import { emitRecordChangeAt } from '../event-bus.js';
import { UNCHANGED, updateMemoryRecord } from '../record-cas.js';
import { mosaicKey } from './keys.js';

/** Private while the app is not open to anyone. */
export const layoutVisibility = (app: AppExposure | null): 'private' | 'public' => (mapIsClosed(app) ? 'private' : 'public');

/**
 * Make the public layout record of a closed app private, with its content unchanged. Nothing for an open
 * app, or when the record is not public.
 * @returns whether the record changed
 */
export async function closeLayoutWithApp(
  storage: Storage, app: Pick<AppRecord, 'ownerGaii' | 'filename'> & AppExposure,
): Promise<boolean> {
  if (layoutVisibility(app) === 'public') return false;
  const key = mosaicKey(app.filename);
  const closed = await updateMemoryRecord(storage, app.ownerGaii, key,
    rec => (rec?.visibility === 'public' ? { visibility: 'private' } : UNCHANGED));
  if (!closed) return false;
  // Both visibilities: a page that shows the record as public hears that it is not public now.
  emitRecordChangeAt([key], 'memory', app.ownerGaii, 'public', 'private');
  return true;
}
