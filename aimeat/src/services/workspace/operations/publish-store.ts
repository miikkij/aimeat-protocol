/**
 * @file src/services/workspace/operations/publish-store.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storing what a publish decided, only while the records it decided on are still the stored
 *   ones. gate.ts publishDraft and publishDraftsBatch read a record, decide, and hand the write to
 *   storePublishes; what another publish got to first is not stored, and is decided again on what stands.
 *
 *   THE CONDITION. The one workspace/write.ts has with `ifVersion`, for many records in one transaction:
 *   - A published copy existed: every copy that was read is held at its version, whoever holds it.
 *   - None existed: the first publishes of one space run one at a time, and any member's copy counts. The key
 *     of a memory record is unique per holder, so "only if absent" on the publisher's own row let two people
 *     each store a copy, and each then removed the other's.
 *   - A draft goes only at the version that was read, so one saved meanwhile stays.
 *
 *   A LOST PUBLISH decides again with the words it read (LostPublish), so each refusal is the one a
 *   publish after the other gets: the version that was named, the append-only space, createOnly. A publish
 *   that named no version is stored as the next version. One case has a refusal of its own: two people
 *   published the same new id. The copy that was stored first stays, because its author has no reason to
 *   expect other words there, and the second writer reads it before publishing again.
 *
 *   A REFUSED PUBLISH KEEPS ITS DRAFT. A publish consumes every copy of the draft it read, so the other
 *   one can have taken the draft of the one that is refused; that draft is put back.
 * @structure BatchPublishItemResult · PublishRow · storePublishes · LostPublish · draftToPublish ·
 *   isFirstOfAnother · firstPublishViolations · namedVersionViolations · publishUntilStored ·
 *   publishBatchUntilStored
 * @usage const lost = await storePublishes(storage, 'organism.o.w.ws.notes.', [row], { consume: [], forGood: false });
 * @version-history
 *   v1.1.0 — 2026-12-26 — namedVersionViolations (security review, decision U4-12).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, coherence C1). BatchPublishItemResult moved
 *     here from gate.ts, which exports it on.
 */
import type { AimeatConfig } from '../../../config.js';
import type { MemoryRecord, Storage } from '../../../storage/interface.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { riskBackFromBin } from '../../content/risk-bin.js';
import { emitChange } from '../../event-bus.js';
import { fresherRec } from '../../place/record-helpers.js';
import { casPause } from '../../record-cas.js';

/** What publishDraftsBatch decided for one id. `code` says why a record failed: NO_DRAFT (nothing to
 *  publish), INVALID (the locked schema or the space's write guard), EXISTS (createOnly), VERSION_CONFLICT
 *  (the expected version the caller named, or another person's first publish of the same id at the same
 *  moment), DUPLICATE_ID (the id came twice in one batch), ARCHIVED (the record is archived, so read-only). */
export interface BatchPublishItemResult {
  instance: string; ok: boolean; version?: number; skipped?: boolean;
  code?: 'NO_DRAFT' | 'INVALID' | 'EXISTS' | 'VERSION_CONFLICT' | 'DUPLICATE_ID' | 'ARCHIVED';
  violations?: unknown;
}

type Ref = { ownerGaii: string; key: string };
type ReadRow = Ref & { version: number };

/** One record to publish, with what the decision was made on. */
export interface PublishRow {
  latest: MemoryRecord;
  /** The `.version.N` copy; a space that keeps no history has none. */
  version?: MemoryRecord;
  /** Every published copy that was read, whoever holds it. Empty: there was none. */
  seen: readonly ReadRow[];
  /** Every copy of the draft that was read. */
  drafts: readonly ReadRow[];
  /** Old version copies that go for good with this publish. */
  prune?: readonly Ref[];
}

/** Keys per read of the published copies. */
const PAGE = 500;
/** How often a publish decides again before it answers that the record keeps changing. */
const PUBLISH_ATTEMPTS = 60;

const idOf = (r: Ref): string => `${r.ownerGaii}\0${r.key}`;

/**
 * Store the published and version copies of `rows` and consume their drafts, in one transaction. Answers
 * the keys of the published records that were NOT stored, because another write got to them first; nothing
 * of those is written or removed. `consume` names drafts that go with nothing stored (their words are
 * published already). `forGood`: what goes is deleted, as a batch does; else it can be restored.
 */
