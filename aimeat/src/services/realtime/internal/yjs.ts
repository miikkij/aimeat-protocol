/**
 * @file src/services/realtime/internal/yjs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a realtime room keeps of the Yjs documents its peers sync, and the shutdown
 *   write of it. A room keeps the latest update of each document so that a peer who joins later can
 *   ask for it (`requestState`). Peers name the documents, so the room keeps at most
 *   realtime.max_docs_per_room of them: a document past the limit is still relayed to the room, only
 *   its state is not kept, and its sender is told why. An anonymous echat room keeps none (the echat
 *   page never syncs a document, and its visitors have no account). At shutdown each kept document
 *   is filed under the room's creator as before, so at most that many per room, and none for an
 *   echat room, whose creator is not an account (secaudit2026oct26, yjsSnapshots:unbounded and
 *   saveAllYjsSnapshots:peer-docid-written-into-creator-namespace).
 * @structure ECHAT_ANONYMOUS_CREATOR · YJS_PEERS_TAG · keepYjsSnapshot(room, docId, update, maxDocs) ·
 *   saveYjsSnapshots(storage, config, rooms)
 * @usage
 *   if (!keepYjsSnapshot(room, msg.docId, msg.update, config.realtimeMaxDocsPerRoom)) sendError(...);
 * @version-history
 *   2026-12-22 — security review portion 32: the shutdown record says that the room's peers wrote it
 *     (tag YJS_PEERS_TAG), holds document state only and never plain words, and is not written for a
 *     creator that is gone (F-3cc4444b1f, F-00685cecac).
 *   2026-12-11 — ECHAT_ANONYMOUS_CREATOR is the creator of every echat room, also one a signed-in
 *     account opened (index-start.ts); the value is unchanged.
 *   2026-10-27 — Initial (secaudit2026oct26). saveYjsSnapshots moved from realtime-manager.ts
 *     saveAllYjsSnapshots, with the echat room left out.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localIdentityExists } from '../../account-name/local-identity.js';
import type { RealtimeRoom } from './types.js';
import { logger } from '../../../utils/logger.js';
import { errorFields } from '../../../utils/error-fields.js';

/**
 * The creator every echat room is made under (index-start.ts, the echat upgrade), whether the
 * socket that made it was signed in or anonymous: a room is shared by its name, so it names no
 * account and keeps no document state.
 */
export const ECHAT_ANONYMOUS_CREATOR = 'echat-anonymous';

/** On a stored document state: the peers of the room wrote it, which need not be the record's owner. */
export const YJS_PEERS_TAG = 'written-by-room-peers';

/** A Yjs update as the client library sends it: base64. */
const YJS_UPDATE = /^[A-Za-z0-9+/_=-]+$/;
/** A document's name: up to 200 characters in any language, with no control character and no half of a surrogate pair. */
const YJS_DOC_NAME = /^[^\p{Cc}\p{Cs}]{1,200}$/u;

/**
 * The document's name as the end of a record's key. A peer chose the name, so everything beside the
 * characters of an identifier is percent-encoded: a document named in words keeps its record, and the
 * words are not a sentence in the owner's list of keys. Null for a name no key can hold.
 */
function docKeyOf(docId: unknown): string | null {
  const name = String(docId);
  return YJS_DOC_NAME.test(name) ? name.replace(/[^\w.:@/#-]+/gu, part => encodeURIComponent(part)) : null;
}

/**
 * Keep `update` as the latest state of `docId` in `room`. False when the room already keeps
 * `maxDocs` other documents (0 is no limit); an anonymous echat room keeps nothing and answers true,
 * because there is nothing its sender should be told.
 */
export function keepYjsSnapshot(room: RealtimeRoom, docId: string, update: string, maxDocs: number): boolean {
  if (room.createdBy === ECHAT_ANONYMOUS_CREATOR) return true;
  if (typeof docId === 'object') return true;   // no name a later peer could ask for
  if (maxDocs > 0 && !room.yjsSnapshots.has(docId) && room.yjsSnapshots.size >= maxDocs) return false;
  room.yjsSnapshots.set(docId, update);
  return true;
}

/** Whether the room's creator still has a record here; an answer that cannot be read counts as yes. */
async function creatorStands(storage: Storage, config: AimeatConfig, createdBy: string): Promise<boolean> {
  try {
    return (await localIdentityExists(storage, config, createdBy)) !== false;
  } catch (err) {
    logger.warn('realtime: the creator of a room was not looked up, its documents are kept', { error: String(err) });
    return true;
  }
}

/**
 * File each room's kept documents under its creator, 7 days, as the shutdown write always did. Any
 * peer of the room may have written them, so the record says so, and only what has the form of a
 * document state is written: the owner's agents read that memory as the owner's own.
 */
export async function saveYjsSnapshots(storage: Storage, config: AimeatConfig, rooms: Iterable<RealtimeRoom>): Promise<void> {
  for (const room of rooms) {
    if (room.createdBy === ECHAT_ANONYMOUS_CREATOR || room.yjsSnapshots.size === 0) continue;
    if (!(await creatorStands(storage, config, room.createdBy))) continue;
    for (const [docId, snapshot] of room.yjsSnapshots) {
      const docKey = docKeyOf(docId);
      if (docKey === null || typeof snapshot !== 'string' || !YJS_UPDATE.test(snapshot)) {
        logger.debug('realtime: a room\'s document has no stored form, it is not kept', { roomId: room.id });
        continue;
      }
      const key = `realtime.yjs.${room.id}.${docKey}`;
      const now = new Date().toISOString();
      await storage.setMemory({
        key,
        ownerGaii: room.createdBy,
        value: snapshot,
        visibility: 'private',
        tags: ['realtime', 'yjs-snapshot', YJS_PEERS_TAG],
        ttlHours: 168, // 7 days
        version: 1,
        createdAt: now,
        updatedAt: now,
      }).catch(err => {
        logger.warn('Failed to persist Yjs snapshot', { roomId: room.id, docId, ...errorFields(err) });
      });
    }
  }
}
