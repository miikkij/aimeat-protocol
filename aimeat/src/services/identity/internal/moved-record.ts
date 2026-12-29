/**
 * @file src/services/identity/internal/moved-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What of an account a home move carries, and what the new home takes of it.
 *
 *   WHAT STAYS (recordStays, fileStays), asked by the old home for every page and again when it
 *   removes what moved. A shared place's rows are filed under the person who wrote them, so the key
 *   says whose they are: `organism.*` belongs to the organism, and so does a file a workspace or an
 *   organism reads. A credential is sealed with this node's key and is of no use elsewhere. A record
 *   one service of the node keeps (a hold, a workflow run, a notice) is that service's own. None of
 *   them leaves, and none of them is removed: the person reaches them through their member account.
 *   A workflow or a data product the person made does move, and the new home saves it through the
 *   service that keeps it (moved-made.ts).
 *
 *   WHAT IS TAKEN (movedRecordRefusal, movedRecordFields), asked by the new home. The old home is
 *   another operator's server, so a record from it passes the rules of a record the person writes or
 *   imports by hand (routes/memory/bulk.ts, POST /v1/memory/import), through the same functions. A
 *   refused record is kept back at the old home and named to the person. The import's check that a
 *   referenced file exists is not asked: the files of a move come after its records.
 * @structure recordStays(key, value) · fileStays(file) · movedRecordRefusal(deps, owner, rec) · movedRecordFields(config, rec)
 * @usage const why = await movedRecordRefusal(deps, owner, { key, value, visibility, tags });
 * @version-history
 *   v1.0.3 — 2026-12-29 — A package manifest with the old pacing name moves with its account (node 5.0.0).
 *   v1.0.2 — 2026-12-26 — A listing's address that is not http or https moves with its record (security review U8).
 *   v1.0.1 — 2026-12-25 — The schema check names the namespace it writes to, whose account's own locks govern.
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
 */
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage, StorageFileRecord } from '../../../storage/interface.js';
import { MemoryWriteSchema } from '../../../models/schemas.js';
import { isServerWrittenKey } from '../../../utils/reserved-keys.js';
import { isOrganismVisibilityWord } from '../../../utils/visibility-words.js';
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { closedNodeLevel } from '../../closed-node-level.js';
import { batchKeyRefusal, restoredVisibility } from '../../memory/key-refusal.js';
import { isSecretRecordKey } from '../../secret/records.js';
import { odpsWriteRefusal } from '../../exchange/odps-write.js';
import { legacyPacingWriteRefusal } from '../../morsel/legacy-pacing-write.js';
import { knowledgeManifestWriteRefusal, knowledgeManifestAudienceRefusal } from '../../knowledge-record/manifest-write.js';
import { decisionToolRefusal } from '../../app-tools-record/decision-binding.js';
import { crewModelWriteRefusal } from '../../crews-record/llm-guard.js';
import { validateMemoryWrite } from '../../schema-validator.js';
import { isInstalledCopy, isMadeByPerson } from './moved-made.js';

/** Why something of an account does not leave with a move: a shared place's, a credential, a service's own record. */
export type StaysWhy = 'place' | 'secret' | 'service';

/** Why the record at `key` stays at the old home, or null when it moves. `value` tells a workspace's installed workflow from the person's own. */
export function recordStays(key: string, value?: unknown): StaysWhy | null {
  if (key.startsWith('organism.')) return 'place';
  if (isSecretRecordKey(key)) return 'secret';
  if (isMadeByPerson(key)) return isInstalledCopy(key, value) ? 'place' : null;
  return isServerWrittenKey(key) ? 'service' : null;
}

/** Whether a file is a shared place's: only the readers of a workspace or an organism open it. */
export const fileStays = (f: Pick<StorageFileRecord, 'visibility'>): boolean => f.visibility === 'workspace' || isOrganismVisibilityWord(f.visibility);

/** A record as the old home sent it. */
export interface MovedRecord { key: string; value: unknown; visibility?: unknown; tags?: unknown; ttl_hours?: unknown; created_at?: unknown }

/** Its tags by the rule of a memory write: the words that fit it, the others dropped. */
function tagsOf(raw: unknown): string[] {
  const word = MemoryWriteSchema.shape.tags.unwrap().element;
  return (Array.isArray(raw) ? raw : []).filter((t): t is string => word.safeParse(t).success);
}

/** Why the new home does not take this record under `owner`, or null. The person is the writer. */
export async function movedRecordRefusal(deps: { storage: Storage; config: AimeatConfig }, owner: string, rec: MovedRecord): Promise<string | null> {
  const { storage } = deps;
  const { key, value } = rec;
  // No organism of the old home is here, and one of the same id here has its own members.
  if (recordStays(key) === 'place') return 'a shared place\'s record stays with the place';
  const byKey = batchKeyRefusal(['owner'], owner, key);
  if (byKey) return byKey;
  const person = { sub: ownerGhiiOf(owner), owner: localAccountName(ownerGhiiOf(owner)) };
  const tags = tagsOf(rec.tags);
  const refused = odpsWriteRefusal(key, value, undefined, { restoring: true })
    ?? legacyPacingWriteRefusal(key, value, { restoring: true })
    ?? knowledgeManifestWriteRefusal(key, value, tags, undefined)
    ?? await knowledgeManifestAudienceRefusal(storage, key, value, tags, person, undefined, undefined, { after: movedRecordFields(deps.config, rec).visibility })
    ?? await decisionToolRefusal(storage, owner, key, value)
    ?? await crewModelWriteRefusal(storage, key, owner, value);
  if (refused) return `${refused.code}: ${refused.message}`;
  const locked = await validateMemoryWrite(key, value, storage, { restoring: true }, person, owner);
  return locked.valid ? null : `SCHEMA_VALIDATION_FAILED: the value does not fit the schema that governs ${key}`;
}

/** The fields the record is stored with: the audience of another node's group or place is private here. */
export function movedRecordFields(config: AimeatConfig, rec: MovedRecord): Pick<MemoryRecord, 'visibility' | 'tags' | 'ttlHours' | 'createdAt'> {
  const now = new Date().toISOString();
  const made = typeof rec.created_at === 'string' ? Date.parse(rec.created_at) : NaN;
  return {
    visibility: closedNodeLevel(config, restoredVisibility(rec.visibility), 'members' as const).level,
    tags: tagsOf(rec.tags),
    ttlHours: typeof rec.ttl_hours === 'number' && rec.ttl_hours > 0 ? rec.ttl_hours : null,
    createdAt: Number.isFinite(made) ? new Date(made).toISOString() : now,
  };
}