export async function storePublishes(
  storage: Storage, space: string, rows: readonly PublishRow[], opts: { consume: readonly ReadRow[]; forGood: boolean },
): Promise<Set<string>> {
  if (!rows.length && !opts.consume.length) return new Set();
  return storage.transaction(async () => {
    const lost = new Set<string>();
    const first = rows.filter(r => !r.seen.length).map(r => r.latest.key);
    if (first.length) {
      // Held to the commit: the read after it sees what every earlier first publish in this space stored.
      await storage.lockAppSpaceWrites(`workspace-publish:${space}`);
      for (let i = 0; i < first.length; i += PAGE) {
        for (const r of await storage.getMemoryByKeysAnyOwner(first.slice(i, i + PAGE))) if (!r.archived) lost.add(r.key);
      }
    }
    const held = new Set((await storage.holdMemoryAtVersions([...rows.flatMap(r => [...r.seen, ...r.drafts]), ...opts.consume])).map(idOf));
    for (const r of rows) if (!r.seen.every(c => held.has(idOf(c)))) lost.add(r.latest.key);
    const won = rows.filter(r => !lost.has(r.latest.key));
    // Copies of the records: the storage counts the version up on the object it is given, and a
    // transaction that lost a deadlock runs again.
    if (won.length) await storage.bulkSetMemory(won.flatMap(r => [...(r.version ? [{ ...r.version }] : []), { ...r.latest }]));
    // After the write, so that the key has a published copy at every moment: the copies under another
    // identity, and the drafts.
    const gone = [...won.flatMap(r => [...r.seen.filter(c => c.ownerGaii !== r.latest.ownerGaii), ...r.drafts]), ...opts.consume]
      .filter(r => held.has(idOf(r))).map(({ ownerGaii, key }) => ({ ownerGaii, key }));
    if (opts.forGood) gone.push(...won.flatMap(r => r.prune ?? []));
    if (gone.length) await (opts.forGood ? storage.bulkDeleteMemory(gone) : storage.bulkBinMemory(gone));
    return lost;
  }, { againOnDeadlock: true });
}

/** What a publish that lost takes to its next attempt. */
export interface LostPublish {
  /** The record had no published copy when the publish read it. */
  first: boolean;
  /** The draft it publishes and every copy of it, as they were read; absent for a direct value. */
  from?: { draft: MemoryRecord; copies: MemoryRecord[] };
}

/**
 * The draft of `base` to publish and the copies that go with it: the freshest one of `items`, or after a
 * lost attempt the one that attempt read, which the other publish can have consumed. A record that was
 * deleted meanwhile, its draft included, has none.
 *
 * EVERY copy goes, across all the identities that may hold one. A workspace record can have a draft under
 * more than one same-owner identity, because a draft is stored under whoever WROTE it: an agent writing into
 * its owner's workspace stores the draft under its own GAII, and the owner reviewing it in an app stores
 * theirs under the owner GHII. Publishing picked the freshest and consumed only that one, so the other
 * survived, and since a workspace read renders `draft || latest`, the record went on showing the
 * PRE-DECISION value with an undecided draft badge for good. That is the documented agent pattern
 * breaking: an agent writes drafts, the owner reviews and publishes, and the queue never empties. Found on
 * 2026-08-23 by promoting a research finding in the company brain and watching it stay in the queue with the
 * fact already written.
 */
export function draftToPublish(items: readonly MemoryRecord[], base: string, earlier?: LostPublish): { draft: MemoryRecord | null; copies: MemoryRecord[] } {
  const copies = items.filter(r => r.key === `${base}.draft`);
  if (!earlier?.from) return { draft: copies.reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null), copies };
  const { from } = earlier;
  const stands = items.some(r => r.key === `${base}.latest`) || copies.some(r => idOf(r) === idOf(from.draft) && r.version === from.draft.version);
  return { draft: stands ? from.draft : null, copies: from.copies };
}

/** Whether a lost first publish met the first publish of another person. */
export const isFirstOfAnother = (earlier: LostPublish | undefined, existing: MemoryRecord, ownerGhii: string): boolean =>
  !!earlier?.first && ownerGhiiOf(existing.ownerGaii) !== ownerGhii;

/** The refusal of the second of two people's first publishes. The rule is the one an append-only space names, so REST answers 409 WRITE_CONFLICT. */
export const firstPublishViolations = (instance: string, existing: Pick<MemoryRecord, 'version' | 'updatedAt'>): unknown[] => [{
  schema_rule: 'write_guard_conflict', path: '/',
  message: `another person published record "${instance}" at the same moment (version ${existing.version}); this publish was not stored. Read the published record, then publish again`,
  params: { instance, current_version: existing.version, updated_at: existing.updatedAt },
}];

/**
 * The refusal of a single publish that names another version than the published one: 0 says that the record
 * is new, N that it is at version N. Null when they agree, or when no version is named. The rule is the one
 * a space that demands the version names (write-guards.ts), so REST answers 409 WRITE_CONFLICT for both.
 */
export function namedVersionViolations(instance: string, expected: number | null | undefined, existing: Pick<MemoryRecord, 'version' | 'updatedAt'> | null): unknown[] | null {
  const current = existing?.version ?? 0;
  if (typeof expected !== 'number' || expected === current) return null;
  return [{
    schema_rule: 'write_guard_version_mismatch', path: '/',
    message: `expected_version ${expected} does not match the current version ${current} of record "${instance}"; nothing was written. Read it again and retry`,
    params: { instance, current_version: current, ...(existing ? { updated_at: existing.updatedAt } : {}) },
  }];
}

