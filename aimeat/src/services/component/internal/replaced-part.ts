/**
 * @file src/services/component/internal/replaced-part.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the installed version of a part gives to the version that replaces it: the settings its
 *   owner made on it since the install, which the package does not state. A package update deletes the part
 *   and registers the new version (replace-part.ts), so they are read before the delete, and the
 *   registration (registrar.ts) stores the new version with them, as a redeploy in place keeps them.
 *
 *   A record of a memory or translation part has one level that the package states and its owner may change.
 *   The owner's level stays when it is narrower than the one the new version asks and is another one than
 *   the installed version asked. A record left at the package's level follows the package.
 * @structure ReplacedPart · RecordLevel · recordsClosedByOwner(storage, part) · recordLevel(closed, asked) ·
 *   switchedOff(replaced)
 * @usage
 *   const closedRecords = await recordsClosedByOwner(storage, { type, registeredAs, ownerGhii, installedContent });
 *   await storage.setMemory({ ...record, ...recordLevel(closedRecords.get(key), 'public') });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import type { AppRecord, CsmRecord, ExtensionRecord, MemoryRecord, PackageComponentType, Storage } from '../../../storage/interface.js';
import { STORED_VISIBILITY_WORDS } from '../../../utils/visibility-words.js';
import { memoryComponentEntries } from '../../component-memory/package-memory-component.js';
import { heldCodeRequest } from '../../extension/code-hold.js';

/** Who may read a record, in the fields that say it. */
export type RecordLevel = Pick<MemoryRecord, 'visibility' | 'groupId' | 'workspaceRef'>;

export interface ReplacedPart {
  /** The app's live row: publishApp takes from it what a republish keeps (app/publish-carry.ts). */
  app?: AppRecord;
  extension?: ExtensionRecord;
  csm?: Pick<CsmRecord, 'visibility'>;
  /** The records its owner closed, by key. */
  closedRecords?: ReadonlyMap<string, RecordLevel>;
}

/** The position of a level in the order of the stored words; an organism's members are between a workspace's and everybody signed in. */
function reach(visibility: string): number {
  return visibility.startsWith('organism:') ? STORED_VISIBILITY_WORDS.indexOf('workspace') + 0.5 : (STORED_VISIBILITY_WORDS as readonly string[]).indexOf(visibility);
}

/** The records of a memory or translation part at another level than the installed version asked; without that version, every one. */
export async function recordsClosedByOwner(
  storage: Storage, part: { type: PackageComponentType; registeredAs: string; ownerGhii: string; installedContent?: string },
): Promise<Map<string, RecordLevel>> {
  const { type, registeredAs, ownerGhii, installedContent } = part;
  const asked = new Map<string, string>();
  let keys: unknown[] = [];
  if (type === 'translation') {
    keys = [`i18n.${registeredAs}`];
    asked.set(`i18n.${registeredAs}`, 'public');
  } else if (type === 'memory') {
    const named: unknown = (await storage.getMemory(ownerGhii, `_pkg:${registeredAs}`))?.value;
    keys = Array.isArray(named) ? named : [];
    if (installedContent !== undefined) for (const e of memoryComponentEntries(installedContent, registeredAs)) asked.set(e.key, e.visibility ?? 'private');
  }
  const out = new Map<string, RecordLevel>();
  for (const key of keys) {
    if (typeof key !== 'string') continue;
    const now = await storage.getMemory(ownerGhii, key);
    if (now && now.visibility !== asked.get(key)) out.set(key, { visibility: now.visibility, groupId: now.groupId, workspaceRef: now.workspaceRef });
  }
  return out;
}

/** The level a new version's record is stored at: `closed` when it is narrower than what the version asks. */
export function recordLevel(closed: RecordLevel | undefined, asked: MemoryRecord['visibility']): RecordLevel {
  return closed && reach(closed.visibility) < reach(asked) ? closed : { visibility: asked };
}

/** An extension its owner switched off stays off; one that waits for the operator to allow its code is decided by the installing account's right. */
export function switchedOff(replaced: ExtensionRecord | undefined): boolean {
  return replaced?.status === 'inactive' && heldCodeRequest(replaced.config) === null;
}
