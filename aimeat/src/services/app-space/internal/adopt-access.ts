/**
 * @file src/services/app-space/internal/adopt-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the adopt tool (./adopt.ts) may read and delete for the one who runs it. The app's
 *   owner in person moves every file and record of theirs. Their agent moves what it may read where
 *   it is now: app:write lets it write the app's space, and it does not open the owner's storage. The
 *   answers are the ones the stored-file and memory reads give:
 *
 *     - a public file: always, unless its classification label keeps it from an AI;
 *     - any other file: with storage:read, and only one the owner lets this agent read (its own, one
 *       at `owner`, `members` or a place it reads, one under a consent or a share), or every one with
 *       memory:read-as-owner (services/ai/read-viewer.ts aiFileRefusal);
 *     - the aimeat-assets manifest: a public record always; any other as aimeat_memory_read answers it.
 *
 *   What an agent may not read is left out with the reason and what the owner allows to change it, and
 *   the owner can always run the move in person.
 * @structure AdoptReader · adoptReaderOf(deps, caller) · copyRefusal(caller) · manifestDeleteRefusal(caller) · releaseRefusal(caller)
 * @usage const reader = adoptReaderOf(deps, caller); const { taken, left, reason } = await reader.files(rows);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 30, F-4778550c81).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, StorageFileRecord, MemoryRecord } from '../../../storage/interface.js';
import type { CallerContext } from '../../caller-context.js';
import { aiFileRefusal } from '../../ai/read-viewer.js';
import { readerForAgent } from '../../classification/reader.js';
import { storedFileShownTo } from '../../datapackage-record/source-labels.js';
import { ownerScopeViewAdmitting, readsAsOwner, READ_AS_OWNER_NOTE } from '../../owner-scope/scope-read.js';
import { serviceAsk } from '../../permission-ask.js';
import { WRITE_AS_OWNER_SCOPE } from '../../../utils/scope-coverage.js';

export interface AdoptReader {
  /** The files of these the caller may move, how many it may not, and why the last of them was refused. */
  files(rows: StorageFileRecord[]): Promise<{ taken: StorageFileRecord[]; left: number; reason: string }>;
  /** Null when the caller may read this record of the app's owner, else why not. */
  record(rec: MemoryRecord): Promise<string | null>;
}

const IN_PERSON = 'The app\'s owner can also run the move signed in, which takes every file.';

/** "needs the X permission", with the page where the owner allows it when there is one. */
function needs(caller: CallerContext, act: string, word: string): string {
  return `${act} needs the ${word} permission. ${serviceAsk(caller.principal, [word])?.text ?? 'The owner adds it to this agent on the Agents page.'}`;
}

export function adoptReaderOf(deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext): AdoptReader {
  // ./adopt.ts has already refused everybody but the owner in person and the owner's agents.
  if (caller.kind !== 'agent') {
    return { files: async rows => ({ taken: rows, left: 0, reason: '' }), record: async () => null };
  }
  const { storage, config } = deps;
  const all = readsAsOwner(caller);
  const viewer = { principal: caller.principal, owner: caller.owner, readsAll: all };
  const labels = readerForAgent(deps, caller.principal, caller.scopes);
  return {
    async files(rows) {
      const taken: StorageFileRecord[] = [];
      let reason = '';
      for (const f of rows) {
        if (f.visibility !== 'public') {
          if (!caller.has('storage:read')) { reason = `${needs(caller, 'Moving files that are not public', 'storage:read')} ${IN_PERSON}`; continue; }
          if (await aiFileRefusal(storage, config, viewer, f, { noAudit: true })) {
            reason = `The owner keeps files here from this agent. ${READ_AS_OWNER_NOTE} ${IN_PERSON}`;
            continue;
          }
        }
        if (!await storedFileShownTo(deps, labels, f.ownerGaii, f.key, f)) {
          reason = `The classification of files here keeps them from an AI. ${IN_PERSON}`;
          continue;
        }
        taken.push(f);
      }
      return { taken, left: rows.length - taken.length, reason };
    },
    async record(rec) {
      if (rec.visibility === 'public') return null;
      if (!caller.has('memory:read')) return `${needs(caller, 'Moving a manifest that is not public', 'memory:read')} ${IN_PERSON}`;
      const seen = await ownerScopeViewAdmitting(storage, [rec], caller.principal, all);
      return seen.length ? null : `The owner keeps this record from this agent. ${READ_AS_OWNER_NOTE} ${IN_PERSON}`;
    },
  };
}

/** Why this caller may not copy, or null: a copy declares its parts in the data map, which an agent writes with memory:write. */
export function copyRefusal(caller: CallerContext): string | null {
  return caller.kind === 'agent' && !caller.has('memory:write') ? needs(caller, 'Declaring the copied parts in the app\'s data map', 'memory:write') : null;
}

/**
 * Why this caller may not remove the owner's old manifest record, or null: an agent removes a record
 * under its owner's own identity with memory:delete and memory:write-as-owner, as aimeat_memory_delete
 * asks it. The record then stays; the page reads the space's copy.
 */
export function manifestDeleteRefusal(caller: CallerContext): string | null {
  if (caller.kind !== 'agent') return null;
  const word = ['memory:delete', WRITE_AS_OWNER_SCOPE].find(w => !caller.has(w));
  return word ? needs(caller, 'Removing the owner\'s old manifest record', word) : null;
}

/** Why this caller may not delete the originals, or null: an agent deletes stored files with storage:write. */
export function releaseRefusal(caller: CallerContext): string | null {
  return caller.kind === 'agent' && !caller.has('storage:write') ? needs(caller, 'Deleting the originals in the owner\'s storage', 'storage:write') : null;
}
