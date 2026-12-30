/**
 * @file src/services/ai-inputs/inputs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one loader of stored content a model is about to read (TARGET-082, spec §13.2
 *   group 4): the records a prompt_key or input_keys name, and the files a call names by storage key.
 *   It reads them, masks a credential record (secret-records.ts, through presentMemories), and asks
 *   the classification component's useForAi before anything is handed back, so the refusal comes
 *   before the model is called.
 *
 *   The AI job, the scheduled AI job and the workflow AI step each assembled their prompt from keys
 *   with a copy of the same read; they read here now and keep only their own wording around the
 *   values. The scheduled job's copy had no credential mask.
 *
 *   WHO MAY READ WHAT, WHEN A VIEWER IS GIVEN (services/ai/read-viewer.ts). A key without a namespace
 *   is read across the owner scope, which is the owner's own reach. A caller that knows who the model
 *   reads FOR passes that viewer: a same-owner record or file it may not see is refused with
 *   READ_AS_OWNER_NOTE before any model is called, rather than left out silently, so the model does
 *   not invent it and the agent knows what to ask its owner for. A caller that passes no viewer reads
 *   as before (the node's own unattended work, the workflow ai step with its own save-time check, a
 *   decide run).
 *   WHAT IS HELD STAYS BACK. A workspace record held for its content risk marks is not given to a model, as
 *   an AI of the same person does not get it over an endpoint (services/content/risk-titles.ts heldRecords).
 *   It comes back with `held` and no value: a caller that lists inputs says it was left out
 *   (HELD_LEFT_OUT), and one that cannot go on without it ends with AiInputHeldError.
 * @structure AiInputRecord · HELD_LEFT_OUT · AiInputHeldError · AiFileDeps · AiFileSource · aiFileDeps() · readAiRecords() · readAiFile()
 * @usage
 *   const recs = await readAiRecords(deps, reader, ownerGhii, [{ key }], { capability: 'text' }, viewer);
 *   const file = await readAiFile({ storage, config }, reader, ownerGhii, key, { capability: 'text' });
 * @version-history
 *   v1.8.1 -- 2026-12-30 -- A record or file that only memory:read-as-owner opened to an agent leaves the
 *     owner's feed line of an act done without asking (ai/read-viewer.ts noteRecordsReadAsOwner).
 *   v1.8.0 -- 2026-12-28 -- `use` takes `models`, the models that may answer the call, so a rule that depends on the
 *     model lets the content go to those it names. A named record or file that a rule about the reading AI
 *     leaves out refuses the call with that reason; it read as "there is nothing" (security review portion 89).
 *   v1.7.1 -- 2026-12-24 -- What a viewer that reads as the owner gives a model is noted for the person's feed
 *     line on an operator service's reads (operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-24 -- A viewer that lacks memory:read (an app grant) is refused the record it names, unless the record
 *     is public or the same app wrote it (security review portion 33, F-a2e515a103).
 *   v1.7.0 -- 2026-12-24 -- A record held for its content risk marks is left out and says so.
 *   v1.6.0 -- 2026-12-23 -- readAiFile takes `firstBytes`: a caller that quotes only the start of a text file
 *     loads only that (security review portion 42, F-959638f7da).
 *   v1.5.0 -- 2026-12-22 -- A viewer that lacks storage:read (an app grant) is refused the file it names, unless
 *     the same app made it (security review portion 33, F-c06a8d99f2).
 *   v1.4.0 -- 2026-11-21 -- readAiRecords sends each value through the reader's protect(): a regulated
 *     data domain in protect mode reaches the model with its identifying details replaced (feature
 *     audit item 1.3). A file is not protected, so readAiFile refuses such a file instead.
 *   v1.3.0 -- 2026-11-08 -- readAiFile takes { storage, config } and asks the labels a data package version
 *     keeps of a package file, as GET /v1/pub does: a reader outside one reads it as absent
 *     (datapackage-record/source-labels.ts storedFileShownTo; secaudit2026nov08b round 15b). A bare storage, as the
 *     callers' unit tests pass it, reads as before.
 *   v1.2.1 -- 2026-11-05 -- Moved unchanged from src/services/ai-inputs.ts to src/services/ai-inputs/inputs.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.2.0 -- 2026-10-22 -- An optional viewer: a record or a file the owner or a sibling agent keeps
 *     private is refused with READ_AS_OWNER_NOTE to a viewer that does not read as the owner, and a
 *     hidden owner copy that shadows the viewer's own record of the same key gives way to the viewer's
 *     own, as GET /v1/memory/:key?owner_scope=true reads it (secaudit 2026-10, r49 and v75). No viewer
 *     reads as before.
 *   v1.0.1 — 2026-10-05 — The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. Initial.
 */
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { getOwnerScopeMemory } from '../owner-scope/memory.js';
import { localAccountName } from '../../utils/gaii.js';
import { presentMemories } from '../classification/present-memory.js';
import { ClassificationError, memoryTarget, fileTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import { visibleToSameOwnerReader } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import { aiFileRefusal, fileWordError, hiddenRecordError, noteFileReadAsOwner, noteRecordsReadAsOwner, recordWordError, AiInputHiddenError, type AiReadViewer } from '../ai/read-viewer.js';
import { storedFileShownTo } from '../datapackage-record/source-labels.js';
import { heldRecords } from '../content/risk-titles.js';
import { ownerGhiiOf } from '../../utils/gaii.js';

/** One named input: its key, and the value a model may read, or undefined when there is none. */
export interface AiInputRecord {
  key: string;
  value: unknown | undefined;
  /** The record is there and is held for its content risk marks, so `value` is undefined. */
  held?: true;
}

/** What a prompt says in the place of a held record's words. */
export const HELD_LEFT_OUT = '(left out: this record is held for its content risk marks — do not invent its contents)';

/** A held record that a run cannot go on without: its prompt, its input, the list it works through. */
export class AiInputHeldError extends Error {
  readonly code = 'CONTENT_HELD';
  readonly status = 409;
  constructor(key: string) {
    super(`"${key}" is held for its content risk marks, so its words do not go to an AI. Whoever runs its workspace releases it (aimeat_content_risk { action: "release" }); then run this again.`);
  }
}

/** What the call is, and the models that may answer it (ai/call-models.ts modelsOfAiCall). */
export interface AiInputUse { capability: string; models?: ModelsOfCall }

/** The refusal of a named input that a rule about the reading AI leaves out of this run. */
function keptInputError(reader: ContentReader, target: ReturnType<typeof memoryTarget>, name: string): ClassificationError | null {
  const why = reader.keptFromRun?.(target);
  return why ? new ClassificationError('CLASSIFIED', 403, `"${name}" may not be read by the AI that this call runs for, so the model was not asked. ${why}`) : null;
}

/**
 * Read the records a model will be given, in the order asked. A key without `namespace` is read the
 * way the owner's own tools read one, across the owner scope (the owner and their agents); a key
 * with one is read there, and the caller has already made sure it is the owner's own. With a
 * `viewer` that does not read as the owner, a record it may not see is refused (AiInputHiddenError)
 * before anything is returned; when such a record only shadowed the viewer's own record of the same
 * key, the viewer's own is read. A record held from the AIs of the person the model runs for comes back
 * as `held`, whoever asked: the reader here is a model, also when the person pressed the button.
 */
export async function readAiRecords(
  deps: { storage: Storage; config: AimeatConfig },
  reader: ContentReader,
  ownerGhii: string,
  keys: ReadonlyArray<{ key: string; namespace?: string }>,
  use: AiInputUse,
  viewer?: AiReadViewer,
): Promise<AiInputRecord[]> {
  const { storage, config } = deps;
  const ownerName = localAccountName(ownerGhii);
  const found = await Promise.all(keys.map(k => k.namespace
    ? storage.getMemory(k.namespace, k.key)
    : getOwnerScopeMemory(storage, config.nodeId, ownerName, k.key)));
  // The permission the memory route asks before its reach applies (services/ai/use-reach.ts).
  for (let i = 0; viewer?.lacks?.record && i < found.length; i++) {
    const missing = await recordWordError(deps, viewer, keys[i].key, found[i]);
    if (missing) throw missing;
  }
  if (viewer && !viewer.readsAll) {
    for (let i = 0; i < found.length; i++) {
      const rec = found[i];
      if (!rec || visibleToSameOwnerReader(rec, viewer.principal)) continue;
      const own = keys[i].namespace ? null : await storage.getMemory(viewer.principal, keys[i].key);
      if (!own) throw hiddenRecordError(keys[i].key, viewer);
      found[i] = own;
    }
  }
  const present = found.filter((r): r is NonNullable<typeof r> => !!r);
  // Refused before anything is returned, so no model is called with content it may not read. The
  // values go through protect(), so a regulated domain in protect mode is sent with its details
  // replaced rather than refused (classification/regulated-gate.ts).
  const held = await heldRecords(deps, { principal: reader.principal || ownerGhii, ownerGhii: ownerGhiiOf(ownerGhii), inPerson: false }, present);
  const given = present.filter(r => !held.has(r));
  const aiUse = await reader.useForAi(given.map(r => memoryTarget(r.ownerGaii, r.key)), { ...use, redacts: true });
  const shown = await presentMemories(reader, given);
  for (const r of shown.length < given.length ? given : []) {
    const kept = shown.some(s => s.ownerGaii === r.ownerGaii && s.key === r.key) ? null : keptInputError(reader, memoryTarget(r.ownerGaii, r.key), r.key);
    if (kept) throw kept;
  }
  // Read as the owner for a model: an operator service's agent writes the person's feed line.
  if (viewer?.readsAll) noteServiceRead(viewer.principal, shown);
  noteRecordsReadAsOwner(viewer, shown);
  const byId = new Map(shown.map(r => [`${r.ownerGaii}\u0000${r.key}`,
    aiUse ? aiUse.protect(memoryTarget(r.ownerGaii, r.key), r.value) : r.value]));
  return keys.map((k, i) => {
    const rec = found[i];
    if (rec && held.has(rec)) return { key: k.key, value: undefined, held: true };
    return { key: k.key, value: rec ? byId.get(`${rec.ownerGaii}\u0000${rec.key}`) : undefined };
  });
}

/** What readAiFile reads with: the storage, and the classification switch the version labels ask. */
export interface AiFileDeps {
  storage: Storage;
  config: Pick<AimeatConfig, 'classificationMode' | 'nodeId'>;
}

/**
 * What a reader of AI input files is given: `{ storage, config }`, which every caller in src/ passes, or a
 * bare storage, which the unit tests of the callers pass and which asks no version labels (it has no
 * classification switch to read them by).
 */
export type AiFileSource = AiFileDeps | Storage;

/** The storage of an AiFileSource, and its config when it has one. */
export function aiFileDeps(source: AiFileSource): { storage: Storage; config?: AiFileDeps['config'] } {
  return 'getStorageFile' in source ? { storage: source } : source;
}

/** The record of a file with its first `bytes` bytes as its data, or null when it is not there. */
async function startOfFile(storage: Storage, ownerGaii: string, key: string, bytes: number): Promise<StorageFileRecord | null> {
  const meta = await storage.getStorageFileMeta(ownerGaii, key);
  if (!meta || meta.size <= bytes) return meta && storage.getStorageFile(ownerGaii, key);
  const data = await storage.readStorageFileRange(ownerGaii, key, 0, bytes);
  return data && { ...meta, data };
}

/**
 * A file a model will read, from `ownerGaii`'s own storage. Null when it is not there, or when this
 * reader may not see it: its own label, and for a data package version's file the labels the version
 * keeps, as GET /v1/pub asks (datapackage-record/source-labels.ts). With a `fence` whose viewer may not read
 * the file (aiFileRefusal), AiInputHiddenError before the bytes are shown.
 */
export async function readAiFile(
  source: AiFileSource,
  reader: ContentReader,
  ownerGaii: string,
  storageKey: string,
  /** `firstBytes`: only the start of the file is loaded; `size` still says how large the file is. */
  use: AiInputUse & { firstBytes?: number },
  fence?: { config: AimeatConfig; viewer?: AiReadViewer },
): Promise<StorageFileRecord | null> {
  const { storage, config } = aiFileDeps(source);
  const file = use.firstBytes === undefined
    ? await storage.getStorageFile(ownerGaii, storageKey)
    : await startOfFile(storage, ownerGaii, storageKey, use.firstBytes);
  // The permission the storage route asks (services/ai/use-reach.ts), whether or not the file is there.
  const missing = await fileWordError(storage, fence?.viewer, storageKey, file);
  if (missing) throw missing;
  if (!file) return null;
  if (fence?.viewer) {
    const refusal = await aiFileRefusal(storage, fence.config, fence.viewer, file);
    if (refusal) throw new AiInputHiddenError(refusal);
  }
  const target = fileTarget(ownerGaii, storageKey, file.workspaceRef);
  await reader.useForAi([target], use);
  if (fence?.viewer?.readsAll) noteServiceRead(fence.viewer.principal, [file]);
  const shown = config ? await storedFileShownTo({ storage, config }, reader, ownerGaii, storageKey, file) : (await reader.show([file], () => target))[0];
  const kept = shown ? null : keptInputError(reader, target, storageKey);
  if (kept) throw kept;
  if (shown && fence) await noteFileReadAsOwner(storage, fence.config, fence.viewer, file);
  return shown ?? null;
}
