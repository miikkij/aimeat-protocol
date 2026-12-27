/**
 * @file src/services/ai/provenance-attach.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Attaching a declared provenance record to one of the caller's own memory keys
 *   (`attachToMemoryKey` of POST /v1/provenance).
 *
 *   An attach changes a memory record: the page and every read of that key then say what the record
 *   says. So a caller that is not the owner in person is held to what an ordinary write of the same
 *   key is held to, in the same order (services/memory-patch/patch.ts): an ecosystem app's data
 *   areas, a key the node writes itself, the keys an app never writes, a record that holds a
 *   credential, the organism's rule and the archive. And its statement must be about what the key
 *   holds: an app that states a hash of other bytes would put another text's record on this one. The
 *   owner in person may state anything about their own content, as on every other write.
 * @structure attachKeyRefusal() · statesStoredContent() · attachRecordToKey()
 * @usage
 *   const refused = await attachKeyRefusal({ storage, config }, caller, record);
 *   const landed = await attachRecordToKey(storage, caller, key, row, input.content);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, from routes/ai-provenance.ts, with the key gates and the content check
 *     (security review portion 38, F-b4d869dc8a).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { ecoMayWriteKey } from '../ecosystem-record/access.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { isKeyArchived } from '../archive-record/state.js';
import { isSecretRecordKey, secretRecordWriteRefusal } from '../secret/records.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { canonicalJson, documentContentBytes, memoryContentHashes } from '../../utils/memory-content.js';
import { appMayWriteKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { isAnonymousGaii } from '../../utils/visibility-words.js';
import { logger } from '../../utils/logger.js';
import { contentHashOf } from '../ai-provenance/provenance.js';
import { namesOtherContent } from '../ai-provenance/provenance-rights.js';

/** How many times an attach reads the record again after another write of it. */
const ATTACH_ATTEMPTS = 10;

export interface AttachRefusal { status: number; code: string; message: string; details?: unknown }

/** May this caller change the memory record it asks to attach to? Null: yes. The owner in person always may. */
export async function attachKeyRefusal(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, existing: MemoryRecord,
): Promise<AttachRefusal | null> {
  if (caller.inPerson) return null;
  const { storage, config } = deps;
  const key = existing.key;
  const refuse = (status: number, r: { code: string; message: string; details?: unknown }): AttachRefusal => ({ ...r, status });

  if (caller.roles.includes('ecosystem') && !(await ecoMayWriteKey(storage, caller.principal, key))) {
    return refuse(403, { code: 'DATA_AREA_DENIED', message: `Write to "${key}" is not permitted by this app's data-area allowlist` });
  }
  if (isServerWrittenKey(key)) return refuse(403, serverWrittenKeyRefusal(key));
  const misaddressed = agentKeyRefusal(key);
  if (misaddressed) return refuse(400, misaddressed);
  if (!appMayWriteKey([...caller.roles], key)) return refuse(403, { code: 'RESERVED_KEY', message: reservedKeyRefusalText(key) });
  if (isSecretRecordKey(key)) return refuse(403, { code: 'SECRET_RECORD', message: secretRecordWriteRefusal(key).message });
  if (isAnonymousGaii(caller.principal) && !key.startsWith('anonymous.')) {
    return refuse(403, { code: 'FORBIDDEN', message: 'Anonymous agents can only write to keys prefixed with "anonymous."' });
  }
  if (key.startsWith('organism.')) {
    const held = await checkOrganismNamespaceAccess({ storage, config }, {
      principal: caller.principal, owner: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes],
    }, key, 'write', { after: existing.value }, { act: 'auto' });
    if (held) return refuse(held.status, held);
    const guard = await isKeyArchived(storage, key);
    if (guard.archived) return refuse(409, { code: 'ARCHIVED', message: `This ${guard.level} is archived (read-only). Unarchive it before writing.` });
  }
  if (existing.archived) return refuse(409, { code: 'ARCHIVED', message: 'This record is archived (read-only). Unarchive it before writing.' });
  return null;
}

/**
 * Is the stated content (the text, or its hash) the value stored under the key? A structured value is
 * compared as data, because the order of its keys is not kept by every store, and a document by the
 * text its readers are served (utils/memory-content.ts).
 */
export function statesStoredContent(value: unknown, contentHash: string | null | undefined, content?: string): boolean {
  if (!namesOtherContent(contentHash, [...memoryContentHashes(value), contentHashOf(documentContentBytes(value))])) return true;
  if (content === undefined || typeof value === 'string') return false;
  let stated: unknown;
  try {
    stated = JSON.parse(content);
  } catch {
    // The parser's own message quotes the text, so only its length is logged.
    logger.debug('[ai-provenance] the stated text is not JSON, so it is not the structured value under the key', { length: content.length });
  }
  return stated !== undefined && canonicalJson(stated) === canonicalJson(value);
}

/**
 * Put the record's id on the memory record, on the version that was read: a value written to the key
 * meanwhile is read again and kept, and only the id is added to it. For a caller that is not the owner
 * in person the statement is held to each value read, so it never lands on content it is not about.
 */
export async function attachRecordToKey(
  storage: Storage, caller: CallerContext, key: string,
  row: { id: string; contentHash: string | null }, content?: string,
): Promise<AttachRefusal | null> {
  for (let attempt = 0; attempt < ATTACH_ATTEMPTS; attempt++) {
    const existing = await storage.getMemory(caller.principal, key);
    if (!existing) return { status: 404, code: 'NOT_FOUND', message: `No memory record "${key}" in your namespace.` };
    if (!caller.inPerson && !statesStoredContent(existing.value, row.contentHash, content)) {
      return {
        status: 400, code: 'PROVENANCE_HASH_MISMATCH',
        message: `The statement is about other content than "${key}" holds now. Send that record's own value as content `
          + '(or its hash), or declare without attachToMemoryKey.',
      };
    }
    const attached = { ...existing, key, aiProvenanceId: row.id, updatedAt: new Date().toISOString() };
    if (await storage.setMemoryIfVersion(attached, existing.version)) return null;
  }
  return { status: 409, code: 'VERSION_CONFLICT', message: `"${key}" is being written at the same time. Nothing was attached. Try again.` };
}