const busyViolations = (instance: string): unknown[] => [{
  schema_rule: 'write_guard_conflict', path: '/', params: { instance },
  message: `record "${instance}" was published by others at every attempt to publish it; this publish was not stored. Read the published record, then publish again`,
}];

type Deps = { storage: Storage; config: AimeatConfig };

/**
 * Put back the draft of a refused publish when the publish that was stored consumed it. A draft that is
 * there, whoever holds it, stays as it is, and a record that was deleted, its draft included, stays deleted.
 */
async function keepDraft(deps: Deps, draft: MemoryRecord | undefined): Promise<void> {
  if (!draft) return;
  try {
    const stands = await deps.storage.getMemoryByKeysAnyOwner([draft.key, draft.key.replace(/\.draft$/, '.latest')]);
    if (!stands.length || stands.some(r => r.key === draft.key)) return;
    if (!await deps.storage.createMemoryIfAbsent({ ...draft })) return;
    // What was decided on its content risk marks went into the bin with it.
    await riskBackFromBin(deps, draft.ownerGaii, draft.key);
    emitChange('memory', undefined, [draft.key]);
  } catch (e) {
    logger.warn('publish: the draft of a refused publish was not put back', { key: draft.key, error: String((e as Error)?.message ?? e) });
  }
}

/** A refusal of the write guard: the record is not the one the publish was written for. */
const isConflict = (violations: unknown): boolean =>
  Array.isArray(violations) && violations.some(v => String((v as { schema_rule?: unknown } | null)?.schema_rule ?? '').startsWith('write_guard'));

/**
 * Run a single publish until it is stored or refused. `attempt` gets what the lost attempt before it read,
 * and names the draft it publishes with `reads`: the guard reads the published copy after the draft was
 * read, so it can refuse the first attempt already for a publish that consumed that draft in between.
 */
export async function publishUntilStored<R extends { ok: boolean }>(
  deps: Deps, instance: string, attempt: (earlier: LostPublish | undefined, reads: (draft: MemoryRecord) => void) => Promise<R | { lost: LostPublish }>,
): Promise<R | { ok: false; code: 'INVALID'; violations: unknown }> {
  let earlier: LostPublish | undefined;
  let draft: MemoryRecord | undefined;
  for (let n = 0; n < PUBLISH_ATTEMPTS; n++) {
    if (n) await casPause(n - 1);
    const out = await attempt(earlier, (d) => { draft = d; });
    if ('lost' in out) { earlier = out.lost; continue; }
    const { code, violations } = out as { code?: unknown; violations?: unknown };
    if (!out.ok && code === 'INVALID' && (earlier || isConflict(violations))) await keepDraft(deps, draft);
    return out;
  }
  await keepDraft(deps, draft);
  return { ok: false, code: 'INVALID', violations: busyViolations(instance) };
}

/** One attempt of a batch: a record that lost has its result in `results` too, and is in `lost` by its id. */
export interface BatchAttempt<F> { results: BatchPublishItemResult[]; refusal?: F; lost: Map<string, LostPublish> }

/** The result a record that lost has until its next attempt decides. */
export const lostResult = (instance: string): BatchPublishItemResult => ({ instance, ok: false, code: 'VERSION_CONFLICT', violations: busyViolations(instance) });

/** Run a batch, and again for the records that lost, until each is stored or refused. */
export async function publishBatchUntilStored<F>(
  deps: Deps, instances: string[], attempt: (ids: string[], earlier: ReadonlyMap<string, LostPublish>) => Promise<BatchAttempt<F>>,
): Promise<{ results: BatchPublishItemResult[]; refusal?: F }> {
  const { results, refusal, lost: first } = await attempt(instances, new Map());
  let lost = first;
  for (let n = 1; lost.size && n < PUBLISH_ATTEMPTS; n++) {
    await casPause(n - 1);
    const next = await attempt([...lost.keys()], lost);
    // The space went undeclared since: the results say that nothing of these records was stored.
    if (next.refusal) break;
    for (const r of next.results) {
      if (next.lost.has(r.instance)) continue;
      // The first occurrence of an id is the one that was decided.
      results[results.findIndex(x => x.instance === r.instance)] = r;
      if (r.code === 'INVALID' || r.code === 'EXISTS' || r.code === 'VERSION_CONFLICT') await keepDraft(deps, lost.get(r.instance)?.from?.draft);
    }
    lost = next.lost;
  }
  for (const l of lost.values()) await keepDraft(deps, l.from?.draft);
  return { results, ...(refusal ? { refusal } : {}) };
}
